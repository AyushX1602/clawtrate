// A message at Discord, from what a person types to what they see: `chat-both-ends.ts`.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { soon } from "../../engine/test/chat-service-stand-in.ts";
import { EngineRoom } from "../src/engine-room.ts";
import { LINES } from "../src/words.ts";
import { ANSWER, MINUTE, talks, WRITTEN } from "./chat-both-ends.ts";
import { bothEnds, type Ends } from "./chat-ends.ts";

talks(WRITTEN);

it("#5896: a Discord mention deleted while its thread opens starts no run", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  const { gateway } = ends.server;
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const thread = Promise.withResolvers<void>();
  const deleted = vi.spyOn(EngineRoom.prototype, "takeBack");
  try {
    gateway.next.push(thread.promise);
    await person.types("Is the light on?", "channel");
    await soon(() => expect(gateway.next).toEqual([]));
    await person.deletes!();
    await soon(() => expect(deleted).toHaveBeenCalledOnce());
    await deleted.mock.results[0]!.value;
  } finally {
    deleted.mockRestore();
    thread.resolve();
  }
  await ends.quiet();
  expect(ends.given).toEqual([]);
  expect(ends.world.waiting()).toEqual([]);
  expect(person.sees("channel")).toEqual(before);
});

describe("a working line at Discord that the service never heard back about", () => {
  const { at, own, ready, working } = WRITTEN;
  type Turn = Ends["server"]["gateway"]["next"][number];
  /** A question whose working line `turn` happens to, with a bot that waits to answer. */
  const asks = async (where: "own" | "channel", turn: Turn) => {
    const ends = await bothEnds();
    const person = at(ends);
    const { gateway } = ends.server;
    const release = ends.holds(ANSWER);
    await ends.link(person, where);
    const before = person.sees(where);
    // In a channel the thread is opened first.
    if (where === "channel") gateway.next.push(null);
    gateway.next.push(turn);
    await person.types("Is the light on?", where);
    await soon(() => expect(gateway.next).toEqual([]));
    await soon(() => expect(ends.given).toHaveLength(1));
    const sees = (lines: string[]) =>
      soon(() => expect(person.sees(where).toSorted()).toEqual([...before, ...lines].toSorted()));
    /** The bot answers, and that or its card is all that stands there, also later. */
    const answers = async () => {
      release();
      const answer = where === "own" ? [own(ANSWER)] : ready!;
      await sees(answer);
      await ends.quiet();
      await ends.passes(5 * MINUTE);
      expect(person.sees(where).toSorted()).toEqual([...before, ...answer].toSorted());
    };
    const restarts = async () => {
      await ends.world.restart();
      for (const reachable of [false, true])
        await soon(() => expect(ends.engine.links()?.reachable).toBe(reachable));
      await soon(() => expect(ends.server.opened.at(-1)?.readyState).toBe(WebSocket.OPEN));
    };
    return { answers, ends, gateway, restarts, sees };
  };
  const held = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    onTestFinished(() => resolve());
    return { promise, resolve };
  };

  it.each(["own", "channel"] as const)(
    "#4187: the service stops while Discord's answer to the line is on its way, and only the bot's answer stands there (%s)",
    async (where) => {
      const { promise, resolve } = held();
      const { answers, restarts, sees } = await asks(where, promise);
      await sees(working[where]);
      await restarts();
      resolve();
      await answers();
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: Discord's answer to the line is lost, and only the bot's answer stands there (%s)",
    async (where) => {
      const { answers, sees } = await asks(where, "taken-and-gone");
      await sees(working[where]);
      await answers();
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: a line that never arrived leaves nothing beside the bot's answer (%s)",
    async (where) => {
      const { answers, gateway, sees } = await asks(where, "drop");
      await sees([]);
      await answers();
      // Asked for once more, with nobody's name.
      const lines = gateway.asked.filter(({ body }) => body.content === LINES.serverWorking());
      expect(lines).toHaveLength(1);
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: in a long run the line is found while Discord still knows it, and goes with the bot's answer (%s)",
    async (where) => {
      const { promise, resolve } = held();
      const { answers, ends, gateway, restarts, sees } = await asks(where, promise);
      await sees(working[where]);
      await restarts();
      resolve();
      await ends.passes(MINUTE + 1_000);
      gateway.forgets();
      await ends.passes(5 * MINUTE);
      await sees(working[where]);
      await answers();
    },
  );
});

/** All that stands in the channel and its threads, in no order: the two aren't one place. */
const stands = (person: ReturnType<typeof WRITTEN.at>, lines: string[]) =>
  soon(() => expect(person.sees("channel").toSorted()).toEqual(lines.toSorted()));

it("#5897: a new chat by mention shows only a fixed confirmation in the thread", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  await person.types("new chat", "channel");
  await stands(person, [...before, LINES.serverNewChat()]);
  await ends.quiet();
  expect(ends.given).toEqual([]);
});

it("#5897: when Discord refuses thread writes the answer waits in Clawtrate and only the permission notice appears", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const release = ends.holds(ANSWER);
  const { gateway } = ends.server;
  const denied = () => new Response("{}", { status: 403 });
  gateway.next.push(null, denied(), null, denied(), denied());
  await person.types("Is the light on?", "channel");
  const only = [...before, LINES.noThreadWrite()];
  await stands(person, only);
  release();
  await soon(() => expect(gateway.next).toEqual([]));
  await ends.world.host.settled();
  expect(await ends.engine.waiting()).toMatchObject([{ reply: { text: ANSWER } }]);
  await stands(person, only);
});

it("#5897: a mention still gets a card and Post after sixteen quiet minutes", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const release = ends.holds(ANSWER);
  await person.types("Is the light on?", "channel");
  await soon(() => expect(ends.given).toHaveLength(1));
  await ends.passes(16 * MINUTE);
  await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
  release();
  await stands(person, [...before, ...WRITTEN.ready!]);
  await person.presses("See it", "channel");
  await stands(person, [...before, ...WRITTEN.card(ANSWER)]);
  await person.presses("Post", "channel");
  await stands(person, [...before, ANSWER]);
});
