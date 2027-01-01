import { createHash } from "node:crypto";

import {
  type ActionProposal,
  type Instant,
  type SemanticAction,
  type SemanticProposal,
  type SemanticView,
  type WidgetSemanticDoc,
  artifactViewerSemantic,
  canonicalSemanticDoc,
  describeSemanticDoc,
  graphSemanticState,
  normalizeSemanticDoc,
  readArtifactViewer,
  readStatusCard,
  statusCardSemantic,
  XY_CHART_KIND,
  calendarSemantic,
  isKnownTimeZone,
  readCalendarEvents,
  readCalendarState,
  readXyChart,
  readXyChartView,
  xyChartData,
  xyChartSemantic,
  readTimeline,
  readTimelineSelection,
  timelineSemantic,
  TREE_ID,
  readTree,
  readTreeState,
  treeSemantic,
  DIAGRAM_ID,
  diagramSemantic,
  readDiagram,
  readDiagramState,
  BOARD_ID,
  readBoard,
  readBoardState,
  boardSemantic,
  MAP_ID,
  NOTE_ID,
  readMap,
  readMapState,
  mapSemantic,
  playingIsFresh,
  readMediaPlayback,
  readMediaSelection,
  readAudio,
  readDocument,
  readDocumentPage,
} from "@clarkcant/contracts";
import { ARTIFACT_VIEWER_KIND, AUDIO, CALENDAR, CAROUSEL, DIAGRAM, DOCUMENT, GALLERY, IMAGE, STATUS_CARD_KIND, TIMELINE, TREE, VIDEO, YOUTUBE } from "@clarkcant/data-canvas";
import { type WidgetDeps, decideExecution, getActionBinding, getCapability, listPermissionGrants, readExecutionPolicy, getInstance, liveStateOf, readWidgetStateRow, semanticViewOf } from "@clarkcant/core";
import {
  findCompositionByInstance,
  getDatasetForPrincipal,
  getLocalImage,
  getWidgetSemantic,
  instanceIsInConversation,
  listConversationInstanceIds,
  listSnapshotsForMessage,
  listTouchedWidgets,
  recordWidgetSemantic,
  touchWidgetSemantic,
} from "@clarkcant/storage";

import { composedViewValues, readComposedView } from "./composition-view.ts";
import { readMapTilePolicy } from "./map-tiles.ts";
import { statedLayoutRows } from "./stated-data.ts";
import { composedDataContent, showsRows, standaloneDataSemantic } from "./widget-data-semantic.ts";

/**
 * What a widget a person changed means now, built from what this node holds (#195).
 *
 * One builder for every reader: the note a model turn ends with, `inspect_ui`, and voice's view of what is on screen.
 * Each reads the same document, so a typed question and a spoken one about the same chart are answered from the same
 * facts.
 */

/** How many touched widgets a turn looks at. The note names fewer; `inspect_ui` can read these. */
export const UI_CONTEXT_WIDGETS_READ = 8;
/** How far back a turn looks for the newest table or chart the conversation shows. */
const SHOWN_LOOKBACK = 10;

export type SemanticDeps = WidgetDeps;

/**
 * The actions a person can take on the widget, from the instance's bindings and nowhere else.
 *
 * This is the agent's document, read by a model turn and `inspect_ui`. A view binding is left out: it is how the
 * widget's own controls write their state, which the values already say, not something the agent would offer to do. So
 * is a perform binding: Clark reaches those through `perform_widget_action`, which lists them with their input schemas.
 * Voice does not read this list: its view (`focusedSemanticView`) names every binding, a perform included, and a spoken
 * press of one runs through the same perform path.
 */
function actionsOf(deps: SemanticDeps, bindingIds: readonly string[]): SemanticAction[] {
  return bindingIds.flatMap((bindingId) => {
    const binding = getActionBinding(deps, bindingId);
    if (binding === undefined || binding.proposal.kind === "view" || binding.proposal.kind === "perform") return [];
    return [{ actionBindingId: binding.actionBindingId, label: binding.label, requiresApproval: binding.requiresApproval }];
  });
}

