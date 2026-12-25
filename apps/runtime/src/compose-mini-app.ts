import { createHash } from "node:crypto";

import {
  type ActionBinding,
  type AppIntentLocale,
  type CompiledSection,
  type CompositionSlot,
  type CompositionGraph,
  type CompositionSourceRevision,
  type Instant,
  type LayoutNode,
  type MessageBlock,
  type Principal,
  type WidgetDefinition,
  COMPOSITION_OPERATIONS,
  LAYOUT_COMPOSITION_SCHEMA_VERSION,
  MEDIA_VIEW_OPERATION,
  XY_CHART_VIEW_OPERATION,
  SECTION_TEXT_LIMIT,
  clipWithMarker,
  SURFACE_COMPOSITION_SCHEMA_VERSION,
  compileActionBinding,
} from "@clarkcant/contracts";
import { type WidgetDeps, captureCompositeSurface } from "@clarkcant/core";
import {
  type CatalogRegistry,
  checkCompositionCoverage,
  definitionDigest,
  validateProps,
} from "@clarkcant/widget-host";
import {
  type Database,
  findCompositionByMessage,
  getPresentationBundle,
  getSurfaceComposition,
  listSnapshotsForMessage,
} from "@clarkcant/storage";

import { currentDecisionConfig } from "./decision-config.ts";
import type { DecisionProviderId } from "./decision-provider.ts";
import {
  type DefinitionCandidate,
  type MiniAppCandidateSet,
  type TemplateCandidate,
  buildMiniAppCandidateSet,
  rowScale,
} from "./mini-app-candidates.ts";
import type { CompiledTables } from "./compose-tables.ts";
import { hostText } from "./host-text.ts";
import { type MiniAppDataDeps, type PublishedMiniAppData, publishMiniAppData } from "./mini-app-data.ts";
import { type StatedLayoutDataset, statedRevision } from "./stated-data.ts";
import {
  type JevBudget,
  type JevDeps,
  decidedByOf,
  selectSections,
  selectTemplate,
} from "./jev-selector.ts";

/**
 * Composing a surface inside a turn.
 *
 * The split this file exists to enforce: the **compiler is pure** and the **orchestrator does
 * I/O**. `compileTemplate` takes a template, the leaves chosen for it and the rows that were read,
 * and returns validated sections or a list of problems. Nothing in it opens a socket or writes a
 * row. The orchestrator around it is the only part that calls a selector, reads records or persists
 * anything, which is what makes "a bad selection cannot produce a stored document" checkable.
 *
 * Three behaviours are deliberate:
 *
 * 1. **An explicit template needs no model.** When the caller names a template, the deterministic
 *    path is taken and the provider is not called at all. Spending a request to confirm what was
 *    already stated would make the fast path slow and the bill larger for no gain.
 * 2. **The fallback is compiled, not improvised.** A provider that is unavailable, uncertain or
 *    incompatible falls back to the template the caller named or to the host default, and that
 *    template goes through the same compiler and the same validation as a selected one.
 * 3. **A replay is not a second composition.** The idempotency key is the message and tool call, not
 *    a hash of the intent: two identical requests by a user are two operations, while one tool call
 *    re-executed is the same operation.
 */

/* ------------------------------------------------------------------ *
 * Templates
 * ------------------------------------------------------------------ */

export interface FixedRegion {
  slot: CompositionSlot;
  definitionId: string;
  props?: Record<string, unknown>;
}

export interface MiniAppTemplate {
  templateId: string;
  templateVersion: string;
  label: string;
  /** Every region the container will lay out, in the order the sketch has them. */
  slots: readonly CompositionSlot[];
  /** Regions the template decides itself; the selector is never asked about these. */
  fixed: readonly FixedRegion[];
  /** Families a region may be filled from, per slot. */
  familiesBySlot: Partial<Record<CompositionSlot, readonly string[]>>;
  /** Regions rendered only when there is data for them. */
  optionalSlots: readonly CompositionSlot[];
}

/**
 * The templates the host can compile.
 *
 * These are the sketch's shapes, not a model's vocabulary: the selector chooses between them and
 * cannot invent a fourth.
 */
