import { describe, expect, it } from "vitest";

import type { WidgetCatalogEntry } from "@clarkcant/widget-catalog";
import type { WidgetDefinition } from "@clarkcant/contracts";

import type { InstalledPackageRead } from "../src/api.ts";
import { installedCatalogEntries } from "../src/widget-library/installed-entries.ts";

/**
 * Turning installed packages into catalog entries.
 *
 * Every case here is about not overstating: a widget nobody can draw must not become a card, two packages' widgets
 * must not collapse into one card, and a package the node could not read must not become a package with no widgets.
 * The notes are asserted as carefully as the entries, because the notes are what the surface has to show.
 */

function definition(id: string): WidgetDefinition {
  return {
    id,
    version: "1.0.0",
    renderer: "catalog",
    propsSchema: { type: "object", properties: {} },
    eventSchemas: {},
    semanticDescription: `Một widget ${id}`,
    requestedCapabilities: [],
    sizing: { compact: true, expanded: true },
    textFallback: `${id} shown as text`,
    effectCategories: ["read"],
    datasetRefs: [],
  };
}

function knownEntry(id: string, family: string): WidgetCatalogEntry {
  return {
    cardId: id,
    definition: definition(id),
    family,
    displayName: id,
    description: id,
    tags: [],
    aliases: [],
    source: "builtin",
    status: "stable",
    fixtures: [{ id: "default", label: "default", props: {} }],
  };
}

function readable(packageId: string, ids: readonly string[], problems: readonly string[] = []): InstalledPackageRead {
  return {
    packageId,
    version: "1.0.0",
    ok: true,
    widgets: ids.map((id) => ({
      packageId,
      version: "1.0.0",
      facetId: id,
      definition: definition(id),
      fixtures: [{ id: "default", label: "default", props: { title: "Xin chào" } }],
    })),
    problems: [...problems],
  };
}

const renderEverything = (): boolean => true;

