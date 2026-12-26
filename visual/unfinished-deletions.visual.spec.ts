// The permanent deletions that didn't finish, at the foot of Settings › General, against approved
// records at 1440 and at phone width, dark and light: a bot whose chats are still there, a file held
// open, one that can't be checked, the question before each that needs one, and the notice that says
// so as the app opens. What the engine answers is made up here.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, UnfinishedDeletion } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";

const BOTS = "/Users/you/clawtrate/bots/.removed";
const LEFT: UnfinishedDeletion[] = [
  { id: "ada-1", name: "Ada", botId: "ada", path: `${BOTS}/ada-1` },
  {
    id: "2",
    name: "Quartermaster of the weekend sailing club",
    path: `${BOTS}/quartermaster-2`,
    filesLeft: "busy",
    triedAt: NOW.getTime() - 3_600_000,
  },
  {
    id: "3",
    name: "Iris",
    path: `${BOTS}/iris-3`,
    filesLeft: "changed",
    triedAt: NOW.getTime() - 86_400_000,
  },
];

type Scene = {
  clawtrateFixture: {
    invoke(command: { type: string; id?: string }): Promise<unknown>;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
};

/** What the engine has left, read as the app reaches it; a file it holds stays held. */
const unfinished = (page: Page, given: UnfinishedDeletion[]) =>
  page.evaluate((first) => {
    const { clawtrateFixture: fixture } = window as unknown as Scene;
    const invoke = fixture.invoke.bind(fixture);
    let left = first;
    fixture.invoke = async (command) => {
      if (command.type === "listUnfinishedDeletions") return left;
      const held = left.find(({ id }) => id === command.id)?.filesLeft;
      if (command.type === "finishDeletion" && held !== undefined) return { filesLeft: held };
      if (command.type !== "finishDeletion" && command.type !== "dismissDeletion")
        return invoke(command);
      left = left.filter(({ id }) => id !== command.id);
      return {};
    };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, hello: state.connection.hello + 1 },
    }));
  }, given);

for (const size of SIZES.filter((each) => each.name === "1440" || each.name === "phone"))
  for (const theme of THEMES)
    test.describe(`Unfinished deletions ${size.name} ${theme}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (what: string) => `unfinished-deletions-${what}-${theme}-${size.name}.png`;

      test("#6133: a notice says a deletion didn't finish and leads to its row, where Delete asks before the chats go", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`,
          theme,
        );
        await unfinished(page, LEFT.slice(0, 1));
        const notice = page.getByTestId("rail-notice");
        await expect(notice).toContainText("Clawtrate couldn't finish deleting Ada.");
        await picture(page, name("notice"));
        await notice.getByRole("button", { name: "See" }).click();
        const settings = page.getByTestId("settings");
        await expect(settings.locator("#b-section-title")).toHaveText("General");
        const group = settings.getByRole("group", { name: "Unfinished deletions" });
        await expect(group).toContainText("Its chats and files are still on");
        await group.getByRole("button", { name: "Delete" }).click();
        const question = page.getByRole("alertdialog", { name: "Delete Ada's chats and files?" });
        await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("sure"));
        await question.getByRole("button", { name: "Delete" }).click();
        await expect(question).toHaveCount(0);
        await expect(group).toHaveCount(0);
      });

      test("#6133: each unfinished deletion says what is still there, why, and where its folder is", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`,
          theme,
        );
        await unfinished(page, LEFT);
        await page.keyboard.press("ControlOrMeta+,");
        await settingsPage(page).getByRole("button", { name: "General", exact: true }).click();
        const group = page.getByRole("group", { name: "Unfinished deletions" });
        const rows = group.locator(".sp-row");
        await expect(rows).toHaveCount(LEFT.length);
        // Nothing is cut at its edge, however narrow the page.
        for (const row of await rows.all())
          expect(await row.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await group.scrollIntoViewIfNeeded();
        await picture(page, name("list"));
        await rows.nth(1).getByRole("button", { name: "Delete" }).click();
        await expect(rows.nth(1)).toContainText("It still couldn't be deleted.");
        await rows
          .nth(1)
          .getByRole("button", { name: /^About/ })
          .click();
        await expect(group.getByRole("note")).toContainText(`${BOTS}/quartermaster-2`);
        await group.scrollIntoViewIfNeeded();
        await picture(page, name("still"));
        await rows.nth(2).getByRole("button", { name: "Dismiss" }).click();
        await expect(page.getByRole("alertdialog")).toContainText("The folder stays on");
        await picture(page, name("unsure"));
      });
    });
