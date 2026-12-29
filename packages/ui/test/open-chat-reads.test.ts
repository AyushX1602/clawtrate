import {
  emptyActivity,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Shell } from "../src/Shell.tsx";
import { act, create, setUpRailWorld, storage, waitUntil } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element, querySelectorAll: () => [] });
  Object.assign(globalThis.window, { dispatchEvent: () => true });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

const ON = "engine-1";
const READ = { gatewayId: ON, target: 1, connectedAt: 9 };
const FIRST = "otto-first";
const SECOND = "otto-second";

let end = async () => {};
afterEach(() => end());

async function mountShell(opts: {
  firstTask: Partial<Task>;
  firstTranscript?: Partial<Transcript>;
  openSessionHandler?: (key: string) => Promise<void>;
}) {
  storage.clear();
  storage.set("clawtrate.bot", "otto");
  storage.set("clawtrate.tasks", JSON.stringify({ otto: SECOND }));
  let choose!: (target: {
    gatewayId: string | null;
    botId: string;
    taskKey: string;
    sessionId: string;
    card: null;
  }) => void;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const reopenListeners = new Set<(key: string) => void>();
  const markTasks: Extract<BridgeCommand, { type: "markTask" }>[] = [];

  let firstTask: Task = {
    key: FIRST,
    botId: "otto",
    sessionId: FIRST,
    title: "First chat",
    preview: null,
    updatedAt: 100,
    status: "done",
    unread: true,
    ...opts.firstTask,
  };
  const secondTask: Task = {
    key: SECOND,
    botId: "otto",
    sessionId: SECOND,
    title: "Second chat",
    preview: null,
    updatedAt: 50,
    status: "done",
    unread: false,
    isMain: true,
  };
  let firstTranscript: Transcript | undefined = opts.firstTranscript
    ? {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: FIRST,
        status: "loading",
        items: [],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 100,
        ...opts.firstTranscript,
      }
    : undefined;
  let connectionStatus: ClawtrateState["connection"]["status"] = "connected";
  let hello = 1;

  const buildState = (): ClawtrateState => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...READ,
      status: connectionStatus,
      hello,
      gatewayUrl: "ws://engine.example/ws",
      serverVersion: "1.5.0",
      canOperate: true,
      engine: true,
      computer: "this Mac",
    },
    discovery: {
      ...initialState.discovery,
      status: "ready",
      partial: false,
      tasksRead: READ,
      botsRead: READ,
    },
    bots: [
      {
        id: "otto",
        name: "Otto",
        emoji: null,
        avatarUrl: null,
        theme: null,
        model: null,
        isDefault: false,
        createdAt: 5,
      },
    ],
    tasksByBot: { otto: [firstTask, secondTask] },
    transcripts: {
      ...(firstTranscript ? { [FIRST]: firstTranscript } : {}),
      [SECOND]: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: SECOND,
        status: "ready",
        items: [],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 100,
      },
    },
  });

  let now = buildState();
  const bridge = {
    send: async (command: BridgeCommand) => {
      if (command.type === "openSession") {
        if (opts.openSessionHandler) return opts.openSessionHandler(command.key);
        return;
      }
      if (command.type === "markTask") markTasks.push(command);
    },
    invoke: () => new Promise(() => {}),
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onReopened: (listener: (key: string) => void) => {
      reopenListeners.add(listener);
      return () => reopenListeners.delete(listener);
    },
    info: { kind: "desktop", readOnly: false },
    notifications: {
      get: () => new Promise(() => {}),
      subscribe: () => () => {},
      showing: () => {},
      onOpen: (listener: typeof choose) => {
        choose = listener;
        return () => {};
      },
    },
  } as unknown as ClawtrateBridge;

  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state: now, info: { readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
    });

  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(draw());
  });
  end = () => act(async () => tree.unmount());

  const pushState = (update: {
    firstTask?: Partial<Task>;
    firstTranscript?: Partial<Transcript>;
    status?: ClawtrateState["connection"]["status"];
    hello?: number;
  }) =>
    act(async () => {
      if (update.firstTask) firstTask = { ...firstTask, ...update.firstTask };
      if (update.firstTranscript) {
        firstTranscript = {
          ...(firstTranscript ?? {
            ...emptyActivity,
            linkedRuns: {},
            interSession: [],
            mcpTools: {},
            sessionKey: FIRST,
            status: "loading",
            items: [],
            error: null,
            hasMore: false,
            live: null,
            loadedAt: 100,
          }),
          ...update.firstTranscript,
        };
      }
      if (update.status !== undefined) connectionStatus = update.status;
      if (update.hello !== undefined) hello = update.hello;
      now = buildState();
      for (const listener of listeners) listener(now);
      tree.update(draw());
    });

  const selectChat = (taskKey: string) =>
    act(async () => {
      choose({ gatewayId: ON, botId: "otto", taskKey, sessionId: taskKey, card: null });
    });

  return {
    markTasks,
    pushState,
    openFirstChat: () => selectChat(FIRST),
    leaveToSecondChat: () => selectChat(SECOND),
    emitReopened: (key: string) =>
      act(async () => {
        for (const listener of reopenListeners) listener(key);
      }),
  };
}

