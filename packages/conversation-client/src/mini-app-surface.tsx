import { type KeyboardEvent, type ReactElement, type ReactNode, useId, useLayoutEffect, useMemo, useRef } from "react";

import {
  type CompositionGraph,
  type CompositionSlot,
  type GraphCalculation,
  type GraphValues,
  type LayoutContainerNode,
  type LayoutNode,
  GRAPH_EVENTS,
  MAX_GRAPH_LIST,
  MAP_SELECT_OPERATION,
  MAP_VIEW_OPERATION,
  MEDIA_VIEW_OPERATION,
  type PartRows,
  PICKS_SELECT_EVENT,
  TRACK_SELECT_EVENT,
  XY_CHART_VIEW_OPERATION,
  applyGraphEvent,
  describeLayout,
  graphFeedState,
  graphFeedsReading,
  graphFilterLabels,
  graphRuleFor,
  graphValues,
  implicitSearchGraph,
  isCompositionOperation,
  orderSections,
} from "@clarkcant/contracts";

import { type RendererDataset, resolveRenderer } from "./renderers.tsx";
import { readableInstant } from "./blocks.tsx";
import { CompositionBar } from "./composition/composition-bar.tsx";
import { CompositionRules } from "./composition/composition-rules.tsx";
import type { CompositionDataView } from "./composition/composition-view.ts";
import { PartFooter } from "./composition/part-footer.tsx";
import { type TableViewState } from "./table-model.ts";
import { type TableViewCause } from "./table-view-reports.ts";
import { type PartHost, PartHostProvider } from "./composition/part-host.tsx";
import { useComposition } from "./composition/use-composition.ts";
import { useLocale, useT } from "./i18n/locale-context.tsx";
import { SurfaceViewScope, useSurfaceViewState } from "./surface-view-state.tsx";
import { WidgetBoundary, WidgetFailed } from "./widget-boundary.tsx";
import type { MessageKey } from "./i18n/messages.ts";

/**
 * The composed surface container.
 *
 * One instance, several leaf regions. The container's whole job is to place them: it resolves no
 * data, owns no action and knows nothing about a model. Each region is an ordinary catalog
 * renderer receiving the props and rows the host materialised for it, which is what keeps "rich
 * widget" and "layout" from becoming the same thing.
 *
 * Four states are distinguished per region rather than collapsed into an empty box, because they
 * mean different things to a reader:
 *
 * - `live` / `cached` — data is present, with its freshness shown.
 * - `missing` — there is genuinely nothing here, with the affordance that creates something.
 * - `denied` — this principal may not see it.
 * - `error` — the read failed, and the failure is named.
 */

export type RegionAvailability = "live" | "cached" | "missing" | "denied" | "error" | "loading";

export interface CompositeSurfaceSection {
  sectionId: string;
  slot: CompositionSlot;
  definitionRef: { id: string; version: string; digest: string };
  props: Record<string, unknown>;
  dataRefs: string[];
  /** Materialised rows for a live read or a snapshot. Picture rows name the imports available at that read. */
  rows?: Record<string, unknown>[];
  /** The rows of the surface's own tables this part shows. */
  rowsFrom?: PartRows | undefined;
  textAlternative: string;
  /** When what it shows was stated, where that is earlier than the view it is in. */
  statedAt?: string | undefined;
  /** Where a saved tool got what it shows: the data it was given, or its kept example rows. */
  valuesFrom?: "given" | "sample" | undefined;
}

export interface CompositeSurfaceAction {
  actionBindingId: string;
  sectionId: string;
  label: string;
  kind: "view" | "invoke" | "agent" | "workflow";
  effectCategory: string;
  /** The view operation, when known; a graph event goes to the section's `state.event` binding and nothing else does. */
  operation?: string;
}

export interface CompositeSurfaceView {
  compositionId: string;
  instanceId: string;
  catalogDigest: string;
  initialState: { period: "week" | "month"; selectedDate?: string; timezone: string };
  actions: CompositeSurfaceAction[];
  sections: CompositeSurfaceSection[];
  revision: number;
  /** When the snapshot was taken, so history is labelled as history rather than as current. */
  capturedAt?: string;
  /** True when the live instance has moved past the revision this view was captured at. */
  stale?: boolean;
  /** Set when the stored bundle was removed; the reason replaces the data. */
  tombstone?: { reason: string } | null;
  /** Per-region availability supplied by the transport. */
  availability?: Record<string, RegionAvailability>;
  /**
   * Where each region goes, when the surface was arranged as a tree rather than from a template. Its leaves name
   * sections by id; without it the regions are laid out in slot order.
   */
  layout?: LayoutNode;
  /** How the leaves write and read the surface's state. Absent on a surface with none; a search box then implies one. */
  graph?: CompositionGraph;
  /** The graph values the node holds for a live surface. Absent for history, which shows the values it started with. */
  graphState?: unknown;
  /** What the node holds of each part's own view, by section id: a chart's hidden series, a document's page. */
  partState?: unknown;
  /** The surface's own tables, their rows and what can be undone. Absent on a surface with none. */
  data?: CompositionDataView;
  /**
   * Set when this surface may not act.
   *
   * A historical snapshot and a surface another tab owns are both in this state. The leaves are told
   * so rather than being handed an action callback that resolves to nothing: a control that looks
   * live and does nothing is worse than one that says it is read-only.
   */
  readOnly?: boolean;
}

