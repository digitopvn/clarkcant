import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MESSAGES_EN, MESSAGES_VI } from "../src/i18n/messages.ts";
import {
  MiniAppSurface,
  STATE_EVENT_OPERATION,
  type CompositeSurfaceView,
  type SurfaceIntent,
  actionForIntent,
  composedImageRefs,
  emitSurfaceIntent,
  isQueuedIntent,
  settlePicturePick,
  surfaceGraph,
} from "../src/mini-app-surface.tsx";
import { SurfaceViewScope, SurfaceViewStoreProvider, createSurfaceViewStore, surfaceViewKey } from "../src/surface-view-state.tsx";

/**
 * How a composed page routes what a leaf reports.
 *
 * A section can hold two bindings, one it acts through and one that reports to the surface's graph, and a press sent to
 * the wrong one is either refused by the node or, worse, performs the other.
 */

const ACTIONS = [
  { actionBindingId: "act_select", sectionId: "calendar-1", operation: "date.select" },
  { actionBindingId: "act_graph", sectionId: "calendar-1", operation: STATE_EVENT_OPERATION },
  { actionBindingId: "act_period", sectionId: "filter-1" },
];

const section = (sectionId: string, id: string, props: Record<string, unknown> = {}) => ({
  sectionId,
  definitionRef: { id, version: "1.0.0", digest: "sha256:x" },
  props,
});

