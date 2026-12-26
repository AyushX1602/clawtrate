// An agent whose bots can't ask before changes where they run yet (`EngineAgent.asksNotYet`): a bot
// that is to ask doesn't run there. Its switch and New bot's choice stay in sight, turned off, and
// say so; nothing turns the setting off by itself.
import type { Bot, ClawtrateState } from "@clawtrate/core";
import { asksNotYetFact, asksNotYetLine } from "@clawtrate/engine/ask-words";
import { agentWord } from "./works-on-words.ts";

export { asksNotYetFact, asksNotYetLine };

type Read = {
  accounts: Pick<ClawtrateState["accounts"], "accounts" | "bindings">;
  workMachines?: ClawtrateState["workMachines"];
};

/** The agent `agent` by its name, where its bots can't ask yet on `worksOn` (none: this engine's computer). */
export function notYetOn(
  {
    accounts,
    workMachines,
  }: Omit<Read, "accounts"> & { accounts: Pick<Read["accounts"], "accounts"> },
  agent: string | null | undefined,
  worksOn: string | null | undefined,
): string | null {
  const row =
    worksOn == null
      ? accounts.accounts.find((each) => each.provider === agent)
      : workMachines
          ?.find((each) => each.id === worksOn)
          ?.agents?.find((each) => each.agent === agent);
  return agent && row?.asksNotYet === true ? agentWord(agent) : null;
}

/** What a bot's Ask before changes says where its agent can't yet; null where it can. */
export function botNotYet(
  state: Read,
  bot: Pick<Bot, "id" | "name" | "worksOn" | "permissions">,
): string | null {
  const agent = state.accounts.bindings.find((each) => each.botId === bot.id)?.provider;
  const program = notYetOn(state, agent, bot.worksOn);
  if (program === null) return null;
  return bot.permissions === "ask" ? asksNotYetLine(program, bot.name) : asksNotYetFact(program);
}

/**
 * Why the bot, which asks first, can't be put on `agent` on this engine's computer, where a copy of
 * it goes too; null for one that can.
 */
export function cantGoHere(
  accounts: Pick<ClawtrateState["accounts"], "accounts">,
  bot: Pick<Bot, "name" | "permissions">,
  agent: string | null | undefined,
): string | null {
  const program = bot.permissions === "ask" ? notYetOn({ accounts }, agent, null) : null;
  return program === null ? null : asksNotYetLine(program, bot.name);
}
