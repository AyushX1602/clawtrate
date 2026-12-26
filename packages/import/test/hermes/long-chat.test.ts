// A long Hermes chat is put in order once, however many pages it is read in (#6094).
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { readHermesChats } from "../../src/hermes/chats.ts";
import type { OpenClawChat, OpenClawMessage } from "../../src/types.ts";
import { HERMES_TABLES } from "./hermes-tables.ts";

const COUNT = 1_000;

/** A profile with one chat of `COUNT` messages; `compacted`, a third are tool results Hermes archived. */
function longChat(compacted = false) {
  const dir = tempDir("hermes-long-");
  const path = join(dir, "state.db");
  const db = new DatabaseSync(path);
  db.exec(HERMES_TABLES);
  db.exec("INSERT INTO schema_version (version) VALUES (35)");
  db.exec("INSERT INTO sessions (id, source, started_at) VALUES ('s-long', 'cli', 1)");
  const add = db.prepare(
    `INSERT INTO messages (session_id, role, content, timestamp, active, compacted, display_identity, display_order, message_uid)
     VALUES ('s-long', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.exec("BEGIN");
  for (let n = 0; n < COUNT; n += 1) {
    const tool = compacted && n % 3 === 2;
    const role = tool ? "tool" : n % 2 === 0 ? "user" : "assistant";
    const slot = compacted
      ? [Buffer.from(`${n}`), n, tool ? `call-${n}` : null]
      : [null, null, null];
    add.run(
      role,
      `line ${n}`,
      n,
      tool ? 0 : 1,
      tool ? 1 : 0,
      ...(slot as [Buffer, number, string]),
    );
  }
  db.exec("COMMIT");
  db.close();
  const [chat] = readHermesChats(dir, { home: dir, agent: "main" }, []);
  return { path, chat: chat! };
}

const LINES = Array.from({ length: COUNT }, (_, n) => `line ${n}`);

async function allOf(messages: AsyncIterable<OpenClawMessage>): Promise<OpenClawMessage[]> {
  const out: OpenClawMessage[] = [];
  for await (const message of messages) out.push(message);
  return out;
}

/** Runs `sql` on the database as Hermes would, while the chat is being read. */
function hermesWrites(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
}

afterEach(() => vi.restoreAllMocks());

describe("a long Hermes chat", () => {
  it.each([
    ["", false],
    [" that Hermes shortened, with tool results", true],
  ])("#6094: one%s is put in order once, not again for each page", async (_, compacted) => {
    const { path, chat } = longChat(compacted);
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    const read = await allOf(chat.messages());
    const orders = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes(" OVER "));
    prepare.mockRestore();
    expect(read.map(({ text }) => text)).toEqual(LINES);
    expect(read.map(({ source }) => source.seq)).toEqual(LINES.map((_line, n) => n + 1));
    expect(chat.skipped).toEqual([]);
    expect(orders).toHaveLength(1);

    // Nor does putting it in order go through the chat again for each of its messages.
    const db = new DatabaseSync(path, { readOnly: true });
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${orders[0]}`).all({ $chat: "s-long" });
    db.close();
    const steps = plan.map(({ detail }) => String(detail));
    expect(steps.filter((step) => /CORRELATED|SCAN originals/u.test(step))).toEqual([]);
  });

  it("#6094: what Hermes writes while it is read comes the next time, and what it takes back meanwhile doesn't come", async () => {
    const { path, chat } = longChat();
    const read: string[] = [];
    for await (const { text } of chat.messages()) {
      if (read.push(text) !== 1) continue;
      // The first page is out: one more message is written, and two of a later page are taken back.
      hermesWrites(
        path,
        `INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-long', 'user', 'new', ${COUNT});
         UPDATE messages SET active = 0 WHERE content IN ('line 500', 'line 501')`,
      );
    }
    const left = LINES.filter((line) => !["line 500", "line 501"].includes(line));
    expect(read).toEqual(left);
    expect(chat.skipped).toMatchObject([{ what: "2 messages", why: "not shown in Hermes" }]);

    const again = await allOf(chat.messages());
    expect(again.map(({ text }) => text)).toEqual([...left, "new"]);
    // Each keeps the number an import knows it by.
    expect(again.at(-1)?.source.seq).toBe(COUNT + 1);
    expect(again[500]?.source.seq).toBe(503);
  });

  describe.each([
    ["with no slots", false],
    ["with slots", true],
  ])("%s, while Hermes changes the chat", (_, slotted) => {
    const COPIED = "session_id, role, content, timestamp, display_identity, display_order";
    const left = (count: number) => ({
      what: `${count} ${count === 1 ? "message" : "messages"}`,
      why: "the chat changed in Hermes while it was being read",
      left: "messagesNotReadYet",
      count,
    });
    /** What a read says it left, and brings, when Hermes runs `sql` once its first page is out. */
    async function changed(path: string, chat: OpenClawChat, sql: string) {
      const read: string[] = [];
      for await (const { text } of chat.messages())
        if (read.push(text) === 1) hermesWrites(path, sql);
      return { read, skipped: chat.skipped.map(({ where: _where, ...said }) => said) };
    }

    it("#6249: messages it wrote again are left for the next import, and said and counted so", async () => {
      const { path, chat } = longChat(slotted);
      const { read, skipped } = await changed(
        path,
        chat,
        `CREATE TEMP TABLE kept AS SELECT ${COPIED} FROM messages ORDER BY id;
         DELETE FROM messages;
         INSERT INTO messages (id, ${COPIED}) SELECT rowid + 5000, ${COPIED} FROM kept`,
      );
      expect(read).toEqual(LINES.slice(0, 200));
      expect(skipped).toEqual([left(800)]);
      expect((await allOf(chat.messages())).map(({ text }) => text)).toEqual(LINES);
    });

    it("#6249: a message whose shown copy it took back, with an older one left, is counted as left for the next import", async () => {
      const { path, chat } = longChat(slotted);
      hermesWrites(
        path,
        `INSERT INTO messages (${COPIED}) SELECT ${COPIED} FROM messages WHERE id = 700;
         UPDATE messages SET active = 0, compacted = 1 WHERE id = 700`,
      );
      const { read, skipped } = await changed(
        path,
        chat,
        `UPDATE messages SET active = 0, compacted = 0 WHERE id = ${COUNT + 1}`,
      );
      expect(read).toEqual(LINES.filter((line) => line !== "line 699"));
      expect(skipped).toEqual([left(1), { what: "1 message", why: "not shown in Hermes" }]);
      const again = await allOf(chat.messages());
      expect(again.map(({ text }) => text)).toEqual(LINES);
      expect(again[699]?.source.seq).toBe(700);
    });

    it("#6249: only what Hermes still shows is left for the next import, not what it took back", async () => {
      const { path, chat } = longChat(slotted);
      // Both have one role and time: one message written again stands for one of them, not for both.
      hermesWrites(
        path,
        `UPDATE messages SET (role, timestamp) = (SELECT role, timestamp FROM messages WHERE id = 501)
          WHERE id = 601`,
      );
      const { skipped } = await changed(
        path,
        chat,
        `INSERT INTO messages (${COPIED}) SELECT ${COPIED} FROM messages WHERE id = 501;
         UPDATE messages SET active = 0, compacted = 0 WHERE id = 601;
         DELETE FROM messages WHERE id = 501;
         INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-long', 'user', 'new', ${COUNT})`,
      );
      expect(skipped).toEqual([left(1), { what: "1 message", why: "not shown in Hermes" }]);
    });
  });

  it.each([
    ["with no slots", false],
    ["with slots", true],
  ])(
    "#6094: %s, a message keeps its place and its number once Hermes shows a newer copy of it",
    async (_, slotted) => {
      const { path, chat } = longChat(slotted);
      const before = await allOf(chat.messages());
      hermesWrites(
        path,
        `INSERT INTO messages (session_id, role, content, timestamp, display_identity, display_order)
         SELECT session_id, role, content, timestamp, display_identity, display_order FROM messages WHERE id = 301;
       UPDATE messages SET active = 0, compacted = 1 WHERE id = 301`,
      );
      const after = await allOf(chat.messages());
      expect(after.map(({ text, source }) => [text, source.seq])).toEqual(
        before.map(({ text, source }) => [text, source.seq]),
      );
      expect(after[300]?.source.seq).toBe(301);
    },
  );
});
