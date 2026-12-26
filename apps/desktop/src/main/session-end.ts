import type { App, BrowserWindow } from "electron";

/**
 * Calls `ending` when Windows asks whether its session may end, for a shutdown, a restart or a sign
 * out, and again once it does end. Only windows are told, a hidden one too. Windows doesn't say when
 * the person cancels it, so what `ending` starts has to end by itself. Nothing here holds it up.
 */
export function onSessionEnd(app: Pick<App, "on">, ending: () => void): void {
  app.on("browser-window-created", (_event, window: Pick<BrowserWindow, "on">) => {
    window.on("query-session-end", ending);
    window.on("session-end", ending);
  });
}
