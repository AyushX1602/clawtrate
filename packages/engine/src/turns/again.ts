// Try again on a run that failed: everything the person said into it goes once more, in order, as one
// new message with a run of its own (`message.send` with `again`, `message.at-reset`). What goes is
// what the record holds of each message now. The first one's quotes and reply stay fields of the new
// message; a later one's stand in its words, where they were said.
import type { Command, Decision, Message, StateView, Task, TaskLink, Turn } from "../types.ts";
import type { MessageQuote, MessageReply } from "../wire/frames.ts";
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

const quotedLines = (heading: string, words: string) =>
  `> ${heading}:\n> ${words.replaceAll("\n", "\n> ")}`;

/** A message's words as they stand after another's: with its quotes, and what it replies to. */
function laterWords(state: StateView, message: Message): string {
  const { answers, replyTo } = message;
  const asked = answers && state.request(answers.turnId, answers.requestId);
  if (asked !== undefined) return answerBody(asked, { text: message.text });
  const quoted = withQuotes(message.text, message.quotes);
  const words = withRepliedPage(state, message, quoted);
  if (replyTo === undefined || words !== quoted) return words;
  const heading = `Replying to ${replyTo.from ?? "my own message"}`;
  return [quotedLines(heading, replyTo.text), quoted].filter(Boolean).join("\n\n");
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
  const files: NamedFile[] = [];
  for (const message of said) {
    const ids = message.files.map((file) => file.id);
    const named = messageFiles(state, task.id, ids, { from: command.from });
    if ("refused" in named) return named;
    files.push(...named.files);
  }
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
