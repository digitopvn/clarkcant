import { describe, expect, it } from "vitest";

import { watchWorkingView } from "../../src/canvas/views-on-screen.ts";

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