/**
 * The document for one instance, or undefined when this node no longer holds it.
 *
 * A composition says its period, its selected day and its graph values, read from the state row the node stores, and a
 * sample of its tables and charts. A table or chart of its own says the same of itself. A status, progress or details
 * card says what its props say. A widget in its own frame says what it proposed about
 * itself, cleaned and bounded, marked as its own words. Anything else says what it is.
 */
export function buildWidgetSemantic(
  deps: SemanticDeps,
  instanceId: string,
  proposal?: SemanticProposal,
): WidgetSemanticDoc | undefined {
  const instance = getInstance(deps, instanceId);
  if (instance === undefined) return undefined;
  const definitionId = instance.definitionRef.id;
  const availableActions = actionsOf(deps, instance.actionBindingIds);

  const composition = findCompositionByInstance(deps.db, instanceId, instance.ownerPrincipalId);
  if (composition !== undefined) {
    const body = liveStateOf(deps, instanceId)?.body ?? {};
    const graph = graphSemanticState(composition.graph, body.graph);
    const period = typeof body.period === "string" ? body.period : composition.initialState.period;
    const selectedDate = typeof body.selectedDate === "string" ? body.selectedDate : composition.initialState.selectedDate;
    const saved = statedLayoutRows(deps.db, instance.ownerPrincipalId, composition);
    const own = readComposedView(deps, instance.ownerPrincipalId, instanceId);
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      // What it is, not what it holds: the values say that, and repeating them here would make every change to one of
      // them a change to the summary too, which a continuing session would be told twice.
      summary: `${composition.templateId} view of ${String(composition.sections.length)} part(s)`,
      // The graph's own keys win over the view's: they are what the model declared for this surface.
      values: {
        // A surface that works on its own tables has no period; its rows are what it is about.
        ...(own === undefined ? { period } : {}),
        ...(selectedDate === undefined ? {} : { selectedDate }),
        ...(own?.ok === true ? composedViewValues(own.view) : {}),
        ...(graph?.values ?? {}),
      },
      freshness: own?.ok === true ? "cached" : saved.size === 0 ? "live" : [...saved.values()].includes(undefined) ? "unknown" : "cached",
      content: composedDataContent(deps, { instanceId, ownerPrincipalId: instance.ownerPrincipalId, composition, body, own, saved }),
      availableActions,
    });
  }

  const data = standaloneDataSemantic(deps, instance);
  if (data !== undefined) {
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      ...(typeof instance.props.title === "string" ? { title: instance.props.title } : {}),
      summary: data.summary,
      content: data.lines,
      ...(data.selectedIds === undefined ? {} : { selectedIds: data.selectedIds }),
      availableActions,
      freshness: data.freshness,
    });
  }

  // A status, progress or details card means what its props say. Its freshness is unknown rather than live: the props
  // are what the model stated when it placed the card, and nothing on this node keeps them current.
  const cardKind = STATUS_CARD_KIND[definitionId];
  const card = cardKind === undefined ? undefined : readStatusCard(cardKind, instance.props);
  if (card !== undefined) {
    const meaning = statusCardSemantic(card);
    return normalizeSemanticDoc({ instanceId, definitionId, ...meaning, availableActions, freshness: "unknown" });
  }

  if (proposal !== undefined) {
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      summary: proposal.summary,
      ...(proposal.values === undefined ? {} : { values: proposal.values }),
      ...(proposal.selectedIds === undefined ? {} : { selectedIds: proposal.selectedIds }),
      availableActions,
      source: "frame",
    });
  }

  // A code, diff or file card says what its props say: a name, a language, line counts, never the body. Its freshness is
  // unknown rather than live: the props are what the model stated when it placed the card, and nothing here re-reads them.
  const viewerKind = ARTIFACT_VIEWER_KIND[definitionId];
  const viewer = viewerKind === undefined ? undefined : readArtifactViewer(viewerKind, instance.props);
  if (viewer !== undefined) {
    return normalizeSemanticDoc({ instanceId, definitionId, ...artifactViewerSemantic(viewer), availableActions, freshness: "unknown" });
  }

  // An area or scatter chart says which series are shown, their ranges and the point selected, from the state row and
  // the rows this node holds now. Its freshness is the dataset's own: the chart is drawn from it, not from the props.
  const chartKind = XY_CHART_KIND[definitionId];
  const chart = chartKind === undefined ? undefined : readXyChart(chartKind, instance.props);
  if (chart !== undefined) {
    const dataset = getDatasetForPrincipal(deps.db, chart.datasetRef, instance.ownerPrincipalId);
    const document = dataset?.document;
    const rows =
      typeof document === "object" && document !== null && Array.isArray((document as { rows?: unknown }).rows)
        ? (document as { rows: unknown[] }).rows
        : [];
    const data = dataset === undefined ? undefined : xyChartData(chart, rows);
    const view = readXyChartView(chart, liveStateOf(deps, instanceId)?.body);
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      ...xyChartSemantic(chart, data, view),
      availableActions,
      freshness: dataset?.freshness ?? "unknown",
    });
  }

  // A calendar says its view, the day and event selected and what is on that day, from the state row — read in its
  // current shape, so a calendar saved before it had views reads as a month view — and the events this node holds now.
  if (definitionId === CALENDAR.id && typeof instance.props.month === "string" && typeof instance.props.datasetRef === "string") {
    const timeZone = isKnownTimeZone(instance.props.timezone) ? instance.props.timezone : "UTC";
    const dataset = getDatasetForPrincipal(deps.db, instance.props.datasetRef, instance.ownerPrincipalId);
    const document = dataset?.document;
    const rows =
      typeof document === "object" && document !== null && Array.isArray((document as { rows?: unknown }).rows)
        ? (document as { rows: unknown[] }).rows
        : [];
    const read = dataset === undefined ? undefined : readCalendarEvents(rows, timeZone);
    const month = instance.props.month;
    const view = readCalendarState(liveStateOf(deps, instanceId, CALENDAR)?.body, month, instance.props.view, read?.events);
    const title = typeof instance.props.title === "string" && instance.props.title.trim() !== "" ? instance.props.title : undefined;
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      ...calendarSemantic({ month, timeZone, ...(title === undefined ? {} : { title }) }, read, view),
      availableActions,
      freshness: dataset?.freshness ?? "unknown",
    });
  }

  // A timeline says how many entries it holds, the days they cover, how many have each tone and the entry selected, from
  // its props and the state row. Its freshness is unknown: the entries are what the model stated when it placed it.
  const timeline = definitionId === TIMELINE.id ? readTimeline(instance.props) : undefined;
  if (timeline !== undefined) {
    const selection = readTimelineSelection(liveStateOf(deps, instanceId, TIMELINE)?.body, timeline);
    return normalizeSemanticDoc({ instanceId, definitionId, ...timelineSemantic(timeline, selection), availableActions, freshness: "unknown" });
  }

  const tree = definitionId === TREE_ID ? readTree(instance.props) : undefined;
  if (tree !== undefined) {
    const state = readTreeState(liveStateOf(deps, instanceId, TREE)?.body, tree);
    return normalizeSemanticDoc({ instanceId, definitionId, ...treeSemantic(tree, state), availableActions, freshness: "unknown" });
  }

  const diagram = definitionId === DIAGRAM_ID ? readDiagram(instance.props) : undefined;
  if (diagram !== undefined) {
    const state = readDiagramState(liveStateOf(deps, instanceId, DIAGRAM)?.body, diagram);
    return normalizeSemanticDoc({ instanceId, definitionId, ...diagramSemantic(diagram, state), availableActions, freshness: "unknown" });
  }

  const board = definitionId === BOARD_ID ? readBoard(instance.props) : undefined;
  if (board !== undefined) {
    const state = readBoardState(liveStateOf(deps, instanceId)?.body, board);
    return normalizeSemanticDoc({ instanceId, definitionId, ...boardSemantic(board, state), availableActions, freshness: "unknown" });
  }

  // A map says what it holds, what part of the world it shows, the feature selected and where it is, and whether tiles
  // are shown and whose — read from the node's tile policy, the same one the tile route obeys.
  const map = definitionId === MAP_ID ? readMap(instance.props) : undefined;
  if (map !== undefined) {
    const state = readMapState(liveStateOf(deps, instanceId)?.body, map);
    const policy = readMapTilePolicy(deps, instance.ownerPrincipalId);
    const tiles = policy === null ? { kind: "offline" as const } : { kind: "provider" as const, origin: policy.origin };
    return normalizeSemanticDoc({ instanceId, definitionId, ...mapSemantic(map, state, tiles), availableActions, freshness: "unknown" });
  }

  // A note says what was saved in it, as data lines, or the text it was placed with. What the person is typing and has
  // not saved is their draft, which is never read here.
  if (definitionId === NOTE_ID) {
    const body = liveStateOf(deps, instanceId)?.body.body;
    const text = typeof body === "string" ? body : typeof instance.props.body === "string" ? instance.props.body : "";
    const title = typeof instance.props.title === "string" ? instance.props.title : "";
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      ...(title === "" ? {} : { title }),
      summary: text === "" ? `Note: ${title}, nothing saved in it yet` : `Note: ${title}, ${String(text.length)} characters`,
      content: text === "" ? [] : text.split("\n"),
      availableActions,
      freshness: "live",
    });
  }

  if (definitionId === IMAGE.id && typeof instance.props.imageRef === "string" && typeof instance.props.alt === "string") {
    const image = getLocalImage(deps.db, instance.props.imageRef, instance.ownerPrincipalId);
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      summary: `Image: ${instance.props.alt}`,
      values: {
        alt: instance.props.alt,
        ...(image?.width === undefined ? {} : { width: image.width }),
        ...(image?.height === undefined ? {} : { height: image.height }),
      },
      availableActions,
      freshness: "unknown",
    });
  }

  if ((definitionId === CAROUSEL.id || definitionId === GALLERY.id) && Array.isArray(instance.props.imageRefs)) {
    const refs = instance.props.imageRefs.filter((ref): ref is string => typeof ref === "string");
    const alts = Array.isArray(instance.props.alts) ? instance.props.alts : [];
    const state = readMediaSelection(liveStateOf(deps, instanceId, definitionId === CAROUSEL.id ? CAROUSEL : GALLERY)?.body, refs.length);
    const alt = typeof alts[state.selectedIndex] === "string" ? alts[state.selectedIndex] as string : "";
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      ...(typeof instance.props.title === "string" ? { title: instance.props.title } : {}),
      // Counted from 1, as a person says it ("picture 2 of 3"), and named so: the stored `selectedIndex` counts from 0.
      summary: `${definitionId === CAROUSEL.id ? "Carousel" : "Gallery"}: showing picture ${String(state.selectedIndex + 1)} of ${String(refs.length)}${alt === "" ? "" : ` — ${alt}`}`,
      values: { selectedNumber: state.selectedIndex + 1, itemCount: refs.length, alt },
      availableActions,
      freshness: "unknown",
    });
  }

  if (definitionId === VIDEO.id || definitionId === AUDIO.id) {
    const isAudio = definitionId === AUDIO.id;
    const audio = isAudio ? readAudio(instance.props) : undefined;
    const live = liveStateOf(deps, instanceId, isAudio ? AUDIO : VIDEO);
    const body = live?.body;
    // The bounded position and duration come from the shared reader. "ended" is reported as written. "playing" is
    // believed only while the player keeps writing it: a playing player writes at least every interval, so an older
    // "playing" was left by a player that is gone and is read as paused where it was last seen.
    const playback = readMediaPlayback(body);
    const status =
      body?.status === "ended"
        ? "ended"
        : body?.status === "playing" && playingIsFresh(live?.updatedAt, deps.now())
          ? "playing"
          : "paused";
    // Tenths of a second: enough to say where a player stopped, without a float's noise in every sentence.
    const seconds = (value: number): number => Math.round(value * 10) / 10;
    if (isAudio) {
      // The length the node read from the file stands in until a player has reported its own.
      const duration = playback.duration > 0 ? playback.duration : audio?.durationSeconds ?? 0;
      const title = audio?.title ?? (typeof instance.props.title === "string" ? instance.props.title : "");
      return normalizeSemanticDoc({
        instanceId,
        definitionId,
        title,
        summary: `Audio ${status}: ${title}`,
        values: {
          status,
          position: seconds(playback.position),
          ...(duration > 0 ? { duration: seconds(duration) } : {}),
          title,
          hasTranscript: audio?.transcript !== undefined,
        },
        availableActions,
        freshness: "unknown",
      });
    }
    const alt = typeof instance.props.alt === "string" ? instance.props.alt : "";
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      ...(typeof instance.props.title === "string" ? { title: instance.props.title } : {}),
      summary: `Video ${status}: ${alt}`,
      values: {
        status,
        position: seconds(playback.position),
        ...(playback.duration > 0 ? { duration: seconds(playback.duration) } : {}),
        alt,
      },
      availableActions,
      freshness: "unknown",
    });
  }

  const preview = definitionId === DOCUMENT.id ? readDocument(instance.props) : undefined;
  if (preview !== undefined) {
    const page = readDocumentPage(liveStateOf(deps, instanceId, DOCUMENT)?.body, preview.pages.length);
    // Counted from 1, as a person says it, and named so: the stored `page` counts from 0.
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      title: preview.title ?? preview.name,
      summary: `Document: ${preview.name}, page ${String(page + 1)} of ${String(preview.pages.length)}${preview.truncated ? " (preview cut short)" : ""}`,
      values: {
        name: preview.name,
        pageCount: preview.pages.length,
        currentPage: page + 1,
        ...(preview.sourcePages === undefined ? {} : { sourcePages: preview.sourcePages }),
        truncated: preview.truncated,
      },
      availableActions,
      freshness: "unknown",
    });
  }

  if (definitionId === YOUTUBE.id && typeof instance.props.videoId === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(instance.props.videoId) && typeof instance.props.title === "string") {
    return normalizeSemanticDoc({
      instanceId,
      definitionId,
      title: instance.props.title,
      summary: `YouTube video: ${instance.props.title}`,
      values: { videoId: instance.props.videoId, title: instance.props.title },
      availableActions,
      freshness: "unknown",
    });
  }
  return normalizeSemanticDoc({ instanceId, definitionId, summary: `${definitionId} (${instance.lifecycle})`, availableActions });
}

