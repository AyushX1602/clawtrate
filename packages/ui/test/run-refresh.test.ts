// What keeps an open Calendar, and a routine's runs, up to date as a run changes: rows of the same
// scope stay shown while they are read again, never another scope's; and a shown running record is
// read again once for each move its task makes, or as changes come in when no task is listed, and
// stops when it settles, while hidden or disconnected, and for another scope. Drawn with
// react-test-renderer on stand-in state.
import {
  initialState,
  type ClawtrateState,
  type RoutineRun,
  type Task,
  type TaskStatus,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKeyedRead, type Read } from "../src/routines/read.ts";
import { useRunRefresh } from "../src/routines/runHistory.ts";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

async function draw(element: unknown): Promise<Renderer> {
  let tree!: Renderer;
  await act(() => void (tree = create(element)));
  return tree;
}

describe("#6386: a read again keeps its scope's rows", () => {
  /** Each read asked for, answered by the test. */
  const asked: { resolve: (value: number) => void }[] = [];
  const read = () => new Promise<number>((resolve) => asked.push({ resolve }));
  let shown: Read<number> = { status: "loading" };
  let again = () => {};
  function Probe({ readKey, scope }: { readKey: string; scope?: string }) {
    [shown, again] = useKeyedRead(readKey, read, scope);
    return null;
  }
  const answer = (n: number, value: number) => act(() => asked[n]!.resolve(value));
  afterEach(() => void asked.splice(0));

  it("#6386: rows stay shown while their scope is read again, never in another scope, and a late answer never stands in", async () => {
    const tree = await draw(createElement(Probe, { readKey: "week:1", scope: "week" }));
    expect(shown).toEqual({ status: "loading" });
    await answer(0, 10);
    expect(shown).toEqual({ status: "ready", value: 10 });
    // A newer key of the same scope, and a read again, keep the rows.
    await act(() => tree.update(createElement(Probe, { readKey: "week:2", scope: "week" })));
    expect(shown).toEqual({ status: "ready", value: 10, refreshing: true });
    await answer(1, 20);
    expect(shown).toEqual({ status: "ready", value: 20 });
    await act(() => again());
    expect(shown).toEqual({ status: "ready", value: 20, refreshing: true });
    await answer(2, 25);
    // Another scope shows none of them.
    await act(() => tree.update(createElement(Probe, { readKey: "day:1", scope: "day" })));
    expect(shown).toEqual({ status: "loading" });
    // Back in the scope, an answer to a key left behind isn't shown.
    await act(() => tree.update(createElement(Probe, { readKey: "week:3", scope: "week" })));
    await act(() => tree.update(createElement(Probe, { readKey: "week:4", scope: "week" })));
    await answer(4, 30);
    expect(shown).toEqual({ status: "ready", value: 25, refreshing: true });
    await answer(5, 40);
    expect(shown).toEqual({ status: "ready", value: 40 });
    // With no scope, as before: a new key reads with nothing shown.
    await act(() => tree.update(createElement(Probe, { readKey: "page:1" })));
    await answer(6, 50);
    await act(() => tree.update(createElement(Probe, { readKey: "page:2" })));
    expect(shown).toEqual({ status: "loading" });
    await act(() => tree.unmount());
  });
});

