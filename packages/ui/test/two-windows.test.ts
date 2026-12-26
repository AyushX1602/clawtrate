// Two windows open on one chat (#5866): what is typed in either is kept. They are two copies of the
// modules over one storage. A refused message goes through the real composer, where the other window
// is what it wrote in the storage. Every text is invented.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, storage } from "./rail-harness.ts";

setUpRailWorld();
beforeAll(() => {
  Object.defineProperty(globalThis.localStorage, "length", { get: () => storage.size });
  globalThis.localStorage.key = (at) => [...storage.keys()][at] ?? null;
});
beforeEach(() => storage.clear());

const SCOPE = "engine:e1";
const STAND_IN = "agent:sorrel:main";
const FROM = `${SCOPE}|${STAND_IN}`;
const CHAT = `${SCOPE}|t1`;
const WORDS = `clawtrate.draft.${CHAT}`;
const BOT = `clawtrate.draft-hand-to.${CHAT}`;
const ANSWERS = `clawtrate.draft-answers.${CHAT}`;
const JUNIPER = { botId: "juniper", name: "Juniper", insert: "@juniper" };
const KEY = "made-up-key-0123456789";

/** A window with the box of `key` drawn. */
async function openWindow(key = CHAT) {
  vi.resetModules();
  const [composer, drafts, handTo, secret, answers] = [
    await import("../src/Composer.tsx"),
    await import("../src/kept-drafts.ts"),
    await import("../src/hand-to.ts"),
    await import("../src/secret-draft.ts"),
    await import("../src/draft-answers.ts"),
  ];
  const open = () => {
    drafts.openDraft(key);
    return drafts.draftDrawn(key);
  };
  let leave = open();
  return {
    ...{ ...composer, ...drafts, ...handTo, ...answers },
    /** What the box shows. */
    box: () => drafts.readDraft(key),
    /** The box holds `words` now, also none, as once they were sent. */
    type: (words: string) => secret.writeWords(key, words, { answers: null }),
    typeSecret: (words: string) => secret.writeWords(key, words, { answers: "q1" }),
    choose: (bot: typeof JUNIPER | null) => handTo.writeDraftHandTo(key, bot),
    /** Whether a restart would end what is in the box. */
    alone: () => drafts.unkeptDrafts().has(key),
    leave: () => leave(),
    /** The chat is left and opened again. */
    reopen() {
      leave();
      leave = open();
    },
  };
}

it("#5866: a letter typed and erased in one window leaves the words another wrote there", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.type("Water the beds");
  b.type("x");
  expect([a.box(), b.box()]).toEqual(["Water the beds", "x"]);
  expect(storage.get(WORDS)).toBe("x\n\nWater the beds");
  b.type("");
  expect(storage.get(WORDS)).toBe("Water the beds");
  // Its box shows them once the chat is opened again.
  expect(b.box()).toBe("");
  b.reopen();
  expect(b.box()).toBe("Water the beds");
});

it("#5866: words typed in turns in two windows are both kept, each once and as typed last", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  for (const [first, then] of [
    ["Water", "Pick"],
    ["Water the", "Pick the"],
    ["Water the beds\n\nand the pots", "Pick the beans"],
  ] as const) {
    a.type(first);
    b.type(then);
    expect([a.box(), b.box()]).toEqual([first, then]);
    expect(storage.get(WORDS)).toBe(`${then}\n\n${first}`);
  }
  expect((await openWindow()).box()).toBe("Pick the beans\n\nWater the beds\n\nand the pots");
  // One is sent.
  a.type("");
  expect(storage.get(WORDS)).toBe("Pick the beans");
  b.type("Pick the beans today");
  expect(storage.get(WORDS)).toBe("Pick the beans today");
  b.type("");
  expect(storage.has(WORDS)).toBe(false);
});

it("#5866: one draft open in two windows and changed in both is kept as either has it", async () => {
  storage.set(WORDS, "Water the beds");
  const [a, b] = [await openWindow(), await openWindow()];
  a.type("Water the beds at dawn");
  b.type("Water the beds twice");
  expect(storage.get(WORDS)).toBe("Water the beds twice\n\nWater the beds at dawn");
  // Sent in one, what the other made of it stays.
  b.type("");
  expect(storage.get(WORDS)).toBe("Water the beds at dawn");
});

it("#5866: words for another bot than the other window's stay in their own box and never go under its bot", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  b.choose(JUNIPER);
  b.type("Prune the hedge");
  const kept = [...storage];
  a.type("Water the beds");
  a.choose(null);
  expect([...storage]).toEqual(kept);
  expect([a.box(), a.readDraftHandTo(CHAT), a.alone()]).toEqual(["Water the beds", null, true]);
  expect([b.box(), b.readDraftHandTo(CHAT), b.alone()]).toEqual([
    "Prune the hedge",
    JUNIPER,
    false,
  ]);
  a.type("");
  expect([...storage]).toEqual(kept);
  expect(a.alone()).toBe(false);
  // Once the other's went, there is a place for them.
  a.type("Water the beds");
  b.type("");
  b.choose(null);
  a.type("Water the beds today");
  expect([storage.get(WORDS), storage.has(BOT), a.alone()]).toEqual([
    "Water the beds today",
    false,
    false,
  ]);
});