export interface SurfaceIntent {
  sectionId: string;
  action: string;
  input: Record<string, unknown>;
  /** Local queue guard only. Apply and Undo depend on the two values the person actually saw. */
  adjustment?: { before: GraphValues; after: GraphValues };
}

interface PicturePick {
  sectionId: string;
  key: string;
  value: GraphValues[string] | undefined;
  selectedIndex: number;
}

/** `outdated` is a refusal too: the surface had changed since the one the person was looking at. */
/** `unreachable`: the request did not get to the node, or no answer came in time; no newer read will follow at once. */
type PickOutcome = "accepted" | "refused" | "outdated" | "unknown" | "unreachable";

/**
 * Both live hosts send graph events in order. Keep the newest click first, then earlier pending clicks and
 * the last accepted one. A refusal removes just its own click. A lost answer makes older choices unreliable.
 */
export function settlePicturePick(current: PicturePick[], pick: PicturePick, outcome: PickOutcome): PicturePick[] {
  const index = current.indexOf(pick);
  if (index === -1) return current; // The person already cleared or left this place.
  if (outcome === "refused" || outcome === "outdated") return current.filter((entry) => entry !== pick);
  return current.filter((entry, i) =>
    entry.sectionId !== pick.sectionId || i < index || (entry === pick && outcome === "accepted"),
  );
}

export interface MiniAppSurfaceProps {
  view: CompositeSurfaceView;
  title?: string | undefined;
  /** Last local graph event covered by a completed live read, including any refused writes. */
  graphReadThrough?: number;
  /** Report the result of a mapped picture pick. A callback invoked without an argument still means refusal. */
  onIntent?: ((intent: SurfaceIntent, onSettled?: (outcome?: PickOutcome) => void) => void) | undefined;
  /** Resolves an imported image reference to a fetchable URL. */
  imageUrl?: ((imageRef: string) => string | undefined) | undefined;
  /** Set while a change is in flight, so a control can be disabled rather than double-submitted. */
  busy?: boolean | undefined;
  /** How a table part is being looked at, for the node to describe to Clark. */
  onTableView?: ((sectionId: string, view: TableViewState, cause: TableViewCause) => void) | undefined;
}

const AVAILABILITY_TEXT_KEY: Record<RegionAvailability, MessageKey | undefined> = {
  live: undefined,
  cached: undefined,
  missing: "widgets.surface.regionMissing",
  denied: "widgets.surface.regionDenied",
  error: "widgets.surface.regionError",
  loading: "widgets.surface.regionLoading",
};

/** The view operation a graph event is sent through. */
export const STATE_EVENT_OPERATION = "state.event";

/**
 * These events describe the local view. Only a declared graph rule can report one to the node, through
 * `state.event`. For maps this keeps the camera local even when a selection drives another section. A chart's hidden
 * series and a document's page go to the node only through a view binding the part has (see `isPartView`); without
 * one they stay on the page. A calendar's selected day still goes to `date.select`, which the surface itself answers.
 */
const VIEW_EVENTS: ReadonlySet<string> = new Set([
  "query.change", "selection.change", "calendar.view", "timeline.select", "tree.select", "tree.toggle", "diagram.select",
  "media.select", MAP_SELECT_OPERATION, MAP_VIEW_OPERATION, TRACK_SELECT_EVENT, PICKS_SELECT_EVENT,
  MEDIA_VIEW_OPERATION, XY_CHART_VIEW_OPERATION,
]);

export function emitSurfaceIntent(onIntent: MiniAppSurfaceProps["onIntent"], intent: SurfaceIntent): void {
  if (!VIEW_EVENTS.has(intent.action)) onIntent?.(intent);
}

/** What a person looks at in one part, a chart's hidden series or a document's page, which the node keeps for the part. */
export const isPartView = (operation: string | undefined): boolean =>
  operation === XY_CHART_VIEW_OPERATION || operation === MEDIA_VIEW_OPERATION;

/**
 * An intent the hosts send one at a time, each against the revision the last one made: a graph event, a table edit or a
 * part's view.
 */
export const isQueuedIntent = (action: string): boolean =>
  action === STATE_EVENT_OPERATION || isCompositionOperation(action) || isPartView(action);

