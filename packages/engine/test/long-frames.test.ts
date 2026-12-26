// A long frame, which an app that joins them gets in pieces.
import { expect, it } from "vitest";
import type { WebSocket } from "ws";
import type { EngineRecord } from "../src/index.ts";
import { MAX_BUFFERED_BYTES, PART_CHARS } from "../src/server.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Frame) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at: 1000 });
/** A chat whose bot is at work, with these steps. */
function chat(record: EngineRecord, ...details: string[]): string {
  const taskId = taskIdOf(createTask(record, `task-${++commands}`));
  const sent = run(record, "message.send", { taskId, text: "Hi" });
  const turnId = String(
    sent.events.find(({ payload }) => payload.startsTurn !== undefined)!.payload.startsTurn,
  );
  run(record, "turn.begin", { turnId, canSteer: false });
  for (const [at, detail] of details.entries())
    run(record, "turn.item", {
      ...{ turnId, itemId: `s${at}`, kind: "command", status: "completed", title: "ls", detail },
    });
  return taskId;
}
const follow = (peer: Peer, taskId: string) => peer.send({ t: "follow", stream: "task", taskId });

it("#5913: an app that joins pieces gets a long frame in pieces, and any other app gets it whole", async () => {
  const record = testRecord();
  // Cut between the halves of characters too.
  const taskId = chat(record, "a🌱".repeat(PART_CHARS));
  const { port } = await serve(record);
  const other = await owner(port);
  follow(other, taskId);
  const whole = await other.next();
  expect(whole).toMatchObject({ t: "task.snapshot", taskId });

  const app = await owner(port);
  const said = await app.call("connection.understands", { parts: true });
  expect(said).toMatchObject({ ok: true, value: { parts: true } });
  follow(app, taskId);
  let text = "";
  for (let last = false, n = 0; !last; n += 1) {
    const part = await app.next();
    expect(part.t).toBe("part");
    expect(String(part.text).length).toBeLessThanOrEqual(PART_CHARS);
    text += String(part.text);
    last = part.last === true;
    if (last) expect(n).toBeGreaterThan(2);
  }
  expect(JSON.parse(text)).toEqual(whole);
  // What is sent meanwhile comes after the last piece, in its order, and a short one is never cut.
  follow(app, taskId);
  app.send({ t: "ping" });
  follow(app, taskId);
  app.send({ t: "ping" });
  const kinds: string[] = [];
  while (kinds.filter((kind) => kind === "pong").length < 2) {
    const { t, last } = await app.next();
    if (t !== "part" || last) kinds.push(String(t));
  }
  expect(kinds).toEqual(["part", "pong", "part", "pong"]);
});

/** The owner's app that joins pieces, on a line that takes nothing: all it is sent still waits. */
async function stuck(record: EngineRecord) {
  let waiting: number | undefined;
  let line: WebSocket | undefined;
  const { port } = await serve(record, {
    bufferedAmount(socket) {
      if (line === undefined) {
        line = socket;
        const send = socket.send.bind(socket) as (text: string, sent?: () => void) => void;
        socket.send = ((text: string, sent?: () => void) => {
          if (waiting !== undefined) waiting += Buffer.byteLength(text);
          send(text, sent);
        }) as typeof socket.send;
      }
      return waiting ?? 0;
    },
  });
  const app = await owner(port);
  await app.call("connection.understands", { parts: true });
  waiting = 0;
  /** The next frame, its pieces joined. */
  const next = async (): Promise<Frame> => {
    let text = "";
    for (;;) {
      const frame = await app.next();
      if (frame.t !== "part") return frame;
      text += String(frame.text);
      if (frame.last === true) return JSON.parse(text) as Frame;
    }
  };
  return { app, next, waiting: () => waiting! };
}
const MIB = 1024 * 1024;
const steps = (count: number) => Array.from({ length: count }, () => "y".repeat(MIB));

it("#5913: a chat in pieces longer than the limit doesn't close the connection when more is sent behind it", async () => {
  const record = testRecord();
  const taskId = chat(record, ...steps(9));
  const { app, next, waiting } = await stuck(record);
  follow(app, taskId);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId });
  expect(waiting()).toBeGreaterThan(MAX_BUFFERED_BYTES);
  app.send({ t: "ping" });
  expect(await app.next()).toEqual({ t: "pong" });
});

it.each([
  { what: "a chat with a long run at work", sizes: [9], ended: false },
  { what: "a chat with a long finished run", sizes: [9], ended: true },
  { what: "each open chat", sizes: [5, 5, 5], ended: false },
])(
  "#5913: $what comes whole behind the shell, then what happens in it, on one connection",
  async ({ sizes, ended }) => {
    const record = testRecord();
    const taskIds = sizes.map((size) => chat(record, ...steps(size)));
    expect(new Set(taskIds).size).toBe(sizes.length);
    if (ended)
      for (const { id } of record.snapshot(taskIds[0]!, 1).turns)
        expect(run(record, "turn.end", { turnId: id, status: "finished" }).committed).toBe(true);
    const { app, next, waiting } = await stuck(record);
    app.send({ t: "follow", stream: "shell" });
    for (const taskId of taskIds) follow(app, taskId);
    expect(await next()).toMatchObject({ t: "shell" });
    const heads = new Map<string, number>();
    for (const [at, taskId] of taskIds.entries()) {
      const snapshot = await next();
      expect(snapshot).toMatchObject({ t: "task.snapshot", taskId });
      expect(snapshot.items).toHaveLength(sizes[at]!);
      heads.set(taskId, Number(snapshot.sequence));
    }
    expect(waiting()).toBeGreaterThan(MAX_BUFFERED_BYTES);
    app.send({ t: "unfollow", stream: "shell" });
    app.send({ t: "ping" });
    expect(await next()).toEqual({ t: "pong" });
    for (const taskId of taskIds) {
      const { events } = run(record, "message.send", { taskId, text: "More" });
      for (const { sequence } of events.filter((event) => event.taskId === taskId)) {
        expect(sequence).toBeGreaterThan(heads.get(taskId)!);
        expect(await next()).toMatchObject({ t: "task.events", taskId, events: [{ sequence }] });
      }
    }
  },
);

it("#5913: an app that takes nothing and asks for one chat again and again is still let go", async () => {
  const record = testRecord();
  const taskId = chat(record, ...steps(5));
  const { app } = await stuck(record);
  for (let n = 0; n < 5; n += 1) follow(app, taskId);
  expect(await app.closed).toBe(1006);
});