it("#5866: a bot chosen over another window's words doesn't take them along", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.type("Water the beds");
  b.type("Prune");
  b.choose(JUNIPER);
  b.type("Prune the hedge");
  expect([storage.get(WORDS), storage.has(BOT)]).toEqual(["Water the beds", false]);
  expect([b.box(), b.readDraftHandTo(CHAT), b.alone()]).toEqual(["Prune the hedge", JUNIPER, true]);
  // For the same bot after all, they are kept with them.
  b.choose(null);
  expect([storage.get(WORDS), b.alone()]).toEqual(["Prune the hedge\n\nWater the beds", false]);
});

it("#5866: words for the same other bot are kept together, with that bot until both are gone", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  for (const [window, words] of [
    [a, "Water the beds"],
    [b, "Prune the hedge"],
  ] as const) {
    window.choose(JUNIPER);
    window.type(words);
  }
  expect(storage.get(WORDS)).toBe("Prune the hedge\n\nWater the beds");
  b.type("");
  b.choose(null);
  expect([storage.get(WORDS), JSON.parse(storage.get(BOT)!)]).toEqual(["Water the beds", JUNIPER]);
  a.type("");
  a.choose(null);
  expect([storage.has(WORDS), storage.has(BOT)]).toEqual([false, false]);
});

it("#5866: words the storage has no room to keep the bot of are not kept without it", async () => {
  const a = await openWindow();
  const { setItem } = globalThis.localStorage;
  globalThis.localStorage.setItem = (name, value) => {
    if (name === BOT) throw new Error("QuotaExceededError");
    setItem(name, value);
  };
  try {
    a.choose(JUNIPER);
    a.type("Prune the hedge");
    expect([storage.has(WORDS), a.alone()]).toEqual([false, true]);
  } finally {
    globalThis.localStorage.setItem = setItem;
  }
  a.reopen();
  expect([a.box(), a.readDraftHandTo(CHAT)]).toEqual(["Prune the hedge", JUNIPER]);
  a.type("Prune the hedge");
  expect([storage.get(WORDS), storage.has(BOT), a.alone()]).toEqual([
    "Prune the hedge",
    true,
    false,
  ]);
});

it("#5866: a secret answer is neither kept beside another window's words nor shown there", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.type("Water the beds");
  b.typeSecret(KEY);
  a.type("Water the beds today");
  b.typeSecret(`${KEY}!`);
  expect([a.box(), b.box()]).toEqual(["Water the beds today", `${KEY}!`]);
  expect(JSON.stringify([...storage])).not.toContain(KEY);
  a.reopen();
  expect([a.box(), (await openWindow()).box()]).toEqual([
    "Water the beds today",
    "Water the beds today",
  ]);
  b.type("");
  expect(storage.get(WORDS)).toBe("Water the beds today");
});

const PLACE = { gatewayId: "e1", taskKey: "t1" };
/** A waiting message is taken back into the chat's draft. */
const takeBack = (window: Awaited<ReturnType<typeof openWindow>>, text: string) =>
  window.keepTakenBack(SCOPE, PLACE, { id: "m1", text } as never, { text, attachments: [] });

it("#5866: words a window only showed are there still when the storage can't be read", async () => {
  for (const drawn of [true, false]) {
    storage.clear();
    storage.set(WORDS, "Water the beds");
    const a = await openWindow();
    if (!drawn) a.leave();
    const { getItem } = globalThis.localStorage;
    globalThis.localStorage.getItem = () => {
      throw new Error("SecurityError");
    };
    try {
      expect(a.latestDraft(CHAT)).toBe("Water the beds");
      takeBack(a, "Pick the beans");
      // What is there can't be told, so nothing is written over it.
      expect([storage.get(WORDS), a.alone()]).toEqual(["Water the beds", true]);
    } finally {
      globalThis.localStorage.getItem = getItem;
    }
    const all = "Pick the beans\n\nWater the beds";
    expect(a.box()).toBe(all);
    a.storeAgain(CHAT, PLACE);
    expect([storage.get(WORDS), a.alone()]).toEqual([all, false]);
  }
});

it("#5866: a message taken back into a closed chat stands over what another window wrote there, and brings nothing back that it sent", async () => {
  const [a, b] = [await openWindow(), await openWindow()];
  a.type("Water the beds");
  a.leave();
  b.reopen();
  b.type("");
  b.type("Pick the beans");
  takeBack(a, "Prune the hedge");
  expect(storage.get(WORDS)).toBe("Prune the hedge\n\nPick the beans");
  expect(b.box()).toBe("Pick the beans");
});

