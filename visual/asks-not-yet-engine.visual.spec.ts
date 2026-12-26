// OpenCode where its bots can't ask before changes yet, against approved records at 1440 and at
// phone width: the bot's own Ask before changes, New bot's choice, off and with the reason, and
// Duplicate, which makes no such bot. The agents, computers and accounts are made up, as the engine's
// client folds them.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;
const CHAT = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const FACT = "Asking before changes doesn't work with OpenCode on Windows yet.";
const line = (name: string) => `${FACT} Choose another agent, or give ${name} full access.`;

type Host = {
  clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
};

/** Otto on OpenCode, asking first, beside Claude Code, on a Windows computer. */
const onWindows = (page: Page) =>
  page.evaluate(() => {
    const agents = ["claude", "opencode"] as const;
    const not = (kind: string) => (kind === "opencode" ? { asksNotYet: true as const } : {});
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this PC" },
      workMachines: [],
      engineAgents: agents.map((kind) => ({
        ...{ agent: kind, state: "ready" as const, canInstall: true, canSignIn: true },
        ...{ installCommand: null, installing: false, installUnfinished: false },
        ...{ signingIn: false, lastSignIn: null, canAskFirst: true, ...not(kind) },
      })),
      bots: state.bots.map((each) =>
        each.id === "otto" ? { ...each, permissions: "ask" as const } : each,
      ),
      accounts: {
        ...state.accounts,
        ...{ status: "ready", modelsStatus: "ready", error: null },
        accounts: agents.map((provider): GatewayAccount => ({
          ...{ id: `${provider}:${provider}`, provider, label: "Default", type: null },
          ...{ status: "ok", expiresAt: null, kind: "subscription", made: null, keptBy: null },
          ...{ logoutSupported: false, subscription: provider, ...not(provider) },
        })),
        models: agents.map((provider) => ({
          ...{ provider, id: "default", available: true, levels: [], defaultLevel: null },
          name: provider === "claude" ? "Claude Code picks" : "OpenCode picks",
          supportsFast: false,
        })),
        bindings: state.accounts.bindings.map((each) =>
          each.botId !== "otto"
            ? each
            : {
                ...each,
                ...{ primary: "opencode/default@opencode:opencode", provider: "opencode" },
                ...{ model: "default", account: "opencode:opencode", mode: "account" as const },
                ...{ fallbacks: null, suffixLost: false, accountMissing: false, effort: null },
                ...{ order: null, fallbacksUnwritten: false },
                evidence: { ...each.evidence, status: "none" as const, lostAt: null },
              },
        ),
      },
    }));
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES as readonly Theme[]) {
    test.describe(`An agent that can't ask first yet at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("a bot's settings say why it can't ask, and its switch still turns off", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onWindows(page);
        const row = page.getByTestId("bot-settings").getByTestId("bot-ask-first");
        await expect(row).toContainText(line("Otto"));
        await expect(row.getByRole("switch")).toBeEnabled();
        await row.scrollIntoViewIfNeeded();
        await picture(page, `asks-not-yet-settings-${theme}-${size.name}.png`);
      });

      test("Duplicate of a bot that asks says why it can't be made, and isn't offered", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onWindows(page);
        await page.getByRole("button", { name: "Duplicate…" }).click();
        const dialog = page.getByTestId("duplicate-bot");
        await expect(dialog.getByTestId("copy-not-yet")).toHaveText(line("Otto"));
        await expect(dialog.getByTestId("copy-name")).toHaveValue("Otto copy");
        await expect(dialog.getByTestId("copy-send")).toBeDisabled();
        await picture(page, `asks-not-yet-duplicate-${theme}-${size.name}.png`);
      });

      test("New bot shows Ask me first turned off with the reason, and Create waits for the choice", async ({
        page,
      }) => {
        await openFixture(page, CHAT, theme);
        await onWindows(page);
        await page.keyboard.press("ControlOrMeta+n");
        const dialog = page.getByTestId("new-bot");
        await dialog.getByRole("textbox", { name: "Name" }).fill("Viral");
        await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes.");
        await dialog.getByRole("button", { name: "Next" }).click();
        await dialog.getByRole("radio", { name: /^OpenCode/ }).click();
        const why = dialog.getByText(line("Viral"));
        await expect(why).toBeVisible();
        const off = dialog.getByRole("radio", { name: "Ask me first" });
        const free = dialog.getByRole("radio", { name: "Let it work without asking" });
        await expect(off).toBeDisabled();
        const color = (choice: typeof off) =>
          choice.evaluate((element) => getComputedStyle(element).color);
        expect(await color(off), "it looks turned off").not.toBe(await color(free));
        await expect(dialog.getByTestId("create")).toBeDisabled();
        await why.scrollIntoViewIfNeeded();
        await picture(page, `asks-not-yet-new-bot-${theme}-${size.name}.png`);
        await free.click();
        await expect(why).toHaveCount(0);
        await expect(dialog.getByText(FACT)).toBeVisible();
        await expect(dialog.getByTestId("create")).toBeEnabled();
      });
    });
  }
}
