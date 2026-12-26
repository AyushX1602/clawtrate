// Sending a message again on the engine, against a real engine in this process with its scripted
// agent: a turn that failed is tried again with the same words, link and file, the file by its id;
// a message whose turn never started is sent again and its copy that never ran removed. Closing its
// card removes nothing. A run given several messages goes again with all of them, as one.
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import {
  AttachmentStore,
  CHANGED_WHILE_CHOOSING,
  parseBridgeCommand,
  validateAttachmentMeta,
  type BridgeSession,
} from "@clawtrate/core";
import { UnansweredError, type LateAnswer, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readWhole } from "../src/commands/files.ts";
import { NOT_TO_RETRY } from "../src/commands/retry.ts";
import { OutcomeUnknownError } from "../src/errors.ts";
import type { From } from "../../engine/src/turns/speaker.ts";
import { accountIdOf, createEngineSession, DEFAULT_MODEL } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";
import { team } from "./team.ts";

const OWNER: From = { allowed: "owner", owner: true };
const NOTES = Buffer.from("Water the beds on Tuesday.\n");

/** The host's store, as the desktop app's attach handler keeps a person's files. */
class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 16 * 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

const FAIL: ScriptStep[] = [
  { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
];
const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

/** An engine from before it sent a run again from its own record. */
const withoutRunAgain = (frame: Record<string, unknown>) => {
  if (frame.t === "welcome") delete frame.sendsRunAgain;
};

/**
 * A task whose first message, carrying a file and a link to another task, gets the first turn of
 * `turns`; `start: false` makes the agent's program not start for it. `older`: the engine is one
 * from before it sent a run again from its own record.
 */
async function sent(turns: ScriptStep[][], start = true, older = false) {
  const started = await engine(turns);
  const { address, agent } = started;
  if (!start) {
    const open = agent.openSession.bind(agent);
    let refuse = true;
    agent.openSession = (input) => {
      if (!refuse) return open(input);
      refuse = false;
      return Promise.reject(new Error("The program didn't start."));
    };
  }
  const me = await peer(address, older ? { reshape: withoutRunAgain } : {});
  const botId = await bot(me);
  const store = new HostStore();
  const session: BridgeSession = createEngineSession(me.client, { attachments: store });
  const other = (await session.apply({ type: "newTask", botId, label: "Bed notes" })).key;
  const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
  await session.apply({ type: "openSession", key });
  const file = store.add({ fileName: "notes.txt", mimeType: "text/plain" }, NOTES.byteLength, () =>
    NOTES.toString("base64"),
  ).id;
  const { messageId } = await session.apply({
    type: "sendMessage",
    key,
    text: "Look at these",
    mode: "auto",
    attachmentIds: [file],
    linkKeys: [other],
  });
  const turn = await until(me.client, () => {
    const found = me.client.record(key)?.turns.find((each) => each.messageId === messageId);
    return found?.status === "failed" && found;
  });
  return { started, me, session, key, other, messageId, turn };
}

const frames = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
const persons = (me: Peer, key: string) =>
  me.client.record(key)?.messages.filter((message) => message.role === "person") ?? [];
const answered = (me: Peer, key: string) =>
  until(me.client, () =>
    me.client.record(key)?.messages.some((each) => each.role === "bot" && each.text === "Done."),
  );

describe("Try again on a turn that failed, on the engine", () => {
  it.each([
    ["from its record", false],
    ["an engine from before that, by the ids it holds", true],
  ])("sends one new message with the same words, link and file bytes: %s", async (_, older) => {
    const { me, session, key, other, messageId } = await sent([FAIL, ANSWER], true, older);
    const [held] = persons(me, key)[0]!.files;
    const { messageId: again } = await session.apply({ type: "sendAgain", key, messageId });
    expect(again).not.toBe(messageId);
    // One send, and nothing put again.
    expect(frames(me, "message.send")).toHaveLength(2);
    expect(frames(me, "message.send").at(-1)!.payload).toEqual({
      ...{ taskId: key, queue: true },
      ...(older
        ? { text: "Look at these", files: [held!.id], links: [other] }
        : { again: messageId }),
    });
    expect(frames(me, "file.put.begin")).toHaveLength(1);
    const copy = await until(me.client, () => persons(me, key).find((each) => each.id === again));
    expect(copy.text).toBe("Look at these");
    expect(copy.links.map((link) => link.taskId)).toEqual([other]);
    expect(copy.files.map((file) => file.name)).toEqual(["notes.txt"]);
    const bytes = await readWhole(me.client, key, copy.files[0]!.id, copy.files[0]!.size);
    expect(Buffer.from(bytes!)).toEqual(NOTES);
    await answered(me, key);
  });

  it("sends once when the same Try again is pressed twice", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const [first, second] = await Promise.all([
      session.apply({ type: "sendAgain", key, messageId }),
      session.apply({ type: "sendAgain", key, messageId }),
    ]);
    expect(second).toEqual(first);
    const third = await session.apply({ type: "sendAgain", key, messageId });
    expect(third).toEqual(first);
    expect(frames(me, "message.send")).toHaveLength(2);
  });

  it("never sends again a Try again whose send may have gone out", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const command = me.client.command.bind(me.client);
    let cut = true;
    // The copy reaches the engine; its answer is lost.
    me.client.command = (kind, payload, outgoing) => {
      const going = command(kind, payload, outgoing);
      if (kind !== "message.send" || !cut) return going;
      cut = false;
      return going.then(() => Promise.reject(new OutcomeUnknownError()));
    };
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow();
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow();
    expect(frames(me, "message.send")).toHaveLength(2);
    await until(me.client, () => persons(me, key).length === 2);
  });

  it("#6093: sends once also when the chat is read again or the connection drops in between, and no longer offers it", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
    const run = () =>
      me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    expect(run()!.sentAgain).toBeUndefined();
    const first = await session.apply({ type: "sendAgain", key, messageId });
    await until(me.client, () => run()?.sentAgain);
    await answered(me, key);
    await session.apply({ type: "closeSession", key });
    await session.apply({ type: "openSession", key });
    await until(me.client, () => run()?.sentAgain);
    expect(await session.apply({ type: "sendAgain", key, messageId })).toEqual(first);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status !== "connected");
    me.clock.advance(60_000);
    await until(me.client, (state) => state.connection.status === "connected" && run()?.sentAgain);
    expect(await session.apply({ type: "sendAgain", key, messageId })).toEqual(first);
    expect(frames(me, "message.send")).toHaveLength(2);
  });

  it("#6093: a message whose copy the person took back can be sent again", async () => {
    const HOLD: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
    const { me, session, key, messageId } = await sent([FAIL, HOLD, ANSWER]);
    const run = () =>
      me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    await me.client.command("message.send", { taskId: key, text: "Wait" });
    await until(me.client, () =>
      me.client.record(key)?.turns.some((turn) => turn.status === "running"),
    );
    const { messageId: copy } = await session.apply({ type: "sendAgain", key, messageId });
    await until(
      me.client,
      () => run()?.sentAgain && persons(me, key).some(({ id }) => id === copy),
    );
    await me.client.command("queued.cancel", { messageId: copy });
    await until(me.client, () => run()?.sentAgain === undefined);
    const { messageId: next } = await session.apply({ type: "sendAgain", key, messageId });
    expect(next).not.toBe(copy);
    await until(me.client, () => run()?.sentAgain);
  });

  it("#6093: isn't sent a second time when the bot's program refuses the first late, and its card no longer offers it", async () => {
    const HOLD: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
    const started = await engine([HOLD], { agent: { capabilities: { canSteer: true } } });
    const { agent, address } = started;
    const later = Promise.withResolvers<LateAnswer | undefined>();
    const steers: string[] = [];
    const open = agent.openSession.bind(agent);
    agent.openSession = async (input) => {
      const session = await open(input);
      const steer = session.steerTurn.bind(session);
      session.steerTurn = (given) => {
        steers.push(given.text);
        return steers.length === 1
          ? Promise.reject(new UnansweredError("It did not answer in time.", later.promise))
          : steer(given);
      };
      return session;
    };
    const me = await peer(address);
    const { session } = me;
    const { key } = await session.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await session.apply({ type: "openSession", key });
    const send = (text: string) =>
      session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await send("Go on");
    await until(me.client, () =>
      me.client.record(key)?.turns.some((turn) => turn.status === "running" && turn.canSteer),
    );
    const { messageId } = await send("And the beds");
    const run = () =>
      me.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    const unsaid = await until(me.client, () => run()?.state === "failed" && run());
    expect(unsaid.error?.message).toContain("hasn't said whether");
    await session.apply({ type: "sendAgain", key, messageId });
    await until(me.client, () => run()?.sentAgain);
    // It waits for a run of its own.
    await until(me.client, () => me.client.record(key)?.turns.at(-1)?.status === "queued");

    later.resolve({ took: false, why: "no active turn to steer" });
    const refused = await until(
      me.client,
      () =>
        me.client.record(key)?.turns.every(({ id }) => id !== unsaid.id) &&
        run()?.state === "failed" &&
        run(),
    );
    expect(refused).toMatchObject({
      sentAgain: true,
      error: { message: "no active turn to steer" },
    });
    // As its card would send it, and as another view's might.
    await session.apply({ type: "retryNotRun", key, runId: refused.id, stamp: stamp(me.client) });
    await session.apply({ type: "sendAgain", key, messageId });
    expect(frames(me, "message.send")).toHaveLength(3);
    expect(steers).toEqual(["And the beds"]);
    expect(persons(me, key).map(({ text }) => text)).toEqual([
      "Go on",
      "And the beds",
      "And the beds",
    ]);
  });

  it("leaves out a link the person took back", async () => {
    const { me, session, key, other, messageId } = await sent([FAIL, ANSWER]);
    await me.client.command("message.unlink", { messageId, taskId: other });
    // The record as the engine serves it when the task opens again.
    await session.apply({ type: "closeSession", key });
    await session.apply({ type: "openSession", key });
    await until(me.client, () => persons(me, key)[0]?.links[0]?.state === "unlinked");
    const { messageId: again } = await session.apply({ type: "sendAgain", key, messageId });
    const copy = await until(me.client, () => persons(me, key).find((each) => each.id === again));
    expect(copy.links).toEqual([]);
    expect(frames(me, "message.send").at(-1)!.payload).not.toHaveProperty("links");
  });

  it("says the engine's words for a file it no longer holds, and sends nothing", async () => {
    const { me, session, key, messageId } = await sent([FAIL, ANSWER], true, true);
    const command = me.client.command.bind(me.client);
    // The file named is one the engine doesn't hold in the task.
    me.client.command = (kind, payload) =>
      command(kind, kind === "message.send" ? { ...payload, files: [randomUUID()] } : payload);
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow(
      "That file is not in this task.",
    );
    expect(persons(me, key)).toHaveLength(1);
    expect(frames(me, "file.put.begin")).toHaveLength(1);
  });
});