export function semanticDigest(doc: WidgetSemanticDoc): string {
  return createHash("sha256").update(canonicalSemanticDoc(doc)).digest("hex");
}

/**
 * Rebuild one touched widget's document and store it, returning it with its revision.
 *
 * This is where the edits since the last read become one change or none: the revision moves only when the rebuilt
 * document differs from the stored one.
 */
export function refreshWidgetSemantic(
  deps: SemanticDeps,
  instanceId: string,
): { doc: WidgetSemanticDoc; revision: number } | undefined {
  const row = getWidgetSemantic(deps.db, instanceId);
  const doc = buildWidgetSemantic(deps, instanceId, row?.proposal);
  if (doc === undefined) return undefined;
  if (row === undefined) return { doc, revision: 0 };
  const revision = recordWidgetSemantic(deps.db, {
    instanceId,
    document: doc,
    digest: semanticDigest(doc),
    at: deps.now() as Instant,
  });
  return { doc, revision };
}

/**
 * A voice view of an instance, told what the widget shows now from the same document a model turn reads.
 *
 * The actions stay the view's own, every binding the instance holds: a spoken "pick next week" is a view action, and
 * voice has to be able to name it. What changes is the account of the widget's state, which was only its name.
 */
export function withSemanticState(deps: SemanticDeps, view: SemanticView): SemanticView {
  const doc = buildWidgetSemantic(deps, view.instanceId, getWidgetSemantic(deps.db, view.instanceId)?.proposal);
  if (doc === undefined || doc.summary === "") return view;
  return {
    ...view,
    summary: doc.summary,
    selectedIds: doc.selectedIds,
    textRepresentation: describeSemanticDoc(doc).join("\n").slice(0, 4000),
  };
}

