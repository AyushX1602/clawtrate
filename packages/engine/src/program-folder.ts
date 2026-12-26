// The folder an installed engine's program is in: a folder for each version, and beside them the
// links that name the one in use and the one kept from before. It loads nothing else of the engine,
// so the app's main process can look there without loading one.
import { lstatSync, readlinkSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { readIfPresent } from "./update-files.ts";
import { VERSION_PATTERN } from "./version.ts";

/** The link beside a packaged engine's version folders that names the version in use. */
export const CURRENT_LINK = "current";
/** The link in the install root that names the version an update kept, for `update --back`. */
export const PREVIOUS_LINK = "previous";

/** A folder's identity, following links; undefined when there is nothing there. */
export function identity(path: string): { dev: number; ino: number } | undefined {
  return readIfPresent(() => statSync(path));
}

export const sameFolder = (a: string, b: string): boolean => {
  const [x, y] = [identity(a), identity(b)];
  return x !== undefined && y !== undefined && x.dev === y.dev && x.ino === y.ino;
};

export const isFile = (path: string): boolean => {
  return readIfPresent(() => lstatSync(path))?.isFile() === true;
};

/** The version whose folder in `root` the link `current` names; undefined for anything else. */
export function versionInUse(root: string): string | undefined {
  const current = join(root, CURRENT_LINK);
  if (!readIfPresent(() => lstatSync(current))?.isSymbolicLink()) return undefined;
  const name = basename(readlinkSync(current));
  return VERSION_PATTERN.test(name) && sameFolder(current, join(root, name)) ? name : undefined;
}

/** The version `update --back` goes to: the one `previous` names, whole and not in use. */
export function versionKept(root: string): string | undefined {
  const previous = join(root, PREVIOUS_LINK);
  if (!readIfPresent(() => lstatSync(previous))?.isSymbolicLink()) return undefined;
  const kept = readlinkSync(previous);
  const lib = join(root, kept, "lib");
  return VERSION_PATTERN.test(kept) &&
    !sameFolder(join(root, CURRENT_LINK), join(root, kept)) &&
    isFile(join(lib, "node")) &&
    isFile(join(lib, "engine.mjs"))
    ? kept
    : undefined;
}
