import { type AppIntentLocale, type CompiledSection, type CompositionSection, ROW_PARTS, checkCompositionGraph, currentDataSpec, currentPart, graphSections } from "@clarkcant/contracts";
import type { CompositionHost } from "@clarkcant/core";
import { type Database, listLocalImages } from "@clarkcant/storage";
import type { CatalogRegistry } from "@clarkcant/widget-host";

import { type CompileLayoutInput, compileLeaf } from "./compose-layout.ts";
import { MAX_COMPOSED_PICTURES } from "./mini-app-data.ts";
import { type StatedLayoutDataset, statedLayoutRows } from "./stated-data.ts";

/**
 * What a composed surface asks of the node while a person changes it.
 *
 * A part changed later goes through the function that placed it, with the rows as they are now. That is the whole
 * protection: a button, a form or another surface was never a part a layout may hold, so none can be put there by an
 * edit either, whoever wrote it.
 */

/** Parts whose use is bound to an action when the surface is made. One added later would press nothing. */
const BOUND_AT_COMPOSITION: ReadonlySet<string> = new Set(["canvas.filter@1", "canvas.calendar@1", "canvas.cta@1"]);

export function createCompositionHost(deps: { db: Database; registry: CatalogRegistry; locale: (principalId: string) => AppIntentLocale }): CompositionHost {
  return {
    sourceRows: (principalId, composition) => {
      const saved = statedLayoutRows(deps.db, principalId, composition);
      const rows: Record<string, Record<string, unknown>[]> = {};
      const missing: string[] = [];
      for (const table of composition.data?.tables ?? []) {
        const ref = composition.tableSources?.find((source) => source.table === table.key)?.ref;
        const held = ref === undefined ? undefined : saved.get(ref);
        if (held === undefined) missing.push(table.label);
        else rows[table.key] = held;
      }
      return missing.length === 0 ? { ok: true, rows } : { ok: false, missing };
    },

    compilePart: (principalId, composition, content, request) => {
      const placed = composition.sections.find((section) => section.sectionId === request.section);
      if (placed === undefined || composition.data === undefined) return { ok: false, problem: `there is no part "${request.section}"` };
      const current = currentPart(placed, content);
      const widget = request.widget ?? current.definitionRef.id;
      const same = widget === current.definitionRef.id;
      if (!same && BOUND_AT_COMPOSITION.has(widget)) return { ok: false, problem: `${widget} acts through a binding made with the surface; place it in a new view` };
      const ownsRows = Object.hasOwn(ROW_PARTS, widget);
      const rows = request.rows ?? (ownsRows ? current.rowsFrom : undefined);
      if (rows === undefined && current.dataRefs.some((ref) => ref.startsWith("inline:"))) {
        return { ok: false, problem: `"${request.section}" shows this node's own records; give it "rows" to show one of the surface's tables instead` };
      }
      // A part drawn another way keeps its title and nothing else the old way needed.
      const kept = same ? current.props : typeof current.props.title === "string" ? { title: current.props.title } : {};
      const props = Object.fromEntries(Object.entries({ ...kept, ...request.props }).filter(([, value]) => value !== null));
      const statedDatasets = new Map<string, StatedLayoutDataset>();
      const ref = current.props.datasetRef;
      if (rows === undefined && typeof ref === "string") {
        const held = statedLayoutRows(deps.db, principalId, composition).get(ref);
        if (held !== undefined) {
          statedDatasets.set(ref, { name: ref, datasetId: ref, columns: [...new Set(held.flatMap((row) => Object.keys(row)))], rows: held });
          props.datasetRef = ref;
        }
      }
      const wired = composition.graph?.on.some((rule) => rule.sectionId === request.section) === true;
      const pictures = listLocalImages(deps.db, principalId, MAX_COMPOSED_PICTURES).map((image) => ({ imageId: image.imageId, altText: image.altText }));
      const data = currentDataSpec(composition.data, content);
      const input: CompileLayoutInput = {
        proposal: undefined,
        registry: deps.registry,
        rowsBySlot: {},
        statedDatasets,
        initialState: { period: composition.initialState.period, timezone: composition.initialState.timezone },
        ...(pictures[0] === undefined ? {} : { imageRef: pictures[0] }),
        pictureRefs: pictures,
        tables: { data, sources: composition.tableSources ?? [], rows: {}, current: content.tables },
        locale: deps.locale(principalId),
      };
      const problems: string[] = [];
      const leaf = compileLeaf(input, { kind: "widget", widget, props, ...(rows === undefined ? {} : { rows }) }, wired, request.section, problems);
      if (leaf === undefined) return { ok: false, problem: problems.join("; ") };
      const { rows: _rows, rowsFrom, ...drawn } = leaf satisfies Omit<CompiledSection, "sectionId">;
      const changed = { ...drawn, ...(rowsFrom === undefined ? {} : { rowsFrom }) };
      if (composition.graph !== undefined) {
        const sections = composition.sections.map((section): CompositionSection => (section.sectionId === request.section ? { sectionId: section.sectionId, ...changed } : currentPart(section, content)));
        const refused = checkCompositionGraph(composition.graph, graphSections({ sections, data }));
        if (refused.length > 0) return { ok: false, problem: `the rest of the surface depends on this part as it is: ${refused.slice(0, 3).join("; ")}` };
      }
      const title = changed.props.title;
      return {
        ok: true,
        name: typeof title === "string" && title.trim() !== "" ? title.trim().slice(0, 120) : widget,
        part: changed,
      };
    },
  };
}