/**
 * Whether the policy would run this with no card: false where it asks or refuses, undefined for an action that never
 * gets a card. A saved permission for the capability counts as running, whichever build of the package it names.
 */
function runsWithoutCard(deps: SemanticDeps, instanceId: string, proposal: ActionProposal): boolean | undefined {
  if (proposal.kind !== "perform" && proposal.kind !== "invoke") return undefined;
  const principalId = getInstance(deps, instanceId)?.ownerPrincipalId;
  if (principalId === undefined) return true;
  const category = proposal.kind === "perform" ? "local-write" : (getCapability(deps, proposal.capabilityRef)?.effectCategory ?? "local-write");
  const decision = decideExecution({
    policy: readExecutionPolicy(deps, principalId),
    action: { kind: "effect", category, operationDigest: `voice-offer:${instanceId}` },
    intent: { kind: "interactive" },
  });
  if (decision.kind !== "ask") return decision.kind === "execute";
  return proposal.kind === "invoke" && listPermissionGrants(deps.db, principalId, deps.now()).some(
    (grant) => grant.subject.kind === "capability" && grant.subject.capabilityRef === proposal.capabilityRef,
  );
}

/**
 * The live view voice decides a sentence against, for the focused instance.
 *
 * Where the execution policy draws a card for an action, that card is the one gate, so the action is not also marked as
 * needing a spoken yes. Where the policy would run it with no card, a binding that declares approval keeps the question.
 */
