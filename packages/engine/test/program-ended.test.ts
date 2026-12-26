// A message that waits behind a run whose agent program ended by itself isn't used up by that end
// (#6093): a computer that shuts down or signs out ends the program before the engine, and no other
// starts then. The programs are stand-ins; the clock is the test's.
import { randomUUID } from "node:crypto";
import type { AgentAdapter, AgentEvent } from "@clawtrate/agents";
import {
  FolderSettingsError,
  ProgramNotFoundError,
  ScriptedAgent,
  SignInNeededError,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createTurnRunner, Live, type EngineRecord } from "../src/index.ts";
import { PROGRAM_ENDED_WAIT_MS, PROGRAM_STARTS_WITHIN_MS } from "../src/turns/recovery.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const TEXTS = ["First", "Second", "Third"];

type Program = "works" | "dies" | "stays" | "gone";

/**
 * An agent program that ends as `program` says: `works` answers, `dies` takes its turn and ends,
 * `stays` works on until `end` ends it, and `gone` can't be started. `given` is each text a program
 * got, `opened` how often one was started. `end` with a reason ends the turn with it first, as Codex
 * does.
 */
function agent() {
  const at = {
    program: "works" as Program,
    given: [] as string[],
    opened: 0,
    end: (_reason?: string) => {},
    opening: () => {},
    /** Why it can't be started. */
    why: new Error("It could not be started."),
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession() {
      at.opened += 1;
      at.opening();
      if (at.program === "gone") throw at.why;
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async startTurn({ turnId, text }) {
          at.given.push(text);
          emit({ type: "turn_started", turnId });
          at.end = (message) => {
            const failure = { kind: "process_ended" as const, message: message! };
            if (message) emit({ type: "turn_ended", turnId, outcome: "failed", failure });
            emit({ type: "session", status: "closed" });
          };
          if (at.program === "works") emit({ type: "turn_ended", turnId, outcome: "finished" });
          else if (at.program === "dies") at.end();
        },
        async steerTurn() {},
        async interruptTurn() {},
        async respond() {},
        async close() {},
      };
    },
  };
  return { at, adapter };
}

type Clock = ReturnType<typeof manualClock>;

/** The record at `path` with its runner and worker, on `clock`; `close` ends them as a close does. */
function engine(path: string, clock: Clock, adapter: AgentAdapter, kind: string) {
  const record = testRecord(path, { newId: randomUUID });
  const runner = createTurnRunner({
    record,
    agents: new Map([[kind, adapter]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: kind, instructions: "" }),
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    now: clock.now,
    wait: (ms) => new Promise((done) => void clock.after(ms, done)),
  });
  const close = async () => {
    await runner.close();
    await worker.stop();
    record.close();
  };
  /** As the engine's `pauseRuns` does. */
  const pause = (on: boolean) => {
    worker.pause(on ? ["turn.start"] : []);
    runner.leaveEnded(on);
  };
  return { record, close, pause };
}

/**
 * The task with `TEXTS` sent, on a program of `kind` in the state `program`. `opening` is called as
 * each program is about to be started.
 */
async function sent(
  program: Program,
  kind = "scripted",
  opening?: (pause: (on: boolean) => void) => void,
) {
  const path = recordPath();
  const clock = manualClock();
  const { at, adapter } = agent();
  at.program = program;
  at.opening = () => opening?.((on) => now.pause(on));
  let now = engine(path, clock, adapter, kind);
  onTestFinished(() => now.close());
  const taskId = taskIdOf(createTask(now.record));
  for (const text of TEXTS)
    now.record.commit({
      id: `send-${text}`,
      kind: "message.send",
      payload: { taskId, text },
      at: clock.now(),
    });
  const statuses = () => statusesOf(now.record, taskId);
  return {
    at,
    clock,
    statuses,
    record: () => now.record,
    pause: (on: boolean) => now.pause(on),
    taskId,
    async restart() {
      await now.close();
      now = engine(path, clock, adapter, kind);
    },
  };
}

const statusesOf = (record: EngineRecord, taskId: string) =>
  record.snapshot(taskId).turns.map((turn) => turn.failureKind ?? turn.status);

