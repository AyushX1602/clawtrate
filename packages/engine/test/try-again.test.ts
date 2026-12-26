// Try again on a run that failed (`message.send` with `again`): everything the person said into it
// goes once more, in order, as one new message with one run. Against the engine's record alone, each
// command committed as the person, the runner or the worker commits it.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Effect } from "../src/index.ts";
import type { From } from "../src/turns/speaker.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import type { Payload } from "../src/wire/frames.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";

const RESET = 50_000;
const ME: From = { allowed: "owner", owner: true };
const NOOR: From = { allowed: "manage", owner: false, person: "noor" };
const AGAIN = "That turn was tried again already.";

/** An engine with a chat of Ada's; `before`: that one's record, opened again by the next start. */
function engine(before?: { path: string; taskId: string }) {
  const path = before?.path ?? recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    db.close();
    record.close();
  });
  db.prepare(
    `INSERT OR IGNORE INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  ).run();
  let now = 1000;
  const commit = (kind: string, payload: Payload, from: From = ME, at = ++now) =>
    record.commit({ id: randomUUID(), kind, payload, at, from });
  const ok = (...given: Parameters<typeof commit>) => {
    const result = commit(...given);
    expect(result.receipt.status, `${given[0]}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const task = (title?: string) =>
    String(ok("task.create", { botId: "ada", ...(title && { title }) }).events[0]!.taskId);
  const taskId = before?.taskId ?? task();
  const send = (text: string, more: Payload = {}, from = ME) =>
    ok("message.send", { taskId, text, ...more }, from).receipt.made[0]!;
  const turnOf = (messageId: string) =>
    record.view((state) => state.turnsOfMessage(messageId)).at(-1)!.id;
  /** Its turn begins, on a program that takes messages as it works. */
  const begin = (messageId: string) => {
    const turnId = turnOf(messageId);
    ok("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return turnId;
  };
  /** The words waiting to be given to a program were given. */
  const gave = () =>
    void db.exec("UPDATE effects SET status = 'succeeded' WHERE status IN ('pending', 'running')");
  /** Sent into the running turn, and given to its program. */
  const into = (text: string, more: Payload = {}, from = ME) => {
    const messageId = send(text, more, from);
    ok("message.hand", { messageId });
    gave();
    return messageId;
  };
  /** The bot asks which bed, and `from` answers. */
  const answers = (turnId: string, text: string, from = ME) => {
    const card = { requestId: "q", kind: "question", prompt: "Which bed?", options: [] };
    ok("turn.request", { turnId, ...card, status: "open" });
    ok("request.answer", { turnId, requestId: "q", answer: { text } }, from);
    gave();
  };
  const fails = (turnId: string, more: Payload = {}) =>
    ok("turn.end", { turnId, status: "failed", failureKind: "process-ended", ...more });
  const file = (id: string, size = 1) => {
    db.prepare(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES (?, ?, NULL, ?, 'text/plain', ?, 'example', 1)`,
    ).run(id, taskId, `${id}.txt`, size);
    return id;
  };
  const again = (messageId: string, from = ME) =>
    commit("message.send", { taskId, again: messageId }, from).receipt;
  const messages = () => record.snapshot(taskId).messages;
  return {
    ...{
      db,
      record,
      taskId,
      commit,
      ok,
      task,
      send,
      begin,
      gave,
      into,
      answers,
      fails,
      file,
      again,
    },
    ...{ messages, turnOf, path },
    /** Its run begins, and waits again as its program ended before it had the message. */
    waitsAgain: (messageId: string) => ok("turn.requeue", { turnId: begin(messageId) }),
    /** The next start of the engine on this record. */
    restarts: () => {
      record.close();
      const next = engine({ path, taskId });
      next.ok("turns.recover", {});
      return next;
    },
    turns: () => record.snapshot(taskId).turns,
    /** The words of the person's messages, in order. */
    said: () => messages().flatMap((each) => (each.role === "person" ? [each.text] : [])),
    marks: () => db.prepare("SELECT value FROM meta WHERE key LIKE 'sent-again:%'").all(),
  };
}

type Engine = ReturnType<typeof engine>;

/** A run given "One" and "Two", which failed. */
function failed(e = engine()) {
  const first = e.send("One");
  const turnId = e.begin(first);
  const second = e.into("Two");
  e.fails(turnId);
  return { e, first, second, turnId };
}

describe("#6185: Try again sends everything the person said into a run that failed", () => {
  it("#6185: in order, once, in one new run, with files, links, quotes and answers", () => {
    const e = engine();
    const asked = e.send("Hello");
    const before = e.begin(asked);
    e.ok("turn.message", { turnId: before, messageId: "note", text: "Which note?", whole: true });
    e.ok("turn.end", { turnId: before, status: "finished" });
    const [tide, moon] = [e.task("Tide"), e.task("Moon")];
    const quotes = [{ messageId: "note", at: 0, text: "Which", comment: "This one." }];
    const first = e.send("Read these", {
      ...{ files: [e.file("a")], links: [tide], replyTo: "note", quotes },
    });
    const turnId = e.begin(first);
    e.into("And this", { files: [e.file("b")], links: [moon, tide], replyTo: "note" });
    e.answers(turnId, "The left one");
    e.into("", { files: [e.file("c")] });
    e.into("Then rest", { quotes });
    e.fails(turnId);
    const count = e.messages().length;

    const receipt = e.again(first);
    expect(receipt.error).toBeNull();
    expect(e.messages()).toHaveLength(count + 1);
    const sent = e.messages().at(-1)!;
    expect(sent).toMatchObject({ id: receipt.made[0], role: "person", again: first });
    expect(sent.text).toBe(
      [
        "Read these",
        "And this",
        'Answer to "Which bed?": The left one',
        "> Quoting Ada:\n> Which\n\nThis one.\n\nThen rest",
      ].join("\n\n"),
    );
    expect(sent.files.map(({ name }) => name)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(sent.links.map((link) => link.taskId)).toEqual([tide, moon]);
    expect(sent.replyTo).toMatchObject({ messageId: "note" });
    expect(sent.quotes).toEqual(e.messages().find(({ id }) => id === first)!.quotes);
    const news = e.turns().filter((turn) => turn.status === "queued");
    expect(news.map((turn) => turn.messageId)).toEqual([sent.id]);
  });

  /** A run given two messages with `each` files, `size` bytes in each, which failed. */
  function withFiles(each: number, size = 1) {
    const e = engine();
    const files = (name: string) =>
      Array.from({ length: each }, (_, n) => e.file(`${name}${n}`, size));
    const first = e.send("One", { files: files("a") });
    const turnId = e.begin(first);
    e.into("Two", { files: files("b") });
    e.fails(turnId);
    /** Ada works on another computer, or here again. */
    const works = (on: string | null) =>
      void e.db.prepare("UPDATE bots SET works_on = ? WHERE id = 'ada'").run(on);
    return { e, first, works };
  }

  it("#6185: with more files together than one message is sent with, as often as it fails", () => {
    const { e, first } = withFiles(6);
    let last = first;
    for (let n = 0; n < 3; n += 1) {
      const receipt = e.again(last);
      expect(receipt.error).toBeNull();
      const sent = e.messages().at(-1)!;
      expect(sent.files.map(({ name }) => name)).toEqual(
        ["a", "b"].flatMap((name) => [0, 1, 2, 3, 4, 5].map((at) => `${name}${at}.txt`)),
      );
      last = sent.id;
      e.fails(e.begin(last));
    }
    // What the person sends themselves keeps its limit.
    const files = Array.from({ length: 11 }, (_, n) => e.file(`c${n}`));
    const own = e.commit("message.send", { taskId: e.taskId, text: "Mine", files }).receipt;
    expect(own.error).toBe("A message carries at most 10 files.");
  });

  it("#6185: refuses files too large together before anything is sent, and sends them once there is room", () => {
    // Each message's fit in the room left, and both together don't.
    const { e, first } = withFiles(3, 28 * 1024 * 1024);
    const count = e.messages().length;
    expect(e.again(first).error).toBe("This task has no room for more files.");
    expect(e.messages()).toHaveLength(count);
    expect(e.marks()).toEqual([]);
    e.db.prepare("UPDATE files SET size = 1").run();
    expect(e.again(first).error).toBeNull();
  });

  it.each([
    ["files", 6, 1, "These are more than 10 files together."],
    ["bytes", 2, 20 * 1024 * 1024, "These files are over 64 MB together."],
  ])(
    "#6185: refuses more %s together than a bot on another computer is sent, before anything is sent, and sends them once it works here",
    (_, each, size, why) => {
      const { e, first, works } = withFiles(each, size);
      const count = e.messages().length;
      works("studio");
      const said = `${why} That's the most you can send at once to a bot on another computer.`;
      expect(e.again(first).error).toBe(said);
      expect(e.messages()).toHaveLength(count);
      expect(e.marks()).toEqual([]);
      works(null);
      expect(e.again(first).error).toBeNull();
      // The same of the message it made.
      const copy = e.messages().at(-1)!.id;
      e.fails(e.begin(copy));
      works("studio");
      expect(e.again(copy).error).toBe(said);
      expect(e.marks()).toHaveLength(1);
    },
  );

  it("#6185: sends as many files as a message has to a bot on another computer", () => {
    const { e, first, works } = withFiles(5);
    works("studio");
    expect(e.again(first).error).toBeNull();
    expect(e.messages().at(-1)!.files).toHaveLength(10);
  });

  it("#6185: a later message goes with the person's own words and quotes alone, whoever wrote what it replies to", () => {
    const e = engine();
    addPerson(e.db, "noor", "manager");
    const theirs = e.send("Noor's words", {}, NOOR);
    const before = e.begin(theirs);
    e.ok("turn.message", { turnId: before, messageId: "note", text: "Ada's words", whole: true });
    e.ok("turn.end", { turnId: before, status: "finished" });
    const mine = e.send("My words");
    e.ok("turn.end", { turnId: e.begin(mine), status: "finished" });
    const routine = e.send("A routine's words");
    e.ok("turn.end", { turnId: e.begin(routine), status: "finished" });
    e.db.prepare("UPDATE messages SET check_in_id = 'daily' WHERE id = ?").run(routine);
    const first = e.send("One");
    const turnId = e.begin(first);
    const quotes = [{ messageId: "note", at: 0, text: "Ada's", comment: "This." }];
    for (const [n, replyTo] of [theirs, "note", mine, routine].entries())
      e.into(`Reply ${n}`, { replyTo, ...(n === 1 && { quotes }) });
    e.fails(turnId);
    expect(e.again(first).error).toBeNull();
    expect(e.messages().at(-1)!.text).toBe(
      ["One", "Reply 0", "> Quoting Ada:\n> Ada's\n\nThis.\n\nReply 1", "Reply 2", "Reply 3"].join(
        "\n\n",
      ),
    );
  });

  it("#6185: pressed twice, or on two devices, makes one run, and one taken back can go again", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    expect(e.again(first).error).toBe(AGAIN);
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
    e.ok("queued.take-back", { messageId: copy });
    expect(e.marks()).toEqual([]);
    expect(e.again(first).error).toBeNull();
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
  });

  it("#6185: leaves out a message that got a run of its own, or was shown as failed separately", () => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    e.into("Two");
    const unsure = e.into("Unsure");
    const late = e.send("Late");
    e.gave();
    e.ok("message.requeue", { messageId: unsure, silent: true });
    e.fails(turnId);
    // Its program was no longer there for it: it waits for a run of its own.
    e.ok("message.requeue", { messageId: late });
    expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "failed", "queued"]);
    e.ok("message.send", { taskId: e.taskId, again: first });
    expect(e.messages().at(-1)!.text).toBe("One\n\nTwo");
    e.ok("message.send", { taskId: e.taskId, again: unsure });
    expect(e.messages().at(-1)!.text).toBe("Unsure");
  });

  it("#6185: a link taken back since, or to an archived task, stays out", () => {
    const e = engine();
    const [kept, unlinked, archived] = [e.task("Kept"), e.task("Unlinked"), e.task("Archived")];
    const first = e.send("One");
    const turnId = e.begin(first);
    const second = e.into("Two", { links: [kept, unlinked, archived] });
    e.fails(turnId);
    e.ok("message.unlink", { messageId: second, taskId: unlinked });
    e.ok("task.archive", { taskId: archived });
    expect(e.again(first).error).toBeNull();
    expect(
      e
        .messages()
        .at(-1)!
        .links.map((link) => link.taskId),
    ).toEqual([kept]);
  });

  it("#6185: waits until it is known what came of the last message", () => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    e.ok("message.hand", { messageId: e.send("Two") });
    e.fails(turnId);
    expect(e.again(first).error).toContain("Try again in a moment");
    e.gave();
    expect(e.again(first).error).toBeNull();
  });

  it("#1313: goes behind the run that goes on, never into it", () => {
    const { e, first } = failed();
    e.begin(e.send("Newer"));
    const copy = e.again(first).made[0]!;
    expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "running", "queued"]);
    expect(e.turns().at(-1)!.messageId).toBe(copy);
    e.ok("queued.cancel", { messageId: copy });
    expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "running"]);
  });

  it("#6185: a second failure sends all of it again, once, and the first stays sent", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    const turnId = e.begin(copy);
    e.into("Three");
    e.fails(turnId);
    expect(e.again(first).error).toBe(AGAIN);
    expect(e.again(copy).error).toBeNull();
    expect(e.said().at(-1)).toBe("One\n\nTwo\n\nThree");
  });

  it("#6185: refuses a run that goes on or ended well, one of another task, and a routine's", () => {
    const { e, first } = failed();
    const gone = "That message is no longer available to retry.";
    const other = e.task();
    expect(e.commit("message.send", { taskId: other, again: first }).receipt.error).toBe(gone);
    const well = e.send("Fine");
    expect(e.again(well).error).toBe(gone);
    const turnId = e.begin(well);
    expect(e.again(well).error).toBe(gone);
    e.ok("turn.end", { turnId, status: "finished" });
    expect(e.again(well).error).toBe(gone);
    expect(e.again("nothing").error).toBe(gone);
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Tide", text: "Look", target: "new-task", schedule };
    const checkInId = e.ok("checkin.create", routine).receipt.made[0]!;
    const run = e
      .ok("checkin.run", { checkInId })
      .events.find((event) => event.kind === "message.sent")!;
    const messageId = String(run.payload.messageId);
    e.fails(e.begin(messageId));
    const payload = { taskId: run.taskId, again: messageId };
    expect(e.commit("message.send", payload).receipt.error).toBe(
      "Only your own message is tried again.",
    );
  });

  it("#6185: with a team, only the one who started the run can, and it sends only their words", () => {
    const e = engine();
    addPerson(e.db, "noor", "owner");
    const first = e.send("Mine");
    const turnId = e.begin(first);
    e.into("Mine too");
    e.answers(turnId, "Theirs", NOOR);
    e.fails(turnId);
    expect(e.again(first, NOOR).error).toBe("Only your own message is tried again.");
    expect(e.again(first).error).toBeNull();
    expect(e.said().at(-1)).toBe("Mine\n\nMine too");
  });

  it("#6185: at the plan's reset, all of it goes, once, and Try again then has nothing to send", async () => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    e.into("Two");
    e.fails(turnId, { failureKind: "usage-limit", failureMessage: "Used up.", resetsAt: RESET });
    e.ok("message.at-reset", { taskId: e.taskId, turnId });
    const effect = { payload: { turnId } } as unknown as Effect;
    const report = (await retryEffectHandlers(e.record)["message.at-reset"]!(effect))!;
    e.ok(report.kind, report.payload, ME, RESET);
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
    expect(e.messages().at(-1)!.again).toBe(first);
    expect(e.again(first).error).toBe(AGAIN);
  });

  it("#6185: a run that waits again isn't sent again meanwhile, and goes again once it has failed", () => {
    const e = engine();
    const first = e.send("One");
    e.waitsAgain(first);
    expect(e.again(first).error).toBe("That message is no longer available to retry.");
    const turnId = e.begin(first);
    // Said into it as it began, and never given: that has a run of its own.
    const second = e.send("Two");
    e.fails(turnId);
    e.ok("message.requeue", { messageId: second });
    e.gave();
    expect(e.again(first).error).toBeNull();
    expect(e.again(second).error).toBe("That message is no longer available to retry.");
    expect(e.said()).toEqual(["One", "Two", "One"]);
  });

  it.each<[string, (e: Engine, first: string) => void]>([
    ["Stop", (e, first) => void e.ok("turn.stop", { turnId: e.turnOf(first) })],
    [
      "an archive",
      (e, first) => {
        e.ok("task.archive", { taskId: e.taskId, stop: true });
        expect(e.again(first).error).not.toBeNull();
        e.ok("task.restore", { taskId: e.taskId });
      },
    ],
  ])("#6185: a message that waits again and that %s kept goes again, once", (_, ends) => {
    const e = engine();
    const first = e.send("One");
    e.waitsAgain(first);
    ends(e, first);
    expect(e.turns()).toMatchObject([{ status: "stopped", handed: false }]);
    expect(e.again(first).error).toBeNull();
    expect(e.again(first).error).toBe(AGAIN);
    // The app takes away the one that never ran.
    e.ok("message.delete", { messageId: first });
    expect(e.said()).toEqual(["One"]);
    expect(e.turns().map((turn) => turn.status)).toEqual(["queued"]);
    expect(e.again(first).error).toBe("That message is no longer available to retry.");
  });

  it("#6185: a removed person's message that waited stays, and nobody else sends it again", () => {
    const e = engine();
    addPerson(e.db, "noor", "manager");
    const theirs = e.send("Theirs", {}, NOOR);
    e.waitsAgain(theirs);
    e.ok("person.remove", { personId: "noor" });
    expect(e.turns()).toMatchObject([{ status: "stopped", handed: false }]);
    expect(e.said()).toEqual(["Theirs"]);
    expect(e.again(theirs).error).toBe("Only your own message is tried again.");
  });

  it("#6185: sent again from a copy that never ran, all of it still went once", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    e.ok("task.archive", { taskId: e.taskId, stop: true });
    e.ok("task.restore", { taskId: e.taskId });
    expect(e.turns().at(-1)).toMatchObject({ messageId: copy, status: "stopped", handed: false });
    const newer = e.again(copy).made[0]!;
    e.ok("message.delete", { messageId: copy });
    // The newer one is what sent the first run again now, also for the apps.
    expect(e.messages().at(-1)).toMatchObject({ id: newer, again: first });
    expect(e.again(first).error).toBe(AGAIN);
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
    e.ok("queued.cancel", { messageId: newer });
    expect(e.again(first).error).toBeNull();
  });

  it("#6185: leaves out a message that was sent again by itself before the bot's program said it had it", () => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    const second = e.into("Two");
    e.ok("message.requeue", { messageId: second, silent: true });
    const copy = e.again(second).made[0]!;
    e.ok("message.answered-late", { messageId: second, turnId, took: true });
    e.fails(turnId);
    expect(e.again(first).error).toBeNull();
    expect(e.said()).toEqual(["One", "Two", "Two", "One"]);
    // With that one taken back, the message is the run's again.
    e.ok("queued.cancel", { messageId: e.messages().at(-1)!.id });
    e.ok("queued.cancel", { messageId: copy });
    e.again(first);
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
  });

  it("#6185: after a restart it still went once, and the one that waits goes once", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    const later = e.restarts();
    expect(later.again(first).error).toBe(AGAIN);
    expect(later.turns().map((turn) => turn.status)).toEqual(["failed", "queued"]);
    expect(later.turnOf(copy)).toBe(later.turns()[1]!.id);
    later.fails(later.begin(copy));
    expect(later.again(first).error).toBe(AGAIN);
    expect(later.again(copy).error).toBeNull();
    expect(later.said().at(-1)).toBe("One\n\nTwo");
  });

  it("#6185: after a restart as a message was being given, that one and the run go again by themselves, each once", () => {
    const e = engine();
    const first = e.send("One");
    e.begin(first);
    e.ok("turn.hand", { turnId: e.turnOf(first) });
    e.into("Two");
    const third = e.send("Three");
    e.ok("message.hand", { messageId: third });
    e.db.exec("UPDATE effects SET status = 'running' WHERE status = 'pending'");
    const later = e.restarts();
    expect(later.turns().map((turn) => turn.status)).not.toContain("running");
    expect(later.turnOf(third)).not.toBe(later.turnOf(first));
    // The worker finds each word given at the stop with nothing left to do.
    later.gave();
    expect(later.again(third).error).toBeNull();
    expect(later.again(first).error).toBeNull();
    expect(later.again(third).error).toBe(AGAIN);
    expect(later.said().slice(3)).toEqual(["Three", "One\n\nTwo"]);
  });

  it.each<[string, (e: Engine) => void]>([
    ["task", (e) => void e.ok("task.delete", { taskId: e.taskId })],
    [
      "bot",
      (e) => {
        e.ok("bot.remove", { botId: "ada" });
        e.ok("bot.settle", { botId: "ada", work: "remove", ok: true });
        e.ok("bot.purge", { botId: "ada" });
        e.ok("bot.settle", { botId: "ada", work: "purge", ok: true });
      },
    ],
  ])("#6185: what it keeps goes with the %s", (_, goes) => {
    const { e, first } = failed();
    e.fails(e.begin(e.again(first).made[0]!));
    expect(e.marks()).toEqual([{ value: first }]);
    goes(e);
    expect(e.marks()).toEqual([]);
  });
});
