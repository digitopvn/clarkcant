import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WidgetCatalogEntry } from "@clarkcant/widget-catalog";

import { FrameWidgetPanel } from "../src/widget-library/FrameWidgetPanel.tsx";

/**
 * The detail of a widget that runs in its own frame.
 *
 * A node opened from another device over plain HTTP is not a secure context, and there `crypto.randomUUID` does not
 * exist. Anything that asks for it while drawing takes the whole page down, so this card is drawn without it.
 */

const entry: WidgetCatalogEntry = {
  cardId: "installed:pkg:clock@1",
  definition: {
    id: "clock.card@1",
    version: "1.0.0",
    renderer: "isolated-app",
    propsSchema: { type: "object", properties: {} },
    eventSchemas: {},
    semanticDescription: "A clock",
    requestedCapabilities: [],
    sizing: { compact: true, expanded: true },
    textFallback: "A clock shown as text",
    effectCategories: ["read"],
    datasetRefs: [],
  },
  family: "installed",
  displayName: "Clock",
  description: "A clock",
  tags: [],
  aliases: [],
  source: "builtin",
  status: "stable",
  fixtures: [{ id: "default", label: "default", props: {} }],
};

afterEach(() => vi.unstubAllGlobals());

describe("the frame widget card on a page served over plain HTTP", () => {
  it("draws with a way to add the widget, where the browser has no randomUUID", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => real.getRandomValues(bytes) });

    const out = renderToStaticMarkup(
      createElement(FrameWidgetPanel, {
        entry,
        placement: { mode: "direct", packageId: "pkg", widgetId: "clock.card@1", name: "Clock" },
        placing: { onPlace: async () => undefined, onAskClark: () => undefined },
        onClose: () => undefined,
      }),
    );

    expect(out).toContain("A clock shown as text");
    expect(out).toContain("data-widget-place");
  });
});
