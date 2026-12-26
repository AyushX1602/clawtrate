// Drafts are the person's unsent words: kept per gateway and task for this
// viewer, in memory and, where the browser allows it, across reloads.
const drafts = new Map<string, string>();
type Kept = {
  readonly length: number;
  key(at: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};
/** The browser's storage. The iPhone app reads a page's notes through here and has none: it throws. */
export const storage = () => (globalThis as { localStorage?: Kept }).localStorage!;
/**
 * What the browser keeps at `name`, null for nothing. Undefined when it can't be read, which says
 * nothing of what is there.
 */
function storedAt(name: string): string | null | undefined {
  try {
    return storage().getItem(name);
  } catch {
    return undefined;
  }
}

// Two windows can be open on one chat (#5866). Each box shows its own words only. The browser keeps
// those of both, one under the other, as long as they go to the same bot. What another window wrote
// is told by comparing: it is all that this one didn't store or read there itself.
/** What the browser kept of a draft as this window last read or stored it. */
interface Last {
  /** All the words there. */
  whole: string;
  /** Those of them that are this window's, and those that are another's. */
  own: string;
  theirs: string;
  /** The bot they go to instead of the task's own, as it is kept, and whether another window chose it. */
  bot: string | null;
  botTheirs: boolean;
}
const NOTHING: Last = { whole: "", own: "", theirs: "", bot: null, botTheirs: false };
const lasts = new Map<string, Last>();
/** What this window wants kept of a draft: its words, or what is set aside from them. */
const wanted = new Map<string, string>();
/** By draft key, the bot this window's words go to, as the browser keeps it; null for the task's own. */
const goesTo = new Map<string, string | null>();
/** The drafts whose box is drawn in this window, and how often. */
const drawn = new Map<string, number>();

const wordsAt = (key: string) => `clawtrate.draft.${key}`;
const botAt = (key: string) => `clawtrate.draft-hand-to.${key}`;
/** Which bot `raw` names, whatever it was called then. */
function idIn(raw: string | null): string | null {
  try {
    const kept = JSON.parse(raw ?? "null") as { botId?: unknown } | null;
    return typeof kept?.botId === "string" ? kept.botId : null;
  } catch {
    return null;
  }
}
/** `whole` without the words `part`, which stand in it by themselves; null when they don't. */
function without(whole: string, part: string): string | null {
  const at = part === "" ? -1 : `\n\n${whole}\n\n`.indexOf(`\n\n${part}\n\n`);
  if (at < 0) return null;
  const [before, after] = [whole.slice(0, Math.max(at - 2, 0)), whole.slice(at + part.length + 2)];
  return before && after ? `${before}\n\n${after}` : before || after;
}
/** Another window's words under this one's own, once. */
const under = (own: string, theirs: string): string =>
  own === "" || (theirs.trim() !== "" && without(own, theirs) === null)
    ? [own, theirs].filter(Boolean).join("\n\n")
    : own;

/** The bot this window's words for `key` go to. */
const botOf = (key: string): string | null =>
  goesTo.has(key) ? goesTo.get(key)! : (lasts.get(key)?.bot ?? null);

/** What the browser keeps for `key` now, told apart; null when it can't be read. */
function compared(key: string): Last | null {
  const [words, bot] = [storedAt(wordsAt(key)), storedAt(botAt(key))];
  if (words === undefined || bot === undefined) return null;
  const whole = words ?? "";
  const last = lasts.get(key) ?? NOTHING;
  const sameBot = idIn(bot) === idIn(last.bot);
  if (whole === last.whole && sameBot) return last;
  // Another window chose another bot for all that stands there: none of it is this one's any more.
  const forOther = !sameBot && idIn(bot) !== idIn(botOf(key));
  const rest = forOther ? null : without(whole, last.own);
  return {
    ...{ whole, own: rest === null ? "" : last.own, theirs: rest ?? whole, bot },
    botTheirs: sameBot ? last.botTheirs : forOther && bot !== null,
  };
}
/** Whether what another window keeps there is for another bot than this window's words. */
const forAnother = (key: string, { theirs, bot, botTheirs }: Last): boolean =>
  (theirs !== "" || botTheirs) && idIn(bot) !== idIn(botOf(key));

/**
 * Has the browser keep `own` as this window's part of the draft `key`, with the bot it goes to and
 * with another window's words under it. False when it doesn't: there was no room, what is there
 * can't be read, or that is for another bot and stays alone.
 */
function put(key: string, own: string): boolean {
  goesTo.set(key, botOf(key));
  const now = compared(key);
  if (now === null) return false;
  const apart = forAnother(key, now);
  const bot = apart ? now.bot : botOf(key);
  const whole = apart ? now.theirs : under(own, now.theirs);
  const newBot = idIn(bot) !== idIn(now.bot);
  try {
    // The bot first: words are never kept without the one they go to.
    if (newBot && bot !== null) storage().setItem(botAt(key), bot);
    if (whole === "") storage().removeItem(wordsAt(key));
    else if (!apart || whole !== now.whole) storage().setItem(wordsAt(key), whole);
    if (newBot && bot === null) storage().removeItem(botAt(key));
  } catch {
    // Storage may be full or unavailable; the draft still lives for this page.
    lasts.set(key, { ...now, bot: storedAt(botAt(key)) ?? null });
    return false;
  }
  const kept = apart ? "" : own;
  lasts.set(key, { ...now, whole, own: kept, bot, botTheirs: apart && now.botTheirs });
  if (kept !== "" && now.theirs !== "") for (const tell of joiners) tell(key);
  return kept === own;
}
/** Told as the words of two windows are kept as one draft. */
const joiners = new Set<(key: string) => void>();
export const onJoined = (listener: (key: string) => void): void => void joiners.add(listener);

/** What the browser keeps for `key`, read as this window's own: as last read, when it can't be. */
function readKept(key: string): Last {
  const [words, bot] = [storedAt(wordsAt(key)), storedAt(botAt(key))];
  if (words === undefined || bot === undefined) return lasts.get(key) ?? NOTHING;
  const now = { whole: words ?? "", own: words ?? "", theirs: "", bot, botTheirs: false };
  lasts.set(key, now);
  return now;
}
export function readDraft(key: string): string {
  return drafts.get(key) ?? readKept(key).own;
}
/** The bot the words of `key` go to, as the browser keeps it (`hand-to.ts`). */
export function readDraftBot(key: string): string | null {
  if (goesTo.has(key)) return goesTo.get(key)!;
  return (drafts.has(key) ? (lasts.get(key) ?? NOTHING) : readKept(key)).bot;
}
/** From here on this window's words for `key` are the ones it reads now, whatever another writes. */
function hold(key: string): void {
  const [words, bot] = [readDraft(key), readDraftBot(key)];
  drafts.set(key, words);
  goesTo.set(key, bot);
}
/** The words of `key` go to the bot `raw`, kept beside them. */
export function writeDraftBot(key: string, raw: string | null): void {
  hold(key);
  goesTo.set(key, raw);
  const last = lasts.get(key) ?? NOTHING;
  if (idIn(last.bot) === idIn(raw) && unkept.get(key) !== Infinity) return;
  const own = wanted.get(key) ?? last.own;
  const kept = put(key, own);
  if (kept && unkept.get(key) === Infinity) countUnkept(key, 0);
  else if (!kept && own !== "" && !unkept.has(key)) countUnkept(key, Infinity);
}
/**
 * The words of `key` for whoever goes on to write there, such as a message put back. A box drawn
 * here shows its own, so those are the ones. Else they are what the browser keeps by now, those of
 * another window too, with the bot they go to: what this one still knows may be sent long since.
 * Not of words this page alone holds, nor while storage can't be read.
 */
export function latestDraft(key: string): string {
  const kept = storedAt(wordsAt(key));
  // A stand-in's that another window took to its conversation go there with this one's own box.
  const moved = kept === null && draftArrived(key) && readDraft(key) !== "";
  if (kept !== undefined && !moved && !drawn.has(key) && !unkept.has(key)) {
    for (const held of [drafts, wanted, goesTo]) held.delete(key);
    for (const tell of rereaders) tell(key);
  }
  return readDraft(key);
}
/** Told as a draft is read anew from what the browser keeps. */
const rereaders = new Set<(key: string) => void>();
export const onReread = (listener: (key: string) => void): void => void rereaders.add(listener);
/** The words of `key` for a box that opens: they stay the ones it shows. */
export function openDraft(key: string): string {
  latestDraft(key);
  hold(key);
  return readDraft(key);
}
/** The box of `key` is drawn, until the end of that. */
export function draftDrawn(key: string): () => void {
  hold(key);
  drawn.set(key, (drawn.get(key) ?? 0) + 1);
  return () => {
    const left = (drawn.get(key) ?? 1) - 1;
    if (left > 0) drawn.set(key, left);
    else drawn.delete(key);
  };
}
/**
 * How another window's words are kept for `key`: under this one's ("joined"), or "alone", as this
 * one has none there. Null without any.
 */
export function besideDraft(key: string): "joined" | "alone" | null {
  const now = compared(key) ?? lasts.get(key) ?? NOTHING;
  if (now.theirs === "" && !now.botTheirs) return null;
  return now.own === "" || forAnother(key, now) ? "alone" : "joined";
}
/** Whether another window keeps words for `key` that go to another bot than this one's. */
export const heldApart = (key: string): boolean => forAnother(key, compared(key) ?? NOTHING);
/** All that the browser keeps for `key` is this window's now: it goes in its box in the same step. */
export function ownKept(key: string): void {
  const now = compared(key);
  if (now) lasts.set(key, { ...now, own: now.whole, theirs: "", botTheirs: false });
}
/** The keys that start with `start` of the drafts kept here and in the browser. */
export function draftKeys(start: string): string[] {
  const keys = new Set(drafts.keys());
  try {
    for (let at = 0; at < storage().length; at += 1) {
      const [, key] = /^clawtrate\.draft\.(.*)$/s.exec(storage().key(at) ?? "") ?? [];
      if (key !== undefined) keys.add(key);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  return [...keys].filter((key) => key.startsWith(start));
}
/** Two drafts for one box, one under the other. */
export const both = (first: string, then: string): string =>
  first && then ? `${first}\n${then}` : first || then;
/**
 * `secret`: for this page alone, never in the browser's storage, such as a key. A draft once
 * written so stays so until it is empty: part of the key may still be in it. `earlier`: a message
 * set aside from this draft, which the browser keeps meanwhile, ahead of what else it keeps.
 *
 * What another window keeps there stays (`put`), also when this one's words are gone.
 */
export function writeDraft(key: string, text: string, secret = false, earlier = ""): void {
  drafts.set(key, text);
  const memoryOnly = secret || isSecretDraft(key);
  const own = memoryOnly ? earlier : both(earlier, text);
  wanted.set(key, own);
  const kept = put(key, own);
  if (memoryOnly && text) countUnkept(key, Date.now());
  else countUnkept(key, !kept && (text || earlier) ? Infinity : 0);
}
/**
 * The same for what is kept as a draft is and is no message, such as a page of Settings: there is one
 * of it, as the last window wrote it.
 */
export function writeNote(key: string, text: string, secret = false): void {
  drafts.set(key, text);
  const memoryOnly = secret || isSecretDraft(key);
  let since = memoryOnly && text ? Date.now() : 0;
  try {
    if (text && !memoryOnly) storage().setItem(wordsAt(key), text);
    else storage().removeItem(wordsAt(key));
  } catch {
    // Storage may be full or unavailable; it still lives for this page.
    if (text && !memoryOnly) since = Infinity;
  }
  countUnkept(key, since);
}
/** Since when this page alone holds the draft `key`; 0 for one that is kept. */
function countUnkept(key: string, since: number): void {
  if (since === (unkept.get(key) ?? 0)) return;
  if (since) unkept.set(key, since);
  else unkept.delete(key);
  for (const tell of unkeptReaders) tell();
}
/**
 * The drafts this page alone holds, so a restart ends them, and since when: `Infinity` for one the
 * browser's storage didn't take, also for what another window keeps there for another bot.
 */
const unkept = new Map<string, number>();
export const unkeptDrafts = (): ReadonlyMap<string, number> => unkept;
const unkeptReaders = new Set<() => void>();
export function onUnkept(listener: () => void): () => void {
  unkeptReaders.add(listener);
  return () => void unkeptReaders.delete(listener);
}
/** What the browser keeps of a message's draft, each part under its own name. */
const PARTS = [
  "",
  "-hand-to",
  "-chips",
  "-tasks",
  "-files",
  "-engine-files",
  "-held-files",
] as const;
const partAt = (part: (typeof PARTS)[number], key: string) => `clawtrate.draft${part}.${key}`;
const arrivedMark = (key: string) => `clawtrate.draft-arrived.${key}`;
/** The marks the browser's storage didn't take: they hold in this window. */
const arrivedHere = new Set<string>();

/**
 * Whether the draft of the stand-in `key` went to its conversation as that arrived, in this window or
 * another: it never follows a second time.
 */
export function draftArrived(key: string): boolean {
  if (arrivedHere.has(key)) return true;
  try {
    return storage().getItem(arrivedMark(key)) !== null;
  } catch {
    return false;
  }
}
export function markArrived(key: string): void {
  if (draftArrived(key)) return;
  try {
    storage().setItem(arrivedMark(key), "1");
  } catch {
    arrivedHere.add(key);
  }
}
/** The person writes in the box of `key` again: a new draft, not decided yet. */
export function draftAnew(key: string): void {
  arrivedHere.delete(key);
  try {
    storage().removeItem(arrivedMark(key));
  } catch {
    // Storage may be unavailable: then no mark is kept there.
  }
}

/** The words the browser keeps for `key`: another window's alone where it has any, "" for none. */
export function keptDraft(key: string): string {
  const now = compared(key);
  return now?.theirs || now?.whole || "";
}
/** Whether the browser keeps anything of the draft of `key`: words, or a chip, a chat or a file. */
export const holdsKept = (key: string): boolean =>
  PARTS.some((part) => storage().getItem(partAt(part, key)) !== null);
/** Whether the words at `key` are for this page alone (`secret`). */
export const isSecretDraft = (key: string): boolean => (unkept.get(key) ?? Infinity) < Infinity;
/** This window holds no words of its own for `key` any more; what the browser keeps stays. */
export function letGoTyped(key: string): void {
  for (const held of [drafts, wanted, goesTo]) held.delete(key);
  if (unkept.delete(key)) for (const tell of unkeptReaders) tell();
}

/**
 * Moves what the browser keeps of the draft `from` to `to` and marks it decided: all of it, or
 * nothing when storage refuses any of that (false), the draft then still where it was. Never
 * throws, also when storage doesn't take that back: a chat is drawn with it.
 */
export function moveKept(from: string, to: string): boolean {
  let store: Kept;
  let parts: (readonly [(typeof PARTS)[number], string])[];
  try {
    store = storage();
    parts = PARTS.flatMap((part) => {
      const value = store.getItem(partAt(part, from));
      return value === null ? [] : [[part, value] as const];
    });
  } catch {
    // Storage is unavailable: the draft is in this window's memory alone.
    markArrived(from);
    return true;
  }
  try {
    // Taken away first: a full store has room for a draft once, not twice.
    for (const [part] of parts) store.removeItem(partAt(part, from));
    for (const [part, value] of parts) store.setItem(partAt(part, to), value);
    store.setItem(arrivedMark(from), "1");
    // It is this window's there, and nothing of it is left here.
    goesTo.delete(to);
    for (const key of [from, to]) readKept(key);
    return true;
  } catch {
    for (const [part] of parts) store.removeItem(partAt(part, to));
    for (const [part, value] of parts)
      try {
        store.setItem(partAt(part, from), value);
      } catch {
        // The caller still holds it.
      }
    return false;
  }
}

/** Told which drafts were dropped, and what the browser kept of them, by its name there. */
type Dropped = (which: (key: string) => boolean, kept: ReadonlyMap<string, string>) => void;
/** Who is told: those that hold a copy of them. */
const holders = new Set<Dropped>();
export function onDropped(listener: Dropped): void {
  holders.add(listener);
}
/** Drops the drafts whose key `which` picks, a message's files and the like with its words. */
export function dropDrafts(which: (key: string) => boolean): void {
  for (const held of [drafts, wanted, goesTo, lasts])
    for (const key of [...held.keys()]) if (which(key)) held.delete(key);
  for (const key of [...unkept.keys()]) if (which(key)) unkept.delete(key);
  for (const tell of unkeptReaders) tell();
  const dropped = new Map<string, string>();
  try {
    const kept = storage();
    const names = Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "");
    for (const name of names) {
      const [, key] = /^clawtrate\.draft(?:-[a-z-]+)?\.(.*)$/s.exec(name) ?? [];
      if (key === undefined || !which(key)) continue;
      dropped.set(name, kept.getItem(name) ?? "");
      kept.removeItem(name);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  for (const tell of holders) tell(which, dropped);
}

// Words with no page of their own to end them: a question answered on another device, or a page
// never opened again, tells nobody. They go this long after their last change at the latest.
const KEEP_WORDS_MS = 30 * 24 * 60 * 60_000;
const WORDS = "kept/";
/** The words kept under `key`, "" for none. */
export function keptWords(key: string): string {
  const [, at, words = ""] = /^(\d+) (.*)$/s.exec(readDraft(WORDS + key)) ?? [];
  if (Date.now() - Number(at) <= KEEP_WORDS_MS) return words;
  if (at !== undefined) writeNote(WORDS + key, "");
  return "";
}
/** Keeps `words` under `key`, for 30 days at most from their last change; "" ends them. */
export function keepWords(key: string, words: string, memoryOnly = false): void {
  if (keptWords(key) !== words)
    writeNote(WORDS + key, words && `${Date.now()} ${words}`, memoryOnly);
}
/** The keys words are kept under. Those past their time go: read as the app opens (`Shell`). */
export const wordKeys = (): string[] =>
  draftKeys(WORDS)
    .map((key) => key.slice(WORDS.length))
    .filter((key) => keptWords(key) !== "");

/** What was typed for one engine ends with it, as its computer is removed; for one task, with it. */
export function forgetWords(engineId: string | null, taskKey?: string): void {
  if (engineId === null) return;
  const engine = `engine:${engineId}`;
  const task = taskKey === undefined ? "" : `|${taskKey}`;
  // A reply in a thread is kept by a list of the engine, the bot, the task and the message.
  const thread = `[${JSON.stringify(engine)},`;
  const inThread = taskKey === undefined ? "" : `,${JSON.stringify(taskKey)},`;
  dropDrafts(
    (key) =>
      `${key}|`.startsWith(`${engine}${task}|`) ||
      key.startsWith(`${WORDS}${engine}${task}|`) ||
      (key.startsWith(thread) && key.includes(inThread)),
  );
}
