import {
  historyHoldsRow,
  lastRunFailed,
  seenThroughQuietTail,
  seenThroughSessionNotice,
  seenThroughSkillNote,
  seenThroughUpdateNotice,
  updateNoticeScope,
  waitsForPerson,
  type Bot,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";

/**
 * When this viewer last read each task, as the task's activity time at that
 * moment. Kept locally: marking a task read on the gateway needs write scope.
 */
export type SeenMap = Record<string, number>;

// A second device can mark the task unread without changing the last message.
const activityAt = (task: Task) => Math.max(task.updatedAt ?? 0, task.unreadMarker ?? 0);

export function isUnread(task: Task, seen: SeenMap): boolean {
  if (!task.unread) return false;
  const lastSeen = seen[task.key];
  return lastSeen === undefined || activityAt(task) > lastSeen;
}

/** Oldest listed activity first. A completed task can still have a post waiting in Needs you. */
export function unreadReplies(
  bots: readonly Bot[],
  tasksByBot: Record<string, Task[]>,
  seen: SeenMap,
  onScreenKey: string | null,
): { bot: Bot; task: Task }[] {
  const replies = [];
  for (const bot of bots) {
    for (const task of tasksByBot[bot.id] ?? []) {
      // A reply handed back by another bot can leave the original chat idle.
      const replied = task.status === "done" || (task.status === "idle" && !task.waitsForReset);
      if (
        task.key === onScreenKey ||
        !isUnread(task, seen) ||
        (task.unreadMarker == null && (!replied || task.noMessages)) ||
        (task.cantWrite && (!task.whose || task.unreadMarker == null)) ||
        task.waitsForOthers ||
        waitsForPerson(task)
      )
        continue;
      replies.push({ bot, task });
    }
  }
  return replies.sort((a, b) => (a.task.updatedAt ?? Infinity) - (b.task.updatedAt ?? Infinity));
}

/** Record that the viewer has read a task as of its current activity. */
export function markSeen(seen: SeenMap, task: Task): SeenMap {
  const at = activityAt(task);
  return seen[task.key] === at ? seen : { ...seen, [task.key]: at };
}

/** The person's words and the reply stay quiet. A failure or a request still needs attention. */
export const quietOnCall = (task: Task, calling: string | null) =>
  task.key === calling && !lastRunFailed(task) && !waitsForPerson(task);

export type HiddenTask = Pick<Task, "key" | "updatedAt"> & { onCall?: boolean };

/**
 * A task may be both waiting and unread, but gets only one place on the badge, and another person's
 * chat none while it waits for someone else.
 */
export function badgeCount(
  tasksByBot: Record<string, Task[]>,
  seen: SeenMap,
  onScreenKey: string | null,
  atHide: HiddenTask | null = null,
  /** The task this window has a call on: its replies are heard, hidden or not. */
  calling: string | null = null,
): number {
  let count = 0;
  for (const tasks of Object.values(tasksByBot)) {
    for (const task of tasks) {
      if (task.key === onScreenKey) continue;
      if (task.cantWrite && task.waitsForOthers && !waitsForPerson(task)) continue;
      const unread =
        task.key === atHide?.key
          ? (task.updatedAt ?? 0) > (atHide.updatedAt ?? 0) ||
            // A failure can leave the person's spoken message as the last message.
            (atHide.onCall === true && lastRunFailed(task))
          : isUnread(task, seen);
      if (waitsForPerson(task) || (unread && !quietOnCall(task, calling))) count += 1;
    }
  }
  return count;
}

/** No local reads: unread is the gateway's alone. */
const NOTHING_SEEN: SeenMap = Object.freeze({}) as SeenMap;

/**
 * What this viewer read, for unread. On a connection that writes, nothing: the gateway's word
 * alone. On a read-only one, its own memory, past the quiet lines that are all that came since
 * (F-560, F-590, #1061): a skill note, an update line or the gateway's notice that a task changed
 * alone doesn't make a task unread. Only a history read after the list held the task's row says
 * so (`historyHoldsRow`), or a read of its last rows for that row (`quietTails`). A run that
 * failed is news whether or not it wrote a row, so a failed task is passed nothing.
 */
export function unreadSeenOf(
  seen: SeenMap,
  gatewayOwnsUnread: boolean,
  state: Pick<
    ClawtrateState,
    "bots" | "tasksByBot" | "transcripts" | "connection" | "openclawUpdating" | "quietTails"
  >,
): SeenMap {
  if (gatewayOwnsUnread) return NOTHING_SEEN;
  const scope = updateNoticeScope(state);
  const updates = Boolean(scope.updated?.length) && scope.mainKey !== null;
  let next: SeenMap | null = null;
  for (const each of Object.values(state.tasksByBot).flat()) {
    if (lastRunFailed(each)) continue;
    // A skill note by itself doesn't mark a task unread (F-560), nor does an update line (F-590),
    // nor the gateway's notice that a task changed (#1061).
    const loaded = state.transcripts[each.key];
    const transcript = historyHoldsRow(each, loaded) ? loaded : undefined;
    const pastSkills = seenThroughSkillNote(each, seen[each.key], transcript, scope);
    const pastNotes = seenThroughSessionNotice(each, pastSkills, transcript, scope);
    const pastLines = updates
      ? seenThroughUpdateNotice(each, pastNotes, transcript, scope)
      : pastNotes;
    const through = seenThroughQuietTail(
      each,
      pastLines,
      state.quietTails?.[each.key],
      scope.gatewayId,
    );
    if (through !== undefined && through !== seen[each.key])
      (next ??= { ...seen })[each.key] = through;
  }
  return next ?? seen;
}
