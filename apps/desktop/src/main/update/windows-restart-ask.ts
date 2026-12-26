// What Restart to Update asks on Windows: the Mac's question, about the same bots. The dialog
// doesn't hold the process, so a sign-out can close it. The Mac's Keep working isn't offered:
// before a restart for an update it would only mean "not now", which is what Cancel says.
import { quitAsk, type QuitDialog } from "../menu-bar.ts";

const STOP = "Quit and stop";
const CANCEL = "Cancel";
/** The dialog's buttons, and the one that Esc, Enter and closing it press. */
const BUTTONS = [STOP, CANCEL];
export const CANCEL_BUTTON = BUTTONS.indexOf(CANCEL);

/** What the updater asks at two points of a restart. Each is true when the restart may go on. */
export interface RestartAsk {
  /** As the person presses Restart, before anything of the restart has begun. */
  first(): Promise<boolean>;
  /**
   * Just before the installer starts, with the engine starting no run: asks only about a bot the
   * person hasn't said yes to. `pause` holds the engine's runs again, since a pause ends by itself.
   */
  ready(pause: () => Promise<void>): Promise<boolean>;
}

export function windowsRestartAsk(app: {
  own(): Parameters<typeof quitAsk>[0];
  show(dialog: QuitDialog, signal: AbortSignal): Promise<number>;
  /** Once `own` has what its engine said by now. */
  caughtUp(): Promise<void>;
  quitting(): boolean;
}): RestartAsk & { end(): void; readonly ended: boolean } {
  let agreed: string[] = [];
  let up: AbortController | null = null;
  let ended = false;
  const goesOn = async (pause?: () => Promise<void>): Promise<boolean> => {
    for (;;) {
      if (pause) await app.caughtUp();
      if (ended) return false;
      const ask = quitAsk(app.own(), null, true);
      // Runs go on while it is up: one that began meanwhile is asked about too.
      if (!ask || ask.stops.every((id) => agreed.includes(id))) return true;
      const dialog = (up = new AbortController());
      // A dialog that failed is no yes.
      const answer = await app
        .show({ message: ask.dialog.message, buttons: BUTTONS }, dialog.signal)
        .catch(() => CANCEL_BUTTON);
      up = null;
      if (BUTTONS[answer] !== STOP || app.quitting()) return false;
      agreed = ask.stops;
      // The question can outlast the pause, and the installer takes a while to start.
      await pause?.();
    }
  };
  return {
    first() {
      agreed = [];
      ended = false;
      return goesOn();
    },
    ready: goesOn,
    /** Windows may end its session: the question goes, and with it this restart. */
    end() {
      ended = true;
      up?.abort();
    },
    /** Whether that came since the person last pressed Restart. */
    get ended() {
      return ended;
    },
  };
}
