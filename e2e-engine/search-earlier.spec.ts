import { expect, test } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import {
  found,
  inView,
  land,
  marked,
  openBot,
  palette,
  rows,
  search,
  transcript,
} from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";

test("#6505: opening a search hit reads the earlier page before reporting the chat limit", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Bayberry");
    const key = await seedTask(engine.url, bot, "Alder log");
    const other = await openViewer(engine.url);
    let middle = "";
    try {
      await other.call({ type: "openSession", key });
      // The host first sends the last 100 messages. Each entry has one scripted reply.
      for (let n = 1; n <= 110; n++) {
        const line =
          n === 40 ? "Six CLOVER leaves" : n === 5 ? "Seven PEBBLE stones" : "Entry " + n;
        const { messageId } = await sendFrom(other, key, line);
        if (n === 40) middle = messageId;
      }
      await expect.poll(() => other.state().transcripts[key]?.items.at(-1)?.role).toBe("assistant");
    } finally {
      other.close();
    }
    await seedTask(engine.url, bot, "Birch log");
    await openBot(page, engine.url, "Bayberry", "Birch log");
    await land(page, "CLOVER");
    await expect(found(page)).toHaveAttribute("data-message", middle);
    await expect.poll(() => marked(page)).toEqual(["text: CLOVER"]);
    await expect.poll(() => inView(page, 0)).toBe(true);
    // Replacing the earlier page's estimated height used to scroll the right hit out of view.
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(async () => {
        for (let n = 0; n < 4; n++) await new Promise((done) => requestAnimationFrame(done));
      });
      await expect(found(page)).toHaveAttribute("data-message", middle);
      expect(await inView(page, 0)).toBe(true);
    }
    await search(page, "PEBBLE");
    await rows(page).filter({ hasText: "Seven PEBBLE stones" }).click();
    await expect(palette(page)).toContainText("earlier than");
    await expect(palette(page)).toContainText("Open the task at its latest");
    await expect(transcript(page).getByText("Seven PEBBLE stones", { exact: true })).toHaveCount(0);
  } finally {
    await engine.stop();
  }
});