/**
 * Undo, redo, and applying or dropping a proposal name nothing: they act on whatever the node holds last. The person
 * means what is on screen, so they are sent only while that is what the node was last known to hold. Behind a change that
 * was refused or got no answer, an undo would take back somebody else's step instead.
 */
export const actsOnWhatIsShown = (action: string): boolean => isCompositionOperation(action) && action !== "data.edit" && action !== "data.propose";

/**
 * The binding an intent goes to: a section's `state.event` binding for a graph event, and its other binding for
 * anything else. A section can hold both, as a calendar that selects a day and also reports it to the graph does.
 * An edit of the surface's tables belongs to the surface, whichever part it was made on.
 */
export function actionForIntent<T extends { sectionId: string; operation?: string }>(
  actions: readonly T[],
  intent: Pick<SurfaceIntent, "sectionId" | "action">,
): T | undefined {
  if (isCompositionOperation(intent.action)) return actions.find((action) => action.operation === intent.action);
  if (isPartView(intent.action)) return actions.find((action) => action.sectionId === intent.sectionId && action.operation === intent.action);
  const wantsGraph = intent.action === STATE_EVENT_OPERATION;
  return actions.find((action) => action.sectionId === intent.sectionId && !isCompositionOperation(action.operation) && !isPartView(action.operation) && (action.operation === STATE_EVENT_OPERATION) === wantsGraph);
}

/** The graph a surface runs: the one it declares, or the one its search box implies. */
export function surfaceGraph(view: Pick<CompositeSurfaceView, "graph" | "sections">): CompositionGraph | undefined {
  return (
    view.graph ??
    implicitSearchGraph(
      view.sections.map((section) => ({ sectionId: section.sectionId, definitionId: section.definitionRef.id, props: section.props })),
    )
  );
}

function regionDataset(section: CompositeSurfaceSection, availability: RegionAvailability, example: boolean): RendererDataset | undefined {
  if (availability === "missing" || availability === "denied" || availability === "error" || availability === "loading") {
    // No rows is the honest answer for every non-live state: passing the last known rows with a
    // failed read would show stale numbers as if they were current.
    return undefined;
  }
  if (section.rows === undefined) return undefined;
  return { rows: section.rows, freshness: example ? "sample" : availability === "cached" ? "cached" : "live", updatedAt: "" };
}