export function focusedSemanticView(deps: SemanticDeps, instanceId: string): SemanticView | undefined {
  const view = semanticViewOf(deps, instanceId, { source: "live" });
  if (view === undefined) return undefined;
  const availableActions = view.availableActions.flatMap((action) => {
    const proposal = getActionBinding(deps, action.actionBindingId)?.proposal;
    // Neither can be said as a name alone: which row, and what it becomes, is a sentence for Clark's own turn.
    if (proposal?.kind === "view" && (proposal.operation === "data.edit" || proposal.operation === "data.propose")) return [];
    // A spoken question before a card would have the person confirm the same press twice.
    return [action.requiresApproval && proposal && runsWithoutCard(deps, instanceId, proposal) === false
      ? { ...action, requiresApproval: false }
      : action];
  });
  return withSemanticState(deps, { ...view, availableActions });
}

/**
 * What a spoken request could address when it began. Selection proposals can
 * change without a data revision, and a replacement binding can keep its id.
 * Keep this on the host, separate from the semantic view sent to a caller.
 */
export function voiceWidgetTarget(deps: SemanticDeps, instanceId: string) {
  const instance = getInstance(deps, instanceId);
  if (!instance) return undefined;
  const view = focusedSemanticView(deps, instanceId);
  if (!view) return undefined;
  const proposal = getWidgetSemantic(deps.db, instanceId)?.proposal;
  return {
    view,
    revision: instance.revision,
    // A saved draft can change action inputs without changing the public summary or instance.
    stateRevision: readWidgetStateRow(deps.db, instanceId)?.revision ?? 0,
    selectionRef: proposal?.selectionRef,
    // The spoken summary clips long ids and shows only the first 20 selections.
    selectedIds: proposal?.selectedIds,
    bindingDigests: view.availableActions.map(({ actionBindingId }) => getActionBinding(deps, actionBindingId)?.bindingDigest),
  };
}