describe("routing a leaf's report", () => {
  it("sends a graph event to the graph binding and anything else to the section's own", () => {
    expect(actionForIntent(ACTIONS, { sectionId: "calendar-1", action: STATE_EVENT_OPERATION })?.actionBindingId).toBe("act_graph");
    expect(actionForIntent(ACTIONS, { sectionId: "calendar-1", action: "date.select" })?.actionBindingId).toBe("act_select");
    expect(actionForIntent(ACTIONS, { sectionId: "filter-1", action: "period.change" })?.actionBindingId).toBe("act_period");
    // A section with no graph binding has nothing to send a graph event to.
    expect(actionForIntent(ACTIONS, { sectionId: "filter-1", action: STATE_EVENT_OPERATION })).toBeUndefined();
  });

  it("sends a part's view to the binding that keeps it, and only to that one", () => {
    const actions = [{ actionBindingId: "act_page", sectionId: "document-1", operation: "media.view" }];
    expect(actionForIntent(actions, { sectionId: "document-1", action: "media.view" })?.actionBindingId).toBe("act_page");
    expect(actionForIntent(actions, { sectionId: "document-2", action: "media.view" })).toBeUndefined();
    expect(actionForIntent(actions, { sectionId: "document-1", action: "view.save" })).toBeUndefined();
    expect(isQueuedIntent("media.view") && isQueuedIntent("chart.view")).toBe(true);
  });

  it("opens a part at the view the node holds for it, with no action to press", () => {
    const view: CompositeSurfaceView = {
      compositionId: "report", instanceId: "report-1", catalogDigest: "sha256:x", revision: 2,
      initialState: { period: "week", timezone: "UTC" },
      actions: [{ actionBindingId: "act_page", sectionId: "document-1", label: "Keep the page being read", kind: "view", effectCategory: "read", operation: "media.view" }],
      sections: [{
        ...section("document-1", "canvas.document@1", {
          name: "report.txt", mimeType: "text/plain", documentRef: "attachment:att_report", pages: ["First page", "Second page"], totalChars: 21, truncated: false,
        }),
        slot: "document", dataRefs: [], textAlternative: "report.txt",
      }],
      availability: { "document-1": "live" },
      partState: { "document-1": { page: 1 } },
    };
    const drawn = renderToStaticMarkup(createElement(MiniAppSurface, { view }));
    expect(drawn).toContain('data-document-page="1"');
    expect(drawn).toContain("Second page");
    expect(drawn).not.toContain("data-section-action");
  });

  it("keeps a map's camera and unwired selection local, forwarding only the graph event", () => {
    const sent: SurfaceIntent[] = [];
    const receive = (intent: SurfaceIntent): void => { sent.push(intent); };
    const sectionId = "map-1";
    const payload = { selectedId: "quay" };
    emitSurfaceIntent(receive, { sectionId, action: "map.view", input: { center: [106, 16], zoom: 6 } });
    emitSurfaceIntent(receive, { sectionId, action: "map.select", input: payload });
    expect(sent).toEqual([]);
    const wired = { sectionId, action: STATE_EVENT_OPERATION, input: { event: "map.select", payload } };
    emitSurfaceIntent(receive, wired);
    expect(sent).toEqual([wired]);
  });

  it("keeps a live input owned elsewhere locked while a transcript snapshot allows a local preview", () => {
    const view: CompositeSurfaceView = {
      compositionId: "estimate", instanceId: "estimate-1", catalogDigest: "sha256:x", revision: 2,
      initialState: { period: "week", timezone: "UTC" }, readOnly: true, actions: [],
      sections: [{
        ...section("input-1", "canvas.input@1", { label: "Quantity", kind: "number" }),
        slot: "input", dataRefs: [], rows: [], textAlternative: "Quantity",
      }],
      graph: {
        state: { units: { type: "number", initial: 4 }, before: { type: "number", initial: 4 } },
        on: [{ sectionId: "input-1", event: "input.change", steps: [{ op: "adjust", key: "units", previous: "before" }] }],
        feed: [],
      },
      graphState: { units: 6, before: 4 },
    };
    const locked = renderToStaticMarkup(createElement(MiniAppSurface, { view }));
    expect(locked).toContain('value="6"');
    expect(locked).toContain("disabled");
    expect(locked).not.toContain("<button");
    const snapshot = renderToStaticMarkup(createElement(MiniAppSurface, {
      view: { ...view, capturedAt: "2026-12-20T12:00:00Z", graphState: undefined },
    }));
    expect(snapshot).toContain('value="4"');
    expect(snapshot).not.toContain("disabled");
  });

  it("restores a map and the notes it filters from the same saved selection", () => {
    const view: CompositeSurfaceView = {
      compositionId: "survey", instanceId: "survey-1", catalogDigest: "sha256:x", revision: 2,
      initialState: { period: "week", timezone: "UTC" }, actions: [],
      sections: [
        {
          ...section("map-1", "canvas.map@1", {
            features: [{ id: "quay", label: "Quay", geometry: { type: "Point", coordinates: [106, 16] } }],
          }),
          slot: "map", dataRefs: [], rows: [], textAlternative: "Quay",
        },
        {
          ...section("list-1", "canvas.list@1", {
            items: [{ id: "one", title: "Crane", meta: "quay" }, { id: "two", title: "Rail", meta: "depot" }],
          }),
          slot: "list", dataRefs: [], rows: [], textAlternative: "Crane, Rail",
        },
      ],
      graph: {
        state: { place: { type: "string", initial: "" } },
        on: [{ sectionId: "map-1", event: "map.select", steps: [{ op: "select-field", key: "place", field: "selectedId" }] }],
        feed: [{ sectionId: "list-1", op: "filter-equals", field: "meta", key: "place" }],
      },
      graphState: { place: "quay" },
    };
    const live = renderToStaticMarkup(createElement(MiniAppSurface, { view }));
    expect(live).toContain('data-map-feature="quay" data-selected="true"');
    expect(live).toContain('data-list-item="one"');
    expect(live).not.toContain('data-list-item="two"');
    const history = renderToStaticMarkup(createElement(MiniAppSurface, { view: { ...view, graphState: undefined, readOnly: true } }));
    expect(history).not.toContain('data-selected="true"');
    expect(history).toContain('data-list-item="two"');
  });

  it("restores pictures from their shared place and leaves both views unselected without a unique match", () => {
    const pictures = { imageRefs: ["a", "b", "c"], alts: ["West quay", "Depot", "East quay"] };
    const view: CompositeSurfaceView = {
      compositionId: "survey", instanceId: "survey-1", catalogDigest: "sha256:x", revision: 2,
      initialState: { period: "week", timezone: "UTC" }, actions: [],
      sections: ["canvas.gallery@1", "canvas.carousel@1"].map((id, index) => ({
        ...section(`pictures-${String(index + 1)}`, id, pictures), slot: "pictures" as const, dataRefs: [], rows: [], textAlternative: "Survey pictures",
      })),
      graph: {
        state: { place: { type: "string", initial: "" } },
        on: ["pictures-1", "pictures-2"].map((sectionId) => ({
          sectionId, event: "media.select",
          steps: [{ op: "map-field" as const, field: "selectedIndex", key: "place", map: { 0: "quay", 1: "depot", 2: "quay" } }],
        })),
        feed: [],
      },
    };
    const store = createSurfaceViewStore();
    const draw = (place: string) => renderToStaticMarkup(createElement(SurfaceViewStoreProvider, {
      store,
      children: createElement(SurfaceViewScope, {
        id: view.instanceId,
        children: createElement(MiniAppSurface, {
          view: { ...view, graphState: { place } }, imageUrl: (ref) => `blob:test/${ref}`,
        }),
      }),
    }));
    const restored = draw("depot");
    expect(restored).toContain('aria-label="Depot" aria-pressed="true"');
    expect(restored).toContain('data-carousel-index="1"');
    for (const place of ["", "quay", "unknown"]) {
      const cleared = draw(place);
      expect(cleared.match(/aria-pressed="false"/g)).toHaveLength(3);
      expect(cleared).not.toContain('aria-pressed="true"');
      expect(cleared).not.toContain("data-carousel-index");
      expect(cleared).toContain("cc-carousel-controls");
      expect(cleared).toMatch(/No picture selected|Chưa chọn ảnh/);
    }
    // A local pick survives a re-read of the same place, but not a round trip to another place or a clear.
    for (const away of ["depot", ""]) {
      store.set(surfaceViewKey(view.instanceId, "picturePicks"), [
        { sectionId: "pictures-1", key: "place", value: "quay", selectedIndex: 2 },
      ]);
      expect(draw("quay")).toContain('aria-label="East quay" aria-pressed="true"');
      expect(draw(away)).not.toContain('aria-label="East quay" aria-pressed="true"');
      expect(draw("quay")).not.toContain('aria-pressed="true"');
    }
  });

  it("keeps newer clicks ahead of late answers and rolls back only to an accepted photo", () => {
    const first = { sectionId: "gallery", key: "place", value: "quay", selectedIndex: 2 };
    const second = { ...first, selectedIndex: 0 };
    const third = { ...second };
    const sibling = { ...first, sectionId: "carousel" };
    const pending = [third, second, first, sibling];
    const accepted = settlePicturePick(pending, first, "accepted");
    const refused = settlePicturePick(accepted, second, "refused");
    expect(refused[0]).toBe(third);
    expect(settlePicturePick(refused, third, "refused")).toEqual([first, sibling]);
    expect(settlePicturePick(refused, third, "accepted")).toEqual([third, sibling]);
    const uncertain = settlePicturePick(accepted, second, "unknown");
    expect(uncertain).toEqual([third, sibling]);
    expect(settlePicturePick(uncertain, third, "refused")).toEqual([sibling]);
    // A clear followed by a fresh pick of the same picture starts a new selection.
    const fresh = [{ ...first }];
    expect(settlePicturePick(fresh, first, "accepted")).toBe(fresh);
    expect(settlePicturePick(fresh, first, "refused")).toBe(fresh);
  });

  it("runs the graph a surface declares, or the one its search box implies on a surface stored before graphs", () => {
    const declared = { state: { metric: { type: "string" as const, initial: "completed" } }, on: [], feed: [] };
    expect(surfaceGraph({ graph: declared, sections: [] })).toBe(declared);
    const older = surfaceGraph({
      sections: [section("search-1", "canvas.search@1", { query: "acme" }), section("table-1", "canvas.table@1")] as never,
    });
    expect(older?.state.query?.initial).toBe("acme");
    expect(older?.feed).toEqual([{ sectionId: "table-1", op: "query", key: "query" }]);
    expect(surfaceGraph({ sections: [section("table-1", "canvas.table@1")] as never })).toBeUndefined();
  });

  it("fetches every picture a composed surface asks for, from an image leaf and from a gallery or carousel", () => {
    expect(
      composedImageRefs([
        { props: { imageRef: "image_one" } },
        { props: { imageRefs: ["image_two", "image_one", "", 7] } },
        { props: { title: "Bảng" } },
      ]),
    ).toEqual(["image_one", "image_two"]);
  });

  it("keeps the original order but asks only for live pictures still present in the layout", () => {
    const props = { imageRefs: ["a", "b", "c"] };
    expect(composedImageRefs([
      { slot: "pictures", props, rows: [{ imageId: "c" }, { imageId: "a" }, { imageId: "other" }] },
    ])).toEqual(["a", "c"]);
    expect(composedImageRefs([{ slot: "pictures", props, rows: [] }])).toEqual([]);
    expect(composedImageRefs([{ slot: "pictures", props }])).toEqual(["a", "b", "c"]);
  });

  it("replaces a removed gallery picture with its description even before its old URL is revoked", () => {
    const view: CompositeSurfaceView = {
      compositionId: "survey", instanceId: "survey-1", catalogDigest: "sha256:x", revision: 2,
      initialState: { period: "week", timezone: "UTC" }, actions: [],
      availability: { pictures: "live" },
      sections: [{
        ...section("pictures", "canvas.gallery@1", { imageRefs: ["a", "b"], alts: ["Quay", "Station"] }),
        slot: "pictures", dataRefs: [], rows: [{ imageId: "b", altText: "Station" }], textAlternative: "Survey pictures",
      }],
    };
    const markup = renderToStaticMarkup(createElement(MiniAppSurface, { view, imageUrl: (ref) => `blob:test/${ref}` }));
    expect(markup).not.toContain("blob:test/a");
    expect(markup).toContain("blob:test/b");
    expect(markup).toContain("Quay");
    expect(markup).toContain('aria-disabled="true"');
  });

  it("says which series a chart shows, and why it kept its own, in both languages", () => {
    for (const messages of [MESSAGES_EN, MESSAGES_VI]) {
      expect(messages["widgets.chart.showingSeries"]).toContain("{series}");
      expect(messages["widgets.chart.seriesMissing"]).toContain("{series}");
      expect(messages["widgets.list.noMatch"]).toBeTruthy();
    }
  });
});
