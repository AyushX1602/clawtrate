// What one start of an agent's program is given of its own.

import { randomBytes, randomInt, randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

export const LOCAL_HOST = "127.0.0.1";
export const LOCAL_USER = "opencode";
const PORTS = { from: 20_000, to: 30_000 } as const;
const PORT_TRIES = 20;

export interface LocalAccess {
  /** None when none was free. */
  readonly port?: number;
  /** None for a version that takes none. */
  readonly password?: string;
}

const isFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ host: LOCAL_HOST, port, exclusive: true }, () =>
      probe.close(() => resolve(true)),
    );
  });

/** A program's file: its name and what it says. */
export interface OwnFile {
  readonly name: string;
  readonly words: string;
}

/** A start's own file, where it is. */
export interface PutFile {
  readonly path: string;
  /**
   * Whether it is there as it was written, put back when something took it away. One that isn't as
   * it was written is left as it is.
   */
  keep(): boolean;
  drop(): void;
}

/** Whether `path` is this account's alone, and a folder or a plain file, never a link to one. */
function isOwn(path: string, kind: "folder" | "file"): boolean {
  const found = lstatSync(path);
  if (!(kind === "folder" ? found.isDirectory() : found.isFile())) return false;
  return found.uid === process.getuid?.() && (found.mode & 0o077) === 0;
}

/** Writes a new file, or leaves none. */
function writeWhole(path: string, words: string): void {
  const file = openSync(path, "wx", 0o700);
  try {
    writeFileSync(file, words);
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(file);
  }
}

/**
 * `file` for one start, until it is dropped: in a folder of its own inside `starts`, which is made
 * when missing. Undefined where it can't be put, or `starts` isn't this account's alone.
 */
export function putFile(starts: string, { name, words }: OwnFile): PutFile | undefined {
  const folder = join(starts, `start-${randomUUID()}`);
  const path = join(folder, name);
  let dropped = false;
  const drop = () => {
    dropped = true;
    rmSync(folder, { recursive: true, force: true });
  };
  const keep = () => {
    if (dropped) return false;
    try {
      mkdirSync(starts, { recursive: true, mode: 0o700 });
      if (!isOwn(starts, "folder")) return false;
      if (!existsSync(folder)) mkdirSync(folder, { mode: 0o700 });
      if (!isOwn(folder, "folder")) return false;
      if (!existsSync(path)) writeWhole(path, words);
      return isOwn(path, "file") && readFileSync(path, "utf8") === words;
    } catch {
      return false;
    }
  };
  try {
    if (keep()) {
      accessSync(path, constants.X_OK);
      return { path, keep, drop };
    }
  } catch {
    // On a disk that runs no program it is of no use.
  }
  drop();
  return undefined;
}

/** A new one, for one start. */
export async function newLocalAccess(): Promise<LocalAccess & { readonly password: string }> {
  const password = randomBytes(32).toString("hex");
  for (let tries = 0; tries < PORT_TRIES; tries += 1) {
    const port = randomInt(PORTS.from, PORTS.to);
    if (await isFree(port)) return { port, password };
  }
  return { password };
}
