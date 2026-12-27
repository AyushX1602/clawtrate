import {
  parseBridgeCommand,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import * as folded from "../src/cards/first-words.ts";
import { draftScopeOf } from "../src/legacy-drafts.ts";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { MessageProvider, MessageUnit, messageOf } from "../src/Messages.tsx";
import { SearchPalette, type SearchTarget } from "../src/search/SearchPalette.tsx";
import { ReplyCodeBlock } from "../src/work/CodeBlock.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  storage,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
beforeAll(() => {
  Object.assign(document, { getElementById: () => ({ scrollIntoView() {} }) });
  Object.assign(globalThis, { cancelAnimationFrame() {} });
});

it("#6512: More saves exact answers for another client to read and remove in Search without opening an unread task", async () => {
  const words = "Water the tomatoes. ".repeat(15);
  const repliesToSave = [
    "Start here.\n\n~~~text\n" + words + "First answer.\n~~~",
    "**Greenhouse**\n\n" + words.repeat(110) + "Second answer.",
  ];
  const { address, agent, clock } = await engine(
    [...repliesToSave, "Later reply."].map((text) => [{ type: "say" as const, pieces: [text] }]),
  );
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Garden" });
  const replies = (count: number) =>
    until(me.client, (state) => {
      const chat = state.transcripts[key]!;
      return (
        chat.runs.filter((run) => run.state === "completed").length === count &&
        chat.items.filter((item) => item.role === "assistant").map((item) => item.id)
      );
    });
  const send = (text: string) =>
    me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  await replies(1);
  await send("Second");
  const ids = await replies(2);
  let state = me.client.state;
  let viewer = me;
  const calls: BridgeCommand[] = [];
  let pending: Promise<unknown> | undefined;
  const invoke = (command: BridgeCommand) => {
    const result = viewer.apply(parseBridgeCommand(command));
    if (command.type === "saveAnswer" || command.type === "readSavedAnswers") {
      calls.push(command);
      pending = result;
    }
    return result;
  };
  const settle = () =>
    act(async () => {
      await pending;
    });
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke,
    send: invoke,
    info: { engine: true },
  } as unknown as ClawtrateBridge;
  const opened: SearchTarget[] = [];
  let tree: Renderer;
  const draw = async (view: ClawtrateState, id?: string) => {
    state = view;
    const transcript = state.transcripts[key]!;
    const children = id
      ? createElement(MessageProvider, {
          env: {
            taskKey: key,
            botName: "Ada",
            transcript,
            canOperate: true,
            connected: true,
            openThread() {},
            announce() {},
          },
          children: createElement(MessageUnit, {
            message: messageOf(transcript, id),
            children: words,
          }),
        })
      : createElement(SearchPalette, {
          state,
          mac: true,
          onOpen: (target) => {
            opened.push(target);
            tree.unmount();
          },
          onClose() {},
        });
    await act(async () => {
      const app = createElement(BridgeProvider, { bridge, children });
      if (tree) tree.update(app);
      else tree = create(app);
    });
  };
  const click = (node: Instance) =>
    act(async () => {
      (node.props.onClick as (event: unknown) => void)({
        currentTarget: { getBoundingClientRect: () => ({}), isConnected: true, focus() {} },
      });
    });
  const more = async (id: string) => {
    await draw(me.client.state, id);
    await click(
      tree.root.findAll(
        (node) => node.type === "button" && String(node.props["aria-label"]).startsWith("More for"),
      )[0]!,
    );
    return tree.root.findAll((node) => node.type === Menu)[0]!.props.entries as MenuEntry[];
  };
  const rows = () => tree.root.findAllByProps({ role: "option" });
  const note = () => tree.root.findAll((node) => node.type === "article")[0];
  const button = (label: string) =>
    tree.root.findAll((node) => node.type === "button" && node.props.children === label)[0]!;
  const draft = `${draftScopeOf(state.connection)}|${key}`;
  writeDraft(draft, "Half a thought");
  const save = async (id: string) => {
    const entries = await more(id);
    const found = entries.find((entry) => entry.kind === "item" && entry.label === "Save answer");
    if (found?.kind !== "item") throw Error("No Save answer");
    await act(() => found.onSelect());
  };
  const refused = vi.spyOn(bridge, "invoke").mockRejectedValueOnce(new Error("Timed out"));
  await save(ids[0]!);
  refused.mockRestore();
  const alerts = () => tree.root.findAllByProps({ role: "alert" }).map(textOf);
  expect(alerts()).toContain("Couldn't save this answer.");
  for (const id of ids) {
    await save(id);
    await settle();
    expect(alerts()).toEqual([]);
    clock.advance(1);
  }
  expect(calls).toMatchObject(
    ids.map((messageId) => ({ type: "saveAnswer", messageId, saved: true })),
  );
  expect(JSON.stringify([...storage])).not.toContain("Water the tomatoes");
  await send("Third");
  await replies(3);
  await me.apply({ type: "markTask", key, unread: true, opened: false, stamp: stamp(me.client) });
  viewer = await peer(address);
  const unread = (state: ClawtrateState) =>
    state.tasksByBot[botId]?.find((task) => task.key === key)?.unread;
  await until(viewer.client, unread);
  const showSaved = () => click(tree.root.findAllByProps({ "aria-label": "Saved answers" })[0]!);
  await draw(viewer.client.state);
  await settle();
  expect(calls.filter((command) => command.type === "readSavedAnswers")).toHaveLength(0);
  expect(rows()).toHaveLength(0);
  const cached = vi.spyOn(folded, "firstWords");
  await showSaved();
  await settle();
  expect(rows()).toHaveLength(2);
  expect(cached).not.toHaveBeenCalledWith(expect.stringContaining("Greenhouse"));
  cached.mockRestore();
  expect(rows()[0]?.props["aria-label"]).toMatch(/Greenhouse$/);
  expect(rows()[0]?.props["aria-label"]).not.toContain("**");
  expect(rows()[0]?.props["aria-label"]).not.toContain("Second answer.");
  expect(rows()[1]?.props["aria-label"]).toContain("Start here.");
  expect(rows()[1]?.props["aria-label"]).not.toContain("~~~");
  for (const index of [0, 1]) {
    await click(rows()[index]!);
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: "readSavedAnswers", messageId: ids[1 - index] });
    if (index === 0) {
      const firstPage = textOf(note()!);
      const read = vi.spyOn(bridge, "invoke").mockRejectedValueOnce(new Error("Timed out"));
      await click(button("Show more of this answer"));
      read.mockRestore();
      expect(note()).toBeDefined();
      expect(textOf(note()!)).toContain("Couldn't load more of this answer.");
      expect(textOf(note()!)).toContain(firstPage.split("Show more of this answer")[0]!);
      await click(button("Show more of this answer"));
      await settle();
    }
    expect(rows().every((row) => !String(row.props["aria-label"]).includes("Second answer."))).toBe(
      true,
    );
    if (index === 0) {
      expect(textOf(note()!.findAll((node) => node.type === "strong")[0]!)).toBe("Greenhouse");
      expect(
        textOf(
          note()!
            .findAll((node) => node.type === "p")
            .at(-1)!,
        ),
      ).toBe(words.repeat(110) + "Second answer.");
      await click(button("Back"));
      expect(note()).toBeUndefined();
    } else {
      expect(note()!.findAll((node) => node.type === ReplyCodeBlock)[0]!.props.text).toContain(
        words + "First answer.",
      );
    }
  }
  const hold = (kind: string) =>
    new Promise<void>((resolve) => {
      viewer.hold.when = (frame) =>
        frame.t === "answer" &&
        viewer.sockets[0]!.sent.some((read) => read.kind === kind && read.id === frame.id);
      viewer.hold.onHeld = resolve;
    });
  const release = async () => {
    viewer.hold.when = null;
    await act(async () => {
      viewer.hold.frames.shift()!.deliver();
      await pending;
    });
  };
  const removing = hold("message.save");
  await click(button("Remove from saved"));
  await removing;
  expect(note()).toBeUndefined();
  expect(rows().every((row) => row.props["aria-disabled"])).toBe(true);
  expect(textOf(tree!.root.findAllByProps({ "data-testid": "search-announcer" })[0]!)).toBe(
    "Removing answer…",
  );
  await click(rows()[0]!);
  expect(calls.at(-1)?.type).toBe("saveAnswer");
  await release();
  expect(rows()).toHaveLength(1);
  expect(note()).toBeUndefined();
  expect(calls.at(-1)).toMatchObject({ type: "saveAnswer", messageId: ids[0], saved: false });
  expect(opened).toEqual([]);
  expect(viewer.client.state.transcripts[key]).toBeUndefined();
  expect(unread(viewer.client.state)).toBe(true);
  expect(
    viewer.sockets[0]!.sent.filter(
      (frame) =>
        frame.stream === "task" || frame.kind === "task.history" || frame.kind === "task.mark",
    ),
  ).toEqual([]);
  await me.apply({ type: "renameTask", key, label: "Watering", stamp: stamp(me.client) });
  await until(viewer.client, (state) =>
    state.tasksByBot[botId]?.some((task) => task.title === "Watering"),
  );
  await draw(viewer.client.state);
  expect(rows()[0]?.props["aria-label"]).toContain("Watering");
  const hello = viewer.client.state.connection.hello;
  const old = { ...stamp(viewer.client), hello: hello + 1 };
  await expect(viewer.apply({ type: "readSavedAnswers", stamp: old })).rejects.toThrow();
  await expect(
    viewer.apply({
      type: "saveAnswer",
      stamp: old,
      saved: false,
      saveId: "old",
      messageId: ids[1]!,
    }),
  ).rejects.toThrow();
  const held = hold("messages.saved");
  await click(rows()[0]!);
  await held;
  await draw({ ...state, connection: { ...state.connection, scopes: [] } });
  await release();
  expect(rows()).toHaveLength(0);
  expect(note()).toBeUndefined();
  await draw({ ...state, connection: { ...state.connection, scopes: ["read"], hello: hello + 1 } });
  expect(rows()).toHaveLength(0);
  await showSaved();
  await expect(pending).rejects.toThrow("This changed while you were choosing");
  expect(rows().map((row) => row.props["aria-label"])).toEqual(["Try again"]);
  await draw(viewer.client.state);
  expect(rows()).toHaveLength(0);
  await showSaved();
  await settle();
  expect(rows()).toHaveLength(1);
  const field = tree!.root.findAllByProps({ role: "combobox" })[0]!;
  const readCount = calls.length;
  for (const value of ["a", "ab", ""]) {
    await act(() => (field.props.onChange as (event: unknown) => void)({ target: { value } }));
  }
  expect(calls).toHaveLength(readCount);
  expect(rows()).toHaveLength(0);
  await showSaved();
  await settle();
  expect(rows()).toHaveLength(1);
  expect(readDraft(draft)).toBe("Half a thought");
  writeDraft(draft, "");
  await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
  await until(viewer.client, (state) => !state.tasksByBot[botId]?.some((task) => task.key === key));
  await draw(viewer.client.state);
  await settle();
  expect(rows()).toHaveLength(0);
  const empty = () => textOf(tree!.root.findAllByProps({ className: "s-status" })[0]!);
  expect(empty()).toContain("Choose Save answer");
  const live = viewer.client.state;
  await draw({ ...live, connection: { ...live.connection, canOperate: false, scopes: ["read"] } });
  expect(empty()).toBe("No saved answers yet.");
  expect(agent.started).toHaveLength(3);
});