export const COMPOSITION_TEMPLATES: readonly MiniAppTemplate[] = [
  {
    templateId: "overview",
    templateVersion: "1",
    label: "Tổng quan công việc: chỉ số, khoảng thời gian, xu hướng, lịch, ảnh và một hành động",
    slots: ["metrics", "filter", "trend", "calendar", "image", "cta"],
    fixed: [
      // The words a fixed region shows (its title, a button's label) are the reader's language: `fixedRegionProps`.
      { slot: "metrics", definitionId: "canvas.metrics@1" },
      { slot: "filter", definitionId: "canvas.filter@1" },
      // The calendar region is fixed *and* optional: the renderer is known, and it is shown only when
      // there are events. Leaving it out of `fixed` meant nothing ever chose one for it, so the
      // sketch's calendar was silently absent from every composed overview.
      { slot: "calendar", definitionId: "canvas.calendar@1" },
      // The picture region is the other optional one. The sketch has it, and for a while no template
      // named it at all — so `canvas.image@1` had no path to a user, however complete its renderer
      // was. It is fixed so the renderer is known, and optional so it appears only with an image.
      { slot: "image", definitionId: "canvas.image@1" },
      { slot: "cta", definitionId: "canvas.cta@1" },
    ],
    familiesBySlot: { trend: ["trend"] },
    optionalSlots: ["calendar", "image"],
  },
  {
    templateId: "focused",
    templateVersion: "1",
    label: "Một biểu đồ xu hướng duy nhất với bộ chọn khoảng thời gian",
    slots: ["trend", "filter"],
    fixed: [{ slot: "filter", definitionId: "canvas.filter@1" }],
    familiesBySlot: { trend: ["trend"] },
    optionalSlots: [],
  },
  {
    templateId: "agenda",
    templateVersion: "1",
    label: "Lịch tháng với sự kiện đã nhập",
    slots: ["calendar", "filter"],
    fixed: [{ slot: "filter", definitionId: "canvas.filter@1" }],
    familiesBySlot: {},
    optionalSlots: ["calendar"],
  },
];

export function findTemplate(templateId: string): MiniAppTemplate | undefined {
  return COMPOSITION_TEMPLATES.find((template) => template.templateId === templateId);
}

/* ------------------------------------------------------------------ *
 * The pure compiler
 * ------------------------------------------------------------------ */

export interface CompileInput {
  template: MiniAppTemplate;
  /** The leaf chosen for each slot that is not fixed. */
  chosen: ReadonlyMap<CompositionSlot, { definitionId: string; definitionVersion: string }>;
  /** Definitions the catalog holds, so a digest can be pinned and props validated. */
  registry: CatalogRegistry;
  /** Rows per slot, already read. The compiler reasons about them but does not fetch them. */
  rowsBySlot: Partial<Record<CompositionSlot, Record<string, unknown>[]>>;
  /** Extra props per slot, on top of the template's fixed props. */
  propsBySlot?: Partial<Record<CompositionSlot, Record<string, unknown>>>;
  initialState: { period: "week" | "month"; timezone: string; selectedDate?: string };
  imageRef?: { imageId: string; altText: string };
  /** The pictures a gallery or carousel leaf shows, already cut to what that widget holds. */
  pictureRefs?: { imageId: string; altText: string }[];
  /** The reader's interface language, for the titles and labels the host writes; Vietnamese when absent. */
  locale?: AppIntentLocale;
}

export type CompileResult =
  | { ok: true; sections: CompiledSection[] }
  | { ok: false; problems: string[] };

/**
 * Turn a template plus chosen leaves into validated sections.
 *
 * Pure. Every leaf's props are validated with the same validator the persistence path uses, every
 * definition is pinned by the digest the catalog currently holds, and a region with no rows is
 * dropped when it is optional and reported as a problem when it is not — inventing a calendar to
 * fill the layout is exactly the behaviour this refuses.
 */
export function compileTemplate(input: CompileInput): CompileResult {
  const problems: string[] = [];
  const sections: CompiledSection[] = [];

  for (const slot of input.template.slots) {
    const fixed = input.template.fixed.find((region) => region.slot === slot);
    const chosen = input.chosen.get(slot);
    const definitionId = fixed?.definitionId ?? chosen?.definitionId;
    const definitionVersion = fixed === undefined ? chosen?.definitionVersion : undefined;

    if (definitionId === undefined) {
      // A slot nothing can fill, optional or not: an optional region is omitted, a required one is
      // a problem the caller has to see.
      if (input.template.optionalSlots.includes(slot)) continue;
      problems.push(`no renderer was chosen for the required region "${slot}"`);
      continue;
    }

    const entry =
      definitionVersion === undefined ? input.registry.get(definitionId) : input.registry.get(definitionId, definitionVersion);
    if (entry === undefined) {
      problems.push(`the catalog holds no definition "${definitionId}"`);
      continue;
    }

    const rows = input.rowsBySlot[slot];
    if (input.template.optionalSlots.includes(slot) && (rows === undefined || rows.length === 0)) {
      // Optional means "shown when there is something to show". An empty month view with a
      // fabricated title is what makes a review believe a calendar was synced.
      continue;
    }

    const props = leafProps(
      slot,
      { ...fixedRegionProps(input.template, slot, input.locale), ...(input.propsBySlot?.[slot] ?? {}) },
      input,
    );
    const validation = validateProps(entry.definition, props);
    if (!validation.ok) {
      problems.push(`props for "${definitionId}" do not fit its schema: ${validation.problems.join(", ")}`);
      continue;
    }

    sections.push({
      sectionId: slot,
      slot,
      definitionRef: {
        id: entry.definition.id,
        version: entry.definition.version,
        digest: definitionDigest(entry.definition),
      },
      props,
      dataRefs: props.datasetRef === undefined ? [] : [String(props.datasetRef)],
      ...(rows === undefined ? {} : { rows }),
      textAlternative: describeSection(entry.definition, slot, rows, input.locale),
    });
  }

  if (sections.length === 0) problems.push("the compiled composition has no sections");
  return problems.length === 0 ? { ok: true, sections } : { ok: false, problems };
}

