// What moving a bot to a computer whose Clawtrate is too old for its Ask first list says, and a bot's
// line on the page of the computer it works on. Every name is made up.
import type { Bot, BotBinding, GatewayAccount, WorkMachine } from "@clawtrate/core";
import { expect, it } from "vitest";
import { botNotYet, cantGoHere, notYetOn } from "../src/bots/asks-not-yet.ts";
import { moveSheet } from "../src/bots/works-on-words.ts";
import { MACHINES_WORDS } from "../src/setup/machine-words.ts";

const MAIL = "mcp__mail__send";
const sheet = (bot: Partial<Bot>, tooOldToAsk?: string[]) => {
  const agent = { agent: "claude", state: "ready", ...(tooOldToAsk && { tooOldToAsk }) } as const;
  const studio: WorkMachine = {
    ...{ id: "m1", name: "Studio", connected: true, lastSeenAt: 0 },
    agents: [agent],
  };
  const { states, canMove } = moveSheet({
    bot: { id: "otto", name: "Otto", ...bot },
    to: "m1",
    machines: [studio],
    accounts: { accounts: [], bindings: [] },
    connection: { computer: "this Mac", canManage: true },
    picked: undefined,
  });
  return { states, canMove };
};
const refused = (what: string) => ({
  states: [
    `Clawtrate on Studio is too old to ask first about ${what}. Update it there, then choose it.`,
  ],
  canMove: false,
});

it("#2531: a computer too old to ask first about what is on the bot's list can't be chosen, and says which, up to two", () => {
  const all = ["connected", "shell", "web"];
  expect(sheet({ askFirst: ["shell"] }, all)).toEqual(refused("running programs"));
  expect(sheet({ askFirst: ["shell", MAIL] }, all)).toEqual(
    refused("running programs and using mail to send"),
  );
  expect(sheet({ askFirst: ["shell", "web", MAIL] }, all)).toEqual(
    refused("everything on Otto's list"),
  );
  // Only what that one is too old for counts.
  expect(sheet({ askFirst: ["shell", "web", MAIL] }, ["shell", "web"])).toEqual(
    refused("running programs and using the web"),
  );
});

it("#2531: a computer that can ask about the bot's whole list, or a bot with nothing left to ask there, is moved to", () => {
  const goes = { states: [], canMove: true };
  expect(sheet({ askFirst: ["shell", MAIL] })).toEqual(goes);
  expect(sheet({}, ["connected", "shell", "web"])).toEqual(goes);
  expect(sheet({ askFirst: ["mcp__clawtrate__make_bot", MAIL] }, ["shell", "web"])).toEqual(goes);
  const rules = { deny: ["shell"], status: { deny: { shell: "enforced" } } };
  expect(sheet({ askFirst: ["shell"], rules }, ["shell"])).toEqual(goes);
});

it("#2531: a bot on its computer's page says whether it asks and how many of its routines are on, and no more than is known", () => {
  const { botLine } = MACHINES_WORDS;
  expect(botLine("ask", 2)).toBe("Asks before changes · 2 routines on");
  expect(botLine("full", 1)).toBe("Works without asking · 1 routine on");
  expect(botLine("ask")).toBe("Asks before changes");
  expect(botLine(undefined)).toBe("");
  expect(botLine("ask", 2, "Kiro")).toBe("Kiro decides by itself when it asks · 2 routines on");
  expect(botLine("full", 0, "Kiro")).toBe("Kiro decides by itself when it asks");
});

/** What a screen says of Ada, on OpenCode where its bots can't ask before changes yet. */
const NOT_YET = "Asking before changes doesn't work with OpenCode on Windows yet.";
const CHOOSE = `${NOT_YET} Choose another agent, or give Ada full access.`;

/** Ada on `agent` at home, and a Windows computer and another one, each signed in to OpenCode. */
function onOpenCode(agent: string, permissions: "ask" | "full", homeCant = false) {
  const has = (cant: boolean) => ({
    ...{ agent: "opencode", state: "ready" as const },
    ...(cant && { asksNotYet: true as const }),
  });
  const machine = (id: string, name: string, cant: boolean): WorkMachine => ({
    ...{ id, name, connected: true, lastSeenAt: 0 },
    agents: [has(cant)],
  });
  const account = (provider: string, cant: boolean) =>
    ({
      ...{ id: `${provider}:${provider}`, provider, subscription: provider, status: "ok" },
      ...(cant && { asksNotYet: true }),
    }) as unknown as GatewayAccount;
  const accounts = {
    accounts: [account("codex", false), account("opencode", homeCant)],
    bindings: [
      { botId: "ada", provider: agent, account: `${agent}:${agent}` },
    ] as unknown as BotBinding[],
  };
  const workMachines = [machine("pc", "Studio PC", true), machine("mini", "Mini", false)];
  const bot = { id: "ada", name: "Ada", permissions } as Partial<Bot> as Bot;
  return { accounts, workMachines, bot };
}

it("a bot that asks before changes can't be moved to a Windows computer to work on OpenCode, and the sheet says why", () => {
  const move = (permissions: "ask" | "full", to: string | null, worksOn?: string, cant = false) => {
    const { accounts, workMachines, bot } = onOpenCode("opencode", permissions, cant);
    const { states, canMove } = moveSheet({
      ...{ to, accounts, machines: workMachines },
      // At home there are two to choose from.
      picked: to === null ? "opencode:opencode" : undefined,
      bot: worksOn === undefined ? bot : { ...bot, worksOn },
      connection: { computer: "this Mac", canManage: true },
    });
    return { states, canMove };
  };
  expect(move("ask", "pc")).toEqual({ states: [CHOOSE], canMove: false });
  expect(move("full", "pc")).toEqual({ states: [], canMove: true });
  expect(move("ask", "mini")).toEqual({ states: [], canMove: true });
  // Back to this engine's computer, a Windows one or not.
  expect(move("ask", null, "mini", true)).toEqual({ states: [CHOOSE], canMove: false });
  expect(move("full", null, "mini", true)).toEqual({ states: [], canMove: true });
  expect(move("ask", null, "mini")).toEqual({ states: [], canMove: true });
});

it("a bot's own setting says it where the bot lives, and only as far as it goes for that bot", () => {
  const says = (permissions: "ask" | "full", worksOn: string | null, homeCant = false) => {
    const { bot, ...state } = onOpenCode("opencode", permissions, homeCant);
    return botNotYet(state, worksOn === null ? bot : { ...bot, worksOn });
  };
  // Where the app runs is nothing to it.
  expect(says("ask", "pc")).toBe(CHOOSE);
  expect(says("full", "pc")).toBe(NOT_YET);
  expect(says("ask", "mini", true)).toBeNull();
  expect(says("ask", null)).toBeNull();
  expect(says("ask", null, true)).toBe(CHOOSE);
  const { accounts, workMachines, bot } = onOpenCode("codex", "ask", true);
  expect(botNotYet({ accounts, workMachines }, bot)).toBeNull();
  expect(notYetOn({ accounts, workMachines }, null, "pc")).toBeNull();
  // Put on OpenCode, or copied, here.
  expect(cantGoHere(accounts, bot, "opencode")).toBe(CHOOSE);
  expect(cantGoHere(accounts, { ...bot, permissions: "full" }, "opencode")).toBeNull();
  expect(cantGoHere(accounts, bot, "codex")).toBeNull();
});
