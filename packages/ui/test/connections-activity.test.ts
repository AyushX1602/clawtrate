// Settings › Connections › Activity, with a stand-in for the engine's answers. No account is real.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GoogleAccount,
  type GoogleActivity,
  type GoogleSendActivity,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { MAIL_NOT_CONFIRMED } from "../src/cards/mail-words.ts";
import { ActivityPage } from "../src/connections/ActivityPage.tsx";
import { noAccountWords, useConnectionsSection } from "../src/connections/Connections.tsx";
import { ACCESS_WORDS as W } from "../src/connections/words.ts";
import { clockTime } from "../src/format.ts";
import { setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Instance; toJSON(): unknown; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

const PIP = { id: "pip", name: "Pip", permissions: "ask" } as Bot;
const DESK: GoogleAccount = {
  ...{ id: "account-desk", address: "desk@example.com", state: "connected", confirmed: true },
  ...{ offered: ["read"], grantsKnown: true, bots: [] },
};

let opened: { unmount(): void } | undefined;
afterEach(async () => {
  await act(() => opened?.unmount());
  opened = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  { service: "slack", google: true, accounts: [] },
  { service: "discord", google: true, accounts: [] },
  { service: "slack", google: false, accounts: [] },
  { service: "discord", google: false, accounts: [DESK] },
] as const)(
  "#5881: Activity opens for a Google offer or account alongside $service (offer $google)",
  async ({ service, google, accounts }) => {
    const state: ClawtrateState = {
      ...initialState,
      bots: [PIP],
      connection: {
        ...initialState.connection,
        status: "connected",
        engine: true,
        unknownAccounts: true,
        ...(google && { google: { groups: ["calendar"], disconnect: true } }),
      },
      connections: { reviewed: 1, accounts: [...accounts] },
      serviceLinks: {
        reviewed: 1,
        offered: [service],
        reachable: true,
        links: [],
        cannotLink: [],
        linking: null,
      },
    };
    const bridge = {
      info: { kind: "desktop", version: "1.0.0" },
      getState: () => state,
      subscribe: () => () => {},
      invoke: async (command: BridgeCommand) =>
        command.type === "listDeletedBots" ? { bots: [], wait: false } : [],
    } as unknown as ClawtrateBridge;
    function Section() {
      const { title, back, actions, body } = useConnectionsSection({
        bots: state.bots,
        back: null,
        announce: () => {},
        shown: true,
        asked: null,
        engine: undefined,
        openUpdates: () => {},
        notYet: false,
        t3Code: { row: null, missingOn: null },
        openBot: null,
      });
      return createElement(Fragment, null, createElement("h3", null, title), back, actions, body);
    }
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: createElement(Section) }));
    });
    opened = tree;
    const activity = () => tree.root.findAllByProps({ "data-page": "activity" });
    const title = () => textOf(tree.root.findAll((node) => node.type === "h3")[0]!);
    if (!google && !accounts.length) {
      expect(activity()).toHaveLength(0);
      return;
    }
    const press = (button: Instance) => act(() => (button.props.onClick as () => void)());
    await press(activity()[0]!);
    expect(title()).toBe("Activity");
    expect(tree.root.findAllByProps({ "data-testid": "activity-empty" })).toHaveLength(1);
    await press(tree.root.findAllByProps({ "aria-label": "Back to Connections" })[0]!);
    expect(title()).toBe("Connections");
    expect(activity()).toHaveLength(1);
  },
);