/**
 * The props a template fixes for one region, with the words that region shows in the reader's language.
 *
 * A template decides which renderer a region uses; the title or button label on it is text a person reads, so it comes
 * from the host's catalog rather than being written into the template once, in one language. Nothing for a region the
 * template does not fix.
 */
export function fixedRegionProps(
  template: Pick<MiniAppTemplate, "fixed"> | undefined,
  slot: CompositionSlot,
  locale?: AppIntentLocale,
): Record<string, unknown> {
  const region = template?.fixed.find((entry) => entry.slot === slot);
  if (region === undefined) return {};
  const say = hostText(locale).miniApp.fixed;
  const words =
    slot === "metrics"
      ? { title: say.metricsTitle }
      : slot === "image"
        ? { title: say.imageTitle }
        : slot === "cta"
          ? { label: say.ctaLabel, description: say.ctaDescription }
          : {};
  return { ...(region.props ?? {}), ...words };
}

/**
 * A leaf's props: what the caller asked for, with the host's own keys on top.
 *
 * The data a region reads, the period and timezone it shows and the action a save button performs are
 * the host's to set, so they overwrite whatever the caller put there. A title is the caller's, and the
 * host names a chart only when nobody else did.
 */
export function leafProps(
  slot: CompositionSlot,
  requested: Record<string, unknown>,
  input: Pick<CompileInput, "initialState" | "imageRef" | "pictureRefs" | "locale">,
): Record<string, unknown> {
  const base: Record<string, unknown> = { ...requested };

  if (slot === "metrics") {
    base.datasetRef = `inline:metrics:${input.initialState.period}`;
  }
  if (slot === "trend" || slot === "table") {
    base.datasetRef = `inline:${slot}:${input.initialState.period}`;
    if (typeof base.title !== "string" || base.title.trim() === "") base.title = titleForSlot(slot, input.locale);
  }
  if (slot === "filter") {
    base.period = input.initialState.period;
    base.timezone = input.initialState.timezone;
  }
  if (slot === "calendar") {
    base.datasetRef = `inline:calendar:${input.initialState.period}`;
    base.month = input.initialState.selectedDate?.slice(0, 7) ?? localMonth(input.initialState.timezone);
    base.timezone = input.initialState.timezone;
  }
  // A timeline groups its entries into days in the timezone it names; one that names none is grouped in the node's, and
  // written down so the page and the node read the same days.
  if (slot === "timeline" && base.timezone === undefined) {
    base.timezone = input.initialState.timezone;
  }
  if (slot === "image") {
    base.imageRef = input.imageRef?.imageId;
    base.alt = input.imageRef?.altText;
  }
  // The pictures and their descriptions are the node's, paired by position; a model names neither.
  if (slot === "pictures") {
    base.imageRefs = (input.pictureRefs ?? []).map((picture) => picture.imageId);
    base.alts = (input.pictureRefs ?? []).map((picture) => picture.altText);
  }
  if (slot === "cta") {
    base.actionId = "view.save";
  }
  return base;
}

function titleForSlot(slot: CompositionSlot, locale?: AppIntentLocale): string {
  const say = hostText(locale).miniApp.slotTitle;
  if (slot === "trend") return say.trend;
  if (slot === "table") return say.table;
  return say.other;
}

function localMonth(timezone: string): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit" }).format(now);
  return parts;
}

/**
 * The sentence a reader gets when the region cannot be drawn.
 *
 * Written from the rows rather than from the definition's generic fallback, because a summary of
 * what was there is more useful than "a chart is displayed as text".
 */
export function describeSection(
  definition: WidgetDefinition,
  slot: CompositionSlot,
  rows: Record<string, unknown>[] | undefined,
  locale?: AppIntentLocale,
): string {
  if (rows === undefined || rows.length === 0) return definition.textFallback;
  const say = hostText(locale).miniApp;
  if (slot === "metrics") {
    const summary = rows
      .map((row) => `${String(row.label ?? "")} ${String(row.value ?? "")}${typeof row.unit === "string" ? ` ${row.unit}` : ""}`)
      .join(", ");
    return say.describeMetrics(summary);
  }
  if (slot === "trend" || slot === "table") {
    const total = rows.reduce((sum, row) => sum + Number(row.completed ?? 0), 0);
    return say.describeTrend(total);
  }
  if (slot === "calendar") return say.describeCalendar(rows.length);
  if (slot === "image" || slot === "pictures") {
    // The alt text is the whole accessible content of a picture, so the text alternative says the
    // user's words rather than the definition's generic sentence. A reader who cannot see the image —
    // because the renderer is unknown, the snapshot is text-only, or a screen reader is in use —
    // gets the description the user actually wrote.
    const alt = rows
      .map((row) => (typeof row.altText === "string" ? row.altText.trim() : ""))
      .filter((value) => value !== "")
      .join("; ");
    return alt === "" ? definition.textFallback : clipWithMarker(say.describeImage(alt), SECTION_TEXT_LIMIT);
  }
  return definition.textFallback;
}

