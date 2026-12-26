// What one start of an agent's program is given of its own.

import { randomBytes, randomInt } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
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
  /** Puts it back when something else took it away, as the system does with old temporary files. */
  keep(): void;
  drop(): void;
}

/**
 * `file` for one start, in a folder only this account opens, until it is dropped. Undefined where
 * the folder for temporary files takes none that runs.
 */
export function putFile({ name, words }: OwnFile): PutFile | undefined {
  let folder: string;
  try {
    folder = mkdtempSync(join(tmpdir(), "clawtrate-start-"));
  } catch {
    return undefined;
  }
  let dropped = false;
  const drop = () => {
    dropped = true;
    rmSync(folder, { recursive: true, force: true });
  };
  const path = join(folder, name);
  const keep = () => {
    if (dropped || existsSync(path)) return;
    try {
      if (!existsSync(folder)) mkdirSync(folder, { mode: 0o700 });
      const { uid, mode } = lstatSync(folder);
      // Another account can have made one of that name meanwhile: nothing is put in it.
      if (uid === process.getuid?.() && (mode & 0o077) === 0)
        writeFileSync(path, words, { mode: 0o700, flag: "wx" });
    } catch {
      // It can't be put back now: the next turn tries again.
    }
  };
  try {
    writeFileSync(path, words, { mode: 0o700 });
    accessSync(path, constants.X_OK);
    return { path, keep, drop };
  } catch {
    drop();
    return undefined;
  }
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