/** The page as in a window, and the accounts it asked about; an older engine refuses to be asked. */
async function page(
  unknownAccounts: boolean,
  accounts: GoogleAccount[],
  sends: Omit<GoogleSendActivity, "at">[] = [],
) {
  // The one thing a face looks for: its keyframes, there already.
  vi.stubGlobal("document", { getElementById: () => ({}) });
  const connection = { ...initialState.connection, status: "connected", engine: true };
  const state = {
    ...{ ...initialState, bots: [PIP] },
    connection: { ...connection, unknownAccounts },
  } as ClawtrateState;
  const asked = new Set<string | null>();
  const at = Date.now();
  const tried: GoogleActivity = {
    ...{ id: 1, at, botId: "pip", botName: "Pip", ability: "read", outcome: "blocked" },
  };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type !== "readGoogleActivity" && command.type !== "readGoogleSendActivity")
        throw new Error(command.type);
      asked.add(command.connectionId);
      if (command.connectionId !== null)
        return command.type === "readGoogleActivity" ? [] : sends.map((each) => ({ ...each, at }));
      if (!unknownAccounts) throw new Error("This isn't available yet.");
      return command.type === "readGoogleActivity" ? [tried] : [];
    },
  } as unknown as ClawtrateBridge;
  const children = createElement(ActivityPage, {
    ...{ bots: [PIP], accounts, filter: null, shown: true, announce: () => {} },
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
  opened = tree;
  return { asked: [...asked], shown: JSON.stringify(tree.toJSON()) };
}

for (const accounts of [[DESK], []]) {
  const having = accounts.length > 0 ? "with an account" : "with no account";
  it(`#4249: ${having}, Activity on an engine from before says there was none today, with no error`, async () => {
    const { asked, shown } = await page(false, accounts);
    expect(asked).toEqual(accounts.map(({ id }) => id));
    expect(shown).toContain(W.noActivity);
    for (const none of [W.tryAgain, W.notConnected, W.notConnectedIn, W.loading])
      expect(shown).not.toContain(none);
  });

  it(`#4249: ${having}, Activity lists a try on an account that isn't connected`, async () => {
    const { asked, shown } = await page(true, accounts);
    expect(asked).toEqual([...accounts.map(({ id }) => id), null]);
    expect(shown).toContain(W.notConnected);
    expect(shown).not.toContain(W.noActivity);
  });
}

it("#4177: Activity says an email may have gone as its card does, and a refused press as its device's, not the bot's", async () => {
  const email = { botId: "pip", botName: "Pip", ability: "send" as const };
  const { shown } = await page(
    false,
    [DESK],
    [
      { ...email, id: 2, outcome: "failed", unconfirmed: true },
      { ...email, id: 1, outcome: "blocked", pressedBy: { device: "Kitchen iPad" } },
    ],
  );
  expect(shown).toContain("Pip · Send email");
  expect(shown).toContain(MAIL_NOT_CONFIRMED.title);
  expect(shown).toContain(MAIL_NOT_CONFIRMED.line);
  expect(shown).not.toContain("Failed");
  expect(shown).toContain("Kitchen iPad · Send Pip's email");
  // The bot's own try is the one row under its name.
  expect(shown.split("Pip · Send email")).toHaveLength(2);
});

/**
 * The page open at 2:36 in the afternoon, on a clock the test moves. `answers` says what each read
 * comes to: the attempts, or a wait for them; it may throw.
 */
async function open(
  answers: (id: string, since: number) => GoogleActivity[] | Promise<GoogleActivity[]>,
  { start = new Date(2026, 11, 26, 14, 36), accounts = [DESK] } = {},
) {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("document", { getElementById: () => ({}) });
  let state = {
    ...{ ...initialState, bots: [PIP] },
    connection: { ...initialState.connection, status: "connected", engine: true, hello: 1 },
  } as ClawtrateState;
  const heard = new Set<() => void>();
  const said: string[] = [];
  const reads: string[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (hear: () => void) => {
      heard.add(hear);
      return () => heard.delete(hear);
    },
    invoke: async (command: BridgeCommand) => {
      if (command.type === "readGoogleSendActivity") return [];
      if (command.type !== "readGoogleActivity") throw new Error(command.type);
      reads.push(command.connectionId!);
      return answers(command.connectionId!, command.since);
    },
  } as unknown as ClawtrateBridge;
  const page = (props: object = {}) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ActivityPage, {
        ...{ bots: [PIP], accounts, filter: null, shown: true },
        announce: (text: string) => void said.push(text),
        ...props,
      }),
    });
  let tree!: ReturnType<typeof create> & { update(element: unknown): void };
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  await act(async () => {
    tree = create(page()) as typeof tree;
  });
  await pass(0);
  opened = tree;
  const button = () => tree.root.findAll((node) => node.type === "button").at(-1);
  return {
    pass,
    reads,
    said,
    shown: () => JSON.stringify(tree.toJSON()),
    button,
    press: () => act(async () => void (button()!.props.onClick as () => void)()),
    change: (props: object) => act(async () => tree.update(page(props))),
    hello: () =>
      act(async () => {
        state = { ...state, connection: { ...state.connection, hello: 2 } };
        for (const hear of heard) hear();
      }),
  };
}