describe("installed packages as catalog entries", () => {
  it("lists a widget this build can render, with the fixtures the package wrote", () => {
    const read = installedCatalogEntries({
      packages: [readable("com.example.panel", ["canvas.note@1"])],
      known: [],
      canRender: renderEverything,
    });

    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]?.cardId).toBe("com.example.panel/canvas.note@1");
    expect(read.entries[0]?.definition.id).toBe("canvas.note@1");
    expect(read.entries[0]?.source).toBe("local");
    expect(read.entries[0]?.fixtures[0]?.props).toEqual({ title: "Xin chào" });
    expect(read.notes).toEqual([]);
  });

  it("names the widget by its own id rather than inventing a prettier one", () => {
    const read = installedCatalogEntries({
      packages: [readable("com.example.panel", ["com.example.panel.extra@1"])],
      known: [],
      canRender: renderEverything,
    });

    expect(read.entries[0]?.displayName).toBe("com.example.panel.extra@1");
    // The description is the definition's own sentence, not a generated one.
    expect(read.entries[0]?.description).toBe("Một widget com.example.panel.extra@1");
  });

  it("leaves out a widget no renderer in this build can draw, and says so", () => {
    const read = installedCatalogEntries({
      packages: [readable("com.example.panel", ["com.example.unknown@1"])],
      known: [],
      canRender: () => false,
    });

    expect(read.entries).toEqual([]);
    expect(read.notes).toHaveLength(1);
    expect(read.notes[0]?.message).toContain("no renderer");
  });

  it("gives a package's widget a card of its own, namespaced by the package", () => {
    /*
     * Every definition id a shipping renderer can draw is already a catalog entry, so a package keyed by its
     * definition id could never show a card of its own: the catalog's entry would win the id every time.
     */
    const read = installedCatalogEntries({
      packages: [readable("com.example.panel", ["canvas.note@1"])],
      known: [knownEntry("canvas.note@1", "note")],
      canRender: renderEverything,
    });

    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]?.cardId).toBe("com.example.panel/canvas.note@1");
    // The definition keeps its own id, because the id is what a renderer resolves from.
    expect(read.entries[0]?.definition.id).toBe("canvas.note@1");
    expect(read.notes).toEqual([]);
  });

  it("keeps the catalog's family for a definition the catalog already provides", () => {
    const read = installedCatalogEntries({
      packages: [readable("com.example.panel", ["canvas.note@1"])],
      known: [knownEntry("canvas.note@1", "note")],
      canRender: renderEverything,
    });

    expect(read.entries[0]?.family).toBe("note");

    // A definition the catalog does not provide takes its own id namespace, which is a fact about the id.
    const fresh = installedCatalogEntries({
      packages: [readable("com.example.panel", ["com.example.panel.extra@1"])],
      known: [],
      canRender: renderEverything,
    });
    expect(fresh.entries[0]?.family).toBe("com");
  });

  it("keeps two packages' widgets apart even when they declare the same definition", () => {
    const read = installedCatalogEntries({
      packages: [readable("com.first", ["com.shared@1"]), readable("com.second", ["com.shared@1"])],
      known: [],
      canRender: renderEverything,
    });

    expect(read.entries.map((entry) => entry.cardId)).toEqual([
      "com.first/com.shared@1",
      "com.second/com.shared@1",
    ]);
    expect(read.notes).toEqual([]);
  });

  it("reports a package the node could not read with the node's own reason", () => {
    const read = installedCatalogEntries({
      packages: [
        { packageId: "com.remote", version: "1.0.0", ok: false, code: "NOT_LOCAL", message: "this node has no bytes" },
      ],
      known: [],
      canRender: renderEverything,
    });

    expect(read.entries).toEqual([]);
    expect(read.notes[0]).toEqual({ packageId: "com.remote", code: "NOT_LOCAL", message: "this node has no bytes" });
  });

  it("carries a facet that did not parse through to the notes", () => {
    const read = installedCatalogEntries({
      packages: [readable("com.example.panel", ["com.example.panel.extra@1"], ["widgets/main/broken.json: bad"])],
      known: [],
      canRender: renderEverything,
    });

    expect(read.entries).toHaveLength(1);
    expect(read.notes.some((note) => note.message.includes("broken.json"))).toBe(true);
  });
});

/** What the node reports for a package whose widget runs in its own frame, which every CLI template does. */
function framed(packageId: string, ids: readonly string[]): InstalledPackageRead {
  const read = readable(packageId, ids);
  if (!read.ok) return read;
  return {
    ...read,
    installedAs: packageId,
    displayName: "Bảng điều khiển",
    sourceKind: "npm",
    widgets: read.widgets.map((widget) => ({
      ...widget,
      definition: { ...widget.definition, renderer: "isolated-app" },
      placement: "direct" as const,
    })),
  };
}

describe("installed widgets that run in their own frame", () => {
  it("are cards, although no renderer in this build draws them", () => {
    const read = installedCatalogEntries({
      packages: [framed("com.example.panel", ["com.example.panel.main@1"])],
      known: [],
      canRender: () => false,
    });

    expect(read.notes).toEqual([]);
    expect(read.entries.map((entry) => entry.cardId)).toEqual(["com.example.panel/com.example.panel.main@1"]);
    // Named by the package's own name, which is what a person can read, and said to come from an installed package.
    expect(read.entries[0]?.displayName).toBe("Bảng điều khiển");
    expect(read.entries[0]?.source).toBe("installed");
    expect(read.placements.get("com.example.panel/com.example.panel.main@1")).toEqual({
      widgetId: "com.example.panel.main@1",
      packageId: "com.example.panel",
      mode: "direct",
      name: "Bảng điều khiển",
    });
  });

  it("are told apart when one package declares two", () => {
    const read = installedCatalogEntries({
      packages: [framed("com.example.panel", ["com.example.panel.main@1", "com.example.panel.side@1"])],
      known: [],
      canRender: () => false,
    });

    expect(read.entries.map((entry) => entry.displayName)).toEqual(["Bảng điều khiển · main", "Bảng điều khiển · side"]);
  });
});
