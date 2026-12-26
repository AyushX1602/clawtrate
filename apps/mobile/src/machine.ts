// On the engine, the machine its bots live on, by the name the screens say where the gateway was.

import { WHILE_OPEN } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { engineMachine } from "../../../packages/ui/src/format.ts";
import { phoneMachine } from "./presentation/gateway-state.ts";
import { useRuntime, type Runtime } from "./runtime.ts";

const unchanging = () => () => {};

/** The machine's name on the engine, for a sentence (`engineMachine`); undefined on a gateway. */
export function useMachine(): string | undefined {
  const runtime = useRuntime();
  const { client, engine } = runtime;
  const name = useSyncExternalStore(engine ? client.store.subscribe : unchanging, () =>
    engine ? engineMachine(client.store.get().connection) : undefined,
  );
  return sharedMachineInside(runtime) ?? name;
}

const none: readonly Runtime[] = [];
const empty = () => none;

export function useMachines(runtime: Runtime) {
  return useSyncExternalStore(
    runtime.machines?.subscribe ?? unchanging,
    runtime.machines?.get ?? empty,
  );
}

/**
 * A machine's name in the list, apart from the others': two of one name are numbered. A Mac's own
 * two engines both say its name, so the one that runs only while Clawtrate is open there is told
 * by that (`open`), as the Mac tells them; only beside one that doesn't say so.
 */
function listedAs(runtime: Runtime): { name: string; open: boolean } {
  const nameOf = (each: Runtime) => {
    const session = each.engineSession!;
    return session.named
      ? each.redact(phoneMachine(each.client.state.connection, session))
      : "Machine";
  };
  const withApp = (each: Runtime) => each.engineSession!.withApp === true;
  const name = nameOf(runtime);
  // The Keychain keeps pairing order across launches, even as focus or reachability changes.
  const alike = runtime.machines!.get().filter((each) => nameOf(each) === name);
  const told = alike.some(withApp) && !alike.every(withApp);
  const same = told ? alike.filter((each) => withApp(each) === withApp(runtime)) : alike;
  return {
    name: same.length > 1 ? `${name} ${same.indexOf(runtime) + 1}` : name,
    open: told && withApp(runtime),
  };
}

/** A machine's name where it stands alone or beside a bot's: "Forge, while Clawtrate is open". */
export function machineLabel(runtime: Runtime): string {
  const { name, open } = listedAs(runtime);
  return open ? `${name}, ${WHILE_OPEN}` : name;
}

const shared = (runtime: Runtime) => (runtime.machines?.get().length ?? 0) > 1;

export function sharedMachineLabel(runtime: Runtime) {
  return shared(runtime) ? machineLabel(runtime) : undefined;
}

/** The same inside a sentence, which never says until when, as on the Mac: "Can't reach Forge". */
export function sharedMachineInside(runtime: Runtime) {
  return shared(runtime) ? listedAs(runtime).name : undefined;
}
