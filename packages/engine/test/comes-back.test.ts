// A message a person sent into a run that then waits to go again, as its agent program ended before
// it was given anything: it comes back and gets a run of its own (#6228), whatever becomes of the run
// it was sent into (#6218). Through a whole engine and an app's connection, on a manual clock and a
// stand-in for the program.
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type AgentEvent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { PROGRAM_ENDED_WAIT_MS } from "../src/turns/recovery.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

/** One start of the program: what its runs began with, and what the test has it do. */
interface Program {
  readonly given: string[];
  starts(): void;
  ends(): void;
}

/** The program: each start waits for the test, or with `works` starts and answers by itself. */
function agent() {
  const at = { works: false, programs: [] as Program[] };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () =>
      new ScriptedAgent({ turns: [], capabilities: { canSteer: true } }).capabilities(),
    async openSession() {
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      const started = Promise.withResolvers<void>();
      let over = false;
      const program: Program = {
        given: [],
        starts: () => started.resolve(),
        ends() {
          if (over) return;
          over = true;
          emit({ type: "session", status: "closed" });
          started.resolve();
        },
      };
      at.programs.push(program);
      if (at.works) program.starts();
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        started: () => started.promise,
        async startTurn({ turnId, text }) {
          program.given.push(text.split("\n").at(-1)!);
          emit({ type: "turn_started", turnId });
          if (at.works) emit({ type: "turn_ended", turnId, outcome: "finished" });
        },
        async steerTurn() {
          throw new Error("It takes nothing while it runs.");
        },
        async interruptTurn() {},
        async respond() {},
        async close() {
          program.ends();
        },
      };
    },
  };
  return { at, adapter };
}

const settled = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
};

/** A chat whose run on "First" ended with its program, and "Second" with a program that starts. */
async function secondStarts() {
  const clock = manualClock();
  const { at, adapter } = agent();
  const engine = await startEngine({
    home: join(tempDir("comes-back-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock,
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  let ids = 0;
  const command = async (kind: string, payload: Frame): Promise<string[]> => {
    const id = `command-${++ids}`;
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const answer = await peer.next();
      if (answer.t !== "result" || answer.id !== id) continue;
      expect(answer.ok, `${kind}: ${String(answer.reason)}`).toBe(true);
      return answer.made as string[];
    }
  };
  peer.send({ t: "follow", stream: "shell" });
  const [botId] = (await command("bot.create", { name: "Ada", job: "", agent: "codex" })) as [
    string,
  ];
  for (;;) {
    const frame = await peer.next();
    const bots = frame.t === "shell" ? (frame.bots as Frame[]) : [];
    if (bots.some((bot) => bot.id === botId && bot.status === "ready")) break;
  }
  peer.send({ t: "unfollow", stream: "shell" });
  const [taskId] = (await command("task.create", { botId })) as [string];
  const chat = async () => {
    peer.send({ t: "follow", stream: "task", taskId });
    let shown = await peer.next();
    while (shown.t !== "task.snapshot") shown = await peer.next();
    peer.send({ t: "unfollow", stream: "task", taskId });
    return shown as { messages: Frame[]; turns: Frame[] };
  };
  /** Each message of the chat's person, with how its own run stands. */
  const fates = async () => {
    const { messages, turns } = await chat();
    const of = new Map(turns.map((turn) => [turn.messageId, turn.failureKind ?? turn.status]));
    return messages
      .filter((message) => message.role === "person")
      .map(({ id, text }) => `${String(text)}: ${String(of.get(id) ?? "in another run")}`);
  };
  const stand = (...expected: string[]) =>
    vi.waitFor(async () => expect(await fates()).toEqual(expected));
  const send = async (text: string, queue = false) =>
    (await command("message.send", { taskId, text, ...(queue && { queue }) }))[0]!;
  /** The wait after a program's end is over, and the `count`th program has opened. */
  const opens = async (count: number) => {
    await settled();
    clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(at.programs).toHaveLength(count));
    await settled();
  };
  /** The run on `text`. */
  const runOn = async (text: string) => {
    const { messages, turns } = await chat();
    const { id } = messages.find((message) => message.text === text)!;
    return String(turns.find((turn) => turn.messageId === id)!.id);
  };

  await send("First");
  await vi.waitFor(() => expect(at.programs).toHaveLength(1));
  at.programs[0]!.starts();
  await vi.waitFor(() => expect(at.programs[0]!.given).toEqual(["First"]));
  at.programs[0]!.ends();
  await stand("First: process-ended");
  await send("Second");
  await opens(2);
  await stand("First: process-ended", "Second: running");
  const given = () => at.programs.flatMap((program) => program.given);
  return { at, botId, taskId, command, send, stand, opens, runOn, given };
}

it.each([
  ["before its program ended", true],
  ["after that, while it waited to go again", false],
])(
  "#6218: a Stop of the run %s ends that one alone, and what was sent into it goes in a run of its own, once",
  async (_, first) => {
    const e = await secondStarts();
    await e.send("Extra");
    await e.stand("First: process-ended", "Second: running", "Extra: in another run");
    const stop = { turnId: await e.runOn("Second") };
    if (first) await e.command("turn.stop", stop);
    e.at.programs[1]!.ends();
    if (!first) {
      await e.stand("First: process-ended", "Second: queued", "Extra: queued");
      await e.command("turn.stop", stop);
    }
    await e.stand("First: process-ended", "Second: stopped", "Extra: queued");
    e.at.works = true;
    await e.opens(3);
    await e.stand("First: process-ended", "Second: stopped", "Extra: finished");
    expect(e.given()).toEqual(["First", "Extra"]);
  },
);
