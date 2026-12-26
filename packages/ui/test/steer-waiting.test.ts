// "Telling it now…" under a message sent into a running turn (#6228): one the bot takes within the
// first moment never shows it. Timers are the test's own, run forward by hand.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SteerWaiting, TELLING_AFTER_MS } from "../src/Conversation.tsx";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { toJSON(): unknown; unmount(): void };
  act(work: () => void): void;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("#6228: Telling it now… shows only once a message has waited a while", () => {
  let line!: ReturnType<typeof create>;
  const run = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  act(() => {
    line = create(createElement(SteerWaiting));
  });
  expect(line.toJSON()).toBeNull();
  run(TELLING_AFTER_MS - 1);
  expect(line.toJSON()).toBeNull();
  run(1);
  expect(JSON.stringify(line.toJSON())).toContain("Telling it now…");
  act(() => line.unmount());
});