export function MiniAppSurface(props: MiniAppSurfaceProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  const { onIntent, busy } = props;
  const given = props.view;
  // A live read can replace every picture control in a region. Only recover focus lost with that region.
  const focusedPictures = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const region = focusedPictures.current;
    if (region?.dataset.availability !== "missing" || region.ownerDocument.activeElement !== region.ownerDocument.body) return;
    region.querySelector("summary")?.focus();
  }, [given.availability]);
  // Each section's view, and the values the page applied below: the surface's own view state, so it is still there
  // when the transcript row holding it is unmounted and mounted again (`surface-view-state.tsx`).
  const [state, setState] = useSurfaceViewState<Record<string, Record<string, unknown>>>("sections", {});
  const readOnly = given.readOnly === true;

  // A graph event's or a part view's binding is plumbing, not something a person presses, so it is never announced as an action.
  const actionBySection = useMemo(() => {
    const map = new Map<string, CompositeSurfaceAction>();
    for (const action of given.actions) {
      if (action.operation !== STATE_EVENT_OPERATION && !isCompositionOperation(action.operation) && !isPartView(action.operation)) map.set(action.sectionId, action);
    }
    return map;
  }, [given.actions]);

  /*
   * Sections whose events the node keeps. A search box on a surface stored without a graph narrows its tables on the
   * page only, as it always has, so it has no such binding and nothing is sent for it.
   */
  const graphBound = useMemo(
    () => new Set(given.actions.filter((action) => action.operation === STATE_EVENT_OPERATION).map((action) => action.sectionId)),
    [given.actions],
  );

  /*
   * The surface's state. The page applies an event at once, by the same rules the node applies it with, so the tables and
   * charts it feeds answer without a round trip; the node's values replace the page's whenever the node reports new ones.
   */
  const graph = useMemo(() => surfaceGraph(given), [given.graph, given.sections]);
  // A refusal can leave every value unchanged. The read after that attempt still replaces the optimistic graph,
  // without remounting the controls or losing local state such as a map's camera.
  const storedKey = JSON.stringify([props.graphReadThrough, given.graphState]);
  const [local, setLocal] = useSurfaceViewState<{ storedKey: string; values: GraphValues } | undefined>("graph", undefined);
  const values: GraphValues =
    graph === undefined ? {} : local !== undefined && local.storedKey === storedKey ? local.values : graphValues(graph, given.graphState);

  /*
   * A surface with tables of its own draws every part from the rows as they are on screen, a change still being made
   * included. The parts themselves stay ordinary catalog renderers: they are handed props and rows like any other.
   */
  const handle = useComposition({ view: given, graph, values, locale: locale === "vi" ? "vi" : "en", readThrough: props.graphReadThrough, onIntent });
  const view: CompositeSurfaceView = handle === undefined ? given : { ...given, sections: handle.sections, availability: handle.availability };
  const sections = useMemo(() => orderSections(view.sections), [view.sections]);
  const sectionById = useMemo(() => new Map(view.sections.map((section) => [section.sectionId, section])), [view.sections]);
  const hostFor = (sectionId: string): PartHost | undefined => handle === undefined ? undefined : {
    sectionId, locale: locale === "vi" ? "vi" : "en", editable: handle.editable, spec: handle.spec, tables: handle.derived,
    shown: (sectionById.get(sectionId)?.rowsFrom?.tables ?? []).flatMap((key) => handle.derived.find((table) => table.key === key) ?? []),
    edit: handle.edit, draft: handle.draft,
  };
  const surfaceHost = hostFor("");
  const calculations = graph?.feed.filter((feed): feed is GraphCalculation => feed.op === "scale" || feed.op === "compare") ?? [];

  // A shared place cannot identify a particular photo. Remember a deliberate pick only during this selection,
  // including after a successful read. Clearing the place or leaving it retires the pick permanently.
  const [picks, setPicks] = useSurfaceViewState<PicturePick[]>("picturePicks", []);
  const activePicks = picks.filter((pick) => values[pick.key] === pick.value);
  // While an update is optimistic, a refused departure must be able to restore the earlier photo.
  // On a fresh authoritative read, discard any picks that no longer belong to the selected place.
  if (activePicks.length !== picks.length && (readOnly || local?.storedKey !== storedKey)) setPicks(activePicks);

  /** The part whose pick was too long for the parts it filters, so it can say so instead of leaving them as they were in silence. */
  const [overfull, setOverfull] = useSurfaceViewState<string | undefined>("overfull", undefined);

  /** An event refused on the page never reaches the node. History stays local even when the graph accepts it. */
  const applyLocally = (section: CompositeSurfaceSection, event: string, payload: Record<string, unknown>): void => {
    if (graph === undefined) return;
    const outcome = applyGraphEvent(graph, values, {
      sectionId: section.sectionId, definitionId: section.definitionRef.id, props: section.props, event, payload,
    });
    const tooLong = !outcome.ok && Object.values(payload).some((value) => Array.isArray(value) && value.length > MAX_GRAPH_LIST);
    if (tooLong || overfull === section.sectionId) setOverfull(tooLong ? section.sectionId : undefined);
    if (!outcome.ok) return;
    setLocal({ storedKey, values: outcome.values });
    const send = !readOnly && graphBound.has(section.sectionId) ? onIntent : undefined;
    // Capture identities now so an acknowledgement cannot discard a newer click on the same photo.
    const departing = picks.filter((pick) => outcome.changed.includes(pick.key) && outcome.values[pick.key] !== pick.value);
    let pending: PicturePick | undefined;
    if (event === "media.select" && typeof payload.selectedIndex === "number") {
      const mapped = graphRuleFor(graph, section.sectionId, event)?.steps.find((step) => step.op === "map-field");
      if (mapped !== undefined) {
        const pick = { sectionId: section.sectionId, key: mapped.key, value: outcome.values[mapped.key], selectedIndex: payload.selectedIndex };
        // A snapshot has no pending writes. Its latest local choice replaces the previous one outright.
        setPicks((current) => [pick, ...current.filter((entry) => send !== undefined || entry.sectionId !== section.sectionId)]);
        pending = pick;
      }
    }
    const fed = graphFeedsReading(graph, outcome.changed);
    if (fed.length > 0) {
      // What a changed value drives starts on its first page, and a query a table typed into its own box gives way to the
      // one the surface now holds, as a table's own search box does.
      setState((current) => {
        const next = { ...current };
        for (const feed of fed) {
          const { query: _own, ...kept } = current[feed.sectionId] ?? {};
          next[feed.sectionId] = { ...(feed.op === "query" ? kept : (current[feed.sectionId] ?? {})), page: 1 };
        }
        return next;
      });
    }
    const settle = (answer: PickOutcome = "refused") => {
      if (!pending && !departing.length) return;
      setPicks((current) => {
        const kept = answer === "refused" || answer === "outdated" ? current : current.filter((entry) => !departing.includes(entry));
        return pending ? settlePicturePick(kept, pending, answer) : kept;
      });
    };
    if (!send) return settle("accepted");
    const step = graphRuleFor(graph, section.sectionId, event)?.steps[0];
    const intent: SurfaceIntent = { sectionId: section.sectionId, action: STATE_EVENT_OPERATION, input: { event, payload } };
    if (step?.op === "adjust") {
      const pair = (state: GraphValues): GraphValues => ({ [step.key]: state[step.key]!, [step.previous]: state[step.previous]! });
      intent.adjustment = { before: pair(values), after: pair(outcome.values) };
    }
    send(intent, settle);
  };

  if (view.tombstone != null) {
    return (
      <figure className="cc-card cc-surface" data-surface-instance={view.instanceId} data-surface-tombstone="true">
        <figcaption className="cc-card-head">
          <span className="cc-card-title">{props.title ?? t("widgets.surface.overviewTitle")}</span>
          <span className="cc-freshness">{t("widgets.surface.snapshotDeleted")}</span>
        </figcaption>
        <div className="cc-card-body">
          <p className="cc-freshness" style={{ margin: 0 }} data-tombstone-reason={view.tombstone.reason}>
            {t("widgets.surface.tombstoneReason").replace("{reason}", view.tombstone.reason)}
          </p>
          <ul className="cc-surface-alt">
            {sections.map((section) => (
              <li key={section.sectionId}>{section.textAlternative}</li>
            ))}
          </ul>
        </div>
      </figure>
    );
  }

  return (
    <figure className="cc-card cc-surface" data-surface-instance={view.instanceId} data-surface-composition={view.compositionId}>
      <figcaption className="cc-card-head">
        <span className="cc-card-title">{props.title ?? t("widgets.surface.overviewTitle")}</span>
        <span className="cc-freshness" data-surface-captured-at={view.capturedAt ?? ""}>
          {view.capturedAt === undefined ? "" : t("widgets.surface.capturedAt").replace("{at}", readableInstant(view.capturedAt, locale))}
          {view.stale === true ? t("widgets.surface.staleSuffix") : ""}
        </span>
      </figcaption>
      <div className="cc-card-body">
        {given.data !== undefined && handle === undefined && <p className="cc-freshness" role="alert" data-composition-unreadable="true">{t("composition.unreadable")}</p>}
        {handle !== undefined && surfaceHost !== undefined && <CompositionBar handle={handle} host={surfaceHost} history={view.capturedAt !== undefined} />}
        {view.layout === undefined ? (
          <div className="cc-surface-grid" role="group" aria-label={t("widgets.surface.regionsAria")}>
            {sections.map(region)}
          </div>
        ) : (
          <div className="cc-layout" role="group" aria-label={t("widgets.surface.regionsAria")} data-layout-root="true">
            <LayoutTree node={view.layout} path="root" sections={sectionById} region={region} />
          </div>
        )}
        {handle !== undefined && surfaceHost !== undefined && given.data !== undefined && <CompositionRules handle={handle} host={surfaceHost} data={given.data} />}
      </div>
    </figure>
  );

  /** A filter the surface set, named as the choice that set it names it, so a chart says what a person picked. */
  function filterLabelsOf(section: CompositeSurfaceSection): { filterLabels?: Record<string, string> } {
    const leaves = view.sections.map((entry) => ({ sectionId: entry.sectionId, definitionId: entry.definitionRef.id, props: entry.props }));
    const labels = graphFilterLabels(graph, values, leaves, section);
    return Object.keys(labels).length === 0 ? {} : { filterLabels: labels };
  }

  function partStateOf(sectionId: string): Record<string, unknown> {
    const held = (given.partState as Record<string, unknown> | undefined)?.[sectionId];
    return typeof held === "object" && held !== null ? (held as Record<string, unknown>) : {};
  }

  /*
   * A view write the node did not keep is undrawn: the part counts a reset and goes back to what the node holds, or to
   * how it opened when the node holds nothing for it.
   */
  function undoPartView(sectionId: string): void {
    setState((current) => {
      const { page: _page, viewReset, ...rest } = current[sectionId] ?? {};
      return { ...current, [sectionId]: { ...rest, viewReset: (typeof viewReset === "number" ? viewReset : 0) + 1 } };
    });
  }

  function region(section: CompositeSurfaceSection): ReactElement {
    const availability = view.availability?.[section.sectionId] ?? (section.rows === undefined ? "missing" : "live");
    const Renderer = resolveRenderer(section.definitionRef.id);
    const host = hostFor(section.sectionId);
    const projected = handle?.projected.get(section.sectionId);
    const availabilityKey = AVAILABILITY_TEXT_KEY[availability];
    const message = availabilityKey === undefined ? undefined : t(availabilityKey);
    const action = actionBySection.get(section.sectionId);
    const localState = state[section.sectionId];
    const step = graph === undefined ? undefined : graphRuleFor(graph, section.sectionId, "input.change")?.steps[0];
    const snapshot = view.capturedAt !== undefined && readOnly;
    const adjustment = step?.op === "adjust" ? {
      current: Number(values[step.key]),
      previous: Number(values[step.previous]),
      calculations: calculations.filter((feed) => feed.key === step.key),
      snapshot,
      commit: snapshot || (!readOnly && onIntent !== undefined && graphBound.has(section.sectionId))
        ? (value: number) => applyLocally(section, "input.change", { value })
        : undefined,
    } : undefined;
    const fed = graphFeedState(graph, values, {
      sectionId: section.sectionId, definitionId: section.definitionRef.id, props: section.props,
      selectedId: localState?.selectedId, selectedIndex: activePicks.find((pick) => pick.sectionId === section.sectionId)?.selectedIndex,
    });
    const sectionState: Record<string, unknown> = {
      period: view.initialState.period,
      ...(view.initialState.selectedDate === undefined ? {} : { selectedDate: view.initialState.selectedDate }),
      ...(busy === true ? { pending: true } : {}),
      ...fed,
      ...filterLabelsOf(section),
      ...localState,
      // What the node keeps of this part's view, so it reads back after a reload and follows a change made elsewhere.
      ...partStateOf(section.sectionId),
      // A sibling may change or clear a linked selection. Keep unrelated local state such as a map's camera.
      ...("selectedId" in fed ? { selectedId: fed.selectedId } : {}),
      ...("selectedIndex" in fed ? { selectedIndex: fed.selectedIndex, linkedPicture: true } : {}),
      // A control shows what the surface holds, which another screen may have changed since this one was used.
      ...("value" in fed ? { value: fed.value } : {}),
      ...(section.slot === "search" && "query" in fed ? { query: fed.query } : {}),
    };

    return (
      <section
        key={section.sectionId}
        className="cc-surface-region"
        data-slot={section.slot}
        data-section-id={section.sectionId}
        data-availability={availability}
        onFocusCapture={section.slot === "pictures" ? (event) => { focusedPictures.current = event.currentTarget; } : undefined}
        onBlurCapture={section.slot === "pictures" ? () => { focusedPictures.current = null; } : undefined}
        aria-busy={availability === "loading"}
      >
        {/* One part that throws takes its own place; the rest of the surface is still drawn. */}
        <WidgetBoundary resetKey={section} fallback={(again) => <WidgetFailed textAlternative={section.textAlternative} onRetry={again} />}>
          {message !== undefined ? (
            <>
              <p className="cc-freshness" data-region-state={availability} style={{ margin: 0 }}>
                {message}
              </p>
              <details className="cc-text-alt">
                <summary>{t("widgets.surface.regionDescription")}</summary>
                <p>{section.textAlternative}</p>
              </details>
              {availability === "missing" && section.slot === "calendar" && (
                <p className="cc-freshness" style={{ margin: 0 }}>
                  {t("widgets.surface.calendarMissingHint")}
                </p>
              )}
              {availability === "missing" && (section.slot === "image" || section.slot === "pictures") && (
                <p className="cc-freshness" style={{ margin: 0 }}>
                  {t("widgets.surface.imageMissingHint")}
                </p>
              )}
            </>
          ) : Renderer === undefined ? (
            // An unknown renderer is a normal outcome: the definition was pinned, but this
            // client does not ship it. The text alternative is what history keeps.
            <p className="cc-freshness" data-region-state="unrenderable" style={{ margin: 0 }}>
              {section.textAlternative}
            </p>
          ) : (
            <SurfaceViewScope id={section.sectionId}>
            {overfull === section.sectionId && (
              <p className="cc-freshness" role="status" data-pick-overfull="true" style={{ margin: 0 }}>
                {t("widgets.surface.pickOverfull").replace("{max}", String(MAX_GRAPH_LIST))}
              </p>
            )}
            <PartHostProvider value={host}>
            <Renderer
              definitionId={section.definitionRef.id}
              props={section.props}
              dataset={regionDataset(section, availability, projected?.example === true)}
              composed
              {...(projected?.noMatch === true ? { noMatch: true } : {})}
              state={sectionState}
              adjustment={adjustment}
              calculatedFacts={calculations.filter((feed) => feed.sectionId === section.sectionId).map((feed) => ({
                feed, value: Number(values[feed.key]),
              }))}
              statedAt={section.statedAt ?? view.capturedAt}
              {...(section.valuesFrom === "given" ? { fromGivenData: true } : {})}
              {...(section.valuesFrom === "sample" ? { sample: true } : {})}
              {...(props.imageUrl === undefined ? {} : { imageUrl: props.imageUrl })}
              {...(props.onTableView === undefined
                ? {}
                : {
                    onViewReport: (tableView: TableViewState, cause: TableViewCause) => {
                      // A part drawn from history says only what the person does with it, not what it opens with.
                      if (!readOnly || cause === "changed") props.onTableView?.(section.sectionId, tableView, cause);
                    },
                  })}
              {...(section.rowsFrom === undefined && view.availability?.[section.sectionId] === "live" ? { availablePictures: resolvedPictures(section) } : {})}
              // Local view state stays interactive everywhere: which day is selected and which
              // period is on screen are presentation, not a change to the node. Only the action
              // channel is gated, because that is the one that would reach the server.
              onStateChange={(patch: Record<string, unknown>) => {
                if (!("selectedIndex" in fed)) {
                  setState((current) => ({ ...current, [section.sectionId]: { ...(current[section.sectionId] ?? {}), ...patch } }));
                }
                /*
                 * History cannot act, but it can still be read: a search box or a choice in a snapshot narrows what the
                 * snapshot shows, on the page only. Its value arrives here, as the control's own view state.
                 */
                if (readOnly) {
                  for (const [event, spec] of Object.entries(GRAPH_EVENTS[section.definitionRef.id] ?? {})) {
                    if (spec.echo !== undefined && spec.echo in patch && graphRuleFor(graph, section.sectionId, event) !== undefined) {
                      // An emptied control has no value, which an event says as an empty one.
                      applyLocally(section, event, { [spec.echo]: patch[spec.echo] ?? "" });
                    }
                  }
                }
              }}
              {...(readOnly
                ? {}
                : {
                    onAction: (action: string, payload: Record<string, unknown>) => {
                      // A wired event changes the surface's state here and on the node; what it also does on its own, it
                      // still does below.
                      if (graphRuleFor(graph, section.sectionId, action) !== undefined) {
                        applyLocally(section, action, payload);
                        // What the leaf also does on its own reaches the node only through a binding it has.
                        if (!actionBySection.has(section.sectionId)) return;
                      }
                      const intent = { sectionId: section.sectionId, action, input: payload };
                      const kept = isPartView(action) && given.actions.some((entry) => entry.sectionId === section.sectionId && entry.operation === action);
                      if (!kept) return emitSurfaceIntent(onIntent, intent);
                      onIntent?.(intent, (outcome) => {
                        if (outcome !== "accepted") undoPartView(section.sectionId);
                      });
                    },
                  })}
            />
            {host !== undefined && projected !== undefined && <PartFooter part={projected} host={host} definitionId={section.definitionRef.id} />}
            </PartHostProvider>
            </SurfaceViewScope>
          )}
          {action !== undefined && availability !== "denied" && (
            <span className="cc-freshness" data-section-action={action.actionBindingId}>
              {t("widgets.surface.availableAction").replace("{label}", action.label)}
            </span>
          )}
        </WidgetBoundary>
      </section>
    );
  }
}