async function savedList(count: number, archive = false, text = "Water daily.") {
  const { address, clock } = await engine([[{ type: "say", pieces: [text] }]]);
  const me = await peer(address);
  const botId = await bot(me);
  const saveBed = async (i: number) => {
    const { key } = await me.apply({ type: "createTask", botId, text: "When?", label: `Bed ${i}` });
    const messageId = await until(me.client, (state) => {
      const chat = state.transcripts[key]!;
      return (
        chat.runs[0]?.state === "completed" &&
        chat.items.find((item) => item.role === "assistant")?.id
      );
    });
    await me.apply({ type: "closeSession", key });
    if (archive) await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
    await me.apply({
      type: "saveAnswer",
      messageId,
      saved: true,
      stamp: { ...stamp(me.client), hello: me.client.state.connection.hello },
    });
    clock.advance(1);
    return { key, messageId };
  };
  const oldest = await saveBed(1);
  let newest = oldest.key;
  for (let i = 2; i <= count; i++) newest = (await saveBed(i)).key;
  const viewer = await peer(address);
  const archived = (state: ClawtrateState) =>
    state.bots.find((bot) => bot.id === botId)?.archivedTasks;
  await until(viewer.client, (state) =>
    archive ? archived(state) === count : !!state.tasksByBot[botId]?.length,
  );
  const bridge = bridgeFor(viewer);
  const reads = vi.spyOn(bridge, "invoke");
  const scroller = { scrollTop: 0 };
  const reader = { scrollTop: 0 };
  const createNodeMock = (node: Instance) =>
    node.type === "article" ? reader : node.props.className === "s-body" ? scroller : null;
  let tree: Renderer;
  const draw = () =>
    act(() => {
      const children = createElement(SearchPalette, {
        state: { ...viewer.client.state, bots: [...viewer.client.state.bots] },
        mac: true,
        onOpen() {},
        onClose() {},
      });
      const app = createElement(BridgeProvider, { bridge, children });
      if (tree) tree.update(app);
      else tree = create(app, { createNodeMock });
    });
  const settle = () =>
    act(async () => {
      await reads.mock.results.at(-1)?.value;
    });
  const click = (row: Instance) => act(() => (row.props.onClick as () => void)());
  await draw();
  await click(tree!.root.findAllByProps({ "aria-label": "Saved answers" })[0]!);
  await settle();
  return {
    rows: () => tree.root.findAllByProps({ role: "option" }),
    article: () => tree.root.findAll((node) => node.type === "article")[0],
    press: (key: string) =>
      act(() => {
        const [palette] = tree.root.findAllByProps({ className: "s-palette" });
        (palette!.props.onKeyDown as (event: unknown) => void)({
          key,
          target: null,
          nativeEvent: {},
          preventDefault() {},
          stopPropagation() {},
        });
      }),
    click,
    scroller,
    reader,
    scroll: (top: number) => {
      scroller.scrollTop = top;
      const [body] = tree.root.findAllByProps({ className: "s-body" });
      (body!.props.onScroll as (event: unknown) => void)({ currentTarget: scroller });
    },
    remove: () =>
      click(
        tree.root.findAll(
          (node) => node.type === "button" && node.props.children === "Remove from saved",
        )[0]!,
      ),
    settleAnother: async (replace: boolean) => {
      const { key } = await me.apply({ type: "createTask", botId, label: "Other", text: "Other" });
      await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      await me.apply({ type: "closeSession", key });
      await until(viewer.client, (state) =>
        state.tasksByBot[botId]?.some((task) => task.key === key),
      );
      await draw();
      if (replace) await me.apply({ type: "deleteTask", key: newest, stamp: stamp(me.client) });
      await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
      await until(
        viewer.client,
        (state) => !state.tasksByBot[botId]?.some((task) => task.key === key),
      );
      expect(archived(viewer.client.state)).toBe(replace ? count : count + 1);
      await draw();
      return key;
    },
    saveBed,
    me,
    oldest,
    viewer,
    deleteNewest: async () => {
      await me.apply({ type: "deleteTask", key: newest, stamp: stamp(me.client) });
      await until(viewer.client, (state) => archived(state) === count - 1);
      await draw();
    },
    draw,
    reads,
    settle,
  };
}

