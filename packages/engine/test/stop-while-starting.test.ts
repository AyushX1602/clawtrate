// A Stop pressed while the bot's program is still starting with its message (#6335), through the
// engine's runner. The program is the scripted agent, whose first start waits as one started anew
// does: until the test lets it go on, or its session is closed. The clock is the test's.
import { randomUUID } from "node:crypto";
import { type AgentAdapter, ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTurnRunner, Live } from "../src/index.ts";
import { STOP_BEFORE_START_MS, STOP_CONFIRM_MS } from "../src/turns/runner.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

/** Waits for what the engine does next; the limit only ends a check that failed. */
const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 10_000, interval: 5 });

/** Everything under way has run. */
const settled = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
};

function engine() {
  const scripted = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done."] }]] });
  const at = { opened: 0, starting: 0, stops: 0, closed: 0, go: () => {} };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => scripted.capabilities(),
    async openSession(input) {
      const session = await scripted.openSession(input);
      const waits = at.opened++ === 0;
      const closed = Promise.withResolvers<void>();
      let over = false;
      return {
        subscribe: (listener) => session.subscribe(listener),
        async startTurn(turn) {
          at.starting += 1;
          if (waits) {
            const going = new Promise<void>((resolve) => (at.go = resolve));
            await Promise.race([going, closed.promise]);
          }
          if (over) throw new Error("the session is closed");
          await session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn() {
          at.stops += 1;
          return session.interruptTurn();
        },
        respond: (answer) => session.respond(answer),
        async close() {
          over = true;
          at.closed += 1;
          closed.resolve();
          await session.close();
        },
      };
    },
  };
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", adapter]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(async () => {
    await runner.close();
    await worker.stop();
    record.close();
  });
  const taskId = taskIdOf(
    record.commit({ id: randomUUID(), kind: "task.create", payload: { botId: "bot-1" }, at: 1 }),
  );
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const done = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(done.receipt.status, `${kind}: ${done.receipt.error}`).toBe("accepted");
  };
  const turns = () => record.snapshot(taskId).turns;
  const given = () => scripted.started.map(({ text }) => text);
  return { at, clock, taskId, commit, turns, given };
}

it("#6335: a Stop while the program starts reaches it at once, and one that still hasn't said the turn began 3 seconds on ends the run stopped and is given nothing", async () => {
  const { at, clock, taskId, commit, turns, given } = engine();
  commit("message.send", { taskId, text: "First" });
  await until(() => at.starting === 1);

  commit("turn.stop", { turnId: turns()[0]!.id });
  await until(() => at.stops === 1);
  // A second Stop meanwhile is the same Stop.
  commit("turn.stop", { turnId: turns()[0]!.id });
  clock.advance(STOP_BEFORE_START_MS - 1);
  await settled();
  expect(turns()[0]!.status).toBe("running");
  expect(at.closed).toBe(0);
  clock.advance(1);
  await until(() => turns()[0]!.status === "stopped");
  expect(at.closed).toBe(1);
  // Its start would have gone on now: its session is closed, and it is given nothing.
  at.go();
  await settled();
  expect(given()).toEqual([]);
  // Nothing is left to say the Stop wasn't confirmed.
  clock.advance(STOP_CONFIRM_MS);
  await settled();
  expect(turns().map(({ status }) => status)).toEqual(["stopped"]);

  // The next message starts the bot as ever, in a new session.
  commit("message.send", { taskId, text: "Second" });
  await until(() => turns()[1]?.status === "finished");
  expect(at.opened).toBe(2);
  expect(at.stops).toBe(1);
  expect(given()).toEqual([expect.stringContaining("Second")]);
  expect(turns().map(({ status }) => status)).toEqual(["stopped", "finished"]);
});

it("#6335: a message that waits behind a run stopped while its program starts goes out once", async () => {
  const { at, clock, taskId, commit, turns, given } = engine();
  commit("message.send", { taskId, text: "First" });
  await until(() => at.starting === 1);
  commit("message.send", { taskId, text: "Second" });
  expect(turns().map(({ status }) => status)).toEqual(["running", "queued"]);

  commit("turn.stop", { turnId: turns()[0]!.id });
  await until(() => at.stops === 1);
  clock.advance(STOP_BEFORE_START_MS);
  await until(() => turns()[1]?.status === "finished");
  at.go();
  await settled();
  expect(given()).toEqual([expect.stringContaining("Second")]);
  expect(turns().map(({ status }) => status)).toEqual(["stopped", "finished"]);
  expect(at.opened).toBe(2);
});
