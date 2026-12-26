import type { ClawtrateState, TaskStatus } from "@clawtrate/core";
import { expect, it, vi } from "vitest";
import type { QuitDialog } from "../../src/main/menu-bar.ts";
import { windowsRestartAsk } from "../../src/main/update/windows-restart-ask.ts";

const [STOP, CANCEL] = [0, 1];

/** The app's own engine, each bot with one task: at work, waiting for approval, or at rest. */
function engine(bots: Record<string, TaskStatus>) {
  const asking = { requestId: "r", kind: "approval", prompt: "p", createdAt: 1, live: true };
  return {
    connection: { status: "connected" },
    bots: Object.keys(bots).map((id) => ({ id, name: id })),
    tasksByBot: Object.fromEntries(
      Object.entries(bots).map(([botId, status]) => [
        botId,
        [{ key: botId, botId, status, ...(status === "waiting" && { asking }) }],
      ]),
    ),
  } as unknown as ClawtrateState;
}

function asker(bots: Record<string, TaskStatus>) {
  const now = { own: engine(bots) as ClawtrateState | null, quitting: false };
  const show = vi.fn<(dialog: QuitDialog, signal: AbortSignal) => Promise<number>>();
  const caughtUp = vi.fn(async () => {});
  const ask = windowsRestartAsk({
    own: () => now.own,
    show,
    caughtUp,
    quitting: () => now.quitting,
  });
  const pause = vi.fn(async () => {});
  return {
    now,
    show,
    caughtUp,
    pause,
    ask,
    said: () => show.mock.calls.map(([{ message }]) => message),
  };
}

it.each([
  [{ Ada: "running" }, "Ada is still working. Quit and stop it?"],
  [{ Ada: "waiting" }, "Ada is waiting for approval. Quit and stop it?"],
] as const)(
  "#6302: Restart to Update on Windows asks in the Mac's words, and only Quit and stop goes on",
  async (bots, message) => {
    for (const [answer, goesOn] of [
      [CANCEL, false],
      // No button of its own.
      [2, false],
      [-1, false],
      [STOP, true],
    ] as const) {
      const { ask, show } = asker(bots);
      show.mockResolvedValue(answer!);
      expect(await ask.first()).toBe(goesOn);
      const buttons = ["Quit and stop", "Cancel"];
      expect(show).toHaveBeenCalledExactlyOnceWith({ message, buttons }, expect.any(AbortSignal));
    }
  },
);

it("#6302: with no run it would stop, a restart on Windows asks nothing", async () => {
  const { ask, show, now } = asker({ Ada: "idle" });
  expect(await ask.first()).toBe(true);
  now.own = null;
  expect(await ask.first()).toBe(true);
  expect(show).not.toHaveBeenCalled();
});

it("#6302: a bot that starts after the yes is asked about before the restart on Windows stops it", async () => {
  const { ask, show, now, said, pause } = asker({ Ada: "running", Otto: "idle" });
  // While the question is up.
  show.mockImplementationOnce(async () => {
    now.own = engine({ Ada: "idle", Otto: "running" });
    return STOP!;
  });
  show.mockResolvedValueOnce(STOP!);
  expect(await ask.first()).toBe(true);
  expect(said()).toEqual([
    "Ada is still working. Quit and stop it?",
    "Otto is still working. Quit and stop it?",
  ]);
  // Just before the installer: said yes to already, then one more.
  expect(await ask.ready(pause)).toBe(true);
  expect(show).toHaveBeenCalledTimes(2);
  now.own = engine({ Ada: "waiting", Otto: "running" });
  show.mockResolvedValueOnce(CANCEL!);
  expect(await ask.ready(pause)).toBe(false);
  expect(said().at(-1)).toBe(
    "2 bots are still working or waiting for approval. Quit and stop them?",
  );
  // A yes is for one restart: the next one asks again.
  now.own = engine({ Otto: "running" });
  show.mockResolvedValueOnce(CANCEL!);
  expect(await ask.first()).toBe(false);
  expect(show).toHaveBeenCalledTimes(4);
});

it("#6302: a sign-out closes the question on Windows and restarts nothing", async () => {
  for (const answer of [STOP, CANCEL]) {
    const { ask, show } = asker({ Ada: "running" });
    // As Electron answers a dialog its signal closed, or as a press that came at the same time.
    show.mockImplementationOnce(
      (_, signal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve(answer!))),
    );
    const asked = ask.first();
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    ask.end();
    expect(await asked).toBe(false);
    // The person called the sign-out off: the next Restart asks again.
    show.mockResolvedValueOnce(STOP!);
    expect(await ask.first()).toBe(true);
  }
});

it("#6302: a yes just before the installer on Windows holds the runs again, and covers none that began before that", async () => {
  const { ask, show, now, said, pause, caughtUp } = asker({ Ada: "idle", Otto: "idle" });
  expect(await ask.first()).toBe(true);
  // One the engine had started, not known here until caught up.
  caughtUp.mockImplementationOnce(async () => void (now.own = engine({ Ada: "running" })));
  show.mockResolvedValue(STOP!);
  // The question outlasted the engine's own pause: Otto began before the runs were held again.
  pause.mockImplementationOnce(
    async () => void (now.own = engine({ Ada: "running", Otto: "running" })),
  );
  expect(await ask.ready(pause)).toBe(true);
  expect(said()).toEqual([
    "Ada is still working. Quit and stop it?",
    "2 bots are still working. Quit and stop them?",
  ]);
  expect(pause).toHaveBeenCalledTimes(2);
  expect(pause.mock.invocationCallOrder[1]).toBeGreaterThan(show.mock.invocationCallOrder[1]!);
});

it("#6302: a sign-out after the yes ends that restart on Windows, and the next Restart asks anew", async () => {
  const { ask, show, pause } = asker({ Ada: "running" });
  show.mockResolvedValue(STOP!);
  expect(await ask.first()).toBe(true);
  expect(ask.ended).toBe(false);
  ask.end();
  expect(ask.ended).toBe(true);
  expect(await ask.ready(pause)).toBe(false);
  expect(show).toHaveBeenCalledOnce();
  expect(await ask.first()).toBe(true);
  expect(ask.ended).toBe(false);
  expect(await ask.ready(pause)).toBe(true);
  expect(show).toHaveBeenCalledTimes(2);
});

it("#6302: a question that couldn't show, or that the app's own quit overtook, is no yes", async () => {
  const { ask, show, now } = asker({ Ada: "running" });
  show.mockRejectedValueOnce(new Error("no dialog"));
  expect(await ask.first()).toBe(false);
  show.mockImplementationOnce(async () => {
    now.quitting = true;
    return STOP!;
  });
  expect(await ask.first()).toBe(false);
});