it("#6512: opening a reply while page two loads keeps refreshes to the one page read", async () => {
  const list = await savedList(22, true);
  const page = Promise.withResolvers<never>();
  list.reads.mockReturnValueOnce(page.promise);
  await list.click(list.rows().at(-1)!);
  await list.click(list.rows()[1]!);
  await list.settle();
  page.reject(new Error("Page no longer needed"));
  expect(textOf(list.article()!)).toContain("Bed 21 ");
  list.reads.mockClear();
  await list.deleteNewest();
  await list.settle();
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 21 ");
  expect(list.reads).toHaveBeenCalledTimes(1);
});

it("#6512: deleting a settled task on another device clears its open saved answer and snippet", async () => {
  const list = await savedList(22, true);
  await list.click(list.rows().at(-1)!);
  await list.settle();
  expect(list.rows()).toHaveLength(22);
  list.scroll(350);
  await list.click(list.rows()[0]!);
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 22");
  list.scroller.scrollTop = 0;
  await list.deleteNewest();
  const article = list.article();
  expect.soft(article && textOf(article)).toBeUndefined();
  expect(list.rows().map((row) => row.props["aria-label"])).not.toContainEqual(
    expect.stringContaining("Bed 22"),
  );
  await list.settle();
  await list.settle();
  await list.draw();
  expect(list.scroller.scrollTop).toBe(350);
  expect(list.rows()).toHaveLength(21);
  expect(list.rows()[0]?.props["aria-label"]).toContain("Bed 21,");
  expect(list.rows().at(-1)?.props["aria-label"]).toContain("Bed 1,");
  expect(
    list.reads.mock.calls.filter(([command]) => command.type === "readSavedAnswers"),
  ).toHaveLength(5);
});

