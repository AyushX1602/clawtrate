// What an engine's machine is called on the phone, apart from the others it is paired with.

import { WHILE_OPEN } from "@clawtrate/core";
import { phoneMachine } from "./presentation/gateway-state.ts";
import type { Runtime } from "./runtime.ts";

/** What of a runtime its machine's name takes. */
type Named = Pick<Runtime, "client" | "redact" | "engineSession" | "machines">;

/**
 * A machine's name in the list, apart from the others': two of one name are numbered. A Mac's own
 * two engines both say its name, so the one that runs only while Clawtrate is open there is told
 * by that (`open`), as the Mac tells them; only beside one that doesn't say so.
 */
function listedAs(runtime: Named): { name: string; open: boolean } {
  const nameOf = (each: Named) => {
    const session = each.engineSession!;
    return session.named
      ? each.redact(phoneMachine(each.client.state.connection, session))
      : "Machine";
  };
  const withApp = (each: Named) => each.engineSession!.withApp === true;
  const name = nameOf(runtime);
  // The Keychain keeps pairing order across launches, even as focus or reachability changes.
  const alike = runtime.machines!.get().filter((each) => nameOf(each) === name);
  const told = alike.some(withApp) && !alike.every(withApp);
  const same = told ? alike.filter((each) => withApp(each) === withApp(runtime)) : alike;
  return {
    name: same.length > 1 ? `${name} ${same.findIndex((each) => each === runtime) + 1}` : name,
    open: told && withApp(runtime),
  };
}

/** A machine's name where it stands alone or beside a bot's: "Forge, while Clawtrate is open". */
export function machineLabel(runtime: Runtime): string {
  const { name, open } = listedAs(runtime);
  return open ? `${name}, ${WHILE_OPEN}` : name;
}

const shared = (runtime: Named) => (runtime.machines?.get().length ?? 0) > 1;

export function sharedMachineLabel(runtime: Runtime) {
  return shared(runtime) ? machineLabel(runtime) : undefined;
}

/** The same inside a sentence: "Forget Forge (while Clawtrate is open)?". */
export function sharedMachineInside(runtime: Named) {
  if (!shared(runtime)) return undefined;
  const { name, open } = listedAs(runtime);
  return open ? `${name} (${WHILE_OPEN})` : name;
}
