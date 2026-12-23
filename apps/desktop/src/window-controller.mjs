/**
 * The semantic window controller: what the conversation asks the window to be, separated from how a desktop does it.
 *
 * The renderer speaks only in intents (`normal`, `expanded`, `compact`, `orb`, pin, focus, minimize, full screen).
 * A backend turns those into window-system requests and answers with the state the window actually has afterwards,
 * read back rather than echoed, plus which parts of its request can take effect (`applied`) and which parts this
 * session cannot honour at all (`unsupported`). An unsupported part is never reported as done: a refused pin is never
 * sent, and a position the compositor ignores is listed as unsupported, so the UI never shows geometry or a pin that
 * did not happen.
 *
 * Backends:
 * - `createElectronGeometryController` (this file): Electron's own bounds and stacking. Full on macOS, Windows and X11;
 *   under native Wayland it still sends full bounds through `setBounds`, which Electron applies as a size only (the
 *   compositor owns placement), so `applied` lists only the size, position is reported unsupported, and a pin is
 *   refused without being sent.
 * - `createHyprlandWindowController` (`hyprland-window-controller.mjs`): Hyprland IPC, opt-in, unverified on a real
 *   compositor, wrapped in `withFallbackController` so any IPC failure degrades to Electron geometry.
 *
 * Every backend has the same methods, answering `{ ok: true, ...WindowState }` or `{ ok: false, refused }`:
 *   setMode(mode, options?)  setPinned(value)  focus()  minimize()  setFullscreen(value)
 *   restore()  restoreIfCollapsed()  resizePreset(name)  snapshot()
 * and three synchronous ones the main process needs between requests:
 *   currentMode()  collapsedNormalBounds()  noteResize(window)
 */

import {
  WINDOW_MODE_PRESETS,
  actionForMode,
  fitIntoWorkArea,
  initialWindowMode,
  nextWindowMode,
} from "./window-mode.mjs";
import { sameBounds } from "./window-placement.mjs";
import { FULL_GEOMETRY } from "./window-session.mjs";

/**
 * The window methods a controller uses: a structural slice of Electron's `BrowserWindow`, so a test can hand in a
 * stand-in and the contract says exactly what a backend may touch.
 *
 * @typedef {object} ControlledWindow
 * @property {() => { x: number, y: number, width: number, height: number }} getBounds
 * @property {(bounds: { x: number, y: number, width: number, height: number }) => void} setBounds
 * @property {() => number[]} getMinimumSize
 * @property {() => boolean} isAlwaysOnTop
 * @property {(value: boolean) => void} setAlwaysOnTop
 * @property {() => boolean} isFocused
 * @property {() => void} focus
 * @property {() => boolean} isMinimized
 * @property {() => void} minimize
 * @property {() => void} restore
 * @property {() => boolean} isMinimizable
 * @property {() => boolean} isFullScreen
 * @property {() => boolean} isFullScreenable
 * @property {(value: boolean) => void} setFullScreen
 * @property {() => string} getTitle
 * @property {(event: string, listener: () => void) => unknown} once
 * @property {(event: string, listener: () => void) => unknown} removeListener
 */

/**
 * What every controller verb answers: the window's state afterwards, or a refusal with its reason.
 *
 * @typedef {{ ok: false, refused: string } | ({ ok: true } & Record<string, unknown>)} WindowAnswer
 */

/**
 * The semantic controller every backend implements.
 *
 * @typedef {object} DesktopWindowController
 * @property {string} backend
 * @property {{ position: boolean, alwaysOnTop: boolean }} support
 * @property {(mode: unknown, options?: { exitFullScreen?: boolean, reassertPin?: boolean }) => Promise<WindowAnswer>} setMode
 * @property {(value: unknown) => Promise<WindowAnswer>} setPinned
 * @property {() => Promise<WindowAnswer>} focus
 * @property {() => Promise<WindowAnswer>} minimize
 * @property {(value: unknown) => Promise<WindowAnswer>} setFullscreen
 * @property {() => Promise<WindowAnswer>} restore
 * @property {() => Promise<WindowAnswer>} restoreIfCollapsed
 * @property {(name: unknown) => Promise<WindowAnswer>} resizePreset
 * @property {() => Promise<Record<string, unknown> | undefined>} snapshot
 * @property {() => string} currentMode
 * @property {() => { x: number, y: number, width: number, height: number } | undefined} collapsedNormalBounds
 * @property {(window: ControlledWindow) => void} noteResize
 */