/* ------------------------------------------------------------------ *
 * Orchestration
 * ------------------------------------------------------------------ */

export interface ComposeDeps {
  db: Database;
  nodeId: string;
  dataDir: string;
  now: () => Instant;
  newId: (prefix: string) => string;
  /** The catalog this node can draw, used for coverage and digests. */
  registry: CatalogRegistry;
  /** The selector. Absent or disabled means the deterministic path only. */
  jev?: { deps: JevDeps; budget: () => JevBudget };
  /** The node's display timezone. */
  timezone: () => string;
  /**
   * The interface language of the person a surface is composed for, for the titles and labels the host writes on it.
   * Absent means Vietnamese, the preference's own default.
   */
  locale?: (principalId: string) => AppIntentLocale;
}

export interface ComposeInput {
  conversationId: string;
  messageId: string;
  /** The host's tool receipt. Without one a direct caller composes once per message. */
  toolCallId?: string;
  principalId: Principal["principalId"];
  /** The user's words, which is all the selector is allowed to see. */
  intent: string;
  /** A template the caller named. When present the selector is not consulted. */
  explicitTemplateId?: string;
  /** A period the caller named. */
  period?: "week" | "month";
  /** Cancellation, so an abandoned turn does not persist a surface. */
  signal?: AbortSignal;
}

export type ComposeOutcome =
  | {
      ok: true;
      block: MessageBlock;
      instanceId: string;
      snapshotId: string;
      bundleId: string;
      compositionId: string;
      templateId: string;
      selectorMode: "explicit" | "jev" | "fallback";
      selectorReason?: string;
    }
  | {
      ok: false;
      code: "CANCELLED" | "NO_TEMPLATE" | "COMPILE_FAILED" | "PERSIST_FAILED";
      message: string;
      problems?: string[];
    };

/** The host's own template, used when nothing else decides. */
export const DEFAULT_TEMPLATE_ID = "overview";

/**
 * Compose one surface for a template request.
 *
 * The order matters: candidates are built from what the catalog holds and what data exists, the
 * template is chosen (deterministically when the caller named one), the leaves are chosen for the
 * regions it does not fix, the rows are read, the compiler runs, coverage is re-checked, and only
 * then is anything written.
 */
export async function composeMiniApp(deps: ComposeDeps, input: ComposeInput): Promise<ComposeOutcome> {
  const overview = deps.registry.get("canvas.overview@1")?.definition;
  if (overview === undefined) {
    return { ok: false, code: "COMPILE_FAILED", message: "this node's catalog has no composed-surface container" };
  }
  const replayed = replayComposition(deps, input, overview);
  if (replayed !== undefined) return replayed;

  const template = await chooseTemplate(deps, input);
  if (!template.ok) return template;

  const timezone = deps.timezone();
  const period = input.period ?? "week";
  const locale = composeLocale(deps, input.principalId);
  const published = publishMiniAppData(dataDepsOf(deps), { principalId: input.principalId, period, timezone, locale });

  const chosen = await chooseLeaves(deps, input, template.template, template.mode !== "jev");
  if (!chosen.ok) return chosen;

  const compiled = compileTemplate({
    template: template.template,
    chosen: chosen.chosen,
    registry: deps.registry,
    rowsBySlot: rowsBySlotOf(published),
    initialState: { period, timezone },
    ...(published.imageRefs[0] === undefined ? {} : { imageRef: published.imageRefs[0] }),
    locale,
  });
  if (!compiled.ok) {
    return { ok: false, code: "COMPILE_FAILED", message: "the template did not compile", problems: compiled.problems };
  }

  // A replay may have finished while this call awaited the selectors. Capture is synchronous from here.
  const completed = replayComposition(deps, input, overview);
  if (completed !== undefined) return completed;
  return persistComposition(deps, input, overview, {
    templateId: template.template.templateId,
    templateVersion: template.template.templateVersion,
    sections: compiled.sections,
    period,
    timezone,
    selector: {
      mode: template.mode,
      ...(template.model === undefined ? {} : { model: template.model }),
      ...(template.provider === undefined ? {} : { provider: template.provider }),
      ...(template.confidence === undefined ? {} : { confidence: template.confidence }),
      ...(template.margin === undefined ? {} : { margin: template.margin }),
      ...(template.reason === undefined ? {} : { reason: template.reason }),
    },
    title: titleForTemplate(template.template.templateId, locale),
    textAlternative: textAlternativeFor(template.template.templateId, published, locale),
  });
}

/** The language a surface for this principal is written in: the person's interface language, Vietnamese by default. */
export function composeLocale(deps: Pick<ComposeDeps, "locale">, principalId: string): AppIntentLocale {
  return deps.locale?.(principalId) ?? "vi";
}

type CompositionCall = Pick<ComposeInput, "conversationId" | "messageId" | "principalId" | "toolCallId">;

