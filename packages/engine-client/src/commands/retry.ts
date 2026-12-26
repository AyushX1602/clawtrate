// Sending a person's message again on the engine: a turn that failed (Try again), and a message
// whose turn never started, sent again and the copy that never ran removed so the conversation
// keeps one row. Each is one new `message.send`: the engine sends all the person said into that run
// from its own record (`again`), and one press, or one on each of two devices, sends once. An engine
// from before that is sent the first message's words, links and files, the files by the ids it holds
// them under. Nothing is read back or put again.
import { unsureSend, type BridgeCommand, type RunRawRead } from "@clawtrate/core";
import { saidInto, type Message } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { briefOf } from "../fold/transcript.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { botOf, checkedLinks } from "./links.ts";

/** A message to send again that is no longer in the task, or whose turn did start. */
export const NOT_TO_RETRY = "That message is no longer available to retry.";

/** A copy sent; `kept` the engine's refusal to remove the one that never ran, `failed` a removal
 * that didn't go: either way the copy has gone out, so the press is never sent again. */
type Retried = { messageId: string; kept?: EngineRefusal; failed?: unknown };

/** The sends again under way, or whose outcome is unknown, by the message they send again. */
const retries = new WeakMap<EngineClient, Map<string, Promise<Retried>>>();
/**
 * The sends again answered, by the message they sent again: by its id, as the record holds another
 * object for it after each change to it and each time the task is read again. Each stands for as
 * long as the client says that message went again (`wasSentAgain`).
 */
const answered = new WeakMap<EngineClient, Map<string, Retried>>();

/** One press, one send: `message` is the one the client's record holds. */
function once(
  client: EngineClient,
  key: string,
  message: Message,
  send: () => Promise<Retried>,
): Promise<Retried> {
  const id = `${key}:${message.id}`;
  let ended = answered.get(client);
  if (ended === undefined) answered.set(client, (ended = new Map()));
  const done = ended.get(id);
  if (done !== undefined && client.wasSentAgain(message.id)) return Promise.resolve(done);
  let held = retries.get(client);
  if (held === undefined) retries.set(client, (held = new Map()));
  const known = held.get(id);
  if (known !== undefined) return known;
  // Only a press that sent nothing may be pressed again: one whose send may have gone out answers
  // as it did, and is never sent twice.
  const sent = send().then(
    (retried) => {
      ended.set(id, retried);
      client.keepSentAgain(key, message.id, retried.messageId);
      held.delete(id);
      return retried;
    },
    (error: unknown) => {
      if (!(error instanceof OutcomeUnknownError || unsureSend(error))) held.delete(id);
      throw error;
    },
  );
  held.set(id, sent);
  return sent;
}

/** The person's message `id` in the task. */
function personMessage(viewer: Viewer, key: string, id: string): Message {
  const record = viewer.client.record(key);
  const message = record?.messages.find((each) => each.id === id);
  // Only the person's own: a check-in's words, another bot's, or the brief its bot started the task
  // with are never sent again as theirs.
  const own =
    message?.role === "person" &&
    message.checkInId === null &&
    message.fromBot === null &&
    briefOf(record!) !== id;
  if (message === undefined || !own) throw new Error(NOT_TO_RETRY);
  return message;
}

/** The message that sent `message` again, from any device, once the task's record holds it. */
const copyOf = (client: EngineClient, key: string, message: Message): string | undefined =>
  client.record(key)?.messages.find((each) => each.again === message.id)?.id;

/** What the engine sends again for `message` from its record; undefined when it is sent from here. */
function saidWith(client: EngineClient, key: string, message: Message): Message[] | undefined {
  const record = client.record(key);
  if (client.state.connection.sendsRunAgain !== true || record === undefined) return undefined;
  const attempts = record.turns.filter((turn) => turn.messageId === message.id);
  const status = attempts.at(-1)?.status;
  return status === "failed" || status === "stopped"
    ? saidInto(attempts, record.messages)
    : undefined;
}

/**
 * All the person said into the run of `message`, as one new message. It gets a run of its own, so it
 * waits for one that is going on and never joins it. Sent already, from here or another device, it
 * is that message. A file the engine no longer holds refuses the whole send, in its words.
 */
async function sendCopy(
  client: EngineClient,
  key: string,
  message: Message,
  past?: true,
): Promise<string> {
  const known = copyOf(client, key, message);
  if (known !== undefined) return known;
  const said = saidWith(client, key, message);
  try {
    return await sendRow(client, key, message, said, past);
  } catch (error) {
    const copy = error instanceof EngineRefusal ? copyOf(client, key, message) : undefined;
    if (copy === undefined) throw error;
    return copy;
  }
}

