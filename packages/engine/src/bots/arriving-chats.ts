// The chats deleted here while their bot still arrives from another computer. Its machine still has
// them and sends all of the bot again on each try, so the record keeps which they were, by their
// source, until the bot arrives or is deleted for good.
import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "../schema.ts";
import { MACHINE_SOURCE } from "./record.ts";

const KEY = "arriving-chat-deleted:";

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

/** Once the bot arrived or is deleted for good, no more of its chats comes. */
export const forgetArrivingDeleted = (db: DatabaseSync, botId: string): void =>
  void db
    .prepare("DELETE FROM meta WHERE substr(key, 1, ?) = ? AND value = ?")
    .run(KEY.length, KEY, botId);