it("#6512: Enter on Show more saved answers selects and opens the first answer on the last page", async () => {
  const list = await savedList(21);
  for (let i = 0; i < 20; i++) await list.press("ArrowDown");
  const selected = () => list.rows().find((row) => row.props["aria-selected"])?.props["aria-label"];
  expect(selected()).toBe("Show more saved answers");
  await list.press("Enter");
  await list.settle();
  expect(list.rows()).toHaveLength(21);
  expect.soft(selected()).toContain("Bed 1,");
  await list.press("Enter");
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 1 ");
});

it("#6512: a deletion and another settlement in one render retire the old answer even at the same count", async () => {
  const list = await savedList(2, true);
  await list.click(list.rows()[0]!);
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 2");
  await list.settleAnother(true);
  await list.settle();
  expect(list.article()).toBeUndefined();
  expect(list.rows().map((row) => row.props["aria-label"])).toEqual([
    expect.stringContaining("Bed 1,"),
  ]);
});

it("#6512: settling an unrelated task leaves the saved answer open", async () => {
  const list = await savedList(1, true);
  await list.click(list.rows()[0]!);
  await list.settle();
  const article = list.article();
  expect(textOf(article!)).toContain("Bed 1");
  await list.settleAnother(false);
  await list.settle();
  expect(list.article()).toBe(article);
  expect(
    list.reads.mock.calls.filter(([command]) => command.type === "readSavedAnswers"),
  ).toHaveLength(2);
});

