// Which question the words in a message box answer (#6328). Only what was begun in an empty box
// while a question stood open answers it. All else is a message: words that stood there as the
// question came, and words that came back. It is kept beside the draft until the box is empty, so
// it holds after the chat was left and after a restart. With nothing kept, the words are a message.
// The answer to a question that asks for a secret isn't kept here but in `secret-draft.ts`.
import { useCallback, useSyncExternalStore } from "react";
import { besideDraft, onDropped, onJoined, onReread, storage } from "./kept-drafts.ts";

/** Over words that are a message while a question could take them as its answer. */
export const MEANT_WORDS = {
  line: "This goes as a message, not as the answer.",
  answer: "Send as the answer",
} as const;

// Named as a draft's parts are, so it goes with its chat, its bot or its computer (`dropDrafts`).
const keptAt = (key: string) => `clawtrate.draft-answers.${key}`;
/** What this window knows of the drafts it holds; null for a message. */
const here = new Map<string, string | null>();
/** Of each empty box drawn here, the question that what is put in it next answers. */
const empty = new Map<string, string | null>();
const readers = new Set<() => void>();
const tell = () => {
  for (const read of [...readers]) read();
};
onDropped((which) => {
  for (const held of [here, empty])
    for (const key of [...held.keys()]) if (which(key)) held.delete(key);
});

/** The question the draft of `key` answers, by id; null for a message. */
export function draftAnswers(key: string): string | null {
  const known = empty.has(key) ? empty.get(key) : here.get(key);
  return known === undefined ? stored(key) : known;
}
/** The same, followed as it changes. */
export function useDraftAnswers(key: string): string | null {
  const read = () => draftAnswers(key);
  const follow = useCallback((changed: () => void) => {
    readers.add(changed);
    return () => void readers.delete(changed);
  }, []);
  return useSyncExternalStore(follow, read, read);
}

/** The question the words the browser keeps for `key` answer; null for a message. */
function stored(key: string): string | null {
  try {
    return storage().getItem(keptAt(key));
  } catch {
    return null;
  }
}
function store(key: string, question: string | null): void {
  const beside = besideDraft(key);
  // Another window's words are all there is (#5866): what they answer is kept with them.
  if (beside === "alone") return;
  // Under this window's they are a message with them, unless both answer the same question.
  const both = beside === null || stored(key) === question;
  try {
    if (question === null || !both) storage().removeItem(keptAt(key));
    else storage().setItem(keptAt(key), question);
  } catch {
    // Storage may be full or unavailable: it holds in this window, and after a restart the words
    // are a message.
  }
}
/** The draft of `key` answers `question`, or is a message. */
export function setDraftAnswers(key: string, question: string | null): void {
  empty.delete(key);
  here.set(key, question);
  store(key, question);
  tell();
}
/** Another window's words for `key` go in with this one's: a message, unless they answer the same. */
export function answersJoined(key: string): void {
  if (stored(key) !== draftAnswers(key)) setDraftAnswers(key, null);
}
onJoined((key) => store(key, draftAnswers(key)));
onReread((key) => void here.delete(key));
/** Keeps it once more, as the storage has room again. */
export function storeDraftAnswers(key: string): void {
  const known = here.get(key);
  if (known !== undefined) store(key, known);
}

/** The box of `key` is drawn empty while `question` could be answered from it. */
export function boxEmptied(key: string, question: string | null): void {
  if (here.get(key)) store(key, null);
  here.delete(key);
  if (empty.has(key) && empty.get(key) === question) return;
  empty.set(key, question);
  tell();
}
/** Something is in the box of `key`: it is for what the box was for while it was empty. */
export function boxBegun(key: string): void {
  const question = empty.get(key);
  if (question !== undefined) setDraftAnswers(key, question);
  // Words that stood there as it was drawn: another window doesn't change what they are for.
  else if (!here.has(key)) here.set(key, stored(key));
}
/** The box of `key` is no longer drawn. */
export const boxLeft = (key: string): void => void empty.delete(key);

/** The draft of `from` went to `to` (`followDraft`), beside another one there or not. */
export function moveDraftAnswers(from: string, to: string, beside: boolean): void {
  const question = draftAnswers(from);
  const both = !beside || draftAnswers(to) === question;
  setDraftAnswers(from, null);
  setDraftAnswers(to, both ? question : null);
}