interface LayoutTreeProps {
  node: LayoutNode;
  /**
   * Where the node sits in the tree, by child index from the root: what names a tab strip's or a collapsible's view
   * state, since labels repeat and a strip's children can be the same as another's.
   */
  path: string;
  sections: ReadonlyMap<string, CompositeSurfaceSection>;
  region: (section: CompositeSurfaceSection) => ReactElement;
}

/**
 * A surface arranged as a tree.
 *
 * Only arrangement happens here. Every leaf is drawn by the same region the template layout uses, so a
 * widget inside a card inside a tab has the same states, the same text alternative and the same action
 * channel as one in the plain grid. A container kind this client does not know is drawn as the text the
 * tree says for it, not dropped.
 */
function LayoutTree(props: LayoutTreeProps): ReactElement | null {
  const { node, path, sections, region } = props;
  if (node.kind === "divider") return <hr className="cc-layout-divider" data-layout="divider" />;
  if (node.kind === "widget") {
    const section = sections.get(node.sectionId);
    if (section === undefined) return null;
    return (
      <div className="cc-layout-leaf" data-layout="widget">
        {node.label === undefined ? null : <span className="cc-layout-label">{node.label}</span>}
        {region(section)}
      </div>
    );
  }

  const children = (container: LayoutContainerNode): ReactNode[] =>
    container.children.map((child, index) => (
      <LayoutTree key={index} node={child} path={`${path}/${String(index)}`} sections={sections} region={region} />
    ));
  const heading = node.label === undefined ? null : <span className="cc-layout-label">{node.label}</span>;

  switch (node.kind) {
    case "stack":
    case "row":
    case "split":
      return (
        <div className={`cc-layout-${node.kind}`} data-layout={node.kind} data-layout-label={node.label}>
          {heading}
          <div className={`cc-layout-${node.kind}-body`}>{children(node)}</div>
        </div>
      );
    case "grid":
      return (
        <div className="cc-layout-grid" data-layout="grid" data-layout-columns={node.columns ?? 2} data-layout-label={node.label}>
          {heading}
          <div className="cc-layout-grid-body" style={{ ["--cc-layout-columns" as string]: String(node.columns ?? 2) }}>
            {children(node)}
          </div>
        </div>
      );
    case "card":
      return (
        <section className="cc-layout-card" data-layout="card" data-layout-label={node.label} aria-label={node.label}>
          {node.label === undefined ? null : <h4 className="cc-layout-card-title">{node.label}</h4>}
          <div className="cc-layout-stack-body">{children(node)}</div>
        </section>
      );
    case "tabs":
      return <LayoutTabs node={node} path={path} sections={sections} region={region} />;
    case "collapsible":
      return (
        <LayoutCollapsible label={node.label ?? ""} path={path} open={node.open === true}>
          {children(node)}
        </LayoutCollapsible>
      );
    default: {
      const textOf = (sectionId: string): string => sections.get(sectionId)?.textAlternative ?? "";
      return (
        <p className="cc-freshness" data-layout-fallback="true" style={{ margin: 0 }}>
          {describeLayout(node, textOf)}
        </p>
      );
    }
  }
}