/** Use the existing primary key to remember the receipt across restarts, bounded independently of the input ids. */
function compositionIdForCall(input: CompositionCall): string | undefined {
  if (input.toolCallId === undefined) return undefined;
  const key = JSON.stringify([input.principalId, input.conversationId, input.messageId, input.toolCallId]);
  return `comp_${createHash("sha256").update(key).digest("hex")}`;
}

/** Only a direct call without a receipt uses the original one-composition-per-message lookup. */
export function replayComposition(
  deps: ComposeDeps,
  input: CompositionCall,
  overview: WidgetDefinition,
): ComposeOutcome | undefined {
  const id = compositionIdForCall(input);
  const existing = id === undefined
    ? findCompositionByMessage(deps.db, input.messageId, input.principalId)
    : getSurfaceComposition(deps.db, id, input.principalId);
  if (existing === undefined) return undefined;
  const snapshot = listSnapshotsForMessage(deps.db, input.messageId).find(
    (entry) => entry.instanceId === existing.instanceId && entry.bundleRef !== undefined,
  );
  const bundle = snapshot?.bundleRef === undefined
    ? undefined
    : getPresentationBundle(deps.db, snapshot.bundleRef, input.principalId);
  // A removed capture must stay removed. Never substitute a neighbour or rebuild it from today's data.
  if (
    snapshot === undefined || bundle === undefined || bundle.tombstone !== undefined ||
    bundle.snapshotId !== snapshot.snapshotId || bundle.instanceId !== existing.instanceId ||
    bundle.messageId !== input.messageId || bundle.composition.compositionId !== existing.compositionId
  ) {
    return { ok: false, code: "PERSIST_FAILED", message: "the original composed view is no longer available" };
  }
  return {
    ok: true,
    block: { type: "surface", definitionRef: { id: overview.id, version: overview.version }, snapshot },
    instanceId: existing.instanceId,
    snapshotId: snapshot.snapshotId,
    bundleId: bundle.bundleId,
    compositionId: existing.compositionId,
    templateId: existing.templateId,
    selectorMode: existing.provenance.selector.mode === "jev" ? "jev" : existing.provenance.selector.mode === "explicit" ? "explicit" : "fallback",
    ...(existing.provenance.selector.fallbackReason === undefined
      ? {}
      : { selectorReason: existing.provenance.selector.fallbackReason }),
  };
}

export function dataDepsOf(deps: ComposeDeps): MiniAppDataDeps {
  return { db: deps.db, nodeId: deps.nodeId, dataDir: deps.dataDir, now: deps.now, newId: deps.newId };
}

/** The rows each kind of region reads, from one read of the node's records. */
export function rowsBySlotOf(published: PublishedMiniAppData): Partial<Record<CompositionSlot, Record<string, unknown>[]>> {
  return {
    metrics: published.metrics.rows,
    trend: published.metrics.trendRows,
    table: published.metrics.trendRows,
    calendar: published.calendarRows,
    image: published.imageRefs.map((image) => ({ ...image })),
    pictures: published.pictureRefs.map((image) => ({ ...image })),
  };
}

export interface PersistRequest {
  templateId: string;
  templateVersion: string;
  sections: CompiledSection[];
  statedDatasets?: readonly StatedLayoutDataset[];
  /** Present for a composed tree; its leaves name `sections` by id. */
  layout?: LayoutNode;
  /** Present for a composed tree whose leaves write or read state; each leaf with an event rule gets a binding. */
  graph?: CompositionGraph;
  /** Present for a composed tree with tables of its own: what they are, where their rows are and the rows themselves. */
  tables?: CompiledTables;
  period: "week" | "month";
  timezone: string;
  selector: {
    mode: "explicit" | "jev" | "fallback";
    model?: string;
    /** Set only when a provider other than the default made the decision. */
    provider?: DecisionProviderId;
    confidence?: number;
    margin?: number;
    reason?: string;
  };
  title: string;
  textAlternative: string;
}

/**
 * Check a compiled surface against the catalog that will draw it, then store it.
 *
 * One tail for a template and a tree alike: the same bindings, the same coverage check against the
 * catalog, the same cancellation point and the same single write. A second copy would be a second
 * opinion about what may be stored.
 */
