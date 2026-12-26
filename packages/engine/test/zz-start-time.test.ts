// Throwaway: how long a start takes with 40,000 messages, with and without the new schema step.
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { OPENED_KEY } from "../src/record-switch.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { BEFORE_LAST_MIGRATION } from "./helpers.ts";
import { SECRET } from "./socket.ts";

const BEFORE = SCHEMA_VERSION - 1;
const TALK = "The boats leave at nine from the north pier, and the tide turns at noon. ".repeat(8);
const WORK = JSON.stringify({ command: "ls -la", output: "total 48 drwxr-xr-x ".repeat(60) });

it("starts with 40,000 messages, three times", { timeout: 600_000 }, async () => {
  const home = join(tempDir("start-time-"), "h");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const record = join(home, "record.sqlite");
  writeFileSync(record, "", { mode: 0o600 });
  openDatabase(record).close();
  const db = new DatabaseSync(record);
  const n = (count: number) =>
    `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})`;
  db.exec(`BEGIN;
    INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('bot-1', 'Bot', 'null', 'codex', 'full', 0, 'ready');
    ${n(200)} INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
      SELECT 't' || i, 'bot-1', 'Chat ' || i, 'idle', i, i, 0 FROM n;
    ${n(40_000)} INSERT INTO receipts (command_id, kind, accepted_at, status, result_sequence)
      SELECT 'c' || i, 'message.send', i, 'accepted', i FROM n;
    ${n(40_000)} INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
      SELECT 'm' || i, 't' || (i % 200), iif((i / 200) % 2 = 0, 'person', 'bot'), i || ' ${TALK}', 'complete', i, i / 200 FROM n;
    ${n(20_000)} INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, ended_at)
      SELECT 'u' || i, 't' || (i % 200), 'm' || (i % 200 + (i / 200) * 400), 'finished', i, i, i FROM n;
    ${n(100_000)} INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
      SELECT 'u' || (i % 20000), 'i' || i, 't' || (i % 200), 'command', 'completed', 'ls', '${WORK}', i / 20000 FROM n;
    ${n(300_000)} INSERT INTO events (event_id, command_id, task_id, kind, occurred_at, payload_json)
      SELECT 'e' || i, 'c' || (i % 40000), 't' || (i % 200), 'message.appended', i, json_object('messageId', 'm' || (i % 40000), 'text', '${TALK}') FROM n;
    COMMIT;`);
  const said: string[] = [];
  const start = async (what: string) => {
    const from = performance.now();
    const engine = await startEngine({
      ...{ home, ownerSecret: SECRET, agents: new Map(), env: {}, version: "2.0.0" },
      control: { platform: process.platform },
    });
    const took = Math.round(performance.now() - from);
    await engine.close();
    said.push(`${what}: ${took} ms`);
    return took;
  };
  const back = () => {
    const old = new DatabaseSync(record);
    old.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
      INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');`);
    old.close();
  };
  db.close();
  said.push(`record ${Math.round(statSync(record).size / 1e6)} MB`);
  await start("without a step");
  const times: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    back();
    times.push(await start("with the step"));
  }
  await start("without a step again");
  // Read in the run's log.
  expect.soft(said.join(" | ")).toBe("");
  expect(Math.max(...times)).toBeLessThan(15_000);
});
