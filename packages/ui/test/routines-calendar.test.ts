// Calendar on the engine: a past run at the time it was due, saying how it went as History does and
// opening that run; what the days say when their runs were read whole, in part or not at all; and
// one bot's runs asked for by that bot. Made-up routines, on the window's own clock.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Editor } from "../src/routines/Editor.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

// The calendar's read answers with what a test gives, an Error as a failed read, and a bot's read
// on its own with `bot`; any other read stays loading. Every read's command is kept, and the
// calendar's keys and reads again are counted.
const reads = vi.hoisted(() => ({
  calendar: undefined as unknown,
  bot: undefined as unknown,
  sent: [] as BridgeCommand[],
  keys: [] as string[],
  again: 0,
}));
vi.mock("../src/routines/read.ts", () => ({
  useKeyedRead: (key: string | null, read: () => Promise<unknown>) => {
    if (key === null) return [{ status: "loading" }, () => {}];
    const before = reads.sent.length;
    void read();
    const type = reads.sent[before]?.type;
    if (type === "readCalendarRuns") reads.keys.push(key);
    const again = () => void (reads.again += type === "readCalendarRuns" ? 1 : 0);
    const value =
      type === "readCalendarRuns"
        ? reads.calendar
        : type === "readBotRoutines"
          ? reads.bot
          : undefined;
    if (value instanceof Error) return [{ status: "error", error: value.message }, again];
    return [value === undefined ? { status: "loading" } : { status: "ready", value }, again];
  },
}));
// The server renderer can't draw a portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const HOUR = 3_600_000;
/** A time on a day of December 2026, here. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
// Thursday, Dec 17, 2026 at noon: the week shown is Mon Dec 14 to Sun Dec 20.
const NOW = at(17, 12);

const otto = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const figs: Routine = {
  id: "r1",
  botId: "otto",
  name: "Water the figs",
  enabled: true,
  schedule: { kind: "every", everyMs: 12 * HOUR, expr: null, tz: null, at: null, name: null },
  payload: "agentTurn",
  text: "Water the figs.",
  textCut: false,
  canRecreate: true,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: at(17, 18),
  lastRunAt: at(17, 6),
  lastStatus: "ok",
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
};
const run = (over: Partial<RoutineRun>): RoutineRun => ({
  jobId: "r1",
  runId: "run",
  runAt: at(16, 9),
  status: "ok",
  completion: null,
  error: null,
  summary: null,
  durationMs: null,
  model: null,
  provider: null,
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  sessionKey: null,
  manual: false,
  ...over,
});
// Due at 9:00, decided at 9:20 while the last run went on.
const SKIPPED = run({
  runId: "skipped",
  runAt: at(16, 9, 20),
  dueAt: at(16, 9),
  status: "skipped",
  skip: "busy",
  error: "Its last run has not finished.",
});
// Due at 11 PM, decided past midnight, with a reply only History quotes.
const LATE = run({
  runId: "late",
  runAt: at(17, 0, 30),
  dueAt: at(16, 23),
  turn: "done",
  summary: "All watered.",
});
const FAILED = run({
  runId: "failed",
  runAt: at(16, 3, 30),
  status: "error",
  error: "That bot is not ready.",
});
const EARLIER = run({ runId: "earlier", runAt: at(16, 0, 10), dueAt: at(15, 23), turn: "done" });
const SKIPPED_NAME =
  "Water the figs, Otto, Wed Dec 16 9:00 AM, Skipped: Its last run has not finished.";
const COMING_NAME = "Water the figs, Otto, Thu Dec 17 6:00 PM";

function stateOf(routines: Routine[], manager = true, bots: Bot[] = [otto]): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canOperate: true,
      canManage: manager,
      engine: true,
      scopes: manager ? ["owner"] : [],
      computer: "this Mac",
    },
    bots,
    routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
  };
}
const bridgeOf = (state: ClawtrateState) =>
  ({
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      reads.sent.push(command);
      return new Promise(() => {});
    },
  }) as unknown as ClawtrateBridge;
const WEEK: RoutinesNav = { ...ROUTINES_HOME, mode: "week" };
const page = (state: ClawtrateState, nav: RoutinesNav, onNav: (nav: RoutinesNav) => void) =>
  createElement(BridgeProvider, {
    bridge: bridgeOf(state),
    children: createElement(RoutinesView, {
      state,
      owner: state.connection.gatewayId,
      nav,
      onNav,
      onClose: () => {},
      onOpenTask: () => {},
      narrow: false,
      phone: false,
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    }),
  });
/** The week's calendar as drawn, its words with plain spaces. */
const week = (calendar: unknown, routines = [figs], nav = WEEK, bots?: Bot[]) => {
  reads.calendar = calendar;
  return renderToStaticMarkup(page(stateOf(routines, true, bots), nav, () => {}))
    .replaceAll("&#x27;", "'")
    .replaceAll("\u202f", " ");
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  reads.sent = [];
  reads.keys = [];
  reads.again = 0;
  return () => void vi.useRealTimers();
});