const TRY = { botId: "pip", botName: "Pip", ability: "read" } as const;
const HALF_MINUTE = 30_000;

it("#6358: Activity reads again every half minute while it is open, and says when it last did", async () => {
  let rows: GoogleActivity[] = [];
  const at = new Date(2026, 11, 26, 14, 36).getTime();
  const page = await open(() => rows);
  expect(page.shown()).toContain(W.noActivity);
  expect(page.shown()).toContain(W.updatedAt(clockTime(at)));

  rows = [{ ...TRY, id: 1, at: at + 10_000, outcome: "pending" }];
  await page.pass(HALF_MINUTE);
  expect(page.shown()).toContain("Trying");
  expect(page.shown()).not.toContain(W.noActivity);

  rows = [{ ...TRY, id: 1, at: at + 10_000, outcome: "ok" }];
  await page.pass(HALF_MINUTE);
  expect(page.shown()).toContain("Allowed");
  expect(page.shown()).not.toContain("Trying");
  expect(page.shown()).toContain(W.updatedAt(clockTime(at + 60_000)));
  expect(page.shown()).not.toContain(W.updatedAt(clockTime(at)));

  // Another choice of bot reads nothing, nor does a page behind another section.
  const before = page.reads.length;
  await page.change({ filter: "otto" });
  expect(page.shown()).toContain(W.noActivity);
  await page.change({ shown: false });
  await page.pass(10 * HALF_MINUTE);
  expect(page.reads).toHaveLength(before);
  expect(page.said).toEqual([]);
});

it("#6358: a slow read of Activity isn't asked again meanwhile, and its answer still shows", async () => {
  let answer: ((rows: GoogleActivity[]) => void) | undefined;
  const at = new Date(2026, 11, 26, 14, 36).getTime();
  const page = await open(() => new Promise((resolve) => (answer = resolve)));
  await page.pass(5 * HALF_MINUTE);
  expect(page.reads).toHaveLength(1);
  expect(page.shown()).toContain(W.loading);
  await act(async () => answer!([{ ...TRY, id: 1, at, outcome: "ok" }]));
  await page.pass(0);
  expect(page.shown()).toContain("Allowed");
  expect(page.shown()).toContain(W.updatedAt(clockTime(at)));
  // One of an earlier connection says nothing here.
  await page.pass(HALF_MINUTE);
  const late = answer!;
  await page.hello();
  await act(async () => late([{ ...TRY, id: 2, at, outcome: "failed" }]));
  await page.pass(0);
  expect(page.shown()).not.toContain("Failed");
});

it("#6358: Activity keeps an account's attempts when a later read of it fails, names it, and gives no time", async () => {
  const club = { ...DESK, id: "account-club", address: "club@example.com" };
  const at = new Date(2026, 11, 26, 14, 36).getTime();
  let fails = false;
  const page = await open(
    (id) => {
      if (fails && id === club.id) throw new Error("This isn't available yet.");
      return [{ ...TRY, id: 1, at, outcome: id === club.id ? "blocked" : "ok" }];
    },
    { accounts: [DESK, club] },
  );
  fails = true;
  await page.pass(HALF_MINUTE);
  expect(page.shown()).toContain(W.readFailed([club.address]));
  for (const word of ["Allowed", "Refused"]) expect(page.shown()).toContain(word);
  expect(page.shown()).not.toContain("Updated at");
  // It is asked again with the others, and all is well once it answers.
  fails = false;
  await page.pass(HALF_MINUTE);
  expect(page.shown()).not.toContain(W.tryAgain);
  expect(page.shown()).toContain(W.updatedAt(clockTime(at + 60_000)));
  expect(page.said).toEqual([]);
});

