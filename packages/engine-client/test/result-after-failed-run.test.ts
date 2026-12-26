// What a failed run's card says of the chat's rows when the answer of a task it started earlier
// comes back below that run: against a real engine, its bot run by the scripted agent.
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { cutRow, endingPlace, saidErrorRows } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "./engine.ts";

const RESULT = "The report is done.";
const BROKE = "It broke.";
const FAIL: ScriptStep = {
  type: "end",
  outcome: "failed",
  failure: { kind: "other", message: BROKE },
};
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/**
 * A chat whose bot handed the report to a task of its own, then failed the next message after
 * `steps`; the report's answer came back last. `cut` and `hidden` are what the failed run's ending
 * says of the rows, by their words.
 */
async function answeredBelow(steps: ScriptStep[]) {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const report: ScriptStep[] = [{ type: "pause", ms: 1 }, say(RESULT)];
  const clock = { sleep: () => (started.resolve(), finish.promise) };
  const input = { handoff: "here", message: "Write the report" };
  const { address, agent } = await engine([[{ type: "tool", id: "t", tool: "start_task", input }]]);
  // The chat's first run hands the work on, the new task writes it, and the chat's next run fails.
  const open = agent.openSession.bind(agent);
  const later = [[report], [[...steps, FAIL]]].map((turns) => new ScriptedAgent({ turns, clock }));
  let opened = 0;
  agent.openSession = (given) => {
    const next = later[opened++ - 1];
    return next === undefined ? open(given) : next.openSession(given);
  };
  const me = await peer(address);
  const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: null });
  await me.apply({ type: "openSession", key });
  const send = (text: string) =>
    me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  await send("Write a report");
  await started.promise;
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  await send("And this?");
  await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "failed");
  finish.resolve();
  const transcript = await until(me.client, (state) => {
    const last = state.transcripts[key]!;
    return (
      last.items.at(-1)?.role === "assistant" && last.items.at(-1)?.runId === undefined && last
    );
  });
  const words = (id: string) =>
    transcript.items
      .find((item) => item.id === id)!
      .blocks.map((block) => (block.kind === "text" ? block.text : ""))
      .join("");
  expect(words(transcript.items.at(-1)!.id)).toBe(RESULT);
  const run = transcript.runs[1]!;
  const cut = cutRow(run, transcript.items, endingPlace(run, transcript));
  return {
    cut: cut && [cut.kind, words(cut.itemId)],
    hidden: [...saidErrorRows(transcript)].map(words),
  };
}

describe("#1313: another task's answer below a run that failed", () => {
  it("#1313: isn't said to be cut off when the failed run wrote nothing", async () => {
    expect(await answeredBelow([])).toEqual({ cut: null, hidden: [] });
  });

  it("#1313: leaves the failed run's own words marked as cut off", async () => {
    const own = "Half of";
    expect(await answeredBelow([say(own)])).toEqual({ cut: ["incomplete", own], hidden: [] });
  });

  it("#1313: leaves the failure said once, on its card, when the bot had said it too", async () => {
    expect(await answeredBelow([say(BROKE)])).toEqual({ cut: ["echo", BROKE], hidden: [BROKE] });
  });
});
