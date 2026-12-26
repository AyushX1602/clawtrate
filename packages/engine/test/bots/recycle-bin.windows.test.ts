// How Windows' own Recycle Bin answers when the engine's script asks it to take a folder: what fits,
// and each of the ways it can't. What must hold in every case is that the folder is afterwards whole
// where it was, or whole in the bin, and that the answer says which. Each case writes what Windows
// said to the log.
//
// It moves only folders it made itself, and three cases change the account's settings of the bin.
// So it runs on GitHub's Windows machines alone, never on a person's. What it changes it puts back.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { release } from "node:os";
import { basename, dirname, join, parse, relative } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { SeenId } from "../../src/bots/junctions.ts";
import { RECYCLE_TIMEOUT_MS, recycle, type Recycled } from "../../src/bots/recycle-bin.ts";
import { heldOpen } from "../held-open.ts";

const idOf = (path: string): SeenId => {
  const { dev, ino } = lstatSync(path, { bigint: true });
  return { dev, ino };
};

/**
 * Every entry in a folder by its path in it: a folder, a link's target, or a file's bytes. Without
 * `read` a file is only named, for one another program has open.
 */
function contents(folder: string, read = true): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const stat = lstatSync(path);
      const key = relative(folder, path);
      if (stat.isSymbolicLink()) found[key] = `link to ${readlinkSync(path)}`;
      else if (stat.isDirectory()) {
        found[key] = "folder";
        walk(path);
      } else if (read) {
        found[key] = createHash("sha256").update(readFileSync(path)).digest("hex");
      } else found[key] = "file";
    }
  };
  walk(folder);
  return found;
}

/** A bot's folder as one waits to be deleted, with a link to a folder outside it. */
function waiting() {
  // The whole names of the folders: the temporary folder's can be a short one, with `~1`.
  const root = realpathSync.native(tempDir("recycle-bin-"));
  const outside = join(root, "shared");
  const folder = join(root, ".removed", "kit-1766700000000");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "Someone else's.\n");
  mkdirSync(join(folder, "skills"), { recursive: true });
  writeFileSync(join(folder, "AGENTS.md"), "Be kind.\n");
  writeFileSync(join(folder, "skills", "note.txt"), "A note.\n");
  symlinkSync(outside, join(folder, "skills", "shared"), "junction");
  return { folder, outside };
}

const say = (what: string, step: string, { answer, place, told }: Recycled) =>
  console.log(
    `[Recycle Bin] ${what}, ${step}: ${answer}${place === undefined ? "" : ` ${place}`}\n  ${told.join("\n  ")}`,
  );

/**
 * Rehearses and then moves the folder, and finds out from the disk itself that nothing of it is
 * lost. With `hold`, a file in it stays open in another program until both are done.
 */
async function rehearseAndMove(
  what: string,
  folder: string,
  hold?: () => Promise<{ release: () => Promise<void> }>,
) {
  const before = contents(folder);
  const names = contents(folder, false);
  const id = idOf(folder);
  const held = await hold?.();
  const look = await recycle(folder, id, "look");
  say(what, "rehearsal", look);
  expect(idOf(folder), "the rehearsal leaves the folder").toEqual(id);
  expect(contents(folder, false), "the rehearsal leaves everything in it").toEqual(names);
  const move = await recycle(folder, id, "move");
  say(what, "move", move);
  await held?.release();
  if (move.place !== undefined) emptyAfter(move.place, id);
  const at = move.place ?? folder;
  expect(existsSync(at), "the folder is where the answer says").toBe(true);
  expect(idOf(at), "it is the same folder").toEqual(id);
  expect(contents(at), "nothing in it is lost").toEqual(before);
  if (move.place === undefined) expect(move.answer).not.toBe("gone");
  else {
    expect(move.place).toMatch(/^[A-Z]:\\\$Recycle\.Bin\\S-[\d-]+\\\$R[^\\]+$/i);
    expect(existsSync(folder), "it is in one place alone").toBe(false);
  }
  return { look, move };
}

/** Takes this test's own folder out of the bin after it, with the bin's note about it. */
function emptyAfter(place: string, id: SeenId) {
  onTestFinished(() => {
    const now = idOf(place);
    if (now.dev !== id.dev || now.ino !== id.ino || !/^\$R/i.test(basename(place))) return;
    rmSync(place, { recursive: true, force: true });
    rmSync(join(dirname(place), basename(place).replace(/^\$R/i, "$I")), { force: true });
  });
}

const ACCOUNT = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion";

const system32 = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);

/** Runs `reg.exe`. Answers what it printed, or undefined when it ended with an error. */
function reg(...args: string[]): string | undefined {
  const { status, stdout, error } = spawnSync(system32("reg.exe"), args, {
    encoding: "utf8",
    windowsHide: true,
  });
  if (error) throw error;
  return status === 0 ? stdout : undefined;
}

/** A number in the account's registry, or undefined where there is none. */
function setting(key: string, name: string): number | undefined {
  const printed = reg("query", key, "/v", name);
  if (printed === undefined) return undefined;
  const value = /REG_DWORD\s+0x([0-9a-f]+)/i.exec(printed)?.[1];
  if (value === undefined) throw new Error(`${name} is not a number`);
  return parseInt(value, 16);
}