it("#6358: Try again stays while it reads, reads once for two presses, and says once what came of it", async () => {
  let answer: { give(rows: GoogleActivity[]): void; refuse(): void } | undefined;
  const at = new Date(2026, 11, 26, 14, 36).getTime();
  let first = true;
  const page = await open(() => {
    if (first) {
      first = false;
      throw new Error("This isn't available yet.");
    }
    return new Promise((give, refuse) => {
      answer = { give, refuse: () => refuse(new Error("This isn't available yet.")) };
    });
  });
  const failed = W.readFailed([DESK.address]);
  expect(page.shown()).toContain(failed);

  await page.press();
  await page.press();
  expect(page.reads).toHaveLength(2);
  expect(page.button()!.props).toMatchObject({ "aria-disabled": true, "aria-busy": true });
  expect(page.shown()).toContain(W.loading);
  expect(page.shown()).not.toContain(failed);
  await act(async () => answer!.refuse());
  await page.pass(0);
  expect(page.shown()).toContain(failed);
  expect(page.button()!.props["aria-disabled"]).toBeUndefined();
  expect(page.said).toEqual([failed]);

  // Pressed while the page reads by itself, it gets a read of its own after that one.
  await page.pass(HALF_MINUTE);
  expect(page.reads).toHaveLength(3);
  await page.press();
  expect(page.reads).toHaveLength(3);
  await act(async () => answer!.refuse());
  await page.pass(0);
  expect(page.reads).toHaveLength(4);
  await act(async () => answer!.give([{ ...TRY, id: 1, at, outcome: "ok" }]));
  await page.pass(0);
  expect(page.shown()).not.toContain(W.tryAgain);
  expect(page.said).toEqual([failed, W.updatedAt(clockTime(at + HALF_MINUTE))]);
});

it("#6358: as the day turns, Activity says nothing of the new one until it was read", async () => {
  const start = new Date(2026, 11, 26, 23, 59, 50);
  const since: number[] = [];
  let answer: ((rows: GoogleActivity[]) => void) | undefined;
  const page = await open(
    (_id, from) => {
      since.push(from);
      if (since.length === 1) return [{ ...TRY, id: 1, at: start.getTime(), outcome: "ok" }];
      return new Promise((resolve) => (answer = resolve));
    },
    { start },
  );
  expect(page.shown()).toContain("Allowed");
  await page.pass(HALF_MINUTE);
  expect(page.shown()).not.toContain("Allowed");
  expect(page.shown()).toContain(W.loading);
  for (const none of [W.noActivity, "Updated at"]) expect(page.shown()).not.toContain(none);
  await act(async () => answer!([]));
  await page.pass(0);
  expect(page.shown()).toContain(W.noActivity);
  expect(since).toEqual([new Date(2026, 11, 26).getTime(), new Date(2026, 11, 27).getTime()]);
});

it("#6358: Google's page without an account says why", () => {
  const read = { gatewayId: "engine", target: null, connectedAt: 5 };
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", ...read, googleAccounts: true, scopes: ["owner"] },
    computer: "this Mac",
  } as ClawtrateState["connection"];
  const discovery = { ...initialState.discovery, tasksRead: null };
  const words = (change: Partial<ClawtrateState["connection"]> = {}, rest = {}) =>
    noAccountWords({ connection: { ...connection, ...change }, discovery, ...rest });
  for (const status of ["connecting", "reconnecting", "disconnected"] as const)
    expect(words({ status })).toBe("Not connected");
  expect(words()).toBe("Loading…");
  // What was read on the connection before says nothing of this one.
  const tasksRead = { ...read, connectedAt: 4 };
  expect(words({}, { discovery: { ...discovery, tasksRead } })).toBe("Loading…");
  expect(words({}, { connections: { reviewed: 1, accounts: [] } })).toBe(
    "No Google account is connected.",
  );
  const elsewhere = { scopes: ["operate"], computer: "studio-mac" };
  expect(words(elsewhere)).toBe("Google accounts are only shown on studio-mac.");
  for (const computer of ["this Mac", "this PC", "this computer", undefined])
    expect(words({ scopes: [], computer } as Partial<typeof connection>)).toBe(
      "Google accounts aren't shown here.",
    );
});