/** Whether a widget holds rows a person can ask about: a table, a chart, or a surface with one. */
function holdsRows(deps: SemanticDeps, instanceId: string): boolean {
  const instance = getInstance(deps, instanceId);
  if (instance === undefined) return false;
  if (showsRows(instance.definitionRef.id)) return true;
  const composition = findCompositionByInstance(deps.db, instanceId, instance.ownerPrincipalId);
  return composition?.sections.some((section) => showsRows(section.definitionRef.id)) === true;
}

/** A table or chart this conversation shows, which a turn may read although no one has changed it. */
export function shownData(deps: SemanticDeps, conversationId: string, instanceId: string): boolean {
  return instanceIsInConversation(deps.db, { conversationId, instanceId }) && holdsRows(deps, instanceId);
}

/** How many of the newest widgets a `recent` read adds for those nobody has changed yet. */
const UNTOUCHED_WIDGETS_READ = 4;

/**
 * Whether this turn may read a widget: one the conversation shows or pins, or one this turn has just placed, whose
 * message is not saved yet.
 */
export function conversationWidget(deps: SemanticDeps, conversationId: string, instanceId: string, messageId?: string): boolean {
  return (
    instanceIsInConversation(deps.db, { conversationId, instanceId }) ||
    (messageId !== undefined && listSnapshotsForMessage(deps.db, messageId).some((snapshot) => snapshot.instanceId === instanceId))
  );
}

