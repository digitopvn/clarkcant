import type { WidgetCatalogEntry } from "@clarkcant/widget-catalog";

import type { InstalledPackageRead } from "../api.ts";

/**
 * Installed packages as catalog entries, gated on what this client can actually show.
 *
 * Four rules, and each one is a way this could lie:
 *
 * **Only what can be shown.** A widget that runs in its own frame is drawn by the package's own code once it is in
 * the conversation, so it is a card with its own words for a preview: the library never runs a package's code to draw
 * a thumbnail. Any other definition needs a renderer in this build; one with none is left out, because a card that
 * opened onto nothing would be worse than an absent card. The gate lives here rather than on the node because the
 * renderers live here, and a second opinion about what can be drawn would drift from this one.
 *
 * **A card of its own, because the id space is taken.** Every definition id a shipping renderer can draw is already a
 * catalog entry, so an installed widget keyed by its definition id could never appear: the catalog's entry would win
 * the id every time. The card identity is therefore namespaced by the package (`<packageId>/<definitionId>`), which is
 * a fact about where the widget came from rather than a prettier name. Rendering still resolves from the definition
 * id, so there is still exactly one renderer per id, and the catalog's own card stays visible beside it.
 *
 * **A package this node cannot read is named, not omitted.** "This package declares no widgets" and "this node
 * cannot read that package" are different facts, and a shorter list would state the first when it meant the second.
 *
 * **Nothing is invented.** The card is named by the package's own display name, or the definition id when the node
 * could not read one, and described by the definition's own `semanticDescription`.
 */

/** Why something of a package is not a card: a code the surface words, and the node's own detail. */
export interface InstalledNote {
  packageId: string;
  /** The package's own name, when the node could read it. */
  name?: string;
  code: string;
  /** The node's words, in English; the surface keeps them as detail rather than as the sentence it says. */
  message: string;
}

/** How a card's widget gets into a conversation. */
export interface InstalledPlacement {
  widgetId: string;
  /** The identity the package is installed under, which is what the placing request names. */
  packageId: string;
  /** `direct` places it; `ask-clark` needs Clark to bind the package's service to it first. */
  mode: "direct" | "ask-clark";
  name: string;
}

export interface InstalledEntriesRead {
  entries: readonly WidgetCatalogEntry[];
  /** What was left out and why, so the surface can say it instead of showing a quietly shorter list. */
  notes: readonly InstalledNote[];
  /** By card id: the cards that can be put into a conversation. */
  placements: ReadonlyMap<string, InstalledPlacement>;
}

export const EMPTY_INSTALLED: InstalledEntriesRead = { entries: [], notes: [], placements: new Map() };

export function installedCatalogEntries(input: {
  packages: readonly InstalledPackageRead[];
  /** The catalog's own entries, so a widget that re-declares one inherits that definition's family. */
  known: readonly WidgetCatalogEntry[];
  canRender: (definitionId: string) => boolean;
}): InstalledEntriesRead {
  const entries: WidgetCatalogEntry[] = [];
  const notes: InstalledNote[] = [];
  const placements = new Map<string, InstalledPlacement>();

  for (const read of input.packages) {
    if (!read.ok) {
      notes.push({ packageId: read.packageId, code: read.code, message: read.message });
      continue;
    }
    const named = read.displayName === undefined ? {} : { name: read.displayName };

    for (const widget of read.widgets) {
      const definitionId = widget.definition.id;
      const framed = widget.definition.renderer === "isolated-app";

      if (!framed && !input.canRender(definitionId)) {
        notes.push({
          packageId: read.packageId,
          ...named,
          code: "NO_RENDERER",
          message: `${definitionId} has no renderer in this build, so it is not listed rather than listed empty`,
        });
        continue;
      }

      // Namespaced by the package, because every renderable definition id is already a catalog entry - so this is
      // what lets a package's own widget be a card rather than a duplicate of the catalog's.
      const cardId = `${read.packageId}/${definitionId}`;
      const displayName =
        read.displayName === undefined
          ? definitionId
          : read.widgets.length > 1
            ? `${read.displayName} · ${shortName(definitionId)}`
            : read.displayName;

      entries.push({
        cardId,
        definition: widget.definition,
        family: framed ? "packages" : familyFor(definitionId, input.known),
        displayName,
        description: widget.definition.semanticDescription,
        tags: [],
        aliases: [],
        // A package fetched from git or npm is an installed one; a path on this machine is one being developed.
        source: read.sourceKind === "git" || read.sourceKind === "npm" ? "installed" : "local",
        // Not a maturity claim: the catalog's own entries are the curated ones, and this says "not from that set".
        status: "experimental",
        fixtures: widget.fixtures,
      });
      if (widget.placement !== undefined) {
        placements.set(cardId, {
          widgetId: definitionId,
          packageId: read.installedAs ?? read.packageId,
          mode: widget.placement,
          name: displayName,
        });
      }
    }

    for (const problem of read.problems) {
      notes.push({ packageId: read.packageId, ...named, code: "PROBLEM", message: problem });
    }
  }

  return { entries, notes, placements };
}

/** The last word of a definition id, which is what tells two widgets of one package apart. */
function shortName(definitionId: string): string {
  const [id = definitionId] = definitionId.split("@");
  return id.slice(id.lastIndexOf(".") + 1);
}

/**
 * The family an installed widget belongs to.
 *
 * A package that re-declares a catalog definition keeps that definition's family; anything else takes its own id
 * namespace, which is a fact about the id rather than an invented grouping.
 */
function familyFor(definitionId: string, known: readonly WidgetCatalogEntry[]): string {
  const match = known.find((entry) => entry.definition.id === definitionId);
  if (match !== undefined) return match.family;
  const [namespace] = definitionId.split(".");
  return namespace === undefined || namespace === "" ? "other" : namespace;
}
/** The widgets of each installed package that have a card, by the identity the package is installed under. */
export function widgetsByInstalledPackage(input: {
  packages: readonly InstalledPackageRead[];
  known: readonly WidgetCatalogEntry[];
  canRender: (definitionId: string) => boolean;
}): ReadonlyMap<string, readonly WidgetCatalogEntry[]> {
  const byPackage = new Map<string, readonly WidgetCatalogEntry[]>();
  for (const read of input.packages) {
    if (!read.ok) continue;
    const { entries } = installedCatalogEntries({ ...input, packages: [read] });
    if (entries.length > 0) byPackage.set(read.installedAs ?? read.packageId, entries);
  }
  return byPackage;
}
