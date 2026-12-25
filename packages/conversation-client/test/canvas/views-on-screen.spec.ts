import { describe, expect, it } from "vitest";

import { type ViewHistory, createTypedUndo, watchWorkingView } from "../../src/canvas/views-on-screen.ts";

const at = (second: number) => `2026-12-20T05:00:${String(second).padStart(2, "0")}.000Z`;

/** Views that record what was pressed; each entry of `changes` is the time of the newest step one of them holds. */
function views(changes: Record<string, number[]>) {
  const pressed: string[] = [];
  const history: ViewHistory = {
    newest: () => Object.entries(changes)
      .flatMap(([instanceId, seconds]) => (seconds.length === 0 ? [] : [{ instanceId, at: at(seconds.at(-1)!) }]))
      .sort((a, b) => b.at.localeCompare(a.at))[0],
    press: (instanceId, way) => {
      pressed.push(`${way} ${instanceId}`);
      if (way === "undo") changes[instanceId]?.pop();
      return `step of ${instanceId}`;
    },
  };
  return { history, pressed };
}

const canvas = (latest?: number) => {
  const state = { latest, redoable: false, version: 1 };
  return { state, latestAt: () => (state.latest === undefined ? undefined : at(state.latest)), redoable: () => state.redoable, version: () => state.version };
};

describe("Undo asked for in words", () => {
  it("takes back the newest change, inside a view or on the canvas", () => {
    const { history, pressed } = views({ tracker: [10], budget: [30] });
    const board = canvas(20);
    const typed = createTypedUndo(history, board);
    expect(typed.undo()).toBe("step of budget");
    // What the canvas did at 20 is newer than what is left in the tracker, so the canvas's own history is meant.
    expect(typed.undo()).toBeUndefined();
    board.state.latest = 5;
    expect(typed.undo()).toBe("step of tracker");
    expect(typed.undo()).toBeUndefined();
    expect(pressed).toEqual(["undo budget", "undo tracker"]);
  });

  it("leaves it to the canvas when no view has anything to take back", () => {
    const typed = createTypedUndo(views({}).history, canvas(20));
    expect(typed.undo()).toBeUndefined();
    expect(typed.redo()).toBeUndefined();
  });

  it("does again in the order things were taken back, the canvas's own first when it was last", () => {
    const { history, pressed } = views({ tracker: [30] });
    const board = canvas(20);
    const typed = createTypedUndo(history, board);
    typed.undo();
    // The canvas takes its own step back next.
    board.state.redoable = true;
    board.state.version += 1;
    expect(typed.redo()).toBeUndefined();
    board.state.redoable = false;
    board.state.version += 1;
    expect(typed.redo()).toBe("step of tracker");
    expect(typed.redo()).toBeUndefined();
    expect(pressed).toEqual(["undo tracker", "redo tracker"]);
  });
});

/** Just enough of an element for what the watcher asks of one. */
function element(matches: readonly string[], inside: Record<string, unknown> = {}) {
  const self: { closest: (selector: string) => unknown; querySelector: () => null } = {
    closest: (selector) => inside[selector] ?? (matches.includes(selector) ? self : null),
    querySelector: () => null,
  };
  return self;
}

const VIEW = "[data-surface-composition]";
const OTHER_WIDGET = "[data-widget-instance], [data-live-instance]";

function page() {
  const listeners = new Map<string, (event: { target: unknown }) => void>();
  const timeline = ["newest"];
  const root = {
    addEventListener: (type: string, listener: (event: { target: unknown }) => void) => void listeners.set(type, listener),
    removeEventListener: (type: string) => void listeners.delete(type),
    querySelectorAll: () => timeline.map((widgetInstance) => ({ dataset: { widgetInstance } })),
  };
  const press = (target: unknown) => listeners.get("pointerdown")?.({ target });
  return { root: root as unknown as Document, press, timeline, listeners };
}

function view(instanceId: string) {
  const state = { isConnected: true, shown: true };
  const node = {
    dataset: { surfaceInstance: instanceId },
    get isConnected() { return state.isConnected; },
    getClientRects: () => (state.shown ? [{}] : []),
  };
  return { node, state, pressed: element([], { [VIEW]: node }) };
}

describe("the view the person is working in", () => {
  it("is the one they last pressed in, kept while they type and let go once it leaves the screen", () => {
    const { root, press, listeners } = page();
    const watch = watchWorkingView(root);
    expect(watch.current()).toBeUndefined();
    const tracker = view("tracker");
    press(tracker.pressed);
    // The composer is not a view: pressing it keeps what was being worked on.
    press(element([]));
    expect(watch.current()).toBe("tracker");
    tracker.state.shown = false;
    expect(watch.current()).toBeUndefined();
    tracker.state.shown = true;
    tracker.state.isConnected = false;
    expect(watch.current()).toBeUndefined();
    watch.stop();
    expect(listeners.size).toBe(0);
  });

  it("is let go for another widget, and for a newer one put in the conversation", () => {
    const { root, press, timeline } = page();
    const watch = watchWorkingView(root);
    press(view("tracker").pressed);
    press(element([OTHER_WIDGET]));
    expect(watch.current()).toBeUndefined();
    press(view("tracker").pressed);
    timeline.push("made-since");
    expect(watch.current()).toBeUndefined();
  });
});
