// Throwaway: what each small line shows over a person's own picture.
import { test, type Page } from "@playwright/test";
import { expect, openFixture, OTTO_DISK, settingsPage } from "./fixture.ts";

async function own(page: Page) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  const choose = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach image" }).click();
  await (await choose).setFiles("assets/brand/logo.png");
  await page.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    page.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
}
const shot = async (page: Page, name: string) => {
  await expect(page.locator(".conversation > .conversation-wallpaper")).toBeVisible();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(800);
  await expect.soft(page).toHaveScreenshot(name);
};
test("own: thinking", async ({ page }) => {
  await own(page);
  await openFixture(page, "scene=run-reasoning&thinking=show&panel=closed&engine=on");
  await expect(page.getByTestId("status-thought")).toBeVisible();
  await shot(page, "own-thinking.png");
});
test("own: load note and saved", async ({ page }) => {
  await own(page);
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on`);
  await page.evaluate(() => {
    const note = document.createElement("p");
    note.className = "load-note";
    note.append("Couldn't refresh this conversation. Showing what was loaded before.");
    const saved = document.createElement("div");
    saved.className = "saved-wait";
    saved.innerHTML = '<span class="other-wrap">Kept on this Mac. You can go on writing.</span>';
    document.querySelector(".transcript-inner")!.append(note);
    document.querySelector(".composer-box")!.closest("form, .composer")!.before(saved);
    for (let box = note.parentElement; box; box = box.parentElement) box.scrollTop = 1e6;
  });
  await shot(page, "own-load-saved.png");
});
test("own: a run opened", async ({ page }) => {
  await own(page);
  await openFixture(page, "scene=actions-long&panel=closed&engine=on&thinking=show");
  await shot(page, "own-run-closed.png");
  for (const line of await page.locator(".run-line > summary, .thought > summary").all())
    if (await line.isVisible()) await line.click();
  await shot(page, "own-run-open.png");
  await page.evaluate(() =>
    document.querySelector(".thought-body, .run-actions")?.scrollIntoView({ block: "center" }),
  );
  await shot(page, "own-run-open-2.png");
});
