// The chats deleted here while their bot still arrives from another computer. Its machine still has
// them and sends all of the bot again on each try, so the record keeps which they were, by their
// source, until the bot arrives or is deleted for good. What is written in one there after that was
// never deleted, so each try says what every chat holds, and one that holds anything else than it
// did in the try before comes again. No time is compared: the two computers' clocks may differ.
import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "../schema.ts";
import { MACHINE_SOURCE } from "./record.ts";

const KEY = "arriving-chat-deleted:";
/** What each of a bot's chats held in the last try, by its source: the bot's id follows. */
const OFFERED = "arriving-chats-offered:";

/** Keeps that the task was deleted, while its bot still arrives. Called before its row goes. */
export function keepArrivingDeleted(db: DatabaseSync, taskId: string): void {
  const row = db
    .prepare(
      `SELECT tasks.source, tasks.bot_id FROM tasks JOIN bots ON bots.id = tasks.bot_id
       WHERE tasks.id = ? AND tasks.source IS NOT NULL
         AND bots.arrived IS NOT 1 AND bots.source LIKE '${MACHINE_SOURCE}%'`,
    )
    .get(taskId);
  if (row !== undefined) writeMeta(db, `${KEY}${String(row.source)}`, String(row.bot_id));
}

/** Whether the bot's chat of that source was deleted here while the bot still arrives. */
export const deletedArriving = (db: DatabaseSync, botId: string, source: string): boolean =>
  readMeta(db, `${KEY}${source}`) === botId;

/**
 * A try to bring the bot begins, with what each of its chats holds there, by its source (`words` of a
 * `MovingTask`). One deleted here stays so only while that is known to be what it was. In one
 * transaction, as a try cut off between the two would pass new words off as the deleted ones.
 */
export function keepOffered(
  db: DatabaseSync,
  botId: string,
  chats: readonly { source: string; words: string | undefined }[],
): void {
  const key = `${OFFERED}${botId}`;
  const before = new Map(Object.entries(JSON.parse(readMeta(db, key) ?? "{}")));
  const again = db.prepare("DELETE FROM meta WHERE key = ? AND value = ?");
  for (const { source, words } of chats)
    if (words === undefined || before.get(source) !== words) again.run(`${KEY}${source}`, botId);
  const now = Object.fromEntries(chats.map(({ source, words }) => [source, words]));
  writeMeta(db, key, JSON.stringify(now));
}

/** Once the bot arrived or is deleted for good, no more of its chats comes. */
export function forgetArrivingDeleted(db: DatabaseSync, botId: string): void {
  db.prepare("DELETE FROM meta WHERE substr(key, 1, ?) = ? AND value = ?").run(
    KEY.length,
    KEY,
    botId,
  );
  db.prepare("DELETE FROM meta WHERE key = ?").run(`${OFFERED}${botId}`);
}
