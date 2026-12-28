// Sign in from one failed run. Keep the check with its card so leaving the task drops it.
import type {
  AgentSignInStart,
  BridgeCommand,
  BridgeResultFor,
  ClawtrateState,
  EngineAgent,
  GatewayAccount,
  GatewayStamp,
} from "@clawtrate/core";
import { runsComputer } from "../access.ts";

type Source = Pick<ClawtrateState, "connection" | "accounts"> & {
  engineAgents?: EngineAgent[] | undefined;
};

export type RunPlan = GatewayStamp & {
  hello: number;
  botId: string;
  runId: string;
  agent: EngineAgent["agent"];
  subscription: string;
  profileId: string;
  endedAt: number;
};

export type RunCheck = {
  plan: RunPlan;
  phase: "checking" | "checked" | "failed";
  namedState?: string;
  attempt?: string | undefined;
  closed?: true;
};

/** A binding alone cannot say what failed. A different binding cannot retry on that plan. */
export function planForRun(
  source: Source,
  botId: string,
  runId: string,
  endedAt: number | null,
  subscription: string | undefined,
): RunPlan | null {
  const { connection, accounts, engineAgents } = source;
  const { gatewayId, target, hello } = connection;
  if (!subscription || !gatewayId || endedAt === null || connection.status !== "connected")
    return null;
  const binding = accounts.bindings.find((each) => each.botId === botId);
  const agent = engineAgents?.find((row) => row.agent === binding?.provider)?.agent;
  if (!agent || binding?.account !== `${agent}:${subscription}`) return null;
  const profileId = binding.account;
  if (
    !accounts.accounts.some(
      (each) =>
        each.id === profileId && each.subscription === subscription && each.provider === agent,
    )
  )
    return null;
  return { gatewayId, target, hello, botId, runId, agent, subscription, profileId, endedAt };
}

export function canCheck(source: Source, plan: RunPlan): boolean {
  const { connection } = source;
  const now = planForRun(source, plan.botId, plan.runId, plan.endedAt, plan.subscription);
  return (
    connection.engine === true &&
    connection.canManage &&
    runsComputer(connection) &&
    now?.profileId === plan.profileId &&
    now.agent === plan.agent &&
    now.gatewayId === plan.gatewayId &&
    now.target === plan.target &&
    now.hello === plan.hello
  );
}

type Look = Extract<BridgeCommand, { type: "refreshAccounts" }> & { fresh: true };
type Answer = BridgeResultFor<Look>;
type SetCheck = (update: (was: RunCheck | null) => RunCheck | null) => void;

/** Only a press asks. The reply can settle its own opening once, never a later opening or Back. */
export async function checkRunPlan(
  plan: RunPlan,
  current: () => Source,
  refresh: (command: Look) => Promise<Answer>,
  set: SetCheck,
) {
  if (!canCheck(current(), plan)) return;
  // A fresh object identifies this opening even if the same plan is checked twice.
  const pending: RunCheck = { plan: { ...plan }, phase: "checking" };
  set(() => pending);
  const { subscription, agent, gatewayId, target } = plan;
  const named = subscription !== agent;
  const command: Look = named
    ? { type: "refreshAccounts", fresh: true, subscription, stamp: { gatewayId, target } }
    : { type: "refreshAccounts", fresh: true };
  const answer = await refresh(command).catch(() => null);
  const valid =
    answer !== null &&
    (!named || (answer?.subscription === subscription && answer.agent === agent)) &&
    canCheck(current(), plan);
  set((was) =>
    was !== pending
      ? was
      : {
          plan: pending.plan,
          phase: valid ? "checked" : "failed",
          ...(named && answer && { namedState: answer.state }),
        },
  );
}

export function closeCheck(check: RunCheck | null): RunCheck | null {
  return check?.phase === "checked" ? { ...check, closed: true } : null;
}

/** Clear a previous attempt on Cancel or a new press. Only the same opening can accept its answer. */
export function noteSignIn(
  current: RunCheck | null,
  opening: RunCheck,
  answer?: AgentSignInStart,
): RunCheck | null {
  if (
    !current ||
    current.closed ||
    current.plan !== opening.plan ||
    current.phase !== "checked" ||
    current.plan.subscription === current.plan.agent
  )
    return current;
  // Already is a finished look by this sign-in. Its own account must also report Ready.
  if (answer?.result === "already") return { ...current, attempt: undefined, namedState: "ready" };
  const attempt = answer?.result === "started" ? answer.id : undefined;
  return current.attempt === attempt ? current : { ...current, attempt };
}

/** A named subscription has its own look and its own sign-in end. Never borrow either. */
export function signInState(
  plan: RunPlan,
  row: Pick<EngineAgent, "agent" | "state" | "lookedAt" | "checkFailed">,
  account: Pick<GatewayAccount, "id" | "ownSignIn" | "ownLastSignInId" | "ownLastSignIn">,
  check: RunCheck | null,
) {
  if (row.agent !== plan.agent || account.id !== plan.profileId) return "unchecked";
  if (
    check &&
    (check.plan.profileId !== plan.profileId ||
      check.plan.runId !== plan.runId ||
      check.plan.gatewayId !== plan.gatewayId ||
      check.plan.target !== plan.target ||
      check.plan.hello !== plan.hello)
  )
    return "unchecked";
  if (check?.phase === "checking") return "looking";
  if (check?.phase === "failed") return "unchecked";
  if (plan.subscription === plan.agent)
    return row.checkFailed === undefined &&
      typeof row.lookedAt === "number" &&
      row.lookedAt > plan.endedAt
      ? row.state
      : "unchecked";
  if (!check) return "unchecked";
  if (
    check.attempt !== undefined &&
    account.ownLastSignInId === check.attempt &&
    account.ownLastSignIn === "finished" &&
    account.ownSignIn === "ready"
  )
    return "ready";
  if (check.namedState === "not-signed-in") return "not-signed-in";
  return check.namedState === "ready" && account.ownSignIn === "ready" ? "ready" : "unchecked";
}

/** Check again can clear its earlier failure only while no newer sign-in owns the row. */
export function sameSignIn(
  before: number | undefined,
  now: number | undefined,
  hello: number,
  currentHello: number,
): boolean {
  return before === now && hello === currentHello;
}
