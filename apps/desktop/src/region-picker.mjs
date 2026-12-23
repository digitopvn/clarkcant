/**
 * The overlay a person draws a rectangle on: one see-through window per display, for as long as they are choosing.
 *
 * The page in it is the app's own file and its bridge has four verbs, answered for these windows only, so the shell page
 * can open the picker but cannot answer it.
 */

import { BrowserWindow, screen } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createWindowOptions } from "./security.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const isRect = (rect) =>
  [rect?.x, rect?.y, rect?.width, rect?.height].every((value) => Number.isFinite(value) && Math.abs(value) <= 1_000_000) && rect.width >= 1 && rect.height >= 1;

/**
 * @param {{ words: Record<string, string>, signal: AbortSignal, onOpen?: (windows: BrowserWindow[]) => void }} input
 * @returns {Promise<{ displayId: string, rect: { x: number, y: number, width: number, height: number }, scale: number } | { refused: string } | undefined>}
 *   the rectangle in display-independent pixels of its display, or nothing when the person stopped
 */
export async function pickRegion({ words, signal, onOpen }) {
  const displays = screen.getAllDisplays();
  /** @type {BrowserWindow[]} */
  const windows = [];
  try {
    return await new Promise((resolve, reject) => {
      if (signal.aborted) return resolve(undefined);
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
      for (const display of displays) {
        const window = new BrowserWindow({
          ...display.bounds,
          show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
          minimizable: false, maximizable: false, skipTaskbar: true, enableLargerThanScreen: true, roundedCorners: false,
          title: words.title,
          webPreferences: createWindowOptions(join(here, "region-picker-preload.cjs")),
        });
        windows.push(window);
        window.setAlwaysOnTop(true, "screen-saver");
        const { webContents } = window;
        webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        webContents.on("will-navigate", (event) => event.preventDefault());
        webContents.on("render-process-gone", () => resolve({ refused: "OVERLAY_UNAVAILABLE" }));
        window.on("closed", () => resolve(undefined));
        webContents.ipc.handle("picker:describe", () => ({ words, scale: display.scaleFactor, displays: displays.length }));
        webContents.ipc.handle("picker:stop", () => resolve(undefined));
        webContents.ipc.handle("picker:next", () => windows[(windows.indexOf(window) + 1) % windows.length]?.focus());
        webContents.ipc.handle("picker:confirm", (_event, rect) => {
          if (!isRect(rect)) return;
          // A window manager may keep the overlay off a panel, so where it really is counts and not where it was asked to be.
          const at = window.getContentBounds();
          resolve({
            displayId: String(display.id),
            rect: { x: rect.x + at.x - display.bounds.x, y: rect.y + at.y - display.bounds.y, width: rect.width, height: rect.height },
            scale: display.scaleFactor,
          });
        });
      }
      const under = String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id);
      Promise.all(windows.map((window) => window.loadFile(join(here, "region-picker.html")))).then(() => {
        if (signal.aborted) return;
        windows.forEach((window) => window.show());
        windows[Math.max(0, displays.findIndex((display) => String(display.id) === under))]?.focus();
        onOpen?.(windows);
      }).catch(reject);
    });
  } catch {
    return { refused: "OVERLAY_UNAVAILABLE" };
  } finally {
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
  }
}
