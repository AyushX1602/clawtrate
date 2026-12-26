// The engine's home: its record and its bots' folders. The record, open, is the home's lock.
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readForStart } from "./update-files.ts";
import { openDatabase } from "./schema.ts";

export class HomeInUseError extends Error {
  constructor(home: string) {
    super(`Another engine is running in ${home}.`);
    this.name = "HomeInUseError";
  }
}

export interface EngineHome {
  readonly recordPath: string;
  readonly botsRoot: string;
}

const statOf = (path: string): Stats | undefined => readForStart(() => lstatSync(path));

/** A folder only this user can open, made when missing; a link or a file is refused. */
function ownFolder(path: string): void {
  const found = statOf(path);
  if (found?.isSymbolicLink()) throw new Error(`${path} is a link; the engine needs a folder.`);
  if (found !== undefined && !found.isDirectory()) throw new Error(`${path} is not a folder.`);
  if (found === undefined) mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

/** Makes the home and its bots' folder when missing, both readable by this user only. */
export function prepareHome(home: string): EngineHome {
  ownFolder(home);
  const botsRoot = join(home, "bots");
  ownFolder(botsRoot);
  return { recordPath: join(home, "record.sqlite"), botsRoot };
}

/** Repair permissions before SQLite takes a write lock, even for a look at the schema. */
export function prepareRecord(recordPath: string, create = false): boolean {
  const found = statOf(recordPath);
  if (!found && !create) return false;
  if (found && !found.isFile())
    throw new Error(
      found.isSymbolicLink() ? `${recordPath} is a link.` : `${recordPath} is not a file.`,
    );
  // Never opened here once it exists: closing any descriptor of it would let go of the locks
  // this process holds on it. Its write-ahead file is made with the record's own permissions.
  if (found === undefined) closeSync(openSync(recordPath, "wx", 0o600));
  chmodSync(recordPath, 0o600);
  if (statOf(`${recordPath}-wal`)?.isFile()) chmodSync(`${recordPath}-wal`, 0o600);
  return true;
}

/**
 * Opens the home's record and holds it, which is the one lock on the home: while it is open, a
 * second engine is refused here; once this process closes it or ends, the next one gets in.
 */
export function openHomeRecord(
  home: string,
  recordPath: string,
  beforeMigrating?: (db: DatabaseSync, found: number) => void,
): DatabaseSync {
  prepareRecord(recordPath, true);
  try {
    return openDatabase(recordPath, {
      exclusive: true,
      ...(beforeMigrating && { beforeMigrating }),
    });
  } catch (error) {
    // Busy or locked: another connection holds the record.
    const code = (error as { errcode?: unknown }).errcode;
    if (code === 5 || code === 6) throw new HomeInUseError(home);
    throw error;
  }
}
