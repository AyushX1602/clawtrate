// A start's own file when its disk is full, and after its program ended.

import type * as fs from "node:fs";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { putFile } from "../../src/acp/local-access.ts";

vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  return { ...real, writeFileSync: vi.fn(real.writeFileSync) };
});

const FILE = { name: "zsh", words: "#!/bin/sh\nexec /bin/zsh\n" };
/** The next file is written by half: its disk is full. */
const fullOnce = () => {
  const write = vi.mocked(writeFileSync);
  const real = write.getMockImplementation()!;
  write.mockImplementationOnce((file, words) => {
    real(file, String(words).slice(0, 9));
    throw new Error("ENOSPC");
  });
};

describe.runIf(process.platform !== "win32")("#5591: the file of one start", () => {
  it("#5591: leaves nothing where it can't be written whole", () => {
    const root = tempDir("own-file-");
    fullOnce();
    expect(putFile(root, FILE)).toBeUndefined();
    expect(readdirSync(root)).toEqual([]);
  });

  it("#5591: put back by half, is not there at all, and is whole the next time", () => {
    const file = putFile(tempDir("own-file-"), FILE)!;
    rmSync(file.path);
    fullOnce();
    expect(file.keep()).toBe(false);
    expect(existsSync(file.path)).toBe(false);
    expect(file.keep()).toBe(true);
    expect(existsSync(file.path)).toBe(true);
  });

  it("#5591: is not put back once its program has ended", () => {
    const root = tempDir("own-file-");
    const file = putFile(root, FILE)!;
    file.drop();
    expect(file.keep()).toBe(false);
    expect(existsSync(dirname(file.path))).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });
});