/** Why a position is not requested under native Wayland. Shared so every answer says it the same way. */
export const POSITION_UNSUPPORTED = Object.freeze({
  part: "position",
  reason: "this desktop session (native Wayland) decides where windows go, so the app cannot place its own window",
});

/** Why a pin is refused under native Wayland. */
export const PIN_UNSUPPORTED = Object.freeze({
  part: "pin",
  reason: "this desktop session (native Wayland) has no way for an app to keep its window above others",
});

/**
 * What may have been asked for, seen from the start and length a window reports along one axis.
 *
 * On a scaled display the desktop rounds a request outwards to physical pixels and Electron rounds those outwards again
 * to whole device-independent ones, so a window can report a start one lower and a length up to two greater than was
 * asked for. Asking for the reported bounds would round them outwards once more.
 */
const BEFORE_ROUNDING = Object.freeze([[0, 0], [0, -1], [1, -1], [1, -2]]);

/** A window further than this from what was asked for was placed there by the desktop, not rounded there. */
const MOST_ROUNDING = 2;

/** A refusal, in the shape every desktop channel answers with. */
export function refuse(reason) {
  return { ok: false, refused: reason };
}

/**
 * The window's state, read off the Electron window.
 *
 * Every field is observed rather than computed from the request: the OS may clamp a size or a position, and a shell
 * that echoed what it asked for could not tell that apart from what happened. `alwaysOnTop` is reported `false` where
 * the session cannot keep a window on top, because Electron keeps its own flag there whether or not anything honoured
 * it, and a pin button lit by that flag would be fake state.
 *
 * @param {ControlledWindow} window
 * @param {{ backend: string, mode: string | null, support: { alwaysOnTop: boolean }, applied?: string[], unsupported?: { part: string, reason: string }[] }} input
 */
export function electronWindowState(window, { backend, mode, support, applied = [], unsupported = [] }) {
  return {
    ok: true,
    backend,
    mode,
    bounds: window.getBounds(),
    minimumSize: window.getMinimumSize(),
    alwaysOnTop: support.alwaysOnTop ? window.isAlwaysOnTop() : false,
    focused: window.isFocused(),
    fullScreen: window.isFullScreen(),
    minimized: window.isMinimized(),
    applied,
    unsupported,
  };
}

/**
 * Enter or leave full screen and wait until the window says it has.
 *
 * On macOS the change is an animated move into its own Space, and `isFullScreen()` read straight after the call still
 * answers the old value. Waiting for the window's own event is what lets the answer be what happened rather than what
 * was asked. The wait is bounded, so a window manager that never sends the event costs a moment rather than a hung
 * request, and the answer is then whatever the window reports.
 */
export async function applyFullScreen(window, value, settleMs = 1500) {
  if (window.isFullScreen() === value) return;
  const settled = new Promise((resolve) => {
    const event = value ? "enter-full-screen" : "leave-full-screen";
    const timer = setTimeout(done, settleMs);
    function done() {
      clearTimeout(timer);
      window.removeListener(event, done);
      resolve();
    }
    window.once(event, done);
  });
  window.setFullScreen(value);
  await settled;
}

/**
 * The Electron geometry backend: today's behaviour on macOS, Windows and X11, unchanged.
 *
 * Holds the remembered mode for the life of the app rather than of one window, as the shell always has: a renderer
 * comes and goes, and a reload must not move the window back to its expanded size.
 *
 * @param {{
 *   getWindow: () => ControlledWindow | undefined,
 *   workAreaFor: (window: ControlledWindow) => { x: number, y: number, width: number, height: number },
 *   support?: { position: boolean, alwaysOnTop: boolean },
 *   settleMs?: number,
 * }} input
 * @returns {DesktopWindowController}
 */
