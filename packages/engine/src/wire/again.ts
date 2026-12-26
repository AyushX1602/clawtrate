// What Try again on a failed run sends: everything the person said into it. The engine sends by this
// rule and an app counts by it, so the number a card names is the number that goes.
import type { Message } from "./frames.ts";

/**
 * The person's messages of a run, in the order they were said: the one that started it, those sent
 * into it, and the answers to its questions. `turns`: the run's turn, and those it retries. One that
 * got a run of its own, or failed by itself, is in none of them, and one sent again by itself since
 * has gone already. Someone else's answer isn't theirs.
 */
export function saidInto(
  turns: readonly { readonly id: string; readonly messageId: string }[],
  messages: readonly Message[],
): Message[] {
  const first = turns.at(-1)?.messageId;
  const start = messages.find((each) => each.id === first);
  if (start === undefined) return [];
  const again = new Set(messages.flatMap((each) => each.again ?? []));
  const joined = messages.filter(
    (each) =>
      each.id !== first &&
      each.role === "person" &&
      each.turnId !== null &&
      each.checkInId === null &&
      each.fromBot === null &&
      each.t3Code === undefined &&
      each.from?.you === start.from?.you &&
      !again.has(each.id) &&
      turns.some((turn) => turn.id === each.turnId),
  );
  return [start, ...joined.toSorted((a, b) => a.ordinal - b.ordinal)];
}