it("#6586: a chat marked unread while still loading stays unread after loading and leaving", async () => {
  const { markTasks, pushState, openFirstChat, leaveToSecondChat } = await mountShell({
    firstTask: { unread: true, unreadMarker: null },
    firstTranscript: { status: "loading" },
  });
  await openFirstChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);

  // Another device marks the chat unread while the transcript is still loading.
  await pushState({ firstTask: { unread: true, unreadMarker: 120 } });
  // Transcript finishes loading.
  await pushState({ firstTranscript: { status: "ready" } });
  // Leaving the chat must still keep the newer mark unread.
  await leaveToSecondChat();

  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);
});

it("#6586: a chat that opens after the connection comes back counts as read once shown", async () => {
  let dropped = true;
  const { markTasks, pushState, openFirstChat, emitReopened, leaveToSecondChat } = await mountShell(
    {
      firstTask: { unread: true, readThrough: 10 },
      firstTranscript: { status: "ready" },
      openSessionHandler: async (key) => {
        if (dropped && key === FIRST) throw new Error("Not connected");
      },
    },
  );
  await openFirstChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);

  // Connection drops, then reconnects and replays openSession on the bridge.
  await pushState({ status: "reconnecting" });
  dropped = false;
  await pushState({ status: "connected", hello: 2 });
  await emitReopened(FIRST);

  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "open reconnect marks task read");
  expect(markTasks.find((m) => m.key === FIRST)).toMatchObject({
    type: "markTask",
    key: FIRST,
    unread: false,
    opened: true,
    readThrough: 10,
  });

  await leaveToSecondChat();
});

it("#6586: a reply that arrives while leaving the chat stays unread", async () => {
  const { markTasks, pushState, openFirstChat, leaveToSecondChat } = await mountShell({
    firstTask: { unread: true, readThrough: 10 },
    firstTranscript: { status: "ready" },
  });
  await openFirstChat();
  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "opening read sent");
  markTasks.length = 0;

  // A newer reply (readThrough: 15) arrives on the row while the transcript is behind,
  // and the viewer leaves before the reply is shown.
  await pushState({
    firstTask: { unread: true, readThrough: 15, updatedAt: 200 },
    firstTranscript: { status: "ready", behind: true },
  });
  await leaveToSecondChat();

  const leaveMark = markTasks.find((m) => m.key === FIRST);
  expect(leaveMark).toMatchObject({
    type: "markTask",
    key: FIRST,
    unread: false,
    opened: true,
    readThrough: 10,
  });
});

it("#6586: leaving a chat before it finishes opening does not mark it read", async () => {
  const { markTasks, openFirstChat, leaveToSecondChat } = await mountShell({
    firstTask: { unread: true, readThrough: 10 },
    firstTranscript: { status: "loading" },
  });
  await openFirstChat();
  await leaveToSecondChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);
});