export function createElectronGeometryController({ getWindow, workAreaFor, support = FULL_GEOMETRY, settleMs }) {
  const backend = "electron-geometry";
  /** `undefined` until the first request or resize, when it is learned from the window rather than assumed. */
  let model;
  /** What the last return asked for and what the window then reported, which a scaled display makes two things. */
  let lastNormal;

  /** What a geometry change asks for in this session. */
  const geometryParts = support.position
    ? { applied: ["size", "position"], unsupported: [] }
    : { applied: ["size"], unsupported: [POSITION_UNSUPPORTED] };

  function ensureModel(window) {
    if (model === undefined) {
      model = initialWindowMode({
        bounds: window.getBounds(),
        workArea: workAreaFor(window),
        alwaysOnTop: support.alwaysOnTop && window.isAlwaysOnTop(),
      });
    }
  }

  /** What the window reports is what it is returned to; what to ask for to get there is `returnTo`'s business. */
  function rememberNormalBounds(window) {
    if (model.mode !== "normal" || window.isFullScreen()) return;
    const bounds = { ...window.getBounds() };
    model = { ...model, bounds, normalBounds: bounds };
  }

  /**
   * Give the window back the bounds it reported before it was collapsed.
   *
   * The answer is read back, and the request moved within what rounding explains until the window reports what it did
   * before. A window somebody dragged can sit on a physical pixel that no whole number reaches; it gets the closest
   * place there is. The request that worked is kept, so the next return asks for it at once and nothing drifts.
   */
  function returnTo(window, wanted) {
    const axes = [["x", "width"], ["y", "height"]].map(([start, length]) => {
      const guesses = BEFORE_ROUNDING.map(([further, shorter]) => [wanted[start] + further, wanted[length] + shorter]);
      if (lastNormal?.actual[start] === wanted[start] && lastNormal.actual[length] === wanted[length]) {
        guesses.unshift([lastNormal.requested[start], lastNormal.requested[length]]);
      }
      return { start, length, guesses, best: guesses[0], distance: Infinity };
    });
    const request = (choose) => Object.fromEntries(axes.flatMap((axis) => {
      const [start, length] = choose(axis);
      return [[axis.start, start], [axis.length, length]];
    }));

    // Full screen ignores this, and what it reports then is the display's size rather than the window's.
    if (window.isFullScreen()) {
      window.setBounds(request((axis) => axis.best));
      return;
    }
    let asked;
    for (let attempt = 0; attempt === 0 || axes.some((axis) => axis.distance > 0 && attempt < axis.guesses.length); attempt += 1) {
      const guess = (axis) => axis.distance === 0 ? axis.best : axis.guesses[attempt] ?? axis.best;
      asked = request(guess);
      window.setBounds(asked);
      const actual = window.getBounds();
      let rounded = true;
      for (const axis of axes) {
        const moved = support.position ? Math.abs(actual[axis.start] - wanted[axis.start]) : 0;
        const resized = Math.abs(actual[axis.length] - wanted[axis.length]);
        if (moved + resized < axis.distance) Object.assign(axis, { best: guess(axis), distance: moved + resized });
        if (Math.max(moved, resized) > MOST_ROUNDING) rounded = false;
      }
      if (!rounded) break;
    }
    const requested = request((axis) => axis.best);
    if (!sameBounds(requested, asked)) window.setBounds(requested);
    lastNormal = { requested, actual: { ...window.getBounds() } };
  }

  function step(window, action) {
    const workArea = workAreaFor(window);
    if (model.mode === "normal") {
      // Moving the window need not fire a resize event.
      rememberNormalBounds(window);
    } else if (support.position && !sameBounds(model.workArea, workArea)) {
      // The display that held the conversation may have disappeared while the bar or Orb was open.
      model = { ...model, normalBounds: fitIntoWorkArea(model.normalBounds, workArea) };
    }
    model = nextWindowMode({ ...model, workArea }, action);
    // A resize event can run inside setBounds and change the model, so what was asked for is read before it.
    const { bounds } = model;
    if (model.mode === "normal") returnTo(window, bounds);
    else window.setBounds(bounds);
  }

  function state(window, parts = { applied: [], unsupported: [] }) {
    return electronWindowState(window, { backend, mode: model?.mode ?? null, support, ...parts });
  }

  // Some window managers apply a pin asynchronously. Windows can ignore it entirely in full screen.
  // Avoid even a redundant write: it could arrive after a later request for the opposite state.
  async function applyPin(window, value) {
    if (window.isAlwaysOnTop() === value) return;
    try {
      window.setAlwaysOnTop(value);
    } catch {
      // As with an ignored request, the caller reports what the desktop actually kept.
      return;
    }
    for (let remaining = settleMs ?? 500; remaining > 0 && window.isAlwaysOnTop() !== value; remaining -= 25) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(25, remaining)));
      if (getWindow() !== window) return;
    }
  }

  const controller = {
    backend,
    support,

    /**
     * Become one of the four modes.
     *
     * `exitFullScreen` and `reassertPin` keep the older compact channel exactly as it was: it leaves full screen first
     * (a full-screen window ignores new bounds, so the bar would never appear) and puts the remembered pin back.
     */
    async setMode(mode, { exitFullScreen = false, reassertPin = false } = {}) {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to resize");
      const action = actionForMode(mode);
      // Refused rather than coerced into `normal`: silently growing a window somebody asked to shrink is worse than not
      // moving it.
      if (action === undefined) return refuse(`"${String(mode)}" is not a window mode this build knows`);
      if (exitFullScreen) {
        await applyFullScreen(window, false, settleMs);
        if (getWindow() !== window) return refuse("the window changed");
      }
      ensureModel(window);
      step(window, action);
      if (reassertPin && support.alwaysOnTop) {
        await applyPin(window, model.alwaysOnTop);
        if (getWindow() !== window) return refuse("the window changed");
      }
      return state(window, geometryParts);
    },

    async setPinned(value) {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to resize");
      if (typeof value !== "boolean") return refuse("pinned must be true or false");
      if (!support.alwaysOnTop) return refuse(`${PIN_UNSUPPORTED.reason}; the window was left as it was`);
      ensureModel(window);
      // Pinning changes stacking only. Reapplying the mode's bounds would undo a drag of the Orb or bar.
      await applyPin(window, value);
      if (getWindow() !== window) return refuse("the window changed");
      const answer = state(window, { applied: ["pin"], unsupported: [] });
      // Compact mode reasserts this value on restore. It must never replay a request the desktop ignored.
      model = nextWindowMode(model, { type: "set-always-on-top", value: answer.alwaysOnTop });
      if (answer.alwaysOnTop === value) return answer;
      return refuse(value ? "the desktop did not pin this window" : "the desktop did not unpin this window");
    },

    async focus() {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to focus");
      if (window.isMinimized()) window.restore();
      window.focus();
      return state(window, { applied: ["focus"], unsupported: [] });
    },

    async minimize() {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to minimize");
      if (!window.isMinimizable()) return refuse("this window cannot be minimized");
      window.minimize();
      return state(window, { applied: ["minimize"], unsupported: [] });
    },

    /**
     * Take the whole screen, or give it back. Entering it from the bar or the orb grows the conversation first,
     * because a full-screen voice bar is a very large empty strip.
     */
    async setFullscreen(value) {
      if (typeof value !== "boolean") return refuse("full screen must be true or false");
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to resize");
      if (!window.isFullScreenable()) return refuse("this window cannot go full screen");
      if (value && model !== undefined && model.mode !== "normal") {
        step(window, { type: "expand" });
      }
      await applyFullScreen(window, value, settleMs);
      if (getWindow() !== window) return refuse("the window changed");
      return state(window, { applied: ["fullscreen"], unsupported: [] });
    },

    /** Back to the size and place the window had before it was collapsed. */
    async restore() {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to restore");
      if (model === undefined) {
        return refuse("this window has not been moved by the shell yet, so there is nothing to restore");
      }
      step(window, { type: "expand" });
      return state(window, geometryParts);
    },

    /**
     * Before a notification's click focuses the window: only the bar and the orb count as collapsed. `expanded` is
     * still the conversation, just given more room, so a click there leaves it alone.
     */
    async restoreIfCollapsed() {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to restore");
      if (model === undefined || (model.mode !== "compact" && model.mode !== "orb")) return state(window);
      step(window, { type: "expand" });
      return state(window, geometryParts);
    },

    /** A named size with the mode left alone: a mode is what the window is for, a preset is how big it is. */
    async resizePreset(name) {
      const window = getWindow();
      if (window === undefined) return refuse("there is no window to resize");
      const preset = WINDOW_MODE_PRESETS[String(name)];
      if (preset === undefined) return refuse(`"${String(name)}" is not a size preset this build knows`);
      const current = window.getBounds();
      window.setBounds(
        fitIntoWorkArea({ x: current.x, y: current.y, width: preset.width, height: preset.height }, workAreaFor(window)),
      );
      return state(window, geometryParts);
    },

    /** What the chrome needs on mount, read off the window. `pinnable` hides a pin this session cannot honour. */
    async snapshot() {
      const window = getWindow();
      if (window === undefined) return undefined;
      return {
        backend,
        mode: model?.mode ?? "normal",
        alwaysOnTop: support.alwaysOnTop ? window.isAlwaysOnTop() : false,
        fullScreen: window.isFullScreen(),
        pinnable: support.alwaysOnTop,
      };
    },

    currentMode() {
      return model?.mode ?? "normal";
    },

    /** The conversation's own bounds while collapsed, so closing from the bar remembers the conversation's size. */
    collapsedNormalBounds() {
      return model !== undefined && model.mode !== "normal" ? model.normalBounds : undefined;
    },

    /**
     * A window somebody resized is the window they expect back, so a resize while normal is the size to return to. A
     * resize during compact is the bar being moved, and an expanded window is a size the shell chose; remembering either
     * would make restoring leave the window where it is. Full screen is borrowed space, not a size the person chose.
     */
    noteResize(window) {
      ensureModel(window);
      rememberNormalBounds(window);
    },
  };

  // A mode change can restore the remembered pin, and a pin can still be settling when the next
  // request arrives. Keep geometry and stacking changes in order and tied to the requesting window.
  let pending;
  for (const name of ["setMode", "setPinned", "setFullscreen", "restore", "restoreIfCollapsed", "resizePreset"]) {
    const verb = controller[name];
    controller[name] = (...args) => {
      const window = getWindow();
      const run = () => getWindow() === window ? verb(...args) : refuse("the window changed");
      const turn = pending === undefined ? verb(...args) : pending.then(run, run);
      pending = turn;
      const release = () => {
        if (pending === turn) pending = undefined;
      };
      turn.then(release, release);
      return turn;
    };
  }
  return controller;
}

