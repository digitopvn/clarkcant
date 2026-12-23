import {
  type CompositionContent,
  type CompositionDocument,
  type CompositionGraph,
  type CompositionInputs,
  type CompositionOperation,
  type CompositionSourceRows,
  type ChangedPart,
  type EditActor,
  type EditOutcome,
  type PartRequest,
  type Principal,
  type SurfaceCompositionSpec,
  applyCompositionOperation,
  currentPart,
  graphValues,
  readCompositionDocument,
  startCompositionDocument,
} from "@clarkcant/contracts";
import { type Database, findCompositionByInstance, getLocalImage } from "@clarkcant/storage";

/**
 * The rows of a composed surface, as the node holds them.
 *
 * The rules live in `@clarkcant/contracts` and run on the page too. What is here is what only the node can say: which
 * rows the surface was composed over, what it has stored since, which pictures the person holds and whether a changed
 * part is one this node's catalog draws.
 */

/** The most text one edit may carry: a sketch or a page of notes, not a dataset. */
export const MAX_COMPOSITION_EDIT_CHARS = 64 * 1024;

export interface CompositionHost {
  /** The rows of each table's dataset, or the tables whose dataset is gone or no longer the one that was captured. */
  sourceRows: (principalId: string, composition: SurfaceCompositionSpec) => { ok: true; rows: CompositionSourceRows } | { ok: false; missing: string[] };
  /** Check a changed part exactly as it would have been checked when the surface was composed. */
  compilePart: (
    principalId: string,
    composition: SurfaceCompositionSpec,
    content: CompositionContent,
    request: PartRequest,
  ) => { ok: true; part: ChangedPart; name: string } | { ok: false; problem: string };
}

export type OpenedCompositionData =
  | { ok: true; document: CompositionDocument }
  /** `missing` names tables whose saved rows are gone. */
  | { ok: false; problem: string; missing?: string[] };

/** The values a surface's controls hold, which its calculations may read. */
export function compositionInputs(graph: CompositionGraph | undefined, body: Readonly<Record<string, unknown>>): CompositionInputs {
  return graph === undefined ? {} : graphValues(graph, body.graph);
}

/**
 * Open the rows of a surface: what the person has made of them, or the datasets it was composed over.
 *
 * Once something was changed the surface keeps all its rows itself, so a dataset removed later does not take the
 * person's edits with it. Before that the datasets are the only copy, and one that is gone is said to be gone.
 */
export function openCompositionData(host: CompositionHost | undefined, composition: SurfaceCompositionSpec, principalId: Principal["principalId"], body: Readonly<Record<string, unknown>>): OpenedCompositionData {
  if (composition.data === undefined) return { ok: false, problem: "this surface has no tables of its own" };
  if (body.data !== undefined) {
    const stored = readCompositionDocument(body.data);
    // A stored document this version cannot read must not be answered with the rows as they were before the edits.
    return stored === undefined ? { ok: false, problem: "what this node stored for the surface cannot be read by this version" } : { ok: true, document: stored };
  }
  if (host === undefined) return { ok: false, problem: "this node cannot read the surface's rows" };
  const source = host.sourceRows(principalId, composition);
  if (!source.ok) return { ok: false, problem: `the saved rows of ${source.missing.join(", ")} are no longer on this node`, missing: source.missing };
  const opened = startCompositionDocument(composition.data, source.rows, compositionInputs(composition.graph, body));
  return opened.ok ? opened : { ok: false, problem: opened.problems.join("; ") };
}

/** Apply one change to the rows a surface holds. The caller stores what comes back, in its own transaction. */
export function applyCompositionAction(
  deps: { db: Database; compositionHost?: CompositionHost },
  request: {
    instanceId: string;
    principalId: Principal["principalId"];
    operation: CompositionOperation;
    input: Readonly<Record<string, unknown>>;
    by: EditActor;
    stored: Readonly<Record<string, unknown>>;
    at: string;
  },
): EditOutcome {
  const composition = findCompositionByInstance(deps.db, request.instanceId, request.principalId);
  if (composition?.data === undefined) return { ok: false, problem: "this surface has no tables to change" };
  const opened = openCompositionData(deps.compositionHost, composition, request.principalId, request.stored);
  if (!opened.ok) return opened;
  const host = deps.compositionHost;
  return applyCompositionOperation(opened.document, request.operation, request.input, {
    spec: composition.data,
    ...(composition.graph === undefined ? {} : { state: composition.graph.state }),
    inputs: compositionInputs(composition.graph, request.stored),
    sections: composition.sections.map((section) => currentPart(section, opened.document)).map((section) => ({ sectionId: section.sectionId, definitionId: section.definitionRef.id })),
    at: request.at,
    by: request.by,
    ...(host === undefined ? {} : { compilePart: (part, content) => host.compilePart(request.principalId, composition, content, part) }),
    pictureProblem: (ref) => (getLocalImage(deps.db, ref, request.principalId) === undefined ? "that picture is not one of this person's imports" : undefined),
  });
}

/**
 * Why a row cannot be selected on a part, or undefined when it can.
 *
 * The rows of a part change under it, so a selection is checked against the rows the node holds now rather than the ones
 * the surface started with. An empty id clears the selection.
 */
export function rowSelectionProblem(
  deps: { db: Database; compositionHost?: CompositionHost },
  composition: SurfaceCompositionSpec,
  sectionId: string,
  principalId: Principal["principalId"],
  body: Readonly<Record<string, unknown>>,
  payload: unknown,
): string | undefined {
  if (typeof payload !== "object" || payload === null || !("selectedId" in payload)) return undefined;
  const selected = (payload as { selectedId: unknown }).selectedId;
  if (selected === "") return undefined;
  const opened = openCompositionData(deps.compositionHost, composition, principalId, body);
  if (!opened.ok) return opened.problem;
  const section = composition.sections.find((entry) => entry.sectionId === sectionId);
  const tables = section === undefined ? [] : currentPart(section, opened.document).rowsFrom?.tables ?? [];
  return tables.some((table) => opened.document.tables[table]?.some((row) => row.id === selected) === true) ? undefined : "that row is not on this part";
}