describe("#6385: Calendar's past runs", () => {
  it("#6385: a past run is at the time it was due and says how it went, as History says it", () => {
    const runs = [LATE, SKIPPED, FAILED, EARLIER];
    const html = week({ runs, partial: false, ids: ["r1"] });
    expect(html).toContain(`aria-label="${SKIPPED_NAME}"`);
    expect(html).toContain(">Skipped: Its last run has not finished.</span></small>");
    expect(html).not.toMatch(/9:20 AM|>Ran<|, ran"/u);
    // One decided after midnight is on the day it was due; a reply is History's to quote.
    expect(html).toContain('aria-label="Water the figs, Otto, Wed Dec 16 11:00 PM, Done"');
    expect(html).toContain('aria-label="Water the figs, Otto, Tue Dec 15 11:00 PM, Done"');
    expect(html).not.toMatch(/12:30 AM|12:10 AM|All watered/u);
    expect(html).toContain(
      'aria-label="Water the figs, Otto, Wed Dec 16 3:30 AM, Failed: That bot is not ready."',
    );
    const order = ["Tue Dec 15 11:00 PM", "Wed Dec 16 3:30 AM", "Wed Dec 16 9:00 AM"]
      .concat(["Wed Dec 16 11:00 PM", "Thu Dec 17 6:00 PM"])
      .map((when) => html.indexOf(`Otto, ${when}`));
    expect(order.every((each) => each >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  it("#6385: a run already drawn has no placeholder at its time", () => {
    const due = at(17, 9);
    const schedule = { ...figs.schedule, kind: "at" as const, everyMs: null };
    const once: Routine = {
      ...figs,
      id: "r2",
      name: "Plan the week",
      schedule: { ...schedule, at: new Date(due).toISOString() },
      nextRunAt: due,
    };
    const away = { ...otto, missingFolder: "/Volumes/Work/bots/otto" } as Bot;
    const ran = run({
      jobId: "r2",
      runId: "away",
      runAt: due,
      dueAt: due,
      status: "skipped",
      error: "Its folder is missing.",
    });
    const html = week({ runs: [ran], partial: false, ids: ["r2"] }, [once], WEEK, [away]);
    expect(html.match(/aria-label="Plan the week, Otto, Thu Dec 17 9:00 AM[^"]*"/gu)).toEqual([
      'aria-label="Plan the week, Otto, Thu Dec 17 9:00 AM, Skipped: Its folder is missing."',
    ]);
    // Until it is recorded, it waits there.
    expect(week({ runs: [], partial: false, ids: ["r2"] }, [once], WEEK, [away])).toContain(
      "Plan the week, Otto, Thu Dec 17 9:00 AM, waits for Otto's folder",
    );
  });

  it("#6385: days say Nothing scheduled only after a whole read; else that runs aren't shown, or that the read failed", () => {
    const paused = { ...figs, enabled: false, nextRunAt: null };
    const shown = (calendar: unknown) => week(calendar, [paused]);
    const whole = shown({ runs: [], partial: false, ids: ["r1"] });
    expect(whole.match(/Nothing scheduled\./gu)).toHaveLength(7);
    expect(whole).not.toContain("calendar-partial");
    // Too many routines or runs to read, or a list that changed during the read.
    for (const calendar of [
      { runs: [], partial: true, ids: ["r1"] },
      { runs: [], partial: false, ids: ["r1", "r9"] },
      { runs: [], partial: false, ids: [] },
    ]) {
      const html = shown(calendar);
      expect(html).toContain("Some runs on these days aren't shown.");
      expect(html).not.toMatch(/Nothing scheduled|More ran then/u);
    }
    const failed = shown(new Error("The engine didn't answer in time."));
    expect(failed).toContain("Couldn't load the runs on these days.");
    expect(failed).toContain(">Try again</button>");
    expect(failed).not.toContain("Nothing scheduled.");
    const loading = shown(undefined);
    expect(loading).not.toMatch(/Nothing scheduled|Some runs/u);
  });

  it("#6385: one bot's calendar asks for that bot's runs", () => {
    const calendar = () => reads.sent.filter((each) => each.type === "readCalendarRuns");
    const range = { from: at(14, 0), to: at(21, 0) };
    week(undefined, [figs], { ...WEEK, bot: "otto" });
    expect(calendar()).toEqual([{ type: "readCalendarRuns", ...range, botId: "otto" }]);
    reads.sent = [];
    week(undefined);
    expect(calendar()).toEqual([{ type: "readCalendarRuns", ...range }]);
  });

  it("#6385: a past run opens that run, a skip too, for a manager and a reader; never the editor", async () => {
    reads.calendar = { runs: [SKIPPED], partial: false, ids: ["r1"] };
    for (const manager of [true, false]) {
      const onNav = vi.fn();
      let tree!: Renderer;
      await act(() => void (tree = create(page(stateOf([figs], manager), WEEK, onNav))));
      const press = (name: string) =>
        act(() => {
          const [button] = tree.root.findAll(
            (node) =>
              node.type === "button" &&
              String(node.props["aria-label"]).replaceAll("\u202f", " ") === name,
          );
          (button!.props.onClick as () => void)();
        });
      await press(SKIPPED_NAME);
      expect(onNav).toHaveBeenCalledWith({ ...WEEK, routine: "r1", run: SKIPPED });
      expect(tree.root.findAll((node) => node.type === Editor)).toEqual([]);
      // A time to come opens its routine: a manager's editor, a reader's page.
      onNav.mockClear();
      await press(COMING_NAME);
      if (manager) expect(tree.root.findAll((node) => node.type === Editor)).toHaveLength(1);
      else expect(onNav).toHaveBeenCalledWith({ ...WEEK, routine: "r1", run: null });
      await act(() => tree.unmount());
    }
  });
});

describe("#6386: an open Calendar follows its runs", () => {
  /** The key the calendar reads its days' runs under, drawn on `state` at `nav`. */
  const keyOf = (state: ClawtrateState, nav = WEEK) => {
    reads.keys = [];
    renderToStaticMarkup(page(state, nav, () => {}));
    return reads.keys.at(-1);
  };
  const on = (over: Partial<ClawtrateState["connection"]>) => {
    const state = stateOf([figs]);
    return { ...state, connection: { ...state.connection, ...over } };
  };
  const tasked = (status: Task["status"], routines = [figs]): ClawtrateState => ({
    ...stateOf(routines),
    discovery: { ...initialState.discovery, status: "ready" },
    tasksByBot: { otto: [{ key: "task-1", botId: "otto", status } as Task] },
  });
  const GOING = run({ runId: "going", runAt: at(17, 11), turn: "running", sessionKey: "task-1" });

  it("#6386: its days' runs are read again as a shown routine's run starts, waits and ends, on another connection or host, and for another span", () => {
    const running = { ...figs, lastTurn: "running" as const };
    const keys = [
      keyOf(stateOf([figs])),
      keyOf(stateOf([{ ...figs, lastStatus: "skipped" }])),
      keyOf(stateOf([running])),
      keyOf(stateOf([{ ...running, waitingSessionKey: "task-1" }])),
      keyOf(stateOf([{ ...figs, runningAt: at(17, 11) }])),
      keyOf(on({ hello: 2 })),
      keyOf(on({ target: 3 })),
      keyOf(stateOf([figs]), { ...WEEK, mode: "day" }),
    ];
    // One bot's routines read on their own, past those the app keeps.
    const capped = { ...stateOf([]), routines: { ...stateOf([]).routines, omitted: 3 } };
    const otto = { ...WEEK, bot: "otto" };
    reads.bot = { routines: [figs], omitted: 0 };
    keys.push(keyOf(capped, otto));
    reads.bot = { routines: [running], omitted: 0 };
    keys.push(keyOf(capped, otto));
    expect(keys.every((each) => each !== undefined)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("#6386: a past run's line names its bot, then how it went, with only a failure in red", () => {
    const html = week({ runs: [SKIPPED, FAILED, LATE], partial: false, ids: ["r1"] });
    expect(html).toContain("<small>Otto · <span>Skipped: Its last run has not finished.</span>");
    expect(html).toContain(
      '<small>Otto · <span data-tone="danger">Failed: That bot is not ready.</span>',
    );
    expect(html).toContain("<small>Otto · <span>Done</span>");
    expect(html).toContain('title="9:00 AM, Otto · Skipped: Its last run has not finished."');
    expect(html).toContain('title="3:30 AM, Otto · Failed: That bot is not ready."');
    expect(html).toContain('title="11:00 PM, Otto · Done"');
  });

  it("#6386: a shown run whose task ended is read again, and only its own record says Waiting for you", async () => {
    reads.calendar = { runs: [GOING], partial: false, ids: ["r1"] };
    let tree!: Renderer;
    await act(() => void (tree = create(page(tasked("done"), WEEK, () => {}))));
    expect(reads.again).toBe(1);
    await act(() => tree.unmount());
    // Its task waits, maybe for someone else: the record, not waiting for this person, runs.
    const html = renderToStaticMarkup(page(tasked("waiting"), WEEK, () => {}));
    expect(html).toContain("<small>Otto · <span>Running</span>");
    expect(html).not.toContain("Waiting for you");
  });
});