/** Everything under way has run. */
const settled = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
};

describe("#6093: a message waiting behind a run whose agent program ended", () => {
  it("#6093: waits a little, and then each goes once, in order", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
    await settled();
    expect(e.at.given).toEqual(["First"]);
    e.at.program = "works";
    e.clock.advance(1);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: stays waiting while no program can be started, and then goes once", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    for (const opened of [2, 3]) {
      await settled();
      e.clock.advance(PROGRAM_ENDED_WAIT_MS);
      await vi.waitFor(() => expect(e.at.opened).toBe(opened));
      await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    }
    e.at.program = "works";
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: goes at once, and once, when the engine starts again", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.at.opened).toBe(2));
    e.at.program = "works";
    await e.restart();
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: fails with why once no program could be started for long", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    await settled();
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "other", "other"]));
    const { turns } = e.record().snapshot(e.taskId);
    expect(turns[1]?.failureMessage).toBe("It could not be started.");
    expect(e.at.given).toEqual(["First"]);
  });

  it.each([
    ["it isn't installed", new ProgramNotFoundError("Not found."), "not-found"],
    ["it needs a sign-in", new SignInNeededError("Sign in."), "auth-required"],
    ["the engine refuses its folder", new FolderSettingsError("unchecked"), "other"],
  ])("#6093: fails at once when waiting wouldn't help, as %s", async (_, why, kind) => {
    // Of these, only a program like Kiro says at its start that it needs a sign-in.
    const e = await sent("dies", kind === "auth-required" ? "kiro" : "scripted");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    e.at.why = why;
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", kind, kind]));
    expect(e.at.opened).toBe(3);
    expect(e.at.given).toEqual(["First"]);
  });

  it("#6093: a program that can't be started fails at once when none ended before it", async () => {
    const e = await sent("gone");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["other", "other", "other"]));
  });
});

describe("#6093: an agent program that ends while the runs are paused, as the Windows session ends", () => {
  it("#6093: a session that goes on after all has its run fail then, and the next go once", async () => {
    const e = await sent("stays");
    await vi.waitFor(() => expect(e.at.given).toEqual(["First"]));
    e.pause(true);
    e.at.end();
    await settled();
    e.at.program = "works";
    e.pause(false);
    expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]);
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it.each([
    ["an end while the runs are paused", true],
    ["any other end", false],
  ])(
    "#6093: a program's reason for its end is kept through its session's close, for %s",
    async (_, paused) => {
      const e = await sent("stays");
      await vi.waitFor(() => expect(e.at.given).toEqual(["First"]));
      e.pause(paused);
      e.at.end("Codex ended: exit code 7");
      await settled();
      e.pause(false);
      const [turn] = e.record().snapshot(e.taskId).turns;
      expect(turn).toMatchObject({
        failureKind: "process-ended",
        failureMessage: "Codex ended: exit code 7",
      });
    },
  );

  it("#6093: a Stop ends a run whose program has ended at once", async () => {
    const e = await sent("stays");
    await vi.waitFor(() => expect(e.at.given).toEqual(["First"]));
    e.pause(true);
    e.at.end();
    await settled();
    const [turn] = e.record().snapshot(e.taskId).turns;
    expect(turn?.status).toBe("running");
    e.record().commit({
      id: "stop",
      kind: "turn.stop",
      payload: { turnId: turn!.id },
      at: e.clock.now(),
    });
    // The clock stands still: no wait of the Stop's own runs out.
    await vi.waitFor(() => expect(e.statuses()).toEqual(["stopped", "queued", "queued"]));
    e.at.program = "works";
    e.pause(false);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["stopped", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: a message whose program couldn't be started any more waits for the next start", async () => {
    let first = true;
    const e = await sent("gone", "scripted", (pause) => {
      if (first) pause(true);
      first = false;
    });
    await vi.waitFor(() => expect(e.at.opened).toBe(1));
    await settled();
    expect(e.statuses()).toEqual(["queued", "queued", "queued"]);
    e.at.program = "works";
    await e.restart();
    await vi.waitFor(() => expect(e.statuses()).toEqual(["finished", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });
});