it("#5866: words of two windows are a message unless both answer the same question", async () => {
  for (const [question, kept] of [
    ["q1", "q1"],
    [null, undefined],
    ["q2", undefined],
  ] as const) {
    storage.clear();
    const [a, b] = [await openWindow(), await openWindow()];
    a.boxEmptied(CHAT, "q1");
    b.boxEmptied(CHAT, question);
    a.type("The north one");
    a.boxBegun(CHAT);
    expect(storage.get(ANSWERS)).toBe("q1");
    b.type("The fern");
    b.boxBegun(CHAT);
    expect(storage.get(ANSWERS)).toBe(kept);
    // In its own box each is what it was.
    expect([a.draftAnswers(CHAT), b.draftAnswers(CHAT)]).toEqual(["q1", question]);
    b.type("");
    b.boxEmptied(CHAT, question);
    expect([storage.get(WORDS), storage.get(ANSWERS)]).toEqual(["The north one", kept]);
  }
});

it("#5866: a new bot's words for another bot stay where they are as the other window's go to the conversation", async () => {
  const [a, b] = [await openWindow(FROM), await openWindow(FROM)];
  b.choose(JUNIPER);
  b.type("Prune the hedge");
  a.type("Water the beds");
  expect(a.followDraft(SCOPE, "e1", STAND_IN, "t1")).toBe(true);
  expect([storage.get(WORDS), storage.has(BOT)]).toEqual(["Water the beds", false]);
  const [words, bot] = ["", "-hand-to"].map((part) =>
    storage.get(`clawtrate.draft${part}.${FROM}`),
  );
  expect([words, JSON.parse(bot!)]).toEqual(["Prune the hedge", JUNIPER]);
  b.followDraft(SCOPE, "e1", STAND_IN, "t1");
  expect(storage.get(WORDS)).toMatch(/^Water the beds\n\n.*Prune the hedge$/);
});

const none = () => {};
/** The real composer of the chat, on a bridge that never answers a message until it refuses it. */
async function composer() {
  const connection = {
    ...{ ...initialState.connection, status: "connected", engine: true, gatewayId: "e1" },
    ...{ canAnswer: true, canOperate: true, target: 1, connectedAt: 9 },
  };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  let refuse = (_: Error) => {};
  const sent: string[] = [];
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    invoke(command: BridgeCommand) {
      if (command.type !== "sendMessage")
        return Promise.resolve(command.type === "listArchived" ? { tasks: [], more: false } : null);
      sent.push(command.text);
      return new Promise((_, no) => (refuse = no));
    },
  } as unknown as ClawtrateBridge;
  const transcript = { items: [], runs: [], outbox: [], questions: [], pendingCards: [] };
  const draw = () => {
    const box = createElement(Composer, {
      ...{ bot: { id: "ada", name: "Ada" }, gateway: SCOPE, gatewayId: "e1", taskKey: "t1" },
      ...{ transcript, connected: true, canAnswer: true, notesHost: {}, notices: [] },
      ...{ needsYou: null, limits: null, focusRef: { current: null }, onNotice: none },
      ...{ onReview: none, onDismissNotice: none, onClearNotices: none, onAnnounce: none },
    } as unknown as ComponentProps<typeof Composer>);
    const links = { engine: true, gatewayId: "e1", tasks: [], open: none, bot: () => null };
    const children = createElement(ThreadLinksContext.Provider, { value: links as never }, box);
    return createElement(BridgeProvider, { bridge, children });
  };
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));
  let tree!: ReturnType<typeof create>;
  const open = async () => {
    await act(() => void (tree = create(draw())));
    await settle();
  };
  await open();
  type Field = Record<"onChange" | "onKeyDown", (event: unknown) => void> & { value: string };
  const field = () =>
    tree.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === "composer-input",
    )[0]!.props as unknown as Field;
  return {
    ...{ open, sent },
    value: () => field().value,
    async send(value: string) {
      const nativeEvent = { inputType: "insertText" };
      const target = { value, selectionStart: value.length };
      await act(() => field().onChange({ target, nativeEvent }));
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(() => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
      await settle();
    },
    async refuse() {
      refuse(new Error("Not now."));
      await settle();
    },
    close: () => act(() => tree.unmount()),
  };
}

it("#5866: a refused message is back in its box alone, and kept over what another window wrote meanwhile", async () => {
  const on = await composer();
  await on.send("Water the beds");
  expect([on.sent, on.value()]).toEqual([["Water the beds"], ""]);
  storage.set(WORDS, "Pick the beans");
  await on.refuse();
  expect(on.value()).toBe("Water the beds");
  expect(storage.get(WORDS)).toBe("Water the beds\n\nPick the beans");
  await on.close();
  await on.open();
  expect(on.value()).toBe("Water the beds\n\nPick the beans");
  await on.close();
});

it("#5866: a message refused after its chat was left stands over what another window wrote there", async () => {
  const on = await composer();
  await on.send("Water the pots");
  await on.close();
  storage.set(WORDS, "Pick the beans");
  await on.refuse();
  expect(storage.get(WORDS)).toBe("Water the pots\nPick the beans");
  await on.open();
  expect(on.value()).toBe("Water the pots\nPick the beans");
  await on.close();
});
