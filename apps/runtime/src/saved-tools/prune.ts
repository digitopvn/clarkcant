import type { CompositionGraph, LayoutNode, SavedToolRecipe, SurfaceCompositionSpec } from "@clarkcant/contracts";

/**
 * A layout without some of its parts, still whole: no empty box, no tab strip of one, no rule for a part that is gone.
 *
 * A part is taken out when what it would read is not allowed or not given. What is left has to stand by itself, because a
 * card that stays on screen with nothing behind it looks like a failure.
 */
function pruneLayout(node: LayoutNode, gone: ReadonlySet<string>): LayoutNode | undefined {
  if (node.kind === "widget") return gone.has(node.sectionId) ? undefined : node;
  if (node.kind === "divider") return node;
  const children = node.children.flatMap((child) => pruneLayout(child, gone) ?? []);
  // A line that parted two things parts nothing once one of them is gone.
  while (children[0]?.kind === "divider") children.shift();
  while (children.at(-1)?.kind === "divider") children.pop();
  if (children.length === 0) return undefined;
  if ((node.kind === "split" || node.kind === "tabs") && children.length < 2) {
    return { kind: "stack", ...(node.label === undefined ? {} : { label: node.label }), children };
  }
  return { ...node, children };
}

function pruneGraph(graph: CompositionGraph, gone: ReadonlySet<string>): CompositionGraph {
  return {
    ...graph,
    on: graph.on.filter((rule) => !gone.has(rule.sectionId)),
    feed: graph.feed.filter((feed) => !gone.has(feed.sectionId)),
  };
}

/** The composition without these sections, or nothing when none is left to show. */
export function pruneComposition(composition: SurfaceCompositionSpec, gone: ReadonlySet<string>): SurfaceCompositionSpec | undefined {
  if (gone.size === 0) return composition;
  const sections = composition.sections.filter((section) => !gone.has(section.sectionId));
  if (sections.length === 0) return undefined;
  const { layout, graph, ...rest } = composition;
  const arranged = layout === undefined ? undefined : pruneLayout(layout, gone);
  if (layout !== undefined && arranged === undefined) return undefined;
  return {
    ...rest,
    sections,
    ...(arranged === undefined ? {} : { layout: arranged }),
    ...(graph === undefined ? {} : { graph: pruneGraph(graph, gone) }),
  };
}

/** Every data name in a value replaced by what it stands for here, wherever a part keeps one. */
export function replaceRefs(value: unknown, refs: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return refs.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => replaceRefs(item, refs));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceRefs(item, refs)]));
}

/** The sections of a tool that read an input, through a dataset, their own content or their options. */
export function sectionsReading(recipe: SavedToolRecipe, inputId: string): string[] {
  const ref = `input:${inputId}`;
  return recipe.composition.sections
    .filter((section) => section.dataRefs.includes(ref)
      || recipe.fills.some((fill) => fill.inputId === inputId && fill.sectionId === section.sectionId)
      || recipe.options.some((options) => options.inputId === inputId && options.sectionId === section.sectionId))
    .map((section) => section.sectionId);
}
