// The permanent deletions that didn't finish: what their rows say and do, and the notice as the app
// opens. The engine is a stand-in, and every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type UnfinishedDeletion,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { RailNotice } from "../src/RailActions.tsx";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll(test: (node: Node) => boolean): Node[];
};
type Renderer = { root: Node; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const window = { front: true };
let state: ClawtrateState;
let bridge: ClawtrateBridge;
vi.mock("../src/window-front.ts", () => ({ useWindowInFront: () => window.front }));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));
vi.mock("../src/bots/Dialog.tsx", () => ({
  Confirm: (props: Record<string, unknown>) =>
    createElement(
      "dialog",
      {},
      String(props.title),
      String(props.text),
      createElement("button", { onClick: props.onAction }, `Yes, ${String(props.action)}`),
      createElement("button", { onClick: props.onCancel }, "Cancel"),
    ),
}));
const { UnfinishedDeletions, useUnfinishedNotice } =
  await import("../src/bots/UnfinishedDeletions.tsx");

const OLD: UnfinishedDeletion = {
  ...{ id: "ada-5", name: "Ada", botId: "ada", path: "/bots/.removed/ada-5" },
};
const BUSY: UnfinishedDeletion = {
  ...{ id: "7", name: "Otto", path: "/bots/.removed/otto-6", filesLeft: "busy", triedAt: 5 },
};
const CHANGED: UnfinishedDeletion = { ...BUSY, id: "8", name: "Iris", filesLeft: "changed" };

let view: Renderer | undefined;
let sent: BridgeCommand[];
let left: UnfinishedDeletion[] | Error;
let outcome: { filesLeft?: UnfinishedDeletion["filesLeft"] } | Error;
const said: string[] = [];
afterEach(async () => {
  await act(() => view?.unmount());
  view = undefined;
  said.length = 0;
  window.front = true;
});

function engine(first: typeof left, more: Partial<ClawtrateState["connection"]> = {}) {
  sent = [];
  left = first;
  outcome = {};
  state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", engine: true, canManage: true, gatewayId: "gw", computer: "Atlas" },
      ...more,
    },
  };
  const invoke = async (command: BridgeCommand) => {
    sent.push(command);
    if (command.type === "finishDeletion") {
      if (outcome instanceof Error) throw outcome;
      if (outcome.filesLeft === undefined && Array.isArray(left))
        left = left.filter(({ id }) => id !== command.id);
      return outcome;
    }
    if (command.type === "dismissDeletion" && Array.isArray(left))
      return void (left = left.filter(({ id }) => id !== command.id));
    if (left instanceof Error) throw left;
    return left;
  };
  bridge = { invoke } as unknown as ClawtrateBridge;
}
const draw = () =>
  act(async () => {
    view = create(
      createElement(UnfinishedDeletions, { announce: (words: string) => void said.push(words) }),
    );
  });
const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(view!.root);
const buttons = () => view!.root.findAll(({ type }) => type === "button");
const press = (label: string, nth = 0) =>
  act(async () => {
    const found = buttons().filter((each) => textOf(each) === label)[nth]!;
    (found.props.onClick as () => void)();
  });
const asked = () => sent.filter(({ type }) => type !== "listUnfinishedDeletions");

it("#6133: each says what is still there and why, and only one that can be tried has Delete", async () => {
  engine([OLD, BUSY, CHANGED]);
  await draw();
  expect(text()).toContain("Unfinished deletions");
  expect(text()).toContain("Clawtrate couldn't finish deleting Ada");
  expect(text()).toContain("Its chats and files are still on Atlas.");
  expect(text()).toContain(
    "Its chats were deleted, but files are still on Atlas. One is open in another program. Close it, then press Delete.",
  );
  expect(text()).toContain("couldn't verify this was still the bot's folder, so it left it alone.");
  expect(text()).toContain("Its folder: /bots/.removed/ada-5");
  expect(text()).toContain("tries again the next time the engine starts");
  expect(buttons().filter((each) => textOf(each) === "Delete")).toHaveLength(2);
  expect(asked()).toEqual([]);
});

it("#6133: a bot whose chats are still there is deleted after a yes, and nothing before it", async () => {
  engine([OLD]);
  await draw();
  await press("Delete");
  expect(text()).toContain("Delete Ada's chats and files?");
  await press("Cancel");
  expect(asked()).toEqual([]);
  await press("Delete");
  await press("Yes, Delete");
  expect(asked()).toEqual([{ type: "finishDeletion", id: "ada-5" }]);
  expect(view!.root.children).toEqual([]);
});

it("#6133: a file still held is said on its row, and so is a request that failed", async () => {
  engine([BUSY]);
  await draw();
  outcome = { filesLeft: "busy" };
  await press("Delete");
  expect(text()).toContain("It still couldn't be deleted. Its chats were deleted, but files");
  expect(said).toEqual(["It still couldn't be deleted."]);
  outcome = new Error("The connection closed.");
  await press("Delete");
  expect(text()).toContain("Couldn't do that: The connection closed.");
});

it("#6133: Dismiss asks first where the deletion can't be finished here afterwards", async () => {
  engine([OLD, BUSY]);
  await draw();
  await press("Dismiss", 1);
  expect(asked()).toEqual([{ type: "dismissDeletion", id: "7" }]);
  await press("Dismiss");
  expect(text()).toContain("Ada's chats and files stay on Atlas");
  await press("Yes, Dismiss");
  expect(asked()).toEqual([
    { type: "dismissDeletion", id: "7" },
    { type: "dismissDeletion", id: "ada-5" },
  ]);
});

it("#6133: nobody who may not delete a bot is shown any, nor is it asked for", async () => {
  engine([OLD], { canManage: false });
  await draw();
  expect(view!.root.children).toEqual([]);
  expect(sent).toEqual([]);
  await act(() => view!.unmount());
  engine(new Error("The connection closed."));
  await draw();
  expect(text()).toContain("couldn't read which deletions didn't finish");
});

it("#6133: a notice says once what was left as the app opened, and not what a deletion leaves later", async () => {
  engine([OLD, BUSY]);
  const notices: RailNotice[] = [];
  const see = vi.fn<() => void>();
  const tell = (notice: RailNotice) => void notices.push(notice);
  const Notice = ({ free }: { free: boolean }) => (useUnfinishedNotice(free, tell, see), null);
  const show = (free: boolean) =>
    act(async () => {
      if (view) view.update(createElement(Notice, { free }));
      else view = create(createElement(Notice, { free }));
    });
  await show(false);
  expect(notices).toEqual([]);
  await show(true);
  await show(false);
  await show(true);
  expect(notices.map(({ text: words }) => words)).toEqual([
    "Clawtrate couldn't finish deleting 2 bots.",
  ]);
  notices[0]!.action!.onSelect();
  expect(see).toHaveBeenCalledOnce();

  await act(() => view!.unmount());
  view = undefined;
  notices.length = 0;
  engine([]);
  await show(true);
  left = [CHANGED];
  state = { ...state, connection: { ...state.connection, hello: 1 } };
  await show(true);
  expect(sent).toHaveLength(2);
  expect(notices).toEqual([]);
});
