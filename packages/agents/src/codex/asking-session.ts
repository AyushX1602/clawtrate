// The session of a bot that asks before changes. Codex's settings and hooks are read before every
// message: when the person changed what Codex has to be started with to ask, the same conversation
// goes on in a Codex started anew, and only then is the message given.

import type {
  AgentEvent,
  AgentSession,
  RequestAnswer,
  SessionEvent,
  SteerInput,
  TurnInput,
} from "../adapter.ts";
import type { CodexSession } from "./session.ts";

/** Opens the conversation `resume`, or a new one, as the session was opened. */
export type OpenAnew = (resume: string | undefined, signal: AbortSignal) => Promise<CodexSession>;

export class AskingSession implements AgentSession {
  #session: CodexSession;
  readonly #openAnew: OpenAnew;
  /** The conversation the session was asked to go on with. */
  #resume: string | undefined;
  #state: SessionEvent | undefined;
  readonly #listeners = new Map<(event: AgentEvent) => void, () => void>();
  /** Aborted by a Stop while a message's settings are read, or its Codex starts anew. */
  #starting: AbortController | undefined;
  readonly #closed = new AbortController();

  constructor(session: CodexSession, resume: string | undefined, openAnew: OpenAnew) {
    this.#session = session;
    this.#resume = resume;
    this.#openAnew = openAnew;
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#follow(listener);
    return () => {
      this.#listeners.get(listener)?.();
      this.#listeners.delete(listener);
    };
  }

  #follow(listener: (event: AgentEvent) => void) {
    this.#listeners.set(listener, () => {});
    const stop = this.#session.subscribe((event) => {
      if (event.type === "session") this.#state = event;
      listener(event);
    });
    this.#listeners.set(listener, stop);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#starting) throw new Error("a turn is still starting");
    const { signal } = (this.#starting = new AbortController());
    let open = true;
    try {
      if (!(await this.#session.stillAsks()) && !signal.aborted)
        open = await this.#startAnew(signal);
    } finally {
      this.#starting = undefined;
    }
    if (signal.aborted) {
      this.#tell({ type: "turn_ended", turnId: input.turnId, outcome: "stopped" });
      // Its Codex was ended to start anew: the next message opens the conversation again.
      if (!open) this.#tell({ ...this.#state, type: "session", status: "closed" });
      return;
    }
    await this.#session.startTurn(input);
    this.#resume = this.#session.conversation;
  }

  /**
   * The conversation goes on in another Codex once the one before has ended. A Stop ends the wait
   * for either at once, and false says the session is closed then, with nothing given.
   */
  async #startAnew(stop: AbortSignal): Promise<boolean> {
    const before = this.#session;
    for (const unfollow of this.#listeners.values()) unfollow();
    const off = AbortSignal.any([this.#closed.signal, stop]);
    const cut = new Promise<void>((resolve) => off.addEventListener("abort", () => resolve()));
    try {
      await before.close();
      await Promise.race([before.ended(), cut]);
      off.throwIfAborted();
      const after = await this.#openAnew(this.#resume, off);
      if (off.aborted) await after.close();
      off.throwIfAborted();
      this.#session = after;
    } catch (error) {
      // Its turn is said stopped before the session closed, which would end it as failed.
      if (stop.aborted) return false;
      this.#tell({ ...this.#state, type: "session", status: "closed" });
      throw error;
    }
    for (const listener of [...this.#listeners.keys()]) this.#follow(listener);
    return true;
  }

  #tell(event: AgentEvent) {
    for (const listener of [...this.#listeners.keys()]) listener(event);
  }

  steerTurn(input: SteerInput): Promise<void> {
    return this.#session.steerTurn(input);
  }

  async interruptTurn(): Promise<void> {
    if (this.#starting) this.#starting.abort();
    else await this.#session.interruptTurn();
  }

  respond(input: { readonly requestId: string; readonly answer: RequestAnswer }): Promise<void> {
    return this.#session.respond(input);
  }

  async close(): Promise<void> {
    this.#closed.abort();
    await this.#session.close();
  }
}
