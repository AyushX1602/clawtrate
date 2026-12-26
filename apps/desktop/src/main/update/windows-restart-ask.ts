// What Restart to Update asks on Windows: the Mac's question, about the same bots. The dialog
// doesn't hold the process, so a sign-out can close it. The Mac's Keep working isn't offered: with
// no menu bar to go on in, it would do what Cancel does, which keeps the update for later.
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
  /** Just before the installer starts: asks only about a bot the person hasn't said yes to. */
  ready(): Promise<boolean>;
}

export function windowsRestartAsk(app: {
  own(): Parameters<typeof quitAsk>[0];
  show(dialog: QuitDialog, signal: AbortSignal): Promise<number>;
  quitting(): boolean;
}): RestartAsk & { end(): void } {
  let agreed: string[] = [];
  let up: AbortController | null = null;
  const goesOn = async (): Promise<boolean> => {
    for (;;) {
      const ask = quitAsk(app.own(), null, true);
      // Runs go on while it is up: one that began meanwhile is asked about too.
      if (!ask || ask.stops.every((id) => agreed.includes(id))) return true;
      const dialog = (up = new AbortController());
      // A dialog that failed is no yes.
      const answer = await app
        .show({ message: ask.dialog.message, buttons: BUTTONS }, dialog.signal)
        .catch(() => CANCEL_BUTTON);
      up = null;
      if (BUTTONS[answer] !== STOP || dialog.signal.aborted || app.quitting()) return false;
      agreed = ask.stops;
    }
  };
  return {
    first() {
      agreed = [];
      return goesOn();
    },
    ready: goesOn,
    /** Windows may end its session: the question goes, and with it this restart. */
    end: () => up?.abort(),
  };
}
