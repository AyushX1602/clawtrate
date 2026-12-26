// The order of a chat after "Tell it now" (#6307): a message that was passed over stands where it
// ran, with its answer below it, live and in the chat opened again. Through the session, against a
// real engine in this process.
import type { ScriptStep } from "@clawtrate/agents";
import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/** Every word of the chat, in the order it is drawn. */
const words = (transcript: Transcript): string[] =>
  transcript.items.flatMap((item) =>
    item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
  );

/** A device that opens the chat with only its newest `page` messages, as a long chat opens. */
async function opened(address: string, key: string, page: number): Promise<Peer> {
  const device = await peer(address, {
    rewrite(frame) {
      if (frame.t === "follow" && frame.stream === "task") frame.limit = page;
    },
  });
  await connected(device.client);
  await device.apply({ type: "openSession", key });
  return device;
}

/** The chat once `last` is said in it and nothing runs or waits. */
const settled = (device: Peer, key: string, last: string) =>
  until(device.client, ({ transcripts }) => {
    const transcript = transcripts[key];
    return (
      transcript?.status === "ready" &&
      transcript.outbox.length === 0 &&
      transcript.runs.every((run) => run.state === "completed") &&
      words(transcript).includes(last) &&
      transcript
    );
  });

const waits = (device: Peer, key: string, count: number) =>
  until(device.client, ({ transcripts }) => transcripts[key]?.outbox.length === count);

describe("#6307: the order of a chat after Tell it now", () => {
  it("#6307: a message told to a long run stands with its answer above the one it passed, live and opened again", async () => {
    const { address } = await engine(
      [
        [say("Looking"), say("Reading"), say("Writing"), { type: "heed", saying: "Told: " }],
        [say("Answer one")],
      ],
      { agent: { capabilities: { canSteer: true } } },
    );
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: "Plan" });
    await until(me.client, ({ transcripts }) => {
      const transcript = transcripts[key];
      return transcript !== undefined && words(transcript).includes("Writing");
    });
    const send = async (text: string) =>
      (await me.client.command("message.send", { taskId: key, text, queue: true })).made[0]!;
    await send("One");
    const two = await send("Two");

    // The message that began the run is above what this device has loaded.
    const late = await opened(address, key, 4);
    await waits(late, key, 2);
    expect(words(late.client.state.transcripts[key]!)).not.toContain("Start");

    await late.apply({ type: "sendQueuedNow", key, messageId: two });
    const order = ["Two", "Told: Two", "One", "Answer one"];
    expect(words(await settled(late, key, "Answer one")).slice(-4)).toEqual(order);
    const again = await opened(address, key, 4);
    expect(words(await settled(again, key, "Answer one"))).toEqual(order);
  });

  it("#6307: a message told first, with nothing running, stands with its answer above the one it passed, live and opened again", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { address } = await engine(
      [[{ type: "pause", ms: 1 }, say("First answer")], [say("Second answer")]],
      { agent: { clock: { sleep: () => held } } },
    );
    const me = await peer(address);
    const botId = await bot(me);
    // Every lane the engine runs at once is taken, so this chat's messages wait.
    const busy: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const taskId = (await me.client.command("task.create", { botId, title: `Busy ${i}` }))
        .made[0]!;
      await me.client.command("message.send", { taskId, text: "Wait" });
      busy.push(taskId);
    }
    await until(me.client, ({ tasksByBot }) =>
      busy.every((id) =>
        tasksByBot[botId]?.some((task) => task.key === id && task.status === "running"),
      ),
    );
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await send("One");
    const { messageId } = await send("Two");
    await waits(me, key, 2);

    await me.apply({ type: "sendQueuedNow", key, messageId });
    release();
    const order = ["Two", "First answer", "One", "Second answer"];
    expect(words(await settled(me, key, "Second answer"))).toEqual(order);
    const again = await opened(address, key, 100);
    expect(words(await settled(again, key, "Second answer"))).toEqual(order);
  });
});