it("#6512: removing a page-two answer selects the next survivor, then the previous one at the end", async () => {
  const list = await savedList(22);
  await list.click(list.rows().at(-1)!);
  await list.settle();
  await list.click(list.rows()[20]!);
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 2 ");
  for (const bed of [1, 3]) {
    await list.remove();
    await list.settle();
    expect(list.rows().find((row) => row.props["aria-selected"])?.props["aria-label"]).toContain(
      `Bed ${bed},`,
    );
    await list.press("Enter");
    await list.settle();
    expect(textOf(list.article()!)).toContain(`Bed ${bed} `);
  }
});

it("#6512: a second settled answer stays readable after a different saved task is deleted", async () => {
  const list = await savedList(3, true);
  await list.click(list.rows()[1]!);
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 2 ");
  (list.article()!.props.onScroll as (event: unknown) => void)({
    currentTarget: { scrollTop: 180 },
  });
  await list.deleteNewest();
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 2 ");
  expect(list.reader.scrollTop).toBe(180);
  expect(list.rows().map((row) => row.props["aria-label"])).toEqual([
    expect.stringContaining("Bed 2,"),
    expect.stringContaining("Bed 1,"),
  ]);
});

it("#6512: saved HTML and SVG replies show their exact source without live content or actions", async () => {
  for (const text of [
    "<div>Garden</div>",
    '<!doctype html>\n<html><body><img src="https://example.invalid/photo">Garden</body></html>',
    '<svg>\n<image href="https://example.invalid/photo"/><text>Garden</text>\n</svg>',
  ]) {
    const list = await savedList(1, false, text);
    await list.click(list.rows()[0]!);
    await list.settle();
    const article = list.article()!;
    expect.soft(article.findAll((node) => node.type === "pre").map(textOf)).toContain(text);
    expect(
      article.findAll((node) =>
        ["html", "img", "svg", "image", "iframe", "a", "button"].includes(String(node.type)),
      ),
    ).toHaveLength(0);
  }
});