/** The methods every backend answers asynchronously, routed by `withFallbackController`. */
const ASYNC_METHODS = Object.freeze([
  "setMode",
  "setPinned",
  "focus",
  "minimize",
  "setFullscreen",
  "restore",
  "restoreIfCollapsed",
  "resizePreset",
  "snapshot",
]);

/**
 * Run `primary`, and fall back to `fallback` for good the first time `primary` throws.
 *
 * A thrown error means the backend could not reach what it drives (a compositor socket that is gone, an answer that was
 * not what it expected); a refusal is an answer and passes straight through. Degrading for the rest of the session,
 * rather than per call, keeps one backend responsible for the window's mode instead of two that each remember half of
 * it. Every answer after the switch says which backend it degraded from and why, so diagnostics can see it.
 *
 * @param {DesktopWindowController} primary
 * @param {DesktopWindowController} fallback
 * @param {{ onDegrade?: (reason: string) => void }} [options]
 * @returns {DesktopWindowController}
 */
export function withFallbackController(primary, fallback, { onDegrade } = {}) {
  /** Why the primary was given up, or `undefined` while it is still in use. */
  let degraded;

  const controller = {
    get backend() {
      return degraded === undefined ? primary.backend : fallback.backend;
    },
    get support() {
      return degraded === undefined ? primary.support : fallback.support;
    },
    currentMode() {
      return degraded === undefined ? primary.currentMode() : fallback.currentMode();
    },
    collapsedNormalBounds() {
      return degraded === undefined ? primary.collapsedNormalBounds() : fallback.collapsedNormalBounds();
    },
    noteResize(window) {
      // The fallback keeps learning the window's size even while unused, so a switch starts from the real window.
      fallback.noteResize(window);
      if (degraded === undefined) primary.noteResize(window);
    },
  };

  for (const name of ASYNC_METHODS) {
    controller[name] = async (...args) => {
      if (degraded === undefined) {
        try {
          return await primary[name](...args);
        } catch (cause) {
          degraded = cause instanceof Error ? cause.message : String(cause);
          onDegrade?.(degraded);
        }
      }
      const answer = await fallback[name](...args);
      if (answer === undefined || answer === null || answer.ok === false) return answer;
      return { ...answer, degradedFrom: { backend: primary.backend, reason: degraded } };
    };
  }
  return controller;
}
