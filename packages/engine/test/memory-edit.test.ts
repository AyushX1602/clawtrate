// An edit of one memory note (#6382): it changes that note alone, byte for byte, or nothing. Through
// the calls an app makes, on files in a bot's folder and in the person's profile. No agent runs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { createBot } from "../src/bots/index.ts";
import type { MemoryEntry } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

const TASK = "task-1";
/** Where a note can be: the bot's two files, a chat's notes and the person's profile. */
const FILES = ["USER.md", "MEMORY.md", `memory/tasks/${TASK}.md`, "profile"] as const;
type File = (typeof FILES)[number];

type Answer = { value: unknown } | { refused: string };

/** An engine with one ready bot, one chat and a profile, and the calls an app makes of its memory. */
function setUp(file: File, content: string | Uint8Array) {
  const home = tempDir("memory-edit-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  let ids = 0;
  // The first new id is the chat's.
  const record = testRecord(path, { newId: () => (ids++ === 0 ? TASK : `id-${ids}`) });
  const { id: botId } = createBot(botsRoot, { name: "Planner", job: "Plans.", agent: "codex" });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES (?, 'Planner', 'null', 'codex', 'full', 0, 'ready')`,
  ).run(botId);
  db.close();
  record.commit({ id: "create", kind: "task.create", payload: { botId }, at: 1 });
  const place = { record, botsRoot, profile: join(home, "profile") };
  const at = file === "profile" ? join(place.profile, "USER.md") : join(botsRoot, botId, file);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, content);
  const calls = { ...botReaders(place), ...botCallers(place) } as unknown as Record<
    string,
    (payload: Record<string, unknown>) => Answer
  >;
  const ask = (kind: string, payload: Record<string, unknown> = {}): Answer =>
    calls[kind]!({ botId, ...payload });
  /** The notes of the file, as an app lists them. */
  const notes = (): MemoryEntry[] => {
    const answer = ask("bot.memory");
    if ("refused" in answer) throw new Error(answer.refused);
    return (answer.value as { items: MemoryEntry[] }).items;
  };
  return {
    ask,
    notes,
    /** An edit as an app from before #6382 sends it. */
    old: (id: string, text: string) => ask("bot.memory.item", { id, text }),
    text: () => readFileSync(at, "utf8"),
    bytes: () => readFileSync(at),
    events: () => record.eventsAfter(0).map(({ kind }) => kind),
    archive: () => {
      const archived = file === "profile" ? join(place.profile, "archive.md") : undefined;
      try {
        return readFileSync(archived ?? join(botsRoot, botId, "archive/memory.md"), "utf8");
      } catch {
        return "";
      }
    },
  };
}

/** Notes with something an app from before doesn't show, and how it shows each. */
const HIDING = [
  ["a link", "- Book at [the hall](https://example.com/hall).", "Book at the hall."],
  ["code", "- Run `make plan` first.", "Run make plan first."],
  ["a second line", "- Call the tuner\n  before noon.", "Call the tuner\nbefore noon."],
] as const;
const AROUND = (note: string) => `# Notes\n\n- Likes tea.\n${note}\n- Runs on Fridays.\n`;

describe("#6382: an edit from an app from before", () => {
  it.each(HIDING)(
    "#6382: a note with %s saved without typing leaves the file as it was",
    (_what, note, shown) => {
      const e = setUp("MEMORY.md", AROUND(note));
      const listed = e.notes()[1]!;
      expect(listed.text).toBe(shown);
      const events = e.events();
      expect(e.old(listed.id, shown)).toEqual({ value: {} });
      expect(e.text()).toBe(AROUND(note));
      expect(e.archive()).toBe("");
      expect(e.events()).toEqual(events);
    },
  );

  it.each(HIDING)("#6382: a note with %s isn't changed", (_what, note, shown) => {
    const e = setUp("MEMORY.md", AROUND(note));
    const events = e.events();
    expect(e.old(e.notes()[1]!.id, `${shown} Soon.`)).toEqual({
      refused: "Update Clawtrate to make this change.",
    });
    expect(e.text()).toBe(AROUND(note));
    expect(e.archive()).toBe("");
    expect(e.events()).toEqual(events);
  });

  it.each(FILES)("#6382: an ordinary note in %s is changed, and only that one", (file) => {
    const content = "Likes tea.\r\n\r\n- Runs on Fridays.\r\n- [Hall](https://example.com/a)";
    const e = setUp(file, content);
    expect(e.old(e.notes()[1]!.id, "Runs on Mondays.")).toEqual({ value: {} });
    expect(e.text()).toBe(content.replace("Fridays", "Mondays"));
  });
});

describe("#6382: a change that would hide or join another note", () => {
  const THREE = "Likes tea.\n\nRuns on Fridays.\n\nSwims on Sundays.\n";

  it.each(["<!-- pending", "```", "# Tea", "<!-- done -->"])(
    "#6382: %s isn't saved, and nothing is written",
    (text) => {
      const e = setUp("MEMORY.md", THREE);
      const events = e.events();
      expect(e.old(e.notes()[0]!.id, text)).toEqual({
        refused: "That text would not stay one item there.",
      });
      expect(e.text()).toBe(THREE);
      expect(e.archive()).toBe("");
      expect(e.events()).toEqual(events);
    },
  );
});