describe("#1313: Try again while a newer run goes on, with an agent that takes messages as it works", () => {
  /** A chat whose first message failed, and whose next one's run goes on until `release`. */
  async function besideNewer() {
    const held = Promise.withResolvers<void>();
    const { address, agent } = await engine([FAIL, [{ type: "pause", ms: 1 }], ANSWER], {
      agent: { clock: { sleep: () => held.promise }, capabilities: { canSteer: true } },
    });
    const me = await peer(address);
    const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    const turns = () => me.client.record(key)?.turns ?? [];
    const { messageId } = await send("Water the beds");
    await until(me.client, () => turns()[0]?.status === "failed");
    await send("Now the ferns");
    await until(me.client, () => turns()[1]?.status === "running" && turns()[1]!.canSteer);
    const again = await me.apply({ type: "sendAgain", key, messageId });
    const outbox = () => me.client.state.transcripts[key]!.outbox;
    // It shows as every message of the person's that waits.
    const [row] = await until(me.client, () => outbox()[0]?.status === "queued" && outbox());
    expect(row).toMatchObject({ id: again.messageId, text: "Water the beds", mode: "queue" });
    expect(turns().map((turn) => turn.status)).toEqual(["failed", "running", "queued"]);
    return { me, key, agent, turns, outbox, again: again.messageId, release: held.resolve };
  }

  it("#1313: waits for that run, never reaches it, and then gets a run of its own", async () => {
    const { me, key, agent, turns, release } = await besideNewer();
    release();
    await answered(me, key);
    await until(me.client, () => turns()[2]?.status === "finished");
    expect(agent.steered).toEqual([]);
    expect(agent.started.map((turn) => turn.text)).toEqual([
      "Water the beds",
      "Now the ferns",
      "Water the beds",
    ]);
  });

  it.each(["takeBackMessage", "cancelQueued", "stopRun"] as const)(
    "#1313: is let go while it waits by %s, and the newer run goes on",
    async (type) => {
      const { me, key, agent, turns, outbox, again, release } = await besideNewer();
      if (type === "stopRun") await me.apply({ type, key, runId: turns()[2]!.id });
      else {
        const given = await me.apply({ type, key, messageId: again });
        if (type === "takeBackMessage") expect(given).toMatchObject({ text: "Water the beds" });
      }
      await until(me.client, () => outbox().length === 0);
      expect(turns()[1]!.status).toBe("running");
      release();
      await until(me.client, () => turns()[1]!.status === "finished");
      expect(agent.started.map((turn) => turn.text)).toEqual(["Water the beds", "Now the ferns"]);
    },
  );

  it("#6185: sent again after an archive stopped it, it is still the first run's, which isn't offered again", async () => {
    const { me, key, agent, turns, again, release } = await besideNewer();
    const first = turns()[0]!.messageId;
    await me.client.command("task.archive", { taskId: key, stop: true });
    release();
    await until(me.client, () => turns()[1]?.status === "stopped");
    await me.client.command("task.restore", { taskId: key });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => turns()[2]?.status === "stopped");
    expect(turns()[2]).toMatchObject({ messageId: again, handed: false });
    const runId = turns()[2]!.id;
    await me.apply({ type: "retryNotRun", key, runId, stamp: stamp(me.client) });
    await answered(me, key);
    expect(persons(me, key).map(({ text }) => text)).toEqual([
      "Water the beds",
      "Now the ferns",
      "Water the beds",
    ]);
    expect(persons(me, key).at(-1)!.again).toBe(first);
    const { runs } = me.client.state.transcripts[key]!;
    expect(runs.find((run) => run.anchorItemId === first)).toMatchObject({ sentAgain: true });
    // Pressed all the same, it is the one that went.
    const { messageId } = await me.apply({ type: "sendAgain", key, messageId: first });
    expect(messageId).toBe(persons(me, key).at(-1)!.id);
    expect(agent.started.map((turn) => turn.text)).toEqual([
      "Water the beds",
      "Now the ferns",
      "Water the beds",
    ]);
  });

  it("#1313: an engine from before is never sent `queue`; it decides as it always has", async () => {
    const { address } = await engine([FAIL, ANSWER]);
    const me = await peer(address, {
      reshape(frame) {
        withoutRunAgain(frame);
        if (frame.t === "welcome") delete frame.queueSends;
      },
    });
    const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await me.apply({ type: "openSession", key });
    const text = "Water the beds";
    const { messageId } = await me.apply({
      ...{ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] },
    });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "failed");
    await me.apply({ type: "sendAgain", key, messageId });
    expect(frames(me, "message.send").at(-1)!.payload).not.toHaveProperty("queue");
    await answered(me, key);
  });
});

