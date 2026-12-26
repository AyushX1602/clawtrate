// A start's own file when its disk is full, and after its program ended.

import type * as fs from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { putFile, type PutFile } from "../../src/acp/local-access.ts";

vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  return { ...real, writeFileSync: vi.fn(real.writeFileSync), mkdirSync: vi.fn(real.mkdirSync) };
});

const FILE = { name: "zsh", words: "#!/bin/sh\nexec /bin/zsh\n" };
/** The next file is written by half: its disk is full. */
const fullOnce = () => {
  const write = vi.mocked(writeFileSync);
  const real = write.getMockImplementation()!;
  write.mockImplementationOnce((file, words) => {
    real(file, String(words).slice(0, 9));
    throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
  });
};

/** The file, put in `root`. */
const put = (root: string): PutFile => {
  const file = putFile(root, FILE);
  if (typeof file === "string") throw new Error(`not put: ${file}`);
  return file;
};
const modeOf = (path: string) => statSync(path).mode & 0o777;

describe.runIf(process.platform !== "win32")("#5591: the file of one start", () => {
  it("#5591: leaves nothing where it can't be written whole", () => {
    const root = tempDir("own-file-");
    fullOnce();
    expect(putFile(root, FILE)).toBe("disk-full");
    expect(readdirSync(root)).toEqual([]);
  });

  it("#5591: put back by half, is not there at all, and is whole the next time", () => {
    const file = put(tempDir("own-file-"));
    rmSync(file.path);
    fullOnce();
    expect(file.keep()).toBe(false);
    expect(existsSync(file.path)).toBe(false);
    expect(file.keep()).toBe(true);
    expect(existsSync(file.path)).toBe(true);
  });

  it.each([
    ["ENOSPC", "disk-full"],
    ["EDQUOT", "disk-full"],
    ["EACCES", "not-writable"],
    ["EPERM", "not-writable"],
    ["EROFS", "not-writable"],
    ["EIO", "other"],
  ] as const)("#5591: says why it can't be put: %s is %s", (code, why) => {
    vi.mocked(mkdirSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("not made"), { code });
    });
    expect(putFile(join(tempDir("own-file-"), "starts"), FILE)).toBe(why);
  });

  it.each([0o755, 0o770, 0o777])(
    "#5591: a start closes the folder around it to others again, from %o",
    (wide) => {
      const root = join(tempDir("own-file-"), "starts");
      mkdirSync(root);
      chmodSync(root, wide);
      const file = put(root);
      expect(modeOf(root)).toBe(0o700);
      expect(file.keep()).toBe(true);
      // Opened to others while its program runs, it is no longer trusted, and stays so until a start.
      chmodSync(root, wide);
      expect(file.keep()).toBe(false);
      expect(modeOf(root)).toBe(wide);
      expect(put(root).keep()).toBe(true);
      expect(modeOf(root)).toBe(0o700);
    },
  );

  it("#5591: a link in that folder's place is not followed, nor what it names closed", () => {
    const root = join(tempDir("own-file-"), "starts");
    const other = join(tempDir("own-file-"), "other");
    mkdirSync(other);
    chmodSync(other, 0o755);
    symlinkSync(other, root);
    expect(putFile(root, FILE)).toBe("other");
    expect(modeOf(other)).toBe(0o755);
    expect(readdirSync(other)).toEqual([]);
  });

  it("#5591: is not put back once its program has ended", () => {
    const root = tempDir("own-file-");
    const file = put(root);
    file.drop();
    expect(file.keep()).toBe(false);
    expect(existsSync(dirname(file.path))).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });
});