/** Runs `work` with these numbers in the account's registry, and puts back what was there. */
async function withSettings(
  key: string,
  values: Record<string, number>,
  work: () => Promise<void>,
) {
  // The highest of the keys above it that isn't there, which goes again whole. Never `ACCOUNT` or one
  // above it, whatever a failed `reg.exe` says.
  let made: string | undefined;
  expect(key.startsWith(`${ACCOUNT}\\`)).toBe(true);
  expect(reg("query", ACCOUNT), "the account's settings can be read").toBeDefined();
  for (let at = key; at !== ACCOUNT; at = at.slice(0, at.lastIndexOf("\\"))) {
    if (reg("query", at) !== undefined) break;
    made = at;
  }
  const were = Object.keys(values).map((name) => [name, setting(key, name)] as const);
  console.log(`[Recycle Bin] settings before: ${JSON.stringify(Object.fromEntries(were))}`);
  const set = (name: string, value: number) =>
    expect(reg("add", key, "/v", name, "/t", "REG_DWORD", "/d", String(value), "/f")).toBeDefined();
  try {
    for (const [name, value] of Object.entries(values)) set(name, value);
    await work();
  } finally {
    if (made !== undefined) reg("delete", made, "/f");
    else {
      for (const [name, was] of were) {
        if (was === undefined) reg("delete", key, "/v", name, "/f");
        else set(name, was);
      }
    }
    for (const [name, was] of were) expect(setting(key, name), `${name} is put back`).toBe(was);
    if (made !== undefined) expect(reg("query", made)).toBeUndefined();
  }
}

/** Where the account's bin keeps its settings for the drive a folder is on. */
function binOf(folder: string): string {
  const { stdout } = spawnSync(system32("mountvol.exe"), [parse(folder).root, "/L"], {
    encoding: "utf8",
    windowsHide: true,
  });
  const volume = /Volume(\{[0-9a-f-]+\})/i.exec(stdout)?.[1];
  if (volume === undefined) throw new Error("The drive has no name of its own");
  return `${ACCOUNT}\\Explorer\\BitBucket\\Volume\\${volume}`;
}

// Not on a runner of someone's own.
const onGitHubsWindows =
  process.platform === "win32" &&
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted";

describe.runIf(onGitHubsWindows)(
  "a folder on its way to Windows' Recycle Bin",
  { timeout: 3 * RECYCLE_TIMEOUT_MS },
  () => {
    it("is left alone by the rehearsal, and then is in the bin, the same folder with all it holds", async () => {
      console.log(`[Recycle Bin] Windows ${release()}`);
      const { folder, outside } = waiting();
      const { look, move } = await rehearseAndMove("a plain folder", folder);
      expect(contents(outside), "a link in it is not followed").toHaveProperty(["keep.txt"]);
      expect([look.answer, move.answer]).toEqual(["can", "in"]);
    });

    it("is not touched when another folder is at its path", async () => {
      const { folder, outside } = waiting();
      const before = contents(folder);
      const moved = await recycle(folder, idOf(outside), "move");
      say("another folder", "move", moved);
      expect(moved.answer).toBe("changed");
      expect(contents(folder)).toEqual(before);
    });

    it("is not lost with the bin turned off for its drive", async () => {
      const { folder } = waiting();
      await withSettings(binOf(folder), { NukeOnDelete: 1 }, async () => {
        await rehearseAndMove("the bin off for the drive", folder);
      });
    });

    it("is not lost with the bin turned off by a policy", async () => {
      const { folder } = waiting();
      await withSettings(`${ACCOUNT}\\Policies\\Explorer`, { NoRecycleFiles: 1 }, async () => {
        await rehearseAndMove("the bin off by a policy", folder);
      });
    });

    it("is not lost when it is bigger than the bin", async () => {
      const { folder } = waiting();
      writeFileSync(join(folder, "film.bin"), randomBytes(8 * 1024 * 1024));
      // In megabytes.
      const small = { MaxCapacity: 1, NukeOnDelete: 0 };
      await withSettings(binOf(folder), small, async () => {
        await rehearseAndMove("a bin of 1 MB for 8 MB", folder);
      });
    });

    it("is not lost with a path over 260 characters in it", async () => {
      const { folder } = waiting();
      const deep = join(folder, ...Array.from({ length: 6 }, (_, at) => `${at}`.repeat(50)));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, "note.txt"), "Far down.\n");
      expect(join(deep, "note.txt").length).toBeGreaterThan(300);
      await rehearseAndMove("a long path in it", folder);
    });

    it("is not lost on a network path", async () => {
      const { folder } = waiting();
      // This machine's own share of its drive, so the folder is the one made here.
      const network = folder.replace(/^([A-Z]):/i, "\\\\localhost\\$1$$");
      expect(existsSync(network), "the machine shares its drive with itself").toBe(true);
      await rehearseAndMove("a network path", network);
    });

    it("is not lost while another program has a file in it open", async () => {
      const { folder } = waiting();
      const file = join(folder, "AGENTS.md");
      await rehearseAndMove("a file held open", folder, () => heldOpen(file, "None"));
    });
  },
);
