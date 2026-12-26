// Why an update of the engine wasn't made, by the word `clawtrate-engine update` refuses with: the
// reasons the app's update card (`packages/ui/src/engine-update.ts`), a bot's line in its chat
// (`asked-update.ts`) and `clawtrate-engine status` (`update-status.ts`) say in the same words. A bot
// calls the engine Clawtrate, so it has its own for those that name it. `status` is read later, so
// what may be otherwise by then it says in the past (`…Then`).

export const UPDATE_REASONS = {
  "no-feed": "Couldn't reach the update server.",
  "bad-signature":
    "The update server's answer wasn't signed by Clawtrate. Try again in a few minutes.",
  "bad-feed": "The update server's answer couldn't be read.",
  "bad-download": "The download didn't finish intact.",
  "bad-package": "The download didn't pass its checks, so it wasn't installed.",
} as const;

/** Those that name the engine. */
export const ENGINE_REASONS = {
  "no-file": "There's no engine release for this kind of computer yet.",
  "not-newer": "The newest release is older than this engine.",
} as const;
export const UPDATE_REASONS_THEN = {
  "bad-signature": "The update server's answer wasn't signed by Clawtrate.",
  "no-file": "There was no engine release for this kind of computer yet.",
  "not-newer": "The newest release was older than this engine.",
} as const;

/** `on`: "on mini-2". */
export const updateFileKept = (on: string): string =>
  `A file of the engine's ${on} couldn't be changed.`;

export const updateBackSaid = (computer: string, version: string): string =>
  `The new engine didn't start, so ${computer} went back to ${version}.`;

export const updateBusy = (on: string): string =>
  `Another install or update is already running ${on}.`;
export const updateBusyThen = (on: string): string =>
  `Another install or update was already running ${on}.`;

/** "about 2 GB", "about 300 MB": rounded up, so that so much is enough. */
const about = (bytes: number): string =>
  bytes > 9e8 ? `about ${Math.ceil(bytes / 1e9)} GB` : `about ${Math.ceil(bytes / 1e8) * 100} MB`;

export const MAKE_ROOM = "Make some room, then try again.";

/** Only show a path provided locally. The control socket names the problem, never the folder. */
export function startBlocked(detail: string | undefined, home?: string): string | undefined {
  // Copy failures can carry the disk error alone, including in older engines.
  const [step, code, file] = detail === "EIO" ? ["note", detail] : (detail?.split(":") ?? []);
  if (step !== "note" && step !== "file" && step !== "restore") return undefined;
  const advice =
    code === "EBUSY"
      ? "Another program may be using it. Close that program."
      : code === "EMFILE" || code === "ENFILE"
        ? "There are too many open files."
        : ["EACCES", "EPERM", "EROFS", "CANTOPEN"].includes(code ?? "")
          ? "Check that Clawtrate can read and write there."
          : "Check the disk.";
  if (step === "restore") {
    const where = home ? ` in ${home}` : "";
    return `Clawtrate needs to read the copy${where} to put your records back. ${advice} A newer version of Clawtrate can continue with the current records.`;
  }
  const name =
    file && ["record.sqlite", "record.sqlite-wal", "bots", "engine.lock"].includes(file)
      ? file
      : "";
  const path =
    home && name
      ? home + (home.includes("\\") ? "\\" : "/") + name
      : home || name || "the engine folder";
  const problem =
    step === "file"
      ? `Clawtrate couldn't use ${path}.`
      : home
        ? `Clawtrate couldn't use an update file in ${home}.`
        : "Clawtrate couldn't use a file it needs for the update.";
  return `${problem} ${advice}`;
}

/** `missing`: how many bytes more have to be free, where the engine said it. */
export const updateNoRoom = (on: string, missing: number | undefined): string =>
  `There isn't enough free space ${on} to back up your data before the update. ` +
  (missing === undefined ? MAKE_ROOM : `Free up ${about(missing)}, then try again.`);

export const updateNoRoomThen = (on: string, missing: number | undefined): string =>
  `There wasn't enough free space ${on} to back up your data before the update.` +
  (missing === undefined ? "" : ` It needed ${about(missing)} more.`);

export const updateDiskFull = (on: string): string =>
  `There isn't enough free space ${on} for the update.`;
export const updateDiskFullThen = (on: string): string =>
  `There wasn't enough free space ${on} for the update.`;

export const updateUnfinished = (on: string): string =>
  `An earlier update ${on} isn't finished. Try again in a minute.`;

const wentWrong = (computer: string): string => `Something went wrong while updating ${computer}.`;
/** The apps' own: a bot says it of the update there. */
export const updateUnexpected = (computer: string): string =>
  `${wentWrong(computer)} Try again in a minute.`;
/** `status`'s: the apps send a person there for this one, so it names the step it was at. */
const AT_STEP: Readonly<Record<string, string>> = {
  download: "downloading the update",
  check: "checking the download",
  place: "putting the new version in place",
};
export const updateUnexpectedAt = (step: string | undefined, computer: string): string =>
  step !== undefined && Object.hasOwn(AT_STEP, step)
    ? `Something went wrong while ${AT_STEP[step]}.`
    : wentWrong(computer);
