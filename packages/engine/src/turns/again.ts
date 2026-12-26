// Try again on a run that failed: everything the person said into it goes once more, in order, as one
// new message with a run of its own (`message.send` with `again`, `message.at-reset`). What goes is
// what the record holds of each message now. The first one's quotes and reply stay fields of the new
// message. A later one's quotes stand in its words, where they were said; what it replies to doesn't
// go, as a run isn't given that either.
import type { Command, Decision, Message, StateView, Task, TaskLink, Turn } from "../types.ts";
import type { MessageQuote, MessageReply } from "../wire/frames.ts";
import { TOO_MUCH_TO_CARRY, tooMuchToCarry } from "../carry.ts";
import { saidInto } from "../wire/again.ts";
import { messageFiles, type NamedFile } from "../tools/put.ts";
import { retriedTurns } from "../tools/tool.ts";
import { answerBody, personCanSendAgain } from "./commands.ts";
import { withQuotes, withRepliedPage } from "./quotes.ts";

const NOT_THERE = "That message is no longer available to retry.";
export const NOT_YOURS_AGAIN = "Only your own message is tried again.";
export const SENT_AGAIN = "That turn was tried again already.";
const STILL_GIVING =
  "Clawtrate is still finding out whether the bot got your last message. Try again in a moment.";

/** All of a run's messages as one: what `message.send` sends for it. */
export interface Again {
  body: string;
  carries: { files?: NamedFile[]; links?: TaskLink[]; quotes?: MessageQuote[] };
  replyTo?: MessageReply;
}

/** Whether the command is from the person whose message it is. */
export function isTheirsToSend(
  state: StateView,
  { from }: Pick<Command, "from">,
  messageId: string,
): boolean {
  if (from === undefined || !state.team()) return true;
  const who = from.owner ? state.ownerPerson() : (from.person ?? null);
  return state.speakerOf(messageId).person === who;
}

/** The messages of the run by the person who started it, a retry's with those it retries. */
function saidIntoRun(state: StateView, turn: Turn): Message[] {
  const earlier = retriedTurns(state, turn).flatMap((id) => state.turn(id) ?? []);
  const said = saidInto([...earlier, turn], state.messages(turn.taskId));
  if (!state.team()) return said;
  const by = (message: Message) => state.speakerOf(message.id).person;
  return said.filter((each) => by(each) === by(said[0]!));
}

/** A message's words as they stand after another's: with its quotes, as a run is given them. */
function laterWords(state: StateView, message: Message): string {
  const { answers } = message;
  const asked = answers && state.request(answers.turnId, answers.requestId);
  if (asked !== undefined) return answerBody(asked, { text: message.text });
  return withRepliedPage(state, message, withQuotes(message.text, message.quotes));
}

/**
 * What goes again for the run the task's message `messageId` started, or why nothing does: refused
 * once it went, as long as that copy is there, so two presses anywhere make one run. A link taken back, or whose
 * task is gone or archived, is left out.
 */
export function goesAgain(
  state: StateView,
  task: Task,
  command: Command,
  messageId: unknown,
): Again | Extract<Decision, { refused: string }> {
  const turn = typeof messageId === "string" ? state.turnsOfMessage(messageId).at(-1) : undefined;
  const ended = turn?.status === "failed" || turn?.status === "stopped";
  if (turn === undefined || turn.taskId !== task.id || !ended) return { refused: NOT_THERE };
  const said = saidIntoRun(state, turn);
  const [first, ...later] = said;
  if (first === undefined) return { refused: NOT_THERE };
  if (!personCanSendAgain(state, turn.id) || !isTheirsToSend(state, command, first.id))
    return { refused: NOT_YOURS_AGAIN };
  if (state.sentAgain(first.id) !== undefined) return { refused: SENT_AGAIN };
  // Until that is known, the message may still get a run of its own.
  if (state.givingInto(turn.id)) return { refused: STILL_GIVING };
  // All of them at once, so that what one more message with them all needs is there.
  const ids = said.flatMap((message) => message.files.map((file) => file.id));
  const named = messageFiles(state, task.id, ids, { from: command.from, again: true });
  if ("refused" in named) return named;
  const { files } = named;
  const elsewhere = (state.bot(task.botId)?.worksOn ?? null) !== null;
  const tooMuch = elsewhere ? tooMuchToCarry(files) : undefined;
  if (tooMuch !== undefined) return { refused: TOO_MUCH_TO_CARRY[tooMuch] };
  const links = new Map<string, TaskLink>();
  for (const link of said.flatMap((message) => message.links))
    if (link.state === "open" && link.taskId !== task.id) links.set(link.taskId, link);
  const { quotes, replyTo } = first;
  return {
    body: [first.text, ...later.map((message) => laterWords(state, message))]
      .filter((words) => words.trim() !== "")
      .join("\n\n"),
    carries: {
      ...(files.length > 0 && { files }),
      ...(links.size > 0 && { links: [...links.values()] }),
      ...(quotes?.length && { quotes }),
    },
    ...(replyTo && state.message(replyTo.messageId) && { replyTo }),
  };
}
