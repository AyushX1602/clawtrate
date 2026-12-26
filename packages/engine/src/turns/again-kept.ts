// Which message whose run failed a message sends again (`message.send`'s `again`): kept beside the
// new one, by its id, for as long as that is there. One taken back no longer sent anything.
import type { DatabaseSync } from "node:sqlite";
import { writeMeta } from "../schema.ts";
import { stmt } from "../statements.ts";

const AGAIN = "sent-again:";
const SQL_AGAIN = "SELECT key, value FROM meta WHERE key IN (SELECT value FROM json_each(?))";
const SQL_COPY = `SELECT messages.id FROM meta
  JOIN messages ON messages.id = substr(meta.key, ${AGAIN.length + 1})
  WHERE meta.key >= '${AGAIN}' AND meta.key < 'sent-again;' AND meta.value = ? LIMIT 1`;

export const keepAgain = (db: DatabaseSync, copy: string, messageId: string): void =>
  writeMeta(db, AGAIN + copy, messageId);

/** The message that sent `messageId` again, while it is there. */
export function sentAgain(db: DatabaseSync, messageId: string): string | undefined {
  const row = stmt(db, SQL_COPY).get(messageId);
  return row === undefined ? undefined : String(row.id);
}

/** The message each of the messages `rows` sends again, by its own id, read once for them all. */
export function againOf(
  db: DatabaseSync,
  rows: readonly Record<string, unknown>[],
): Map<string, string> | null {
  const keys = rows.flatMap((row) => (row.by_client === 1 ? [AGAIN + String(row.id)] : []));
  if (keys.length === 0) return null;
  const found = stmt(db, SQL_AGAIN).all(JSON.stringify(keys));
  return new Map(found.map((row) => [String(row.key).slice(AGAIN.length), String(row.value)]));
}

/**
 * `messageId`, about to be removed, was itself a message sent again: the one that sent it again now
 * sends what it did, so that never goes a second time.
 */
export function passAgain(db: DatabaseSync, messageId: string): void {
  db.prepare(
    `UPDATE meta SET value = (SELECT value FROM meta WHERE key = ?1)
     WHERE key >= '${AGAIN}' AND key < 'sent-again;' AND value = ?2
       AND EXISTS (SELECT 1 FROM meta WHERE key = ?1)`,
  ).run(AGAIN + messageId, messageId);
}

/** The marks of messages about to be removed: `ids` is SQL that lists them, by `value`. */
export function forgetAgain(db: DatabaseSync, ids: string, value: string): void {
  db.prepare(`DELETE FROM meta WHERE key IN (SELECT '${AGAIN}' || id FROM (${ids}))`).run(value);
}
