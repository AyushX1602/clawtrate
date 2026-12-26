import type { ClawtrateState, RoutineRun } from "@clawtrate/core";
import { useState } from "react";
import { runKey } from "./schedule.ts";

export function runTask(state: ClawtrateState, run: RoutineRun) {
  if (!run.sessionKey || state.discovery.status !== "ready") return undefined;
  for (const bot of state.bots) {
    const task = state.tasksByBot[bot.id]?.find((task) => task.key === run.sessionKey);
    if (task) return task;
  }
  return undefined;
}

const TURN_ENDED: ReadonlySet<string> = new Set(["done", "failed", "stopped"]);

/** What a running record's task says of its turn: only a sign to read the record again. */
type Sign = "on" | "waiting" | "ended";
const signOf = (status: string): Sign =>
  TURN_ENDED.has(status) ? "ended" : status === "waiting" ? "waiting" : "on";

type Seen = {
  scope: string;
  /** Each running record's last sign, by `runKey`. */
  signs: ReadonlyMap<string, Sign>;
  /** For records with no listed task: the state when their runs were last asked for. */
  asked?: ClawtrateState;
};

// A newer skipped run hides an earlier turn from its routine, and only the engine's record says
// whether a turn waits for this person. So a shown running record's task says when to read again:
// once each time it goes into or out of waiting, and once as its turn ends. A record whose task isn't
// listed reads again as changes come in, one read at a time, never on the read's own answer. Nothing
// is read while disconnected or hidden; a new scope starts over.
export function useRunRefresh(
  state: ClawtrateState | undefined,
  scope: string | null,
  runs: readonly RoutineRun[] | undefined,
  reading: boolean,
  retry: () => void,
) {
  const [seen, setSeen] = useState<Seen | null>(null);
  if (
    !state ||
    scope === null ||
    !runs ||
    state.connection.status !== "connected" ||
    globalThis.document?.visibilityState === "hidden"
  )
    return;
  const was = seen?.scope === scope ? seen : { scope, signs: new Map<string, Sign>() };
  const signs = new Map(was.signs);
  let moved = false;
  let unlisted = false;
  for (const run of runs) {
    if (run.turn !== "running") continue;
    const task = runTask(state, run);
    if (!task) {
      unlisted = true;
      continue;
    }
    const key = runKey(run.jobId, run.runId, run.runAt);
    // First seen: as the record says it.
    const before = signs.get(key) ?? (run.waiting ? "waiting" : "on");
    const sign = signOf(task.status);
    if (sign !== before) moved = true;
    signs.set(key, sign);
  }
  const changed = unlisted && !reading && was.asked !== undefined && was.asked !== state;
  const asked = !unlisted ? undefined : reading ? was.asked : state;
  const same =
    seen === was &&
    asked === was.asked &&
    signs.size === was.signs.size &&
    [...signs].every(([key, sign]) => was.signs.get(key) === sign);
  if (same) return;
  setSeen({ scope, signs, ...(asked && { asked }) });
  if (moved || changed) retry();
}
