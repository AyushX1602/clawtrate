// A bot on Codex that asks before changes, through the engine: its first message is stopped, and the
// person then changes something in Codex's own settings. The next message starts Codex anew.
import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { FakeCodex } from "../../agents/test/codex/asking-codex.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

it("#6112: after a stopped first message and a change in Codex's settings, the next message is given once and finishes", async () => {
  const codex = new FakeCodex({});
  const clock = manualClock();
  const record = testRecord(recordPath(), { newId: randomUUID });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", codex.adapter]]),
    resolveBot: async () => ({
      folder: "/bots/ada",
      agent: "codex",
      instructions: "",
      permissions: "ask",
    }),
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
    wait: (ms) => new Promise((done) => void clock.after(ms, done)),
  });
  onTestFinished(async () => {
    await runner.close();
    await worker.stop();
    record.close();
  });
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const { receipt } = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(receipt.error).toBeNull();
  };
  const taskId = taskIdOf(createTask(record));
  const turns = () => record.snapshot(taskId).turns;
  const sent = (method: string) => codex.sent.filter((each) => each.method === method);
  const ends = (status: string) => codex.say("turn/completed", { turn: { id: "turn", status } });

  commit("message.send", { taskId, text: "First" });
  await expect.poll(() => sent("turn/start")).toHaveLength(1);
  await expect.poll(() => turns()[0]?.status).toBe("running");
  commit("turn.stop", { turnId: turns()[0]!.id });
  await expect.poll(() => sent("turn/interrupt")).toHaveLength(1);
  ends("interrupted");
  await expect.poll(() => turns()[0]?.status).toBe("stopped");

  const before = codex.launches.length;
  const shelf = { command: "shelf", default_tools_approval_mode: "approve" };
  codex.person = { settings: { mcp_servers: { shelf } } };
  commit("message.send", { taskId, text: "Second" });
  await expect.poll(() => [sent("turn/start").length, turns()[1]?.status]).toEqual([2, "running"]);
  expect(codex.launches.length).toBeGreaterThan(before);
  ends("completed");
  await expect.poll(() => turns()[1]?.endedAt).not.toBeNull();
  expect(turns().map(({ status, failureKind }) => [status, failureKind])).toEqual([
    ["stopped", null],
    ["finished", null],
  ]);
  expect(sent("turn/start")).toHaveLength(2);
  expect(JSON.stringify(sent("turn/start")[1])).toContain("Second");
});