/** The label a tab shows: its own, or the label of the node it holds. */
function tabLabel(node: LayoutNode): string {
  return node.kind === "divider" ? "" : (node.label ?? "");
}

/**
 * Tabs, following the WAI-ARIA tabs pattern.
 *
 * One stop in the tab order for the strip, arrows and Home/End move between tabs, and selection follows
 * focus. Hidden panels stay mounted so a table's sort or a chart's hover survives switching away and back.
 */
function LayoutTabs(props: LayoutTreeProps & { node: LayoutContainerNode }): ReactElement {
  const { node, path, sections, region } = props;
  // Named by where the strip sits in the tree, so two strips in one surface keep their own choice.
  const [selected, setSelected] = useSurfaceViewState(`tabs:${path}`, 0);
  const base = useId();
  const strip = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = node.children.length - 1;
    const next =
      event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setSelected(next);
    strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div className="cc-layout-tabs" data-layout="tabs" data-layout-label={node.label}>
      <div className="cc-layout-tablist" role="tablist" aria-label={node.label} ref={strip}>
        {node.children.map((child, index) => (
          <button
            key={index}
            type="button"
            role="tab"
            className="cc-tab"
            id={`${base}-tab-${String(index)}`}
            aria-selected={selected === index}
            aria-controls={`${base}-panel-${String(index)}`}
            data-selected={selected === index}
            tabIndex={selected === index ? 0 : -1}
            onClick={() => setSelected(index)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {tabLabel(child)}
          </button>
        ))}
      </div>
      {node.children.map((child, index) => (
        <div
          key={index}
          role="tabpanel"
          className="cc-layout-tabpanel"
          id={`${base}-panel-${String(index)}`}
          aria-labelledby={`${base}-tab-${String(index)}`}
          hidden={selected !== index}
          tabIndex={0}
        >
          {/* The tab already says the leaf's label, so the panel does not repeat it. */}
          <LayoutTree
            node={child.kind === "widget" ? { kind: "widget", sectionId: child.sectionId } : child}
            path={`${path}/${String(index)}`}
            sections={sections}
            region={region}
          />
        </div>
      ))}
    </div>
  );
}

