// What waits for the person from Slack and Discord in a task (#4187), as the task list carries it:
// beside the task's status, since the task itself may be done, running or never started.
import type { ServiceWaitStands, Task, TaskServiceWait } from "./types.ts";

/** Whether it waits for its person: any other is going out, or settled. */
export const waitsForAnswer = (stands: ServiceWaitStands): stands is "start" | "post" =>
  stands === "start" || stands === "post";

/** The id its card and its notification go by. No request of a turn has one like it. */
export const serviceWaitId = (seq: number | ""): string => `service-${seq}`;

/** What waits for the person's answer in the task, oldest first; nothing that is going out. */
export const openServiceWaits = ({
  serviceWaits: waits,
}: Pick<Task, "serviceWaits">): TaskServiceWait[] =>
  (waits ?? []).filter(({ stands }) => waitsForAnswer(stands));

/** Whether its last run failed, also while its message waits to go again at a plan's reset. */
export const lastRunFailed = (task: Pick<Task, "status" | "waitsForReset">): boolean =>
  task.status === "failed" || task.waitsForReset === true;

/**
 * Whether its run ends with its engine: one at work, or one still going that waits for approval. A
 * question stays open without its run, so a run that only waits for an answer loses nothing.
 */
export const endsWithEngine = (task: Pick<Task, "status" | "asking">): boolean =>
  task.status === "running" ||
  (task.status === "waiting" && task.asking?.live === true && task.asking.kind === "approval");

/** Whether the task waits for the person: on a request of its run, or with one of these. */
export const waitsForPerson = (task: Pick<Task, "status" | "serviceWaits">): boolean =>
  task.status === "waiting" || openServiceWaits(task).length > 0;