export function persistComposition(
  deps: ComposeDeps,
  input: CompositionCall & Pick<ComposeInput, "signal">,
  overview: WidgetDefinition,
  request: PersistRequest,
): ComposeOutcome {
  const registry = deps.registry;
  const instanceId = deps.newId("winst");
  const bindings = compileBindings(deps, request.sections, instanceId, composeLocale(deps, input.principalId), request.graph, request.tables !== undefined);
  const tables = request.tables === undefined ? {} : { data: request.tables.data, tableSources: request.tables.sources };
  const compositionId = compositionIdForCall(input) ?? deps.newId("comp");
  const provenance = {
    createdAt: deps.now(),
    templateId: request.templateId,
    templateVersion: request.templateVersion,
    selector: {
      mode: request.selector.mode,
      ...(request.selector.model === undefined ? {} : { model: request.selector.model }),
      ...(request.selector.provider === undefined ? {} : { provider: request.selector.provider }),
      policyVersion: deps.jev?.deps.config.policyVersion ?? "1",
      ...(request.selector.confidence === undefined ? {} : { confidence: request.selector.confidence }),
      ...(request.selector.margin === undefined ? {} : { margin: request.selector.margin }),
      ...(request.selector.reason === undefined ? {} : { fallbackReason: request.selector.reason }),
    },
    sourceRevisions: sourceRevisionsOf(request),
  };
  const initialState = { period: request.period, timezone: request.timezone };

  // Checked again after compilation, against the catalog that will draw it, because the compiler
  // pinning a digest and the catalog holding it are two claims that have to agree.
  const coverage = checkCompositionCoverage(
    {
      schemaVersion: request.layout === undefined ? SURFACE_COMPOSITION_SCHEMA_VERSION : LAYOUT_COMPOSITION_SCHEMA_VERSION,
      compositionId,
      instanceId,
      templateId: request.templateId,
      templateVersion: request.templateVersion,
      catalogDigest: catalogDigestOf(registry),
      sections: request.sections.map(({ rows: _rows, ...section }) => section),
      initialState,
      actions: bindings.map(({ binding, sectionId }) => ({
        actionBindingId: binding.actionBindingId,
        sectionId,
        label: binding.label,
        kind: "view" as const,
        effectCategory: binding.effectCategory,
        ...(binding.proposal.kind === "view" ? { operation: binding.proposal.operation } : {}),
      })),
      provenance,
      ...(request.layout === undefined ? {} : { layout: request.layout }),
      ...(request.graph === undefined ? {} : { graph: request.graph }),
      ...tables,
    },
    registry,
    { allowedDataRefs: new Set([...request.sections.flatMap((section) => section.dataRefs), ...(request.tables?.sources.map((source) => source.ref) ?? [])]) },
  );
  if (!coverage.ok) {
    return { ok: false, code: "COMPILE_FAILED", message: "the spec does not fit the catalog", problems: coverage.problems };
  }

  if (input.signal?.aborted === true) {
    // Cancelled between selection and commit. Nothing has been written yet, which is the point of
    // doing the persistence last.
    return { ok: false, code: "CANCELLED", message: "the turn was cancelled before the surface was stored" };
  }

  const captured = captureCompositeSurface(deps as WidgetDeps, {
    conversationId: input.conversationId,
    messageId: input.messageId,
    principalId: input.principalId,
    instanceId,
    compositionId,
    definition: overview,
    packageDigest: overviewDigest(registry),
    catalogDigest: catalogDigestOf(registry),
    templateId: request.templateId,
    templateVersion: request.templateVersion,
    sections: request.sections,
    ...(request.layout === undefined ? {} : { layout: request.layout }),
    ...(request.graph === undefined ? {} : { graph: request.graph }),
    ...(request.tables === undefined ? {} : { ...tables, tableRows: request.tables.rows }),
    props: {
      compositionId,
      templateId: request.templateId,
      period: request.period,
      title: request.title,
    },
    initialState,
    provenance,
    textAlternative: request.textAlternative,
    ...(request.statedDatasets === undefined ? {} : { statedDatasets: request.statedDatasets }),
    dataRefs: request.sections.flatMap((section) => section.dataRefs),
    bindings,
  } satisfies Parameters<typeof captureCompositeSurface>[1]);

  if (!captured.ok) {
    return { ok: false, code: "PERSIST_FAILED", message: captured.message, problems: captured.problems ?? [] };
  }

  return {
    ok: true,
    block: {
      type: "surface",
      definitionRef: { id: captured.instance.definitionRef.id, version: captured.instance.definitionRef.version },
      snapshot: captured.snapshot,
    },
    instanceId: captured.instance.instanceId,
    snapshotId: captured.snapshot.snapshotId,
    bundleId: captured.bundle.bundleId,
    compositionId: captured.composition.compositionId,
    templateId: request.templateId,
    selectorMode: request.selector.mode,
    ...(request.selector.reason === undefined ? {} : { selectorReason: request.selector.reason }),
  };
}

function sourceRevisionsOf(request: PersistRequest): CompositionSourceRevision[] {
  const sources: CompositionSourceRevision[] = [];
  const hostSlots = new Set(request.sections
    .filter((section) => section.dataRefs.some((ref) => ref.startsWith("inline:")))
    .map((section) => section.slot));
  if (hostSlots.has("metrics") || hostSlots.has("trend") || hostSlots.has("table")) {
    sources.push({ ref: "tasks", revision: "node-local" });
  }
  if (hostSlots.has("calendar")) sources.push({ ref: "calendar_events", revision: "node-local" });
  for (const dataset of request.statedDatasets ?? []) {
    sources.push({ ref: dataset.datasetId, revision: statedRevision(dataset) });
  }
  return sources;
}

function titleForTemplate(templateId: string, locale: AppIntentLocale): string {
  const say = hostText(locale).miniApp.templateTitle;
  if (templateId === "focused") return say.focused;
  if (templateId === "agenda") return say.agenda;
  return say.overview;
}