/** Sends it, with its row in the outbox meanwhile. `said`: the messages the engine sends as one. */
function sendRow(
  client: EngineClient,
  key: string,
  message: Message,
  said: Message[] | undefined,
  past?: true,
): Promise<string> {
  const given = (said ?? [message]).flatMap((each) => each.files);
  const attachments = given.map((file) => ({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
  }));
  const files = given.map((file) => ({ fileId: file.id }));
  const words = (said ?? [message])
    .map((each) => each.text)
    .filter((text) => text.trim() !== "")
    .join("\n\n");
  const answered = message.replyTo?.messageId;
  // An engine from before takes no `queue`: there the engine decides, as it always has.
  const queue = client.state.connection.queueSends === true;
  return client.sending(
    key,
    {
      text: words,
      attachments,
      files,
      quotes: message.quotes,
      ...(answered && { replyToId: answered }),
      ...(queue && { queue: true as const }),
    },
    async (outgoing) => {
      const own = {
        ...(queue && !outgoing.now && { queue: true as const }),
        ...(past && { pastWeekLimit: true as const }),
      };
      if (said !== undefined) {
        const payload = { taskId: key, again: message.id, ...own };
        return (await client.command("message.send", payload, outgoing)).made[0]!;
      }
      // A link the person took back stays taken back.
      const keys = message.links
        .filter((link) => link.state !== "unlinked")
        .map((link) => link.taskId);
      const links = await checkedLinks(client, botOf(client, key), keys);
      const payload = {
        taskId: key,
        text: message.text,
        ...(message.quotes?.length && { quotes: message.quotes }),
        ...(message.files.length === 0 ? {} : { files: message.files.map((file) => file.id) }),
        ...(answered !== undefined && { replyTo: answered }),
        ...links,
        ...own,
      };
      const { made } = await client.command("message.send", payload, outgoing);
      return made[0]!;
    },
  );
}

/**
 * The message of a turn of the task that failed or was stopped. Whether its agent's program ever had
 * it is the engine's to say: `message.delete` removes only one it never had.
 */
function endedTurnsMessage(viewer: Viewer, key: string, runId: string): Message {
  const turn = viewer.client.record(key)?.turns.find((each) => each.id === runId);
  if (turn === undefined || (turn.status !== "failed" && turn.status !== "stopped")) {
    throw new Error(NOT_TO_RETRY);
  }
  return personMessage(viewer, key, turn.messageId);
}

const sendAgain = (viewer: Viewer, key: string, messageId: string, past?: true) => {
  const message = personMessage(viewer, key, messageId);
  return once(viewer.client, key, message, async () => ({
    messageId: await sendCopy(viewer.client, key, message, past),
  }));
};

/** The command a not-run card sends: its type is one of two, so it is typed here whole. */
type NotRun = Extract<BridgeCommand, { type: "retryNotRun" | "dismissNotRun" }>;

/**
 * Sent again, then the copy that never ran removed; when the engine keeps it, both rows stay and
 * the engine's words say why.
 */
async function retryNotRun(command: NotRun, viewer: Viewer): Promise<void> {
  if (command.stamp !== undefined) heldTo(viewer.client, command.stamp);
  const key = viewer.mine(command.key);
  const message = endedTurnsMessage(viewer, key, command.runId);
  const { client } = viewer;
  const retried = await once(client, key, message, async () => {
    const messageId = await sendCopy(client, key, message, command.pastWeekLimit);
    try {
      await client.command("message.delete", { messageId: message.id });
      return { messageId };
    } catch (error) {
      // Another device sent it and removed this one.
      const gone = !client.record(key)?.messages.some((each) => each.id === message.id);
      if (error instanceof EngineRefusal && gone) return { messageId };
      return error instanceof EngineRefusal
        ? { messageId, kept: error }
        : { messageId, failed: error };
    }
  });
  if (retried.kept !== undefined) throw new Error(retried.kept.reason);
  if (retried.failed !== undefined) throw retried.failed;
}

/** Its card put away on this device: the message stays, with its files and links. */
async function dismissNotRun(): Promise<void> {}

export const RETRY_COMMANDS = {
  async sendAgain(command, viewer) {
    const key = viewer.mine(command.key);
    const { messageId, pastWeekLimit } = command;
    return { messageId: (await sendAgain(viewer, key, messageId, pastWeekLimit)).messageId };
  },
  async sendAtReset(command, viewer) {
    const taskId = viewer.mine(command.key);
    const { runId: turnId, cancel } = command;
    if (cancel) await viewer.client.command("turn.retry.cancel", { turnId });
    else await viewer.client.command("message.at-reset", { taskId, turnId });
  },
  async retryMessage(command, viewer) {
    const key = viewer.mine(command.key);
    await sendAgain(viewer, key, command.messageId);
  },
  // A command of two types is never its own in `Handlers`' table: each is answered as it is.
  retryNotRun: retryNotRun as unknown as NonNullable<Handlers["retryNotRun"]>,
  dismissNotRun: dismissNotRun as unknown as NonNullable<Handlers["dismissNotRun"]>,
  /** The engine keeps a failed turn's sentence, never its program's raw output. */
  async readRunRaw(command, viewer): Promise<RunRawRead> {
    viewer.mine(command.key);
    return { status: "not-kept", holds: null };
  },
} satisfies Handlers;