/**
 * The newest widgets of a conversation that `entries` does not already hold, including what this turn placed: a widget
 * as it was drawn, before anybody has changed it.
 */
export function newlyShownWidgets(
  deps: SemanticDeps,
  conversationId: string,
  entries: readonly { doc: WidgetSemanticDoc }[],
  messageId?: string,
): { doc: WidgetSemanticDoc; revision: number }[] {
  const seen = new Set(entries.map((entry) => entry.doc.instanceId));
  const placedNow =
    messageId === undefined
      ? []
      : listSnapshotsForMessage(deps.db, messageId).flatMap((snapshot) => (snapshot.instanceId === undefined ? [] : [snapshot.instanceId]));
  return [...new Set([...placedNow.reverse(), ...listConversationInstanceIds(deps.db, conversationId, UNTOUCHED_WIDGETS_READ)])]
    .filter((instanceId) => !seen.has(instanceId))
    .slice(0, UNTOUCHED_WIDGETS_READ)
    .flatMap((instanceId) => {
      const current = refreshWidgetSemantic(deps, instanceId);
      return current === undefined ? [] : [current];
    });
}

/** Put a focused table or chart first among what the next turn reads: a spoken question is about what is in front. */
export function noteFocusedData(deps: SemanticDeps, conversationId: string, instanceId: string): void {
  if (holdsRows(deps, instanceId)) touchWidgetSemantic(deps.db, { instanceId, conversationId, at: deps.now() as Instant });
}

/**
 * The widgets a person changed in a conversation, newest first, each as it means now, and after them the newest table or
 * chart the conversation shows: "which is the largest?" is asked of a table nobody has touched as often as of one
 * somebody has.
 */
export function conversationUiContext(
  deps: SemanticDeps,
  conversationId: string,
  limit = UI_CONTEXT_WIDGETS_READ,
): { doc: WidgetSemanticDoc; revision: number }[] {
  const touched = listTouchedWidgets(deps.db, conversationId, limit);
  const entries = touched.flatMap((row) => {
    const current = refreshWidgetSemantic(deps, row.instanceId);
    return current === undefined ? [] : [current];
  });
  const newest = listConversationInstanceIds(deps.db, conversationId, SHOWN_LOOKBACK).find((instanceId) => holdsRows(deps, instanceId));
  if (newest !== undefined && !touched.some((row) => row.instanceId === newest)) {
    const current = refreshWidgetSemantic(deps, newest);
    if (current !== undefined) entries.push(current);
  }
  return entries;
}