function textAlternativeFor(templateId: string, published: PublishedMiniAppData, locale: AppIntentLocale): string {
  const completed = published.metrics.metrics.find((metric) => metric.id === "completed")?.value ?? 0;
  const pending = published.metrics.metrics.find((metric) => metric.id === "pending")?.value ?? 0;
  const say = hostText(locale).miniApp;
  if (templateId === "agenda") return say.agendaSummary(published.calendarRows.length);
  return say.templateSummary(titleForTemplate(templateId, locale), completed, pending);
}

function catalogDigestOf(registry: CatalogRegistry): string {
  return `sha256:catalog:${registry
    .entries()
    .map((entry) => definitionDigest(entry.definition))
    .join(",")
    .length}`;
}

function overviewDigest(registry: CatalogRegistry): string {
  const definition = registry.get("canvas.overview@1")?.definition;
  if (definition === undefined) throw new Error("the catalog has no canvas.overview@1 definition");
  return definitionDigest(definition);
}

async function chooseTemplate(
  deps: ComposeDeps,
  input: ComposeInput,
): Promise<
  | {
      ok: true;
      template: MiniAppTemplate;
      mode: "explicit" | "jev" | "fallback";
      reason?: string;
      model?: string;
      provider?: DecisionProviderId;
      confidence?: number;
      margin?: number;
    }
  | { ok: false; code: "NO_TEMPLATE"; message: string }
> {
  if (input.explicitTemplateId !== undefined) {
    const named = findTemplate(input.explicitTemplateId);
    if (named === undefined) {
      return { ok: false, code: "NO_TEMPLATE", message: `"${input.explicitTemplateId}" is not a template this host can compile` };
    }
    return { ok: true, template: named, mode: "explicit" };
  }

  const jev = deps.jev;
  if (jev === undefined) {
    return {
      ok: true,
      template: findTemplate(DEFAULT_TEMPLATE_ID) as MiniAppTemplate,
      mode: "fallback",
      reason: "the selector is not enabled on this node",
    };
  }

  const candidateSet = templateCandidates(deps.registry);
  const budget = jev.budget();
  const outcome = await selectTemplate(jev.deps, {
    intent: input.intent,
    candidateSet: { ...candidateSet, data: candidateSet.data, locale: "vi-VN" },
    budget,
  });

  if (outcome.status === "selected") {
    const selected = findTemplate(outcome.templateId);
    if (selected !== undefined) {
      return {
        ok: true,
        template: selected,
        mode: "jev",
        // The provider and model the call itself used; with one candidate no call was made, and one reading names both.
        ...(outcome.decidedBy ?? decidedByOf(currentDecisionConfig(jev.deps.config))),
        ...(outcome.confidence === undefined ? {} : { confidence: outcome.confidence }),
        ...(outcome.margin === undefined ? {} : { margin: outcome.margin }),
      };
    }
  }

  // Either the selector abstained, or it named a template this host cannot compile. Both fall back
  // to the host default, and both are recorded as a fallback rather than as a selection.
  const reason =
    outcome.status === "selected"
      ? `the selector chose "${outcome.templateId}", which this host cannot compile`
      : outcome.reason;
  return {
    ok: true,
    template: findTemplate(DEFAULT_TEMPLATE_ID) as MiniAppTemplate,
    mode: "fallback",
    reason,
  };
}

async function chooseLeaves(
  deps: ComposeDeps,
  input: ComposeInput,
  template: MiniAppTemplate,
  deterministic: boolean,
): Promise<
  | { ok: true; chosen: Map<CompositionSlot, { definitionId: string; definitionVersion: string }> }
  | { ok: false; code: "COMPILE_FAILED"; message: string; problems: string[] }
> {
  const chosen = new Map<CompositionSlot, { definitionId: string; definitionVersion: string }>();
  const candidates = templateCandidates(deps.registry);
  const openSlots: CompositionSlot[] = [];

  // A default leaf per region, always set. This is what makes the fallback a *compiled* surface
  // rather than a partially built one: a template whose trend region has three possible renderers
  // still resolves to one of them when no selector is available, and the catalog's own order is
  // what decides which. A preference stated in data is preferable to a preference stated in a
  // branch.
  for (const slot of template.slots) {
    const families = template.familiesBySlot[slot];
    if (families === undefined) continue;
    if (template.fixed.some((region) => region.slot === slot)) continue;
    const options = candidates.definitions.filter((definition) => families.includes(definition.family));
    if (options.length === 0) continue;
    chosen.set(slot, { definitionId: options[0]!.id, definitionVersion: options[0]!.version });
    if (options.length > 1) openSlots.push(slot);
  }

  // The selector only has something to decide when a region genuinely has a choice, and an explicit
  // template means the caller already decided: a deterministic compile does not spend a request.
  if (deterministic || openSlots.length === 0 || deps.jev === undefined) return { ok: true, chosen };

  const outcome = await selectSections(deps.jev.deps, {
    intent: input.intent,
    candidateSet: candidates,
    template: { templateId: template.templateId, templateVersion: template.templateVersion, slots: template.slots },
    fixedSlots: template.fixed.map((region) => region.slot),
    budget: deps.jev.budget(),
  });

  if (outcome.status === "selected") {
    for (const section of outcome.selection.sections) {
      chosen.set(section.slot, { definitionId: section.definitionId, definitionVersion: section.definitionVersion });
    }
  }
  // An abstention leaves the defaults in place rather than failing the composition: the surface is
  // still drawable, and the provenance already records that the selector did not decide.
  return { ok: true, chosen };
}