it("#6512: a saved reply keeps an HTML sample between paragraphs without drawing it", async () => {
  const sample = '<section><img src="https://example.invalid/photo">Garden</section>';
  const list = await savedList(1, false, "**Today**\n\n" + sample + "\n\nTomorrow");
  await list.click(list.rows()[0]!);
  await list.settle();
  const article = list.article()!;
  expect(article.findAll((node) => node.type === "pre").map(textOf)).toContain(sample);
  expect(article.findAll((node) => node.type === "strong").map(textOf)).toContain("Today");
  expect(article.findAll((node) => node.type === "img" || node.type === "iframe")).toHaveLength(0);
});

it("#6512: an inline SVG followed by a caption stays readable as source", async () => {
  const sample = '<svg><circle r="5"/></svg>';
  const list = await savedList(1, false, sample + "\n\n**Legend**");
  await list.click(list.rows()[0]!);
  await list.settle();
  const article = list.article()!;
  expect(article.findAll((node) => node.type === "p").map(textOf)).toContain(sample);
  expect(article.findAll((node) => node.type === "strong").map(textOf)).toContain("Legend");
  expect(article.findAll((node) => node.type === "svg" || node.type === "circle")).toHaveLength(0);
});

it("#6512: an empty last page after removal on another device selects the last saved answer", async () => {
  const list = await savedList(21);
  const {
    me,
    oldest: { messageId },
  } = list;
  const where = { ...stamp(me.client), hello: me.client.state.connection.hello };
  const { answers } = await me.apply({ type: "readSavedAnswers", messageId, stamp: where });
  await me.apply({
    type: "saveAnswer",
    messageId,
    saveId: answers[0]!.saveId,
    saved: false,
    stamp: where,
  });
  await list.click(list.rows().at(-1)!);
  await list.settle();
  expect(list.rows()).toHaveLength(20);
  expect(list.rows().find((row) => row.props["aria-selected"])?.props["aria-label"]).toContain(
    "Bed 2,",
  );
  await list.press("Enter");
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 2 ");
});

it("#6512: a new save moves the open settled answer past page one during an unrelated deletion", async () => {
  const list = await savedList(20, true);
  const { me, viewer } = list;
  const reads = () =>
    list.reads.mock.calls.filter(([command]) => command.type === "readSavedAnswers");
  await list.click(list.rows()[19]!);
  await list.settle();
  expect(textOf(list.article()!)).toContain("Bed 1 ");
  const other = await list.settleAnother(false);
  await list.saveBed(21);
  const remove = async (key: string) => {
    const before = viewer.client.state.connection.savedAnswers;
    await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
    await until(viewer.client, (state) => state.connection.savedAnswers !== before);
    await list.draw();
    await list.settle();
    await list.settle();
  };
  await remove(other);
  expect(list.article()).toBeDefined();
  expect(textOf(list.article()!)).toContain("Bed 1 ");
  expect(reads()).toHaveLength(4);
  await list.saveBed(22);
  await remove(list.oldest.key);
  expect(list.article()).toBeUndefined();
  expect(reads()).toHaveLength(6);
});
