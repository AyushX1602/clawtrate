// A run on the engine that was given several messages and failed (#6185): its card says that the bot
// may not have all of them, how many Try again sends, and sends them with one press.
import { test } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, TASK, type Fixture } from "./link-chips-helpers.ts";

const LINE =
  "Claude Code stopped before Clawtrate could tell whether Otto got everything you sent. " +
  "Check what Otto did before you send it again.";
const SAID = [
  "Which folders can go?",
  "Leave the photos alone.",
  "And list the biggest files first.",
];

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6185: a failed run given three messages says that Try again sends all three", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&access=admin`, "dark");
      await onEngine(page);
      await page.evaluate(
        ({ key, line, said, at }) =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
            (state) => {
              const chat = state.transcripts[key]!;
              const items = said.map((text, i) => ({
                ...{ id: `said-${i}`, messageId: `said-${i}`, role: "user" as const },
                ...{ timestamp: at + i * 1_000, model: null },
                blocks: [{ kind: "text" as const, text }],
                // As the engine's client gives a message sent into the run while it went on.
                ...(i > 0 && { steered: true as const, intoRun: "cut-off" }),
              }));
              const run = {
                ...{ ...chat.runs[0]!, id: "cut-off", state: "failed" as const },
                ...{ outcomeKnown: true, anchorItemId: "said-0", anchorKeyed: true as const },
                ...{ messageId: null, startedAt: at, reportedStartAt: at, endedAt: at + 9_000 },
                ...{ text: "", steps: [], sendsAgain: said.length },
                error: { message: line, kind: "process-ended" as const, detail: line },
              };
              const next = { ...chat, items, runs: [run], outbox: [] };
              return { ...state, transcripts: { ...state.transcripts, [key]: next } };
            },
          ),
        { key: TASK, line: LINE, said: SAID, at: NOW.getTime() - 60_000 },
      );
      const card = page.getByTestId("turn-error");
      await expect(card).toContainText(LINE);
      await expect(card.getByTestId("sends-all")).toHaveText(
        "Try again sends all 3 messages from this run.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`try-again-all-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Try again" }).click();
      const sent = await page.evaluate(
        () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent,
      );
      expect(sent.filter(({ type }) => type === "sendAgain")).toEqual([
        { type: "sendAgain", key: TASK, messageId: "said-0" },
      ]);
    });
  });
}