function templateCandidates(registry: CatalogRegistry): MiniAppCandidateSet {
  const templates: TemplateCandidate[] = COMPOSITION_TEMPLATES.map((template) => ({
    templateId: template.templateId,
    templateVersion: template.templateVersion,
    label: template.label,
    slots: template.slots,
  }));
  const definitions: DefinitionCandidate[] = registry.entries().map((entry) => ({
    id: entry.definition.id,
    version: entry.definition.version,
    family: entry.family,
    fields: Object.keys(
      ((entry.definition.propsSchema as { properties?: Record<string, unknown> }).properties ?? {}) as Record<string, unknown>,
    ).slice(0, 24),
  }));
  // Only the kinds that exist locally are offered as data. An empty store offers an empty data list,
  // which is how the selector is told there is nothing to chart without being told what is missing.
  const data = [
    {
      ref: "inline:metrics:live",
      kind: "tasks" as const,
      label: "Việc của Clark",
      scale: rowScale(1),
      freshness: "live" as const,
    },
  ];
  return buildMiniAppCandidateSet({ templates, definitions, data, locale: "vi-VN" });
}

/**
 * Compile the view bindings a template needs.
 *
 * Compiling them here rather than accepting them from the caller is what keeps the spec free of
 * proposals: the surface references bindings this function produced, and every one of them is a
 * `view` operation.
 */
function compileBindings(
  deps: ComposeDeps,
  sections: readonly CompiledSection[],
  instanceId: string,
  locale: AppIntentLocale,
  graph?: CompositionGraph,
  hasTables = false,
): { binding: ActionBinding; sectionId: string }[] {
  const say = hostText(locale).miniApp.bindings;
  const bindings: { binding: ActionBinding; sectionId: string }[] = [];
  const knownCapabilities = new Set<string>();

  const add = (section: CompiledSection, operation: string, label: string, digestSuffix = ""): void => {
    const compiled = compileActionBinding({
      bindingId: deps.newId("act"),
      instance: {
        instanceId,
        ownerNodeId: deps.nodeId,
        definitionRef: { id: "canvas.overview@1", version: "1.0.0", packageDigest: overviewDigest(deps.registry) },
        actionBindingRevision: 1,
      },
      packageGeneration: overviewDigest(deps.registry),
      label,
      proposal: { kind: "view", operation, args: {} },
      inputSchema: { type: "object" },
      allowedDataRefs: section.dataRefs,
      fixedConstraints: {},
      // A view operation reads or re-renders; it writes nothing outside the node's own state.
      effectCategory: "read",
      requiresApproval: false,
      limits: {},
      bindingDigest: `sha256:${operation}:${instanceId}${digestSuffix}`,
      at: deps.now(),
      knownCapabilities,
    });
    if (compiled.ok) bindings.push({ binding: compiled.binding, sectionId: section.sectionId });
  };

  // Every section of a kind gets its own binding: a tree may hold two filters, and each of them acts.
  const OPERATIONS: Partial<Record<CompositionSlot, { operation: string; label: string }>> = {
    filter: { operation: "period.change", label: say.periodChange },
    calendar: { operation: "date.select", label: say.dateSelect },
    cta: { operation: "view.save", label: say.viewSave },
    // What a person looks at in these parts is kept for the part, so it is still there after a reload.
    area: { operation: XY_CHART_VIEW_OPERATION, label: say.chartView },
    scatter: { operation: XY_CHART_VIEW_OPERATION, label: say.chartView },
    document: { operation: MEDIA_VIEW_OPERATION, label: say.documentPage },
  };
  for (const section of sections) {
    const bound = OPERATIONS[section.slot];
    if (bound !== undefined) add(section, bound.operation, bound.label);
    // A leaf the graph listens to reports its events through its own binding; the node applies them by the graph's rules.
    if (graph?.on.some((rule) => rule.sectionId === section.sectionId) === true) {
      add(section, "state.event", say.stateEvent, `:${section.sectionId}`);
    }
  }
  // One binding per kind of change to the surface's data, whichever part it is made in: an edit names its own row.
  const holder = sections.find((section) => section.rowsFrom !== undefined);
  if (hasTables && holder !== undefined) for (const operation of COMPOSITION_OPERATIONS) add(holder, operation, say.data[operation]);
  return bindings;
}

/** Where a compose outcome landed, for a caller that wants to report or assert it. */
export function describeComposeOutcome(outcome: ComposeOutcome): string {
  if (!outcome.ok) return `${outcome.code}: ${outcome.message}`;
  return `${outcome.templateId} via ${outcome.selectorMode} (bundle ${outcome.bundleId})`;
}