describe("#6185: Try again on a run given several messages", () => {
  /** A chat whose first run was given "One", "Two" and "Three", and failed. */
  async function several(older = false, ends = FAIL) {
    const held = Promise.withResolvers<void>();
    const { address, agent } = await engine([[{ type: "pause", ms: 1 }, ...ends], ANSWER], {
      agent: { clock: { sleep: () => held.promise }, capabilities: { canSteer: true } },
    });
    const me = await peer(address, older ? { reshape: withoutRunAgain } : {});
    const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    const { messageId } = await send("One");
    await until(me.client, () => me.client.record(key)?.turns[0]?.canSteer);
    await send("Two");
    await send("Three");
    await vi.waitFor(() => expect(agent.steered).toEqual(["Two", "Three"]));
    held.resolve();
    const run = (on = me) =>
      on.client.state.transcripts[key]?.runs.find((each) => each.anchorItemId === messageId);
    await until(me.client, () => run()?.state === "failed");
    return { address, agent, me, key, messageId, run };
  }

  it("#6185: says how many it sends, and sends them as one, in order, with one run", async () => {
    const { agent, me, key, messageId, run } = await several();
    expect(run()).toMatchObject({ sendsAgain: 3 });
    const { messageId: copy } = await me.apply({ type: "sendAgain", key, messageId });
    await answered(me, key);
    expect(persons(me, key).map(({ text }) => text)).toEqual([
      "One",
      "Two",
      "Three",
      "One\n\nTwo\n\nThree",
    ]);
    expect(persons(me, key).at(-1)).toMatchObject({ id: copy, again: messageId });
    expect(agent.started.map((turn) => turn.text)).toEqual(["One", "One\n\nTwo\n\nThree"]);
    expect(agent.steered).toHaveLength(2);
    expect(run()).toMatchObject({ sentAgain: true });
    expect(run()).not.toHaveProperty("sendsAgain");
  });

  it("#6185: gives the bot all the files of each message, more than one is sent with, and again when that fails too, and the chat shows them all", async () => {
    const held = Promise.withResolvers<void>();
    const { address, agent } = await engine([[{ type: "pause", ms: 1 }, ...FAIL], FAIL, ANSWER], {
      agent: { clock: { sleep: () => held.promise }, capabilities: { canSteer: true } },
    });
    const me = await peer(address);
    const store = new HostStore();
    const session = createEngineSession(me.client, { attachments: store });
    const { key } = await session.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    await session.apply({ type: "openSession", key });
    const names = (text: string) => [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${text}${n}.txt`);
    const send = (text: string) => {
      const attachmentIds = names(text).map(
        (name) =>
          store.add({ fileName: name, mimeType: "text/plain" }, name.length, () =>
            Buffer.from(name).toString("base64"),
          ).id,
      );
      return session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds });
    };
    const { messageId } = await send("One");
    await until(me.client, () => me.client.record(key)?.turns[0]?.canSteer);
    await send("Two");
    await send("Three");
    await vi.waitFor(() => expect(agent.steered).toHaveLength(2));
    held.resolve();
    const all = ["One", "Two", "Three"].flatMap(names);
    const failed = (n: number) =>
      until(me.client, () => me.client.record(key)?.turns[n]?.status === "failed");
    await failed(0);
    const { messageId: copy } = await session.apply({ type: "sendAgain", key, messageId });
    await failed(1);
    await session.apply({ type: "sendAgain", key, messageId: copy! });
    await answered(me, key);
    for (const turn of agent.started.slice(1)) {
      expect(turn.files?.map(({ name }) => name)).toEqual(all);
      expect(turn.files?.map(({ path }) => readFileSync(path, "utf8"))).toEqual(
        turn.files?.map(({ name }) => name),
      );
    }
    expect(agent.started).toHaveLength(3);
    const item = me.client.state.transcripts[key]!.items.find((each) => each.messageId === copy)!;
    expect(item.attachments?.map(({ fileName }) => fileName)).toEqual(all);
    expect(item.cut).toBeUndefined();
    expect(item.truncated).toBeUndefined();
  });

  it("#6185: with a team, the number on the card is how many messages go, without an answer someone else gave", async () => {
    const { owner, key } = await team(true, "owner", (db, _botId, _home, chat) => {
      let at = Date.now();
      const commit = (kind: string, payload: Record<string, unknown>, from: From = OWNER) => {
        const { receipt } = chat.record.commit({ id: randomUUID(), kind, payload, at: ++at, from });
        expect(receipt.error).toBeNull();
        return receipt.made[0]!;
      };
      const says = (text: string) => commit("message.send", { taskId: chat.key, text });
      const first = says("One");
      const turnId = chat.record.view((state) => state.turnsOfMessage(first)).at(-1)!.id;
      commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
      commit("message.hand", { messageId: says("Two") });
      const asked = { kind: "question", prompt: "Which bed?", options: [], status: "open" };
      for (const [requestId, text, from] of [
        ["q1", "Theirs", { allowed: "owner", owner: false, person: "sam" }],
        ["q2", "Mine", OWNER],
      ] as const) {
        commit("turn.request", { turnId, requestId, ...asked });
        commit("request.answer", { turnId, requestId, answer: { text } }, from);
      }
      db.exec("UPDATE effects SET status = 'succeeded' WHERE status IN ('pending', 'running')");
      commit("turn.end", { turnId, status: "failed", failureKind: "other" });
    });
    await owner.apply({ type: "openSession", key });
    const run = await until(owner.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    expect(run.sendsAgain).toBe(3);
    const messageId = run.anchorItemId!;
    const { messageId: copy } = await owner.apply({ type: "sendAgain", key, messageId });
    const sent = await until(owner.client, () =>
      persons(owner, key).find((each) => each.id === copy),
    );
    expect(sent.text).toBe('One\n\nTwo\n\nAnswer to "Which bed?": Mine');
  });

  it("#6185: pressed on two devices at once makes one run, and neither offers it again", async () => {
    const { address, agent, me, key, messageId, run } = await several();
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    await until(other.client, () => run(other)?.sendsAgain === 3);
    const press = (on: Peer) => on.apply({ type: "sendAgain", key, messageId });
    const [mine, theirs] = await Promise.all([press(me), press(other)]);
    expect(theirs).toEqual(mine);
    for (const each of [me, other]) {
      await until(each.client, () => run(each)?.sentAgain);
      expect(persons(each, key)).toHaveLength(4);
    }
    await answered(me, key);
    expect(agent.started).toHaveLength(2);
    // A device that opens the chat later knows it too.
    const later = await peer(address);
    await later.apply({ type: "openSession", key });
    await until(later.client, () => run(later)?.sentAgain);
    expect(await press(later)).toEqual(mine);
  });

  it("#6185: a run whose program ended before it showed that it had them says so, and to check", async () => {
    const failure = { kind: "process_ended", steersUnsaid: true } as const;
    const { me, key, run } = await several(false, [{ type: "end", outcome: "failed", failure }]);
    const line =
      /^Codex stopped before Clawtrate could tell whether .+ got everything you sent\. Check what .+ did before you send it again\.$/;
    expect(run()!.error).toMatchObject({
      kind: "process-ended",
      message: expect.stringMatching(line),
      detail: expect.stringMatching(line),
    });
    // Nothing goes again by itself.
    me.clock.advance(3_600_000);
    expect(persons(me, key)).toHaveLength(3);
    expect(me.client.record(key)!.turns).toHaveLength(1);
  });

  it("#6185: an engine from before sends the first alone, and no number is named", async () => {
    const { me, key, messageId, run } = await several(true);
    expect(run()).not.toHaveProperty("sendsAgain");
    await me.apply({ type: "sendAgain", key, messageId });
    await answered(me, key);
    expect(persons(me, key).at(-1)!.text).toBe("One");
  });
});

describe("#5276: a message sent again when the plan resets", () => {
  const HOUR = 3_600_000;
  /** A chat whose last message answers an earlier one and stopped on a limit that resets in an hour. */
  async function stopped() {
    const resetsAt = new Date(1_000_000 + HOUR).toISOString();
    const failure = { kind: "usage_limit" as const, message: "Used up.", resetsAt };
    const out: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const e = await engine([ANSWER, out, ANSWER, ANSWER]);
    const me = await peer(e.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    const send = (text: string, more = {}) =>
      me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [], ...more });
    await send("Which beds?");
    await answered(me, key);
    const answer = me.client.record(key)!.messages.find((each) => each.role === "bot")!;
    await send("Water these", { replyToId: answer.id });
    const runs = () => me.client.state.transcripts[key]!.runs;
    const runId = (await until(me.client, () => runs().find((run) => run.state === "failed"))).id;
    return {
      ...e,
      me,
      botId,
      key,
      answer,
      send,
      runId,
      run: () => runs().find((r) => r.id === runId)!,
    };
  }

  it("#5276: waits, goes at the reset with the reply it was, and says so on the first", async () => {
    const { address, clock, me, key, runId, run, answer } = await stopped();
    expect(me.client.state.connection.sendsAtReset).toBe(true);
    const at = clock.now() + HOUR;
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    expect(run().atReset).toEqual({ at, state: "waiting" });
    expect(persons(me, key)).toHaveLength(2);
    clock.advance(HOUR);
    await until(me.client, () => run().atReset?.state === "sent" && persons(me, key).length === 3);
    expect(persons(me, key).at(-1)).toMatchObject({
      text: "Water these",
      replyTo: { messageId: answer.id },
    });
    // Read anew, as after the app was closed, it says the same.
    const again = await peer(address);
    await again.apply({ type: "openSession", key });
    const read = await until(again.client, () =>
      again.client.state.transcripts[key]?.runs.find((each) => each.id === runId),
    );
    expect(read.atReset).toEqual({ at, state: "sent" });
  });

  it("#5276: Cancel and a message of the person's end the wait, and it can be asked for again", async () => {
    const { clock, me, key, runId, run, send } = await stopped();
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    await me.apply({ type: "sendAtReset", key, runId, cancel: true });
    await until(me.client, () => run().atReset === undefined);
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    await send("Never mind");
    await until(me.client, () => run().atReset === undefined);
    await until(me.client, () => persons(me, key).length === 3);
    clock.advance(HOUR);
    // Sent after that time, it would stand behind one that went at it.
    await send("Later");
    await until(me.client, () => persons(me, key).at(-1)!.text === "Later");
    expect(
      persons(me, key)
        .map(({ text }) => text)
        .slice(-2),
    ).toEqual(["Never mind", "Later"]);
    expect(persons(me, key)).toHaveLength(4);
  });

  it("#5276: a move to another plan ends the wait, and nothing goes at the reset", async () => {
    const { clock, me, key, botId, runId, run, send } = await stopped();
    const { made } = await me.client.command("subscription.add", {
      ...{ agent: "codex", name: "Work" },
      home: realpathSync(tempDir("engine-client-codex-")),
    });
    const account = accountIdOf({ agent: "codex", id: made[0]! });
    await until(me.client, (state) => state.accounts.accounts.some(({ id }) => id === account));
    await me.apply({ type: "sendAtReset", key, runId });
    await until(me.client, () => run().atReset?.state === "waiting");
    // As the card's Move to sends it.
    await me.apply({
      ...{ type: "changeBotAccount", botId, account, provider: "codex", model: DEFAULT_MODEL },
      ...{ effort: null, stamp: stamp(me.client) },
    });
    await until(me.client, () => run().atReset === undefined);
    clock.advance(HOUR);
    await send("Later");
    await until(me.client, () => persons(me, key).at(-1)!.text === "Later");
    const said = persons(me, key).map(({ text }) => text);
    expect(said).toEqual(["Which beds?", "Water these", "Later"]);
  });

  it("#5276: Try again keeps what the message was a reply to", async () => {
    const { me, key, answer } = await stopped();
    const messageId = persons(me, key).at(-1)!.id;
    await me.apply({ type: "sendAgain", key, messageId });
    await until(me.client, () => persons(me, key).length === 3);
    expect(persons(me, key).at(-1)).toMatchObject({ replyTo: { messageId: answer.id } });
  });
});

it("#5682: the brief a bot started its own task with is refused, as another bot's message is, and nothing goes", async () => {
  const { me, session, key, messageId } = await sent([FAIL, ANSWER]);
  const record = me.client.record(key)!;
  const [first, ...rest] = record.messages;
  const { botId } = record.task!;
  const startedBy = { botId, taskId: "t1", depth: 1 };
  const theirs = [
    // As the engine stores a brief: in the person's place, with no command of a client's.
    {
      ...record,
      task: { ...record.task!, startedBy },
      messages: [{ ...first!, commandId: null }, ...rest],
    },
    { ...record, messages: [{ ...first!, fromBot: botId }, ...rest] },
  ];
  for (const held of theirs) {
    const reads = vi.spyOn(me.client, "record").mockReturnValue(held);
    await expect(session.apply({ type: "sendAgain", key, messageId })).rejects.toThrow(
      NOT_TO_RETRY,
    );
    reads.mockRestore();
  }
  expect(frames(me, "message.send")).toHaveLength(1);
});

describe("a message whose turn never started, on the engine", () => {
  it("is sent again and its copy that never ran removed: the conversation keeps one row", async () => {
    const { me, session, key, messageId, turn } = await sent([ANSWER], false);
    await session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    await until(
      me.client,
      () => persons(me, key).length === 1 && persons(me, key)[0]!.id !== messageId,
    );
    expect(persons(me, key)[0]!.files.map((file) => file.name)).toEqual(["notes.txt"]);
    await answered(me, key);
  });

  it("never sends again when the removal after its copy didn't go", async () => {
    const { me, session, key, messageId, turn } = await sent([ANSWER], false);
    const command = me.client.command.bind(me.client);
    me.client.command = (kind, payload) =>
      kind === "message.delete"
        ? Promise.reject(new OutcomeUnknownError())
        : command(kind, payload);
    const press = () =>
      session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    await expect(press()).rejects.toThrow();
    await expect(press()).rejects.toThrow();
    expect(frames(me, "message.send")).toHaveLength(2);
    await until(me.client, () => persons(me, key).length === 2);
    expect(persons(me, key).map((each) => each.id)).toContain(messageId);
  });

  it("#5899: closing its card keeps the message, its link and its file, also after a restart", async () => {
    const { started, me, session, key, other, messageId, turn } = await sent([ANSWER], false);
    await session.apply({ type: "dismissNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    expect(frames(me, "message.delete")).toHaveLength(0);
    await started.close();

    const { address } = await engine([ANSWER], { home: started.home });
    const next = await peer(address);
    await next.apply({ type: "openSession", key });
    const [kept] = await until(next.client, () => {
      const found = persons(next, key);
      return found.length > 0 && found;
    });
    expect(kept).toMatchObject({ id: messageId, text: "Look at these" });
    expect(kept!.links.map((link) => link.taskId)).toEqual([other]);
    const [file] = kept!.files;
    const bytes = await readWhole(next.client, key, file!.id, file!.size);
    expect(Buffer.from(bytes!)).toEqual(NOTES);
    // Try again still sends it.
    await next.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(next.client) });
    await answered(next, key);
  });

  it("keeps both rows, in the engine's words, when the engine says its program had it", async () => {
    const { me, session, key, turn } = await sent([FAIL, ANSWER]);
    await expect(
      session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) }),
    ).rejects.toThrow("The bot has already read this message.");
    await until(me.client, () => persons(me, key).length === 2);
    await answered(me, key);
  });

  it("sends nothing for a write held to an earlier engine", async () => {
    const { me, session, key, turn } = await sent([ANSWER], false);
    const earlier = { ...stamp(me.client), gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100" };
    // As the card sends it, through the bridge's check of a command.
    const command = parseBridgeCommand({
      type: "retryNotRun",
      key,
      runId: turn.id,
      stamp: earlier,
    });
    await expect(session.apply(command)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(frames(me, "message.send")).toHaveLength(1);
    expect(frames(me, "message.delete")).toHaveLength(0);
    expect(frames(me, "file.put.begin")).toHaveLength(1);
  });
});