describe("#6386: a shown running record is read again as it moves", () => {
  const retry = vi.fn();
  function Probe(props: {
    state: ClawtrateState;
    scope: string;
    runs: RoutineRun[];
    reading?: boolean;
  }) {
    useRunRefresh(props.state, props.scope, props.runs, props.reading ?? false, retry);
    return null;
  }
  afterEach(() => void retry.mockClear());

  const running: RoutineRun = {
    jobId: "r1",
    runId: "run-1",
    runAt: 1_000,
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
    sessionKey: "task-1",
    manual: false,
    turn: "running",
  };
  /** Connected, with the run's task at `status`, or no task listed. */
  const stateOf = (status: TaskStatus | null, connected = true): ClawtrateState => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      status: connected ? "connected" : "disconnected",
    },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [{ id: "otto", name: "Otto" } as ClawtrateState["bots"][number]],
    tasksByBot: {
      otto: status === null ? [] : [{ key: "task-1", botId: "otto", status } as Task],
    },
  });
  type Props = Parameters<typeof Probe>[0];
  async function follow(first: Props) {
    let now = first;
    const tree = await draw(createElement(Probe, now));
    return {
      to: (props: Partial<Props>) =>
        act(() => tree.update(createElement(Probe, (now = { ...now, ...props })))),
      done: () => act(() => tree.unmount()),
    };
  }

  it("#6386: once each time its task goes into or out of waiting, visits again included", async () => {
    const view = await follow({ state: stateOf("running"), scope: "week", runs: [running] });
    expect(retry).not.toHaveBeenCalled();
    await view.to({ state: stateOf("waiting") });
    expect(retry).toHaveBeenCalledTimes(1);
    // The clock going on, or the same task drawn again, reads nothing.
    await view.to({ state: stateOf("waiting") });
    await view.to({ runs: [{ ...running }] });
    expect(retry).toHaveBeenCalledTimes(1);
    await view.to({ state: stateOf("running") });
    await view.to({ state: stateOf("waiting") });
    expect(retry).toHaveBeenCalledTimes(3);
    await view.done();
  });

  it("#6386: a task waiting for someone else is only a sign: its record reads again once, not in a loop", async () => {
    const mine = { ...running, waiting: true as const };
    const view = await follow({ state: stateOf("waiting"), scope: "week", runs: [mine] });
    expect(retry).not.toHaveBeenCalled();
    const other = await follow({ state: stateOf("waiting"), scope: "day", runs: [running] });
    expect(retry).toHaveBeenCalledTimes(1);
    // Its answer still doesn't wait for this person: nothing more.
    await other.to({ runs: [{ ...running }], reading: true });
    await other.to({ runs: [{ ...running }], reading: false });
    expect(retry).toHaveBeenCalledTimes(1);
    await view.done();
    await other.done();
  });

  it("#6386: once as its turn ends, and not again once the record has settled", async () => {
    const view = await follow({ state: stateOf("running"), scope: "week", runs: [running] });
    await view.to({ state: stateOf("done") });
    expect(retry).toHaveBeenCalledTimes(1);
    await view.to({ state: stateOf("done") });
    // Its task runs a later turn: the settled record doesn't follow it.
    await view.to({ runs: [{ ...running, turn: "done" }], state: stateOf("running") });
    await view.to({ state: stateOf("waiting") });
    expect(retry).toHaveBeenCalledTimes(1);
    await view.done();
  });

  it("#6386: with no listed task it reads again as changes come in, one read at a time, never on the clock", async () => {
    const view = await follow({ state: stateOf(null), scope: "week", runs: [running] });
    expect(retry).not.toHaveBeenCalled();
    await view.to({ state: stateOf(null) });
    expect(retry).toHaveBeenCalledTimes(1);
    // Changes while that read goes are read once it answers.
    const during = stateOf(null);
    await view.to({ state: during, reading: true });
    await view.to({ state: stateOf(null), reading: true });
    expect(retry).toHaveBeenCalledTimes(1);
    await view.to({ reading: false });
    expect(retry).toHaveBeenCalledTimes(2);
    await view.to({ runs: [{ ...running }] });
    expect(retry).toHaveBeenCalledTimes(2);
    await view.done();
  });

  it("#6386: nothing is read while disconnected or hidden, or for another scope", async () => {
    const view = await follow({ state: stateOf("running"), scope: "week", runs: [running] });
    await view.to({ state: stateOf("waiting", false) });
    await view.to({ state: stateOf(null, false) });
    expect(retry).not.toHaveBeenCalled();
    const page = globalThis.document as { visibilityState: string };
    page.visibilityState = "hidden";
    await view.to({ state: stateOf("waiting") });
    await view.to({ state: stateOf(null) });
    expect(retry).not.toHaveBeenCalled();
    page.visibilityState = "visible";
    // Other days hold no running record: the one left behind isn't followed.
    await view.to({ scope: "next-week", runs: [], state: stateOf("done") });
    await view.to({ state: stateOf(null) });
    expect(retry).not.toHaveBeenCalled();
    await view.done();
  });
});