/** A section that starts open or closed, as the tree says, and then belongs to the reader. */
function LayoutCollapsible(props: { label: string; path: string; open: boolean; children: ReactNode }): ReactElement {
  // Named by where it sits in the tree: two collapsibles can share a label.
  const [open, setOpen] = useSurfaceViewState(`collapsible:${props.path}`, props.open);
  return (
    <details
      className="cc-layout-collapsible"
      data-layout="collapsible"
      data-layout-label={props.label}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cc-layout-summary">{props.label}</summary>
      <div className="cc-layout-stack-body">{props.children}</div>
    </details>
  );
}

type PictureSection = { props: Record<string, unknown>; slot?: string; rows?: Record<string, unknown>[] };

/** Older live responses omit picture rows. An explicit empty list means every import was removed. */
function resolvedPictures(section: PictureSection): Set<unknown> | undefined {
  return section.slot === "pictures" && section.rows !== undefined ? new Set(section.rows.map((row) => row.imageId)) : undefined;
}

/** Only request pictures in the original layout that still exist, sharing one URL across leaves. */
export function composedImageRefs(sections: readonly PictureSection[]): string[] {
  const refs = new Set<string>();
  for (const section of sections) {
    const pictures = resolvedPictures(section);
    const listed: unknown[] = Array.isArray(section.props.imageRefs) ? section.props.imageRefs : [];
    for (const ref of [section.props.imageRef, ...listed]) {
      if (typeof ref === "string" && ref !== "" && (pictures === undefined || pictures.has(ref))) refs.add(ref);
    }
  }
  return [...refs];
}

/** Sections whose data could not be resolved, for a caller that wants to say what is missing. */
export function unavailableSections(view: CompositeSurfaceView): string[] {
  return view.sections
    .filter((section) => (view.availability?.[section.sectionId] ?? "live") !== "live" && (view.availability?.[section.sectionId] ?? "live") !== "cached")
    .map((section) => section.slot);
}
