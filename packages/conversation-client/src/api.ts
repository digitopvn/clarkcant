/**
 * Gateway client.
 *
 * The only place the UI talks to the runtime. Kept tiny and explicit so the authorization
 * story is visible: every call carries the bearer token, and nothing ever sends a
 * principal, because the gateway derives the caller from the channel rather than the body.
 */

import type {
  ArtifactLibraryQuery,
  ArtifactLibraryResponse,
  DesktopShotRequest,
  AppearanceResponse,
  AutonomySettings,
  ChangelogView,
  DataBackup,
  DataBackups,
  CommandIsolation,
  CodingAgentCopiesResponse,
  CodingAgentCopy,
  CodingAgentsResponse,
  CodingAgentRunDetail,
  CodingAgentRunsResponse,
  BringCodingAgentChanges,
  CodingAgentChangesResponse,
  CompositionDataSpec,
  CompositionGraph,
  CompositionSourceRows,
  ConnectionStatus,
  DecisionProviderId,
  ImprovementsResponse,
  SkillRevisionAnswer,
  SkillRevisionRequest,
  DecisionProviderSelection,
  DecisionProviderView,
  GitObservationBinding,
  GitObservationResponse,
  GraphSemanticState,
  ImageEditDecision,
  ImageEditRequest,
  ImageEditSetup,
  ImageEditView,
  LayoutNode,
  MapTilePolicyView,
  ModelPool,
  MovedCodingAgentChanges,
  PartRows,
  ProviderAuthEntryView,
  ProviderSignInView,
  ReadmeReviewBinding,
  ReadmeReviewResponse,
  ReadmeUndoResponse,
  SelectedPatchRequest,
  SelectedPatchResponse,
  SelectedPatchReviewResponse,
  SseEvent,
  TableFilterValue,
  TableSort,
  ThemesResponse,
  WidgetDefinition,
  TimelinePageQuery,
  TimelineWindow,
  WebsiteReview,
  WidgetFixture,
  WidgetDraftRead,
  WidgetDraftWriteRequest,
  PinRefreshAnswer,
} from "@clarkcant/contracts";
import { openNodeEventsSocket } from "./node-events-socket.ts";
import { createNodeEvents, type NodeEvents } from "./node-events.ts";

import {
  desktopShotRequestSchema,
  codingAgentCopiesResponseSchema,
  codingAgentsResponseSchema,
  codingAgentRunDetailSchema,
  codingAgentRunsResponseSchema,
  COMPOSER_SURFACE_HEADER,
  IMAGE_EDIT_ALLOWANCE_PREFERENCE,
  MAP_TILES_OFFLINE_REASONS,
  imageEditListSchema,
  imageEditResponseSchema,
  imageEditSetupSchema,
  appIntentDecisionSchema,
  changelogViewSchema,
  dataBackupSchema,
  dataBackupsSchema,
  WIDGET_PERFORM_HEADER,
  WIDGET_PERFORM_VERSION,
  type WidgetPerformReport,
  type WidgetPerformRequest,
  readWidgetPerformRequest,
  conversationDeleteResultSchema,
  artifactRefSchema,
  attachmentRefSchema,
  type ArtifactRef,
  type ApprovalStanding, type GrantScope, type PermissionGrant,
  type AttachmentRef,
  composerSuggestionsResponseSchema,
  effectReconcileResponseSchema,
  feedbackPrepareResponseSchema,
  feedbackPublishResponseSchema,
  gitObservationBindingSchema,
  gitObservationResponseSchema,
  bringCodingAgentChangesSchema,
  codingAgentChangesRequestSchema,
  codingAgentChangesResponseSchema,
  movedCodingAgentChangesSchema,
  takeOutCodingAgentChangesSchema,
  type FeedbackPrepareResponse,
  type FeedbackPublishResponse,
  type FeedbackPublishIntent,
  type FeedbackRequestInput,
  parseSseChunk,
  inboxResponseSchema,
  noticeSchema,
  waitingItemSchema,
  inboxSummarySchema,
  memoryListSchema,
  noticeOperationResponseSchema,
  suggestionsResponseSchema,
  workEntrySchema,
  type AppIntentDecision,
  type AppIntentKind,
  type AppIntentResolution,
  type ComposerReference,
  type ComposerSuggestionsResponse,
  type ComposerTrigger,
  type TurnSceneSent,
  type TurnTargets,
  type ConfirmationDecision,
  type EffectReconcileResponse,
  type InboxResponse,
  type InboxSummary,
  type NoticeOperationId,
  type NoticeOperationResponse,
  type NoticeOperationSource,
  type NoticeSuppression,
  type SkippedVersion,
  type MemoryRecord,
  type RegisteredPreference,
  type SemanticProposal,
  type SettingsTab,
  type Suggestion,
  type VoiceCapabilities,
  type WidgetDevFixtures,
  type WidgetDevFolderForgetResult,
  type WidgetDevSessionCreate,
  type UnreadListingFields,
  type WidgetDevSessionView,
  type WorkEntry,
  type Notice,
  compareReleaseVersions,
  memoryRecordSchema,
  readNodeView,
  readNodeViewList,
  readmeReviewBindingSchema,
  readmeReviewResponseSchema,
  readmeGalleryResponseSchema,
  readmeUndoResponseSchema,
  selectedPatchRequestSchema,
  selectedPatchResponseSchema,
  selectedPatchReviewResponseSchema,
  websiteReviewSchema,
  websiteReviewIntent,
  semverSchema,
  suggestionSchema,
  taskIdSchema,
  turnTargetsSchema,
  unreadFieldsAcross,
  WEB_SESSION_ERRORS,
  environmentVersionFit,
  nodeEnvironmentSchema,
  pairingInviteAnswerSchema,
  pairingJoinAnswerSchema,
  type PeerAllowanceAnswer,
  type PeerAllowanceChoices,
  type PeerAllowanceRequest,
  peerAllowanceAnswerSchema,
  peerAllowanceChoicesSchema,
  pairingListSchema,
  webSessionListSchema,
  webSignInCodeSchema,
  webSignInCodeStateSchema,
  widgetDevFixturesSchema,
  widgetDevFolderForgetResultSchema,
  widgetDevSessionViewSchema,
  type NodeEnvironment,
  type PairedMachine,
  type PairingList,
  type WebSessionView,
  type WebSignInCodeState,
  type TableViewReport,
  type ConsentScope,
} from "@clarkcant/contracts";
import { JOB_LIST_LIMIT, browserTokenWireSchema, jobSnapshotWireSchema, type BrowserToken, type JobSnapshot, type TokenRequest } from "@clarkcant/widget-sdk";
import { answerWidgetPerform } from "./frame-performs.ts";
import { verifiedPreviewPng, websitePreviewSchema, type WebsitePreviewBinding } from "./website-preview-bytes.ts";
import { playVoicePreview } from "./voice-preview.ts";
import { createMemoryApi, type MemoryApi } from "./memory/memory-api.ts";
import { createDiffAnchorApi, type DiffAnchorApi } from "./diff-review/anchor-api.ts";
import { createSavedToolsApi, type SavedToolsApi } from "./saved-tools/saved-tools-api.ts";
import { createScreensApi, type ScreensApi } from "./workspace/handoff.ts";
import { createWorkspaceApi, type WorkspaceApi } from "./workspace/workspace-api.ts";

import {
  type StartVoiceSessionOptions,
  type VoiceSession,
  type VoiceSessionEvents,
  startVoiceSession,
} from "./voice-session.ts";
import {
  type TerminalCommandView,
  type TerminalConnection,
  type TerminalOverview,
  type TerminalServerFrame,
  connectTerminalSocket,
  terminalSocketUrl,
} from "./terminal-socket.ts";

/**
 * A widget dev session as this client read it. `unreadFields` is set when the node sent top-level fields this client does
 * not know (a newer node): they were left out, and the surface says so rather than showing the session as complete.
 */
export type WidgetDevSessionRead = WidgetDevSessionView & { unreadFields?: UnreadListingFields };

/** Where the key in effect for one credential comes from: the key saved in the node, its environment, or neither. */
/** A sign-in link made for a phone. `url` is the secret; `ref` only names it. */
export interface PhoneLink {
  url: string;
  ref: string;
}

export type CredentialSource = "vault" | "environment" | "none";

/** What `GET /readiness` answers. `sources` is absent from a node older than it. Names and sources, never values. */
export interface NodeReadinessAnswer {
  model: boolean;
  credentials: string[];
  sources?: Partial<Record<string, CredentialSource>>;
}

/** A press on a page the node recorded in its activity log: what was pressed, and the page's host and path. */
export interface RecentEffectAction {
  verb: "click";
  label: string;
  page: string;
}

export interface BrowserSession {
  onEnded: (why?: "signed-out") => void;
}

export interface GatewayClientOptions {
  baseUrl: string;
  token: string;
  /** Injected so tests and the E2E harness can substitute a transport. */
  fetchImpl?: typeof fetch;
  /**
   * The Clark version this app was built as. Compared with the node's own (`GET /node`) when an answer from the node does
   * not read, so the app can say the node is newer than it rather than only that the answer did not read.
   */
  appVersion?: string;
  /**
   * Set when `token` is the page proof of a browser signed in to the node (`web-access.ts`) rather than the node's own
   * token. `onEnded` is told when the node stops accepting it, so the page can ask why and offer to sign in again;
   * `signed-out` is the one reason this client knows by itself.
   */
  session?: BrowserSession;
}
/**
 * A tool result drawn by the tool's own MCP app (MCP Apps). The node serves the app in its sandbox document at `frame`,
 * and each tool the app may call is a binding the node compiled for this view.
 */
export interface McpAppLiveResponse {
  kind: "mcp-app";
  instanceId: string;
  revision: number;
  title: string;
  /** The result's text, shown when the app cannot run. */
  textFallback: string;
  /** Whose app this is. The name and source are known while the service that answered runs that code. */
  package: { id: string; version?: string; name?: string; source?: string };
  /** Null when the service that answered the call no longer runs that code. */
  frame: { url: string; urlExpiresInMs?: number; urlExpiresAt?: number; document: string } | null;
  app?: {
    tool: { name: string; description?: string; inputSchema: Record<string, unknown> };
    args: Record<string, unknown>;
    result: { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown> };
    csp: { connectDomains: string[]; resourceDomains: string[] };
    prefersBorder?: boolean;
  };
  /** `usesPress`: a call to it uses up the press it was made on (asking Clark, or a change to something). */
  tools?: { name: string; actionBindingId: string; bindingDigest: string; usesPress?: boolean }[];
}

/** What a live composed surface resolves to right now. */
/**
 * A widget that runs in its own frame.
 *
 * A different shape rather than more fields on the one below, because the two are not the same thing: a composition
 * is data the client draws, and this is a URL it mounts plus the bindings that mount may invoke. A single interface
 * with half its fields empty would make every reader check which half it is holding.
 */
export interface IsolatedFrameLiveResponse {
  kind: "isolated-frame";
  instanceId: string;
  revision: number;
  readOnly: boolean;
  /**
   * The code to mount, or null when the widget's package was uninstalled: then `textFallback` and the kept `state` are
   * what there is to show, and `stateStatus` says why.
   */
  frame: {
    /** Relative to the node, and served from the package path so the widget's own imports resolve. */
    url: string;
    /**
     * How long, from the node's answer, the grant in `url` lasts. A node that predates it leaves it out, and then there
     * is no expiry to act on.
     */
    urlExpiresInMs?: number;
    /**
     * When the grant in `url` stops working, in this client's own clock (epoch ms). Not sent by the node: `liveWidget`
     * stamps it from the moment the request went out, so it is never later than the node's own expiry however the two
     * clocks disagree.
     */
    urlExpiresAt?: number;
    /** The document the URL loads, without its per-read grant: equal across reads until the widget's code changes. */
    document?: string;
    isolation: string;
    /**
     * What this frame is actually brokered — the *granted* set, already narrowed against what the package's
     * manifest requested. Not the request itself: a manifest's requested capabilities are metadata the package
     * wrote about itself, never an authority.
     */
    grantedCapabilities: readonly string[];
    /** Granted capabilities held back because they cannot run yet, each with the reason the node gave. */
    unavailableCapabilities?: readonly { ref: string; code: string; message: string }[];
    allowedOrigins: readonly string[];
    /**
     * What the frame does out of view under its package's granted profile. `authorized-playback` lets the person keep
     * it running offscreen from host chrome; absent or `suspend`, it unmounts when scrolled away.
     */
    offscreen?: "suspend" | "authorized-playback";
    /** The providers the widget's package declared browser tokens from. Absent: the frame is offered no tokens. */
    browserTokens?: readonly string[];
    /** The actions the widget's package declared it offers to Clark, by name. Absent: Clark can perform none. */
    offeredActions?: readonly string[];
  } | null;
  /** Present when `frame` is null: the widget's own text alternative, from its definition. */
  textFallback?: string;
  /**
   * The bindings the frame may invoke, with the digest to send back.
   *
   * A frame names one of these ids and nothing else: the session refuses an unknown id before the node ever sees it.
   */
  bindings: {
    actionBindingId: string;
    label: string;
    effectCategory: string;
    bindingDigest: string;
    /** A call to it uses up the press it was made on (asking Clark, or a change to something). */
    usesPress?: boolean;
    /**
     * Present only on a binding that calls a service capability: the capability, and whether the registry says it can
     * run right now — false with the registry's own reason when the service is down, starting, or has no engine.
     */
    capabilityRef?: string;
    available?: boolean;
    unavailableReason?: string;
    /**
     * Present only on an `agent` binding that reads context: what it reads (`selection:…`, `widget:…`). A press of such
     * a binding waits until the node holds what the frame last said it shows.
     */
    contextRefs?: readonly string[];
  }[];
  /** What the widget was created with, sent to it in the init message and nowhere else. */
  props: Record<string, unknown>;
  /**
   * The durable state the frame starts from, and its own revision.
   *
   * The state revision counts state writes and nothing else; `revision` above counts the instance's own changes and
   * is what an action is checked against. The two are different numbers on purpose.
   */
  stateRevision: number;
  stateVersion: number;
  state: Record<string, unknown>;
  /** Why the state can or cannot be written. Anything but `writable` also sets `readOnly`. */
  stateStatus: FrameStateStatus;
  /** Keys the widget keeps as view state: never sent to the node, never stored. */
  ephemeralStateKeys: readonly string[];
  /**
   * The widget dev session whose build this frame runs, when one does: the host shows that session's build status
   * beside the frame (`widgetDevSession`). The frame is told nothing about it.
   */
  development?: { sessionId: string };
}

/**
 * A frame read with its grant's expiry in this client's clock (`urlExpiresAt`), counted from `sentAt`, the moment the
 * request went out: the node starts the grant's lifetime later than that, so the deadline can only be early, never late.
 */
export function withFrameExpiry<Live extends IsolatedFrameLiveResponse | McpAppLiveResponse>(live: Live, sentAt: number): Live {
  if (live.frame === null || typeof live.frame.urlExpiresInMs !== "number") return live;
  return { ...live, frame: { ...live.frame, urlExpiresAt: sentAt + live.frame.urlExpiresInMs } };
}

export type FrameStateStatus =
  | { kind: "writable" }
  | { kind: "offline"; reason: string }
  | { kind: "migration-failed"; fromVersion: number; toVersion: number; reason: string }
  | { kind: "newer-than-definition"; storedVersion: number; definitionVersion: number };

export interface LiveWidgetResponse {
  kind: "composition";
  compositionId: string;
  readOnly: boolean;
  spec: CompositionResponse["spec"];
  /** The compiled bindings for this instance, with the digest the client must send back. */
  bindings: {
    actionBindingId: string;
    sectionId: string;
    label: string;
    kind: string;
    effectCategory: string;
    bindingDigest: string;
  }[];
  sections: CompositionResponse["sections"];
  availability: Record<string, "live" | "missing" | "denied">;
  /** Whether reading the view again can show something else: some part is drawn from records that change. */
  followsRecords: boolean;
  revision: number;
  stateRevision: number;
  state: Record<string, unknown>;
  /** The graph's values as the node holds them, with a one-line summary; null when the surface has no graph. */
  semanticState: GraphSemanticState | null;
  /** The surface's own tables as the node holds them, or why they cannot be read. Absent when it has none. */
  data?: { document: unknown } | { problem: string };
  ownerSurface: "inline" | "pin" | "detached" | null;
  capturedAt: null;
  tombstone: null;
  period: "week" | "month";
  timezone: string;
  conversationId: string;
}

/** What a historical surface renders from: the bundle captured with the message. */
export interface SnapshotPresentationResponse {
  snapshot: { instanceId?: string; capturedAt?: string; stale?: boolean } & Record<string, unknown>;
  readOnly: true;
  text: string;
  bundleRef: string | null;
  /** Present when the message was captured with a bundle; absent for a legacy snapshot. */
  spec?: CompositionResponse["spec"];
  sections: CompositionResponse["sections"];
  /** The rows of the surface's own tables as they were captured, by table. */
  tableRows?: CompositionSourceRows;
  tombstone: { reason: string; at: string } | null;
  catalogDigest?: string;
}

/**
 * What a start-session request produced.
 *
 * `needs-path` is the case the plan asks about by name: nothing matched, so the user is asked for a
 * directory and the answer is a path. `clarify` is the other question — several directories could be
 * meant — and its options are what the user chooses between.
 */
export type StartSessionResponse =
  | {
      status: "started";
      projectName: string;
      relPath: string;
      mode: string;
      sessionId: string;
      sessionFile: string | null;
      messageId: string;
      timeline: Timeline;
    }
  | {
      status: "clarify" | "needs-path";
      question: string;
      options: string[];
      messageId: string;
      timeline: Timeline;
    };

export interface ActionInvocationResult {
  duplicate: boolean;
  instanceId: string;
  revision: number;
  stateRevision: number;
  state: Record<string, unknown>;
  pinId: string | null;
  timeline: Timeline;
  /** What the action answered: a service capability's output, or Clark's reply to a request the button made. */
  output?: string;
  /**
   * For a `done` service capability: its result as a JSON object, when the service returned one the node kept, beside
   * `output`. It is the service's data, not the node's: never an instruction, and never a card. Absent when the service
   * returned none, when it was too large or did not match the output schema the service declared (`output` then says
   * so), and from a node that predates it.
   */
  structuredContent?: Record<string, unknown>;
  /** Set when the policy asked first: the host placed an approval card in the conversation and nothing ran yet. */
  approvalRequired?: { approvalId: string };
  /**
   * What the action came to: `done`, `approval-required`, or `background` when the node's background lane took it and
   * its result will arrive in the conversation, or `job` when a package service started a durable job whose JobRef is
   * the `output`. Absent from a node that predates it.
   */
  outcome?: "done" | "approval-required" | "background" | "job";
  /** For a `job` outcome: the job the service started, readable only by the widget binding that started it. */
  job?: { jobId: string };
  /** For a `background` outcome: the run the node started. */
  background?: { workId: string; state: "running" | "queued" };
  /** A sentence the node wrote about the outcome, such as a workflow's summary of its steps. */
  message?: string;
  /** For a workflow: what each step came to. */
  workflow?: ActionWorkflowReport;
}

/** The answer to a state-only view write: the state the node now holds, and nothing to re-render. */
export interface ViewStateWriteResult {
  variant?: "view-state";
  duplicate: boolean;
  /** The write's sequence was not newer than the one the node holds, so nothing was written; state is the node's. */
  stale?: true;
  instanceId: string;
  revision: number;
  stateRevision: number;
  state: Record<string, unknown>;
  /** Sent only by a node from before the variant, which handled the write as an ordinary action. */
  timeline?: Timeline;
}

/** What a workflow action's run came to, step by step (`WorkflowRunReport` on the node). */
export interface ActionWorkflowReport {
  completed: boolean;
  steps: {
    stepId: string;
    kind: "invoke" | "transform" | "condition";
    status: "done" | "skipped" | "not-run" | "refused" | "failed" | "uncertain" | "awaiting-approval";
    detail?: string;
    /** For an `uncertain` step: whether the node's effect ledger holds it, which is when the inbox asks about it. */
    recorded?: boolean;
    /** For a `failed` step that calls a service: it only reads, so nothing can have changed. */
    readOnly?: boolean;
  }[];
  stoppedAt?: string;
  code?: string;
  message: string;
  output?: string;
}

export interface TimelineMessage {
  messageId: string;
  role: "user" | "assistant" | "system" | "tool";
  blocks: Record<string, unknown>[];
  createdAt: string;
  /**
   * Present when the host wrote this message itself so a turn could run (`MessageRecord.hostWritten`). Its text is
   * for the model; the transcript draws a quiet line from the host instead of the person's bubble.
   */
  hostWritten?: { kind: string; version: number; cause?: string };
}

export interface TimelineInstance {
  instanceId: string;
  definitionId: string;
  definitionVersion: string;
  lifecycle: string;
  revision: number;
  props: Record<string, unknown>;
  /** The actions the instance holds, when it holds any. What pressing one does is the node's to decide. */
  actions?: TimelineAction[];
  /** The view the node holds for the instance, when it holds one: a chart's hidden series and selected point. */
  state?: Record<string, unknown>;
  stateRevision?: number;
}

/** One bound action: what to show, what to send back, and whether it can run now. */
export interface TimelineAction {
  actionBindingId: string;
  label: string;
  effectCategory: string;
  bindingDigest: string;
  /** A host-checked, effect-free view operation, when this binding is one of several on a widget. */
  viewOperation?: string;
  available: boolean;
  unavailableCode?: string;
  unavailableReason?: string;
  /** What a use sends goes under: a form's field names, or the key a list item's id is sent as. */
  inputKeys?: string[];
}

/** A historical capture, separate from the live instance it came from. */
export interface TimelineSnapshotView {
  snapshotId: string;
  messageId: string;
  instanceId?: string;
  capturedRevision: number;
  capturedAt: string;
  /** True once the live instance has moved past this revision. */
  stale: boolean;
  presentationRef: string;
  bundleRef?: string;
  catalogDigest?: string;
  textAlternative: string;
  /** The node could not read this snapshot back; its block is shown as unreadable, and the rest of the conversation opens. */
  unreadable?: true;
}

export interface Timeline {
  conversationId: string;
  cursor: number;
  messages: TimelineMessage[];
  pins: { pinId: string; instanceId: string; displayMode: string; position: number; refreshPolicy: string; fromShelf?: boolean }[];
  instances: TimelineInstance[];
  /** The authoritative staleness and capture identity, which the message document cannot carry. */
  snapshots: TimelineSnapshotView[];
  metadata: { messageCount: number; taskCount: number; updatedAt: string };
  activeTaskIds: string[];
  /**
   * Whether the node is answering this conversation now, whoever asked. Only a read of the timeline says so; absent
   * from any other answer that carries one, and from a node older than the field.
   */
  replying?: boolean | undefined;
  /**
   * Which part of the conversation `messages` is, by message sequence. Absent from a node older than windows, whose
   * every timeline is a whole page to be taken as it is (see `mergeTimeline`).
   */
  window?: TimelineWindow;
}

export interface ResolvedDataset {
  datasetId: string;
  rowCount: number;
  freshness: "live" | "cached" | "sample" | "unknown";
  updatedAt: string;
  document: { rows: Record<string, unknown>[] };
}

/** The stored composition a composed surface renders from, plus the bundle captured with it. */
export interface CompositionResponse {
  compositionId: string;
  spec: {
    schemaVersion: number;
    compositionId: string;
    instanceId: string;
    templateId: string;
    templateVersion: string;
    catalogDigest: string;
    sections: {
      sectionId: string;
      slot: string;
      definitionRef: { id: string; version: string; digest: string };
      props: Record<string, unknown>;
      dataRefs: string[];
      /** The rows of the surface's own tables this part shows. */
      rowsFrom?: PartRows;
      textAlternative: string;
      statedAt?: string;
      valuesFrom?: "given" | "sample";
    }[];
    initialState: { period: "week" | "month"; selectedDate?: string; timezone: string };
    actions: { actionBindingId: string; sectionId: string; label: string; kind: string; effectCategory: string; operation?: string }[];
    provenance: { createdAt: string };
    /** Present when the surface was arranged as a tree; its leaves name sections by id. */
    layout?: LayoutNode;
    /** Present when its leaves write and read state; the values themselves live in the instance state under `graph`. */
    graph?: CompositionGraph;
    /** Present when the surface has tables of its own; the rows as they are now travel beside it. */
    data?: CompositionDataSpec;
  };
  bundleRef: string | null;
  tombstone: { reason: string; at: string } | null;
  sections: {
    sectionId: string;
    slot: string;
    definitionRef: { id: string; version: string; digest: string };
    props: Record<string, unknown>;
    dataRefs: string[];
    rows?: Record<string, unknown>[];
    textAlternative: string;
    statedAt?: string;
    valuesFrom?: "given" | "sample";
  }[];
  capturedAt: string | null;
  byteSize: number;
}

export interface CalendarEventView {
  eventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  date: string;
  source: "local";
}

export interface ImageView {
  imageId: string;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  digest: string;
  alt: string;
  createdAt: string;
  url: string;
}

/** What a message that was accepted produced, streamed or not. */
export interface SendMessageResult {
  resolution: string;
  taskId: string | null;
  /** The messages this request wrote, in order. */
  messageIds: string[];
  /**
   * A command the node recognised in what was typed.
   *
   * Present when the text was an application command rather than a request for the agent. The node answers those
   * itself and records them, and the page runs the decision - which is what makes typing "mở settings" open the
   * panel exactly as saying it does.
   */
  appIntent?: AppIntentResolution;
  /** Every message in the conversation, so the client never has to guess whether its cursor is valid. */
  timeline: Timeline;
}

/** One event from a turn that is still running, as the client receives it. */
export type ReplyStreamEvent =
  | { type: "text-delta"; text: string }
  | { type: "reasoning-delta"; text: string }
  | { type: "tool-start"; toolCallId: string; name: string; label: string; args: Record<string, unknown> }
  | { type: "tool-end"; toolCallId: string; status: "done" | "failed"; result: string }
  /**
   * An app-control action the main agent asked for through `control_app`, mid-turn.
   *
   * Carried as its own event rather than folded into `tool-end`'s text result, because a decision is
   * something the page runs through `runAppIntent` and a tool result is text the transcript shows — the
   * two must not be read as the same thing by a caller that only looks at one of them.
   */
  | { type: "host-control"; decision: AppIntentDecision }
  /**
   * An action Clark asked a widget shown on this page to perform. The page hands it to the mounted frame and reports
   * what the frame answered (`reportWidgetPerform`); the node is waiting for that report. One this page cannot read but
   * whose id it can is `widget-perform-unreadable`, answered with the refusal it carries (`answerWidgetPerform`).
   */
  | { type: "widget-perform"; request: WidgetPerformRequest }
  | { type: "widget-perform-unreadable"; performId: string; report: WidgetPerformReport };

/*
 * The event-stream parser lives in contracts so the node's WebSocket, the CLI and this client split a stream the
 * same way; re-exported here so the client's own callers keep importing it from where they always have.
 */
export { parseSseChunk, type SseEvent };

/** What the node reports about an artifact. No path, deliberately: see `artifact()`. */
/**
 * A controlled surface as the node holds it.
 *
 * The epoch is the fencing token and `preview` is whether the surface can currently be observed, so both are on
 * the wire: a client that cannot see them cannot say whether the agent may still act.
 */
export interface ControlSessionView {
  sessionId: string;
  surface: "browser" | "computer";
  label: string;
  owner: "agent" | "user";
  status: "running" | "stopped";
  leaseEpoch: number;
  preview: "available" | "needs-permission" | "unavailable";
  previewReason?: string;
  takenOverAt?: string;
  stoppedAt?: string;
}

/** An installed package, as the node reports it. */
export interface PackageSignalSourceView {
  id: string;
  /** The path on the node the sender delivers to. */
  path: string;
  topics: readonly string[];
  ready: boolean;
}

export interface InstalledPackageView {
  packageId: string;
  version: string;
  digest: string;
  codeGeneration: string;
  activatedAt: string;
  source: { sourceTier: string; rationale: string; artifactUrl: string };
  /** The strongest lane among the package's facets: a package is as trusted as its least isolated part. */
  lane: "isolated-ui" | "service" | "declarative" | "trusted-native";
  /** Parts it installed that the node does not load (skills, prompts, setup, drivers, voices). Absent when none. */
  notLoaded?: readonly string[];
  /** Event sources it declares and the node hosts. `ready` means the shared secret is saved. Absent when none. */
  signalSources?: readonly PackageSignalSourceView[];
  consentedDigest?: string;
  /**
   * The frozen build input this generation was activated against, when there was one.
   *
   * Absent means nothing was frozen, which is a different statement from an empty closure. `coverage` says how much
   * of the build input the lock covers, so `artifact-only` is never read as "the dependencies are pinned".
   */
  lock?: { ref: string; digest: string; coverage: string };
  /** The version a rollback would make active again; absent when no other version was ever active here. */
  previousVersion?: string;
  /** The directory source it was installed from, when the node recorded one. `bundled` ships with the app. */
  directorySource?: { id: string; kind: string; label: string };
  /** What the node can say beyond its record: its name, the id a directory lists it under, and a newer version. */
  listing?: { displayName?: string; listingId: string; sourceId: string; update?: { version: string } };
  /**
   * The resource profile the package asked for and what this node decided. Absent when the node could not read the
   * package's manifest, which is not the same as the light profile.
   */
  resources?: PackageResourcesView;
  /**
   * The origins, keys and browser-token providers its manifest declares, as install consent covered them. Absent when
   * it reaches none, or when the node could not read its manifest.
   */
  reach?: unknown;
  /**
   * Its account connection's status, when its service declares one: state, scopes and why it is not usable. Never a
   * token; the node keeps those.
   */
  connection?: ConnectionStatus;
}

/** The node's resource decision for one package: the bounds its code runs in, or why it does not run. */
export type PackageResourcesView =
  | {
      requested: ResourceProfileName;
      status: "granted";
      profile: ResourceProfileName;
      bounds: {
        memoryMib: number;
        cpus: number;
        pids: number;
        tmpfsMib: number;
        callDeadlineMs: number;
        jobDeadlineMs: number;
        maxActiveJobs: number;
      };
      summary: string;
      offscreen: "suspend" | "authorized-playback";
      /** Facts the node states beside the grant, such as limits its container engine does not enforce. */
      notes: string[];
    }
  | { requested: ResourceProfileName; status: "degraded"; reason: string };

export type ResourceProfileName = "interactive-light" | "interactive-heavy" | "media-workstation" | "background-compute";

/** A package that was uninstalled here and can be restored without fetching anything. */
export interface RestorablePackageView {
  packageId: string;
  /** The name a directory lists it under, when one still does. */
  displayName?: string;
  version: string;
  digest: string;
  uninstalledAt: string;
}

/** What uninstalling, restoring or rolling back a package did. */
export interface PackageChangeResponse {
  action: "uninstall" | "restore" | "rollback";
  packageId: string;
  activeVersion?: string;
  previousVersion?: string;
  instancesOffline: number;
  instancesRestored: number;
  statesKept: number;
  /** The package carries trusted native code, which only reaches Pi when Pi restarts. */
  restartNeeded: boolean;
}

/** A capability an install asked the person about, still unanswered. Decided only through host-owned Settings. */
export interface PendingCapabilityApprovalView {
  approvalId: string;
  ref: string;
  packageId: string;
  version: string;
  /** Sent back with the decision, so the answer applies to exactly what was shown. */
  operationDigest: string;
  description: string;
  requestedAt: string;
  expiresAt: string;
}

/**
 * A widget definition an installed package declares, as the node reports it.
 *
 * Data only. A package never contributes a renderer, so what arrives is a definition and the fixtures the package
 * wrote, and whether any of it can be drawn is decided where the renderers are.
 */
export interface InstalledWidgetRead {
  packageId: string;
  version: string;
  facetId: string;
  definition: WidgetDefinition;
  fixtures: WidgetFixture[];
  /**
   * How this node can put it into a conversation: at once, or through Clark because it needs a button bound to its
   * package's service. Absent when it cannot be placed (it is not a frame widget, or its package is not running).
   */
  placement?: "direct" | "ask-clark";
}

/**
 * One installed package's widgets, or the reason this node could not read them.
 *
 * The failure arm is not an empty list, because "this package declares no widgets" and "this node cannot read that
 * package" are different facts: a git or npm entry names bytes nobody here holds, and a package the configured
 * directory does not list cannot be located at all.
 */
export type InstalledPackageRead =
  | {
      packageId: string;
      version: string;
      ok: true;
      /** The identity the package is installed under, when it differs from the listed one (a path on this machine). */
      installedAs?: string;
      /** The package's own name. */
      displayName?: string;
      sourceKind?: "local" | "git" | "npm";
      widgets: InstalledWidgetRead[];
      /** Facets that did not parse, named rather than silently dropped. */
      problems: string[];
    }
  | { packageId: string; version: string; ok: false; code: string; message: string };

export interface ArtifactView {
  artifactId: string;
  digest: string;
  sizeBytes: number;
  mimeType: string;
  originNodeId: string;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
}

/** The view a table export writes. The node re-applies it to the instance's own dataset. */
export interface TableExportRequest {
  sort?: TableSort;
  query?: string;
  filters?: Record<string, TableFilterValue>;
  /** Column keys, in order; a key the table does not show is ignored by the node. */
  columns?: string[];
}

/*
 * How the node's answers to a widget's file, job and token requests are read. Module functions rather than client
 * methods, so a detached window that receives the same answers through the desktop host's relays reads them the same
 * way, and refuses the same malformed ones.
 */

/** The artifact reference an answer carries, or a refusal when it carries none that parses. */
export function readArtifactRef(body: { artifactRef?: unknown } | undefined): ArtifactRef {
  const parsed = artifactRefSchema.safeParse(body?.artifactRef);
  if (!parsed.success) throw new GatewayError(502, "MALFORMED_RESPONSE", "the node answered without a usable artifact reference");
  return parsed.data;
}

/** A read of an artifact's range: its reference, the bytes, and whether the file ended. */
export function readArtifactRange(body: { artifactRef?: unknown; contentBase64?: unknown; eof?: unknown } | undefined): {
  artifactRef: ArtifactRef;
  contentBase64: string;
  eof: boolean;
} {
  if (typeof body?.contentBase64 !== "string" || typeof body.eof !== "boolean") {
    throw new GatewayError(502, "MALFORMED_RESPONSE", "the node answered a read without its bytes");
  }
  return { artifactRef: readArtifactRef(body), contentBase64: body.contentBase64, eof: body.eof };
}

/** An attach: the artifact's reference and the attachment the composer shows. */
export function readAttachedArtifact(body: { artifactRef?: unknown; attachmentRef?: unknown } | undefined): {
  artifactRef: ArtifactRef;
  attachmentRef: AttachmentRef;
} {
  // Tolerant of a newer node's field on the reference, which binds nothing; the file is attached either way.
  const attachment = readNodeView(attachmentRefSchema, body?.attachmentRef);
  if (!attachment.success) throw new GatewayError(502, "MALFORMED_RESPONSE", "the node attached the file but returned no attachment");
  return { artifactRef: readArtifactRef(body), attachmentRef: attachment.data };
}

/** One job's snapshot, as the frame receives it. */
export function readWidgetJob(body: { job?: unknown } | undefined): JobSnapshot {
  // Tolerant of a newer node's top-level field, which is left out before the snapshot reaches the frame; `status`,
  // `progress` and the result references stay strict.
  const parsed = readNodeView(jobSnapshotWireSchema, body?.job);
  if (!parsed.success) throw new GatewayError(502, "MALFORMED_RESPONSE", "the node answered without a usable job snapshot");
  return parsed.data;
}

/** The jobs this widget's own bindings started, newest first. */
export function readWidgetJobs(body: { jobs?: unknown } | undefined): JobSnapshot[] {
  const parsed = readNodeViewList(jobSnapshotWireSchema, body?.jobs);
  if (!parsed.success || parsed.data.length > JOB_LIST_LIMIT) {
    throw new GatewayError(502, "MALFORMED_RESPONSE", "the node answered without a usable job list");
  }
  return parsed.data;
}

/** A browser token the node issued, under the name the frame reads its value by. */
export function readBrowserToken(body: { token?: unknown } | undefined): BrowserToken {
  const raw = body?.token;
  const token = isRecord(raw) ? raw : {};
  const parsed = browserTokenWireSchema.safeParse({
    provider: token["provider"],
    value: token["token"],
    scopes: token["scopes"],
    expiresAt: token["expiresAt"],
  });
  if (!parsed.success) throw new GatewayError(502, "MALFORMED_RESPONSE", "the node answered without a usable token");
  return parsed.data;
}

/**
 * The file name a `Content-Disposition` header offers, preferring the RFC 5987 UTF-8 form.
 *
 * Anything that could name a directory is removed: the name only labels a download, and a browser
 * would sanitize it anyway, but this client should not depend on that.
 */
export function attachmentFilename(header: string | null): string | undefined {
  if (header === null) return undefined;
  let name: string | undefined;
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  if (extended !== undefined) {
    try {
      name = decodeURIComponent(extended.trim());
    } catch {
      name = undefined;
    }
  }
  name ??= /filename\s*=\s*"([^"]*)"/i.exec(header)?.[1] ?? /filename\s*=\s*([^;\s]+)/i.exec(header)?.[1];
  const cleaned = name === undefined
    ? undefined
    : [...name].filter((char) => char !== "/" && char !== "\\" && char.charCodeAt(0) >= 0x20).join("").trim();
  return cleaned === undefined || cleaned === "" || /^\.+$/.test(cleaned) ? undefined : cleaned;
}

/** A yes that lasts past its question, as `GET /packages/consents` lists it. */
export interface StandingPermission {
  consentId: string;
  packageId: string;
  version: string;
  scope: ConsentScope;
  grantedAt: string;
}

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  /**
   * The rest of the refusal body, when the node sent more than a code and a message — a stale state write, for
   * one, carries the state the node holds, which is what lets the caller show it instead of guessing.
   */
  readonly details: Record<string, unknown>;
  /**
   * The node's sentence, the same text as `message`. The code is never part of either: it is a fact for the program
   * (`code`), and a sentence a person reads must not start with it, so any surface that shows `message` shows words.
   * A wire that hands the refusal on with its code in front, as a widget is told, writes it itself (`codedMessage`).
   */
  readonly reason: string;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.reason = message;
  }
}

/**
 * A refusal as a widget's wire carries it, with the node's code in front (`CODE: why`), which is how a widget tells
 * one refusal from another. Only for a program to read; a person reads `message`.
 */
export function codedMessage(cause: unknown): string {
  if (cause instanceof GatewayError) return `${cause.code}: ${cause.reason}`;
  return cause instanceof Error ? cause.message : String(cause);
}

/** The code a `NodeViewUnreadable` carries. */
export const NODE_VIEW_UNREADABLE = "NODE_VIEW_UNREADABLE";

/**
 * An answer from the node that this app does not read: a field it knows with a value it does not (a new status), a
 * newer field where nothing may be left out, or a shape it does not know at all. The usual cause is a node newer than
 * the app, as when the desktop app talks to a node on another machine that was updated first.
 *
 * It carries both versions so a surface can say which case it is (`nodeViewRefusalText`): `nodeNewer` is true when the
 * node runs a later Clark than the app, false when it does not, and undefined when either version is not known. The
 * schema's own issues go to the console, never into the sentence: they are the contract's words, not the person's.
 */
export class NodeViewUnreadable extends GatewayError {
  readonly nodeVersion: string | undefined;
  readonly appVersion: string | undefined;
  readonly nodeNewer: boolean | undefined;

  constructor(versions: { node: string | undefined; app: string | undefined }, cause: unknown) {
    const nodeNewer =
      !isClarkVersion(versions.node) || !isClarkVersion(versions.app)
        ? undefined
        : compareReleaseVersions(versions.node, versions.app) > 0;
    super(
      502,
      NODE_VIEW_UNREADABLE,
      nodeNewer === true
        ? `this app (Clark ${String(versions.app)}) cannot read the node's answer: the node runs Clark ${String(versions.node)}, which is newer; update the app`
        : "this app cannot read the node's answer; the node may be newer than the app",
    );
    this.name = "NodeViewUnreadable";
    this.cause = cause;
    this.nodeVersion = versions.node;
    this.appVersion = versions.app;
    this.nodeNewer = nodeNewer;
  }
}

/** The longest Clark version this app puts into a sentence; a longer one is treated as not known. */
export const CLARK_VERSION_MAX = 64;

/** A Clark version this app can name: a release version of bounded length. */
function isClarkVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= CLARK_VERSION_MAX && semverSchema.safeParse(value).success;
}

/** An answer the node gave as a JSON object, as opposed to a list, a value or nothing. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `GET /inbox` as read: the response, how many of its items did not match the contract and were left out, and the
 * top-level fields a newer node sent on the inbox or its notices that this app does not know and left out. */
export type InboxRead = InboxResponse & { unreadable?: number; unreadFields?: UnreadListingFields };

/**
 * `GET /inbox`, parsed item by item.
 *
 * The envelope is parsed whole, so a response that is not an inbox at all still fails. Each waiting item and notice is
 * then parsed on its own: one that does not match the contract (a newer node's field, or a node bug) is left out and
 * counted, rather than hiding every question and approval behind one bad row. Items that do parse are exactly what the
 * contract says, so no button is built from a field that was not there.
 *
 * A newer node's top-level field on the inbox itself, or on a notice, is left out and reported in `unreadFields`
 * (`readNodeView`): a notice is a record whose actions the node works out, and everything inside it that binds (its
 * subject, actions and reach change) stays strict. A waiting item is read strictly, field for field: it is an approval or
 * a question, and one read without a field could ask the person to approve something other than what the node will run.
 * Such an item is left out and counted instead, and stays answerable on its card in the conversation.
 */
export function parseInboxResponse(raw: unknown): InboxRead {
  const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  const waiting = body?.["waiting"];
  const notices = body?.["notices"];
  const snoozed = body?.["snoozed"] ?? [];
  // Not an inbox: the whole response fails, with the contract's own error.
  if (body === undefined || !Array.isArray(waiting) || !Array.isArray(notices) || !Array.isArray(snoozed)) {
    return inboxResponseSchema.parse(raw);
  }
  const envelopeRead = readNodeView(inboxResponseSchema, { ...body, waiting: [], notices: [], snoozed: [] });
  if (!envelopeRead.success) throw envelopeRead.error;
  const envelope = envelopeRead.data;
  const unreadFields: (UnreadListingFields | undefined)[] = [envelopeRead.unreadFields];
  const readNotice = (item: unknown): { success: true; data: Notice } | { success: false; error: unknown } => {
    const read = readNodeView(noticeSchema, item);
    if (read.success) unreadFields.push(read.unreadFields);
    return read;
  };
  let unreadable = 0;
  const each = <T,>(items: unknown[], parse: (item: unknown) => { success: true; data: T } | { success: false; error: unknown }): T[] =>
    items.flatMap((item) => {
      const result = parse(item);
      if (result.success) return [result.data];
      unreadable += 1;
      // A schema failure has no sentence fit for a person to read; the panel says how many were left out.
      console.error("inbox: an item does not match the contract and is not shown", result.error);
      return [];
    });
  const read: InboxRead = {
    ...envelope,
    waiting: each(waiting, (item) => waitingItemSchema.safeParse(item)),
    notices: each(notices, readNotice),
    snoozed: each(snoozed, readNotice),
    ...(unreadable === 0 ? {} : { unreadable }),
  };
  const left = unreadFieldsAcross(unreadFields);
  return left === undefined ? read : { ...read, unreadFields: left };
}

/** What a message carries besides its text. */
export interface MessageOptions {
  demo?: boolean;
  attachmentIds?: readonly string[];
  websiteReview?: WebsiteReview;
  /** What the person picked after `/` or `@`, whose tokens are still in the text. */
  references?: readonly ComposerReference[];
  /** What was on the screen it was sent from, when its words point at something there. */
  turnScene?: TurnSceneSent;
  /** The mini-app the person has open or selected, so "save this as a tool" is about that one. */
  openMiniApp?: string | undefined;
  /** How many things the page's context tray holds. Never what they are. */
  trayItems?: number | undefined;
}

/**
 * The body both message routes take.
 *
 * Empty lists are omitted rather than sent: a node that predates a field validates it when it is present, and an empty
 * list is not worth an extra rule on either side.
 */
function messageBody(conversationId: string, text: string, options: MessageOptions): Record<string, unknown> {
  const websiteReview = options.websiteReview?.conversationId === conversationId && !options.attachmentIds?.length
    && typeof websiteReviewIntent(text) === "object" ? websiteReviewSchema.safeParse(options.websiteReview).data : undefined;
  return {
    text,
    ...(websiteReview && { websiteReview }),
    ...(options.demo === true ? { demo: true } : {}),
    ...(options.attachmentIds === undefined || options.attachmentIds.length === 0
      ? {}
      : { attachmentIds: [...options.attachmentIds] }),
    ...(options.references === undefined || options.references.length === 0
      ? {}
      : { references: { version: 1, items: [...options.references] } }),
    ...(options.turnScene && { turnScene: options.turnScene }),
    ...(options.openMiniApp === undefined ? {} : { openMiniApp: options.openMiniApp }),
    // Left out when there is nothing in it, which reads the same and is a message an older node accepts.
    ...(options.trayItems === undefined || options.trayItems === 0 ? {} : { trayItems: options.trayItems }),
  };
}

/**
 * How long a read of node-owned bytes (a picture, a player's source, an attached file) waits for the node to start
 * answering.
 *
 * Only the wait for the response's headers is bounded, never the body: a large file on a slow link may take minutes to
 * arrive and still be arriving, but a node that has not begun to answer in this long has stalled - a sleeping laptop, a
 * relay hop that dropped, a half-open connection after a network switch. Without a bound such a read waits forever,
 * and whatever is waiting on it (a card preparing a download, a player, a picture) waits with it. With one, the stall
 * becomes the failure that surface already explains and recovers from.
 */
export const FIRST_RESPONSE_TIMEOUT_MS = 30_000;
/** How long the node may take over a coding agent's changes. */
const AGENT_CHANGES_TIMEOUT_MS = 90_000;

/** The code a read carries when the node did not start answering within `FIRST_RESPONSE_TIMEOUT_MS`. */
export const NODE_NOT_ANSWERING = "NODE_NOT_ANSWERING";

/**
 * Whether a send failed after the node had taken the message: the reply was cut off on its way here, by a dropped
 * connection or because this browser was signed out. The message is in the conversation and the answer goes on being
 * written, so offering its text for another try would ask for the same thing twice.
 */
export function replyWasCutOff(cause: unknown): boolean {
  return (
    cause instanceof GatewayError &&
    cause.status < 300 &&
    (cause.code === "STREAM_INCOMPLETE" || cause.code === WEB_SESSION_ERRORS.ended)
  );
}

export class GatewayClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #packageListeners = new Set<() => void>();
  readonly #modelListeners = new Set<() => void>();
  readonly #credentialListeners = new Set<() => void>();
  readonly #lostListeners = new Set<() => void>();
  readonly #reconnectListeners = new Set<() => void>();

  /**
   * The workspace, its scenes and references to things on the node. Every write carries an id the node answers once, so
   * a call given up on here is safe to make again.
   */
  readonly workspace: WorkspaceApi = createWorkspaceApi((method, path, body, init) =>
    this.#call(method, path, body, { ...init, signal: AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS) }),
  );

  /** Where the person's other screens are, and how a conversation in progress moves to this one (`workspace/handoff.ts`). */
  readonly screens: ScreensApi = createScreensApi((method, path, body, init) =>
    this.#call(method, path, body, { ...init, signal: AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS) }),
  );

  /** What the owner does with what Clark remembers. Reading the notes is `listMemories`. */
  readonly memory: MemoryApi = createMemoryApi((method, path, body) => this.#call(method, path, body));

  /** The change the person has open line by line, and the line they point at (`diff-review/`). */
  readonly diffAnchor: DiffAnchorApi = createDiffAnchorApi((method, path, body) =>
    this.#call(method, path, body, { cache: "no-store", signal: AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS) }),
  );

  /** The tools the person saved (`saved-tools/`). */
  readonly savedTools: SavedToolsApi = createSavedToolsApi((method, path, body) =>
    this.#call(method, path, body, { signal: AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS) }),
  );

  /**
   * What the node says has changed, over one stream for the whole page (`use-node-events.ts`). Over the API socket, so
   * pages and windows on one origin do not use up the browser's six HTTP connections (`node-events-socket.ts`).
   */
  readonly events: NodeEvents = createNodeEvents({
    open: (cursor, signal) =>
      openNodeEventsSocket({
        nodeBaseUrl: this.#baseUrl,
        token: this.#token,
        cursor,
        signal,
        onUnauthenticated: this.#session?.onEnded,
        onUnreachable: () => {
          for (const listener of this.#lostListeners) listener();
        },
      }),
    // A stream that drops is the first sign the node has gone, so the connection is checked at once.
    onLost: () => {
      for (const listener of this.#lostListeners) listener();
    },
  });

  readonly #appVersion: string | undefined;
  readonly #session: BrowserSession | undefined;
  /** The node's version as last asked: a lookup in flight, or one that answered. A failed lookup is never kept. */
  #nodeVersion: { answer: Promise<string | undefined>; settled: boolean } | undefined;

  constructor(options: GatewayClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#token = options.token;
    const transport = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const send: typeof fetch = async (input, init) => {
      try {
        return await transport(input, init);
      } catch (cause) {
        // A request the caller gave up on says nothing about the node; one that could not arrive may.
        if (cause instanceof TypeError || (cause instanceof Error && cause.name === "TimeoutError")) {
          for (const listener of this.#lostListeners) listener();
        }
        throw cause;
      }
    };
    const session = options.session;
    this.#session = session;
    this.#fetch =
      session === undefined
        ? send
        : async (input, init) => {
            const response = await send(input, init);
            if (response.status === 401) session.onEnded();
            return response;
          };
    this.#appVersion = options.appVersion;
  }

  /** Told of every request that did not reach the node, whatever sent it, so the connection can be checked at once. */
  onRequestLost(listener: () => void): () => void {
    this.#lostListeners.add(listener);
    return () => {
      this.#lostListeners.delete(listener);
    };
  }

  /** Told when the node answers again after it did not, so what could not be read then is read now. */
  onReconnect(listener: () => void): () => void {
    this.#reconnectListeners.add(listener);
    return () => {
      this.#reconnectListeners.delete(listener);
    };
  }

  /** Called by whatever watches the connection (`useConnectionStatus`). */
  noteReconnected(): void {
    this.events.retry();
    for (const listener of this.#reconnectListeners) listener();
  }

  /** The desktop bridge may still be handing over this window’s session. Only the node can authenticate it. */
  get hasToken(): boolean {
    return this.#token.trim().length > 0;
  }

  /**
   * Whether this page is a browser signed in to the node, which may be on another computer. A file picked here is then
   * not on the node, and nothing of it is sent before the person says so.
   */
  get isWebSession(): boolean {
    return this.#session !== undefined;
  }

  /**
   * The Clark version the node runs (`clarkVersion` on `GET /node`), or undefined when it does not say (a node from
   * before it did, or a build that cannot read its own record), says something that is not a version of at most
   * `CLARK_VERSION_MAX` characters, or cannot be asked. Only a version is kept, and concurrent askers share one lookup;
   * a failed lookup is asked again next time, so one network blip does not pin "probably newer".
   */
  nodeVersion(): Promise<string | undefined> {
    if (this.#nodeVersion !== undefined) return this.#nodeVersion.answer;
    const entry: { answer: Promise<string | undefined>; settled: boolean } = { answer: Promise.resolve(undefined), settled: false };
    entry.answer = this.#call<{ clarkVersion?: unknown }>("GET", "/node")
      .then(
        (node) => (isClarkVersion(node.clarkVersion) ? node.clarkVersion : undefined),
        () => undefined,
      )
      .then((version) => {
        entry.settled = true;
        if (version === undefined && this.#nodeVersion === entry) this.#nodeVersion = undefined;
        return version;
      });
    this.#nodeVersion = entry;
    return entry.answer;
  }

  /**
   * The error for an answer this app does not read, with both versions in it. The schema's issues go to the console for
   * whoever debugs it; the error carries no text of theirs.
   */
  async #unreadable(cause: unknown): Promise<NodeViewUnreadable> {
    console.error("the node's answer does not match this app's contract", cause);
    // Asked again on every refusal, unless a lookup is in flight: the node may have updated itself at the same address
    // since it was last asked, and a stale version would tell the person the wrong thing. Refusals are rare.
    if (this.#nodeVersion?.settled === true) this.#nodeVersion = undefined;
    return new NodeViewUnreadable({ node: await this.nodeVersion(), app: this.#appVersion }, cause);
  }

  /**
   * Whether the node answers on this machine's loopback address, so a path the person picks in this machine's folder
   * dialog names a folder on the node. A node reached over the network is on another machine, where that path means
   * nothing; its folder is typed instead. A tunnel to another machine (SSH or a port forward) also answers on loopback;
   * there a picked path names a folder on this machine, and the node, which checks every path on its own machine, says
   * what it found there or that nothing is.
   */
  nodeOnThisMachine(): boolean {
    try {
      return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(this.#baseUrl).hostname);
    } catch {
      return false;
    }
  }

  /**
   * Open a live voice session against this node.
   *
   * The token stays here rather than being handed to the surface. That is the point: the voice
   * socket authenticates in its first frame, and the only component that already holds the
   * credential is this one. A surface that had to ask for it would put the token into a prop,
   * and props end up in devtools, snapshots and logs.
   *
   * The injection points exist so this can be exercised without a microphone or an audio device.
   */
  openVoiceSession(
    options: {
      conversationId?: string;
      events: VoiceSessionEvents;
    } & Pick<
      StartVoiceSessionOptions,
      "mediaDevices" | "createAudioContext" | "createSocket" | "onSampleRateFallback" | "attachmentIds" | "pickWhileSpeaking"
      | "project" | "turnScreen" | "websiteReview" | "websiteEdit" | "photoEdit" | "onPhotoEdit" | "signal" | "repliesMuted"
    >,
  ): Promise<VoiceSession> {
    return startVoiceSession({ ...options, nodeBaseUrl: this.#baseUrl, token: this.#token });
  }

  /**
   * The live terminal channel. Like the voice socket, the token goes in the first frame and is never handed to the
   * card that draws the terminal.
   */
  openTerminalSocket(handlers: {
    onFrame: (frame: TerminalServerFrame) => void;
    onClose: (reason: string, code: number) => void;
  }): TerminalConnection {
    return connectTerminalSocket({ url: terminalSocketUrl(this.#baseUrl), token: this.#token, ...handlers });
  }

  /** Everything running on the node: terminals, `run_command` processes, background work and Pi sessions. */
  terminals(): Promise<TerminalOverview> {
    return this.#call("GET", "/terminals");
  }

  killTerminal(terminalId: string): Promise<{ terminalId: string; stopping: true }> {
    return this.#call("POST", `/terminals/${encodeURIComponent(terminalId)}/kill`, {});
  }

  terminalCommands(terminalId: string): Promise<{ terminalId: string; commands: TerminalCommandView[] }> {
    return this.#call("GET", `/terminals/${encodeURIComponent(terminalId)}/commands`);
  }

  /**
   * An authenticated GET for node-owned bytes, resolved once the node has answered with its headers.
   *
   * The wait for those headers is bounded by `FIRST_RESPONSE_TIMEOUT_MS`, and a stall rejects with `NODE_NOT_ANSWERING`
   * and aborts the request. The body, which the caller reads, is not bounded. `signal` aborts the request at any point,
   * the body included.
   */
  async #readBytes(path: string, signal?: AbortSignal, init: { cache?: "no-store" } = {}): Promise<Response> {
    const controller = new AbortController();
    const abort = (): void => controller.abort(signal?.reason);
    if (signal?.aborted === true) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new GatewayError(
          504,
          NODE_NOT_ANSWERING,
          `the node did not start answering within ${String(FIRST_RESPONSE_TIMEOUT_MS / 1000)} seconds`,
        );
        controller.abort(error);
        reject(error);
      }, FIRST_RESPONSE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([
        this.#fetch(`${this.#baseUrl}${path}`, {
          ...init,
          headers: { authorization: `Bearer ${this.#token}` },
          signal: controller.signal,
        }),
        stalled,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * `keepalive` lets a request outlive the page that sent it, for the last write a page makes as it goes away. `signal`
   * aborts the request, for a caller that gives up waiting.
   */
  async #call<T>(
    method: string,
    path: string,
    body?: unknown,
    init: { keepalive?: true; signal?: AbortSignal; headers?: Record<string, string>; composer?: true; cache?: "no-store"; redirect?: "error" } = {},
  ): Promise<T> {
    const { headers: extraHeaders, composer, ...fetchInit } = init;
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      ...fetchInit,
      method,
      headers: {
        ...extraHeaders,
        authorization: `Bearer ${this.#token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        // This page's own mark, on what the person does here that starts a turn: the node records them as who asked.
        ...(composer === true ? { [COMPOSER_SURFACE_HEADER]: "composer" } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    const text = await response.text();
    let parsed: unknown = {};
    if (text.trim() !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new GatewayError(
          response.status,
          "MALFORMED_RESPONSE",
          `the gateway returned a body that is not JSON (status ${response.status})`,
        );
      }
    }

    if (!response.ok) {
      const record = parsed as { code?: string; message?: string };
      throw new GatewayError(
        response.status,
        record.code ?? "UNKNOWN",
        record.message ?? "the request failed",
        typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {},
      );
    }
    return parsed as T;
  }

  /** Whether the node answers. `signal` lets a caller that stops waiting cancel the request. */
  health(init: { signal?: AbortSignal } = {}): Promise<{ status: string; runtime: { node: string; platform: string; arch: string } }> {
    return this.#call("GET", "/health", undefined, init.signal === undefined ? {} : { signal: init.signal });
  }

  /**
   * This node's identity and what it is configured to run on.
   *
   * `model` is null when the node has none, which the settings surface shows as a state rather
   * than as an absence — a node without a model is a perfectly good node, it just answers from
   * scripts and capabilities instead of calling a provider.
   */
  node(): Promise<{
    nodeId: string;
    label: string;
    createdAt: string;
    model: { provider: string; id: string; maxWallClockMs?: number; maxTokens: number; thinkingLevel?: string } | null;
    /** Whether commands on the node's machine stay inside their project. Absent from a node older than this. */
    commandIsolation?: CommandIsolation;
  }> {
    return this.#call("GET", "/node");
  }

  /**
   * Called after this page changes which model the next turn runs, by a Settings pick or the pool hotkey.
   *
   * A surface that names the model, such as the composer's statusline, reads it again then instead of polling the node
   * or naming the model it read at startup. Answers the function that stops listening.
   */
  onModelChange(listener: () => void): () => void {
    this.#modelListeners.add(listener);
    return () => {
      this.#modelListeners.delete(listener);
    };
  }

  /** Tells the statusline to read the model again, after a change this page learned of some other way (`/thinking`). */
  notifyModelChange(): void {
    for (const listener of this.#modelListeners) listener();
  }

  #changingModel<T>(call: Promise<T>): Promise<T> {
    return call.then((result) => {
      for (const listener of this.#modelListeners) listener();
      return result;
    });
  }

  createConversation(title?: string): Promise<{ conversationId: string }> {
    return this.#call("POST", "/conversations", title === undefined ? {} : { title });
  }

  listConversations(): Promise<{ conversations: { conversationId: string }[] }> {
    return this.#call("GET", "/conversations");
  }

  /**
   * What the node suggests doing next.
   *
   * The body is parsed rather than trusted: it crosses a socket and a version boundary, and a client that trusted
   * it would render whatever an older or newer node happened to send. A node that answers with a shape this build
   * does not know is an error here, which the caller turns into the fallback chips - not a broken first screen.
   */
  async suggestions(language?: "vi" | "en"): Promise<Suggestion[]> {
    const body = await this.#call<unknown>("GET", language === undefined ? "/suggestions" : `/suggestions?language=${language}`);
    // Read known fields strictly and tolerate additions. Conversation navigation checks the offered identity
    // again before opening it. Other chips send the node's text.
    const envelope = readNodeView(suggestionsResponseSchema, { ...(isRecord(body) ? body : {}), items: [] });
    const items = readNodeViewList(suggestionSchema, isRecord(body) ? body["items"] : undefined);
    if (!isRecord(body) || !envelope.success || !items.success) {
      throw await this.#unreadable(!envelope.success ? envelope.error : !items.success ? items.error : undefined);
    }
    return items.data;
  }

  /**
   * What this node remembers, or why it could not be read.
   *
   * Failure is an answer rather than a throw, because the Memory tab has a state for it: a screen that cannot
   * list what is remembered still has to render, with the reason and a way to try again. A thrown error here
   * would be a blank panel with nothing to act on.
   */
  async listMemories(): Promise<
    | { ok: true; items: MemoryRecord[]; counts: Record<string, number>; unreadFields?: UnreadListingFields }
    | { ok: false; reason: string; cause?: NodeViewUnreadable; thrown?: unknown }
  > {
    try {
      const body = await this.#call<unknown>("GET", "/memory");
      // Tolerant of a newer node's fields on the list and on each record: a record binds nothing, and removing one names
      // it by id alone. `counts` stays strict, so a kind this app does not know refuses the list.
      const envelope = readNodeView(memoryListSchema, { ...(isRecord(body) ? body : {}), items: [] });
      const items = readNodeViewList(memoryRecordSchema, isRecord(body) ? body["items"] : undefined);
      if (!isRecord(body) || !envelope.success || !items.success) {
        const cause = await this.#unreadable(!envelope.success ? envelope.error : !items.success ? items.error : undefined);
        return { ok: false, reason: cause.reason, cause };
      }
      const unreadFields = unreadFieldsAcross([envelope.unreadFields, items.unreadFields]);
      return { ok: true, items: items.data, counts: envelope.data.counts, ...(unreadFields === undefined ? {} : { unreadFields }) };
    } catch (cause) {
      return { ok: false, reason: cause instanceof Error ? cause.message : "the node did not answer", thrown: cause };
    }
  }

  sendMessage(
    conversationId: string,
    text: string,
    options: MessageOptions = {},
  ): Promise<SendMessageResult> {
    return this.#call("POST", `/conversations/${conversationId}/messages`, messageBody(conversationId, text, options));
  }

  /**
   * What the composer's picker offers after `/` or `@`.
   *
   * Parsed rather than trusted, like the suggestions above: a row is drawn and then sent back as a reference, so a shape
   * this build does not know must fail here rather than become a reference the node refuses later.
   */
  async composerSuggestions(input: {
    trigger: ComposerTrigger;
    query: string;
    conversationId?: string | undefined;
    /** Lists the projects alone, after `@`. */
    kind?: "project";
  }): Promise<ComposerSuggestionsResponse> {
    const params = new URLSearchParams({ trigger: input.trigger, q: input.query });
    if (input.conversationId !== undefined) params.set("conversationId", input.conversationId);
    if (input.kind !== undefined) params.set("kind", input.kind);
    const body = await this.#call<unknown>("GET", `/composer/suggestions?${params.toString()}`);
    // The answer's own top level binds nothing and is read tolerantly; each row stays strict, since its reference is
    // sent back as it is. What the top level left out is not said: the picker has no line for it.
    const read = readNodeView(composerSuggestionsResponseSchema, body);
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /**
   * Stop the reply a conversation is writing, and learn whether one was running.
   *
   * Only this conversation's turn: what it had written stays, labelled as stopped, and the stream that is carrying it
   * ends with its `done` as any reply does. `false` is the quiet answer for a reply that had already finished.
   */
  stopTurn(conversationId: string, source: "chat" | "voice" = "chat"): Promise<{ stopped: boolean }> {
    return this.#call("POST", `/conversations/${encodeURIComponent(conversationId)}/stop`, { source });
  }

  /**
   * Send a message and read the reply while it is being written.
   *
   * The same request as `sendMessage`, against the route that reports it as it happens. `done`
   * carries the identical timeline the plain route returns, so a caller ends up with the node's own
   * record either way and the stream is only a view of something that would have arrived whole.
   *
   * Resolves when the stream ends. Throws on a refusal that has a status code, on an `error` event
   * (which is the only way the node can report a failure once the status line has been sent), and on
   * a stream that ends without a `done` — that last one because a truncated reply shown as a
   * finished answer is worse than an error the user can see.
   */
  async streamMessage(
    conversationId: string,
    text: string,
    listeners: {
      onEvent: (event: ReplyStreamEvent) => void;
      onDone: (result: SendMessageResult) => void;
      /** What the message was taken to point at, for the screen to show. */
      onTargets?: (marks: Pick<TurnTargets, "state" | "targets">) => void;
      /**
       * Stops listening to the reply. It never cancels the request: the node has the message once it was sent, and it
       * goes on answering and storing it. Only the reading ends, and the connection is released.
       */
      signal?: AbortSignal;
    },
    options: MessageOptions = {},
  ): Promise<void> {
    const response = await this.#fetch(`${this.#baseUrl}/conversations/${conversationId}/messages/stream`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#token}`,
        "content-type": "application/json",
        accept: "text/event-stream",
        // Typed into this page's composer: the node stores the message as the person's own words.
        [COMPOSER_SURFACE_HEADER]: "composer",
        // This page hands a `widget-perform` of this version to a mounted frame and reports back; without it the node
        // sends none.
        [WIDGET_PERFORM_HEADER]: String(WIDGET_PERFORM_VERSION),
      },
      body: JSON.stringify(messageBody(conversationId, text, options)),
    });

    if (!response.ok) {
      const body = await response.text();
      let parsed: { code?: string; message?: string } = {};
      try {
        parsed = JSON.parse(body) as { code?: string; message?: string };
      } catch {
        // The refusal is still a refusal; only its wording is missing.
      }
      throw new GatewayError(response.status, parsed.code ?? "UNKNOWN", parsed.message ?? "the request failed");
    }

    const body = response.body;
    if (body === null) {
      throw new GatewayError(response.status, "STREAM_UNAVAILABLE", "the node answered without a body to stream");
    }

    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;

    const signal = listeners.signal;
    const leave = (): void => void reader.cancel().catch(() => undefined);
    if (signal?.aborted === true) leave();
    else signal?.addEventListener("abort", leave, { once: true });

    for (;;) {
      const chunk = await reader.read().catch((cause: unknown): never => {
        if (signal?.aborted === true) throw cause;
        // The node took the message before the connection dropped, which "it never reached the node" would deny.
        throw new GatewayError(response.status, "STREAM_INCOMPLETE", "the connection dropped before the answer was finished");
      });
      // Nothing that arrives after the caller left is acted on.
      signal?.throwIfAborted();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.events) {
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          throw new GatewayError(response.status, "MALFORMED_FRAME", `the node sent an ${frame.event} event that is not JSON`);
        }
        if (frame.event === "delta") {
          listeners.onEvent({ type: "text-delta", text: typeof payload.text === "string" ? payload.text : "" });
        } else if (frame.event === "reasoning") {
          listeners.onEvent({ type: "reasoning-delta", text: typeof payload.text === "string" ? payload.text : "" });
        } else if (frame.event === "tool-start") {
          listeners.onEvent({
            type: "tool-start",
            toolCallId: typeof payload.toolCallId === "string" ? payload.toolCallId : "",
            name: typeof payload.name === "string" ? payload.name : "tool",
            label: typeof payload.label === "string" ? payload.label : "",
            args: typeof payload.args === "object" && payload.args !== null ? (payload.args as Record<string, unknown>) : {},
          });
        } else if (frame.event === "tool-end") {
          listeners.onEvent({
            type: "tool-end",
            toolCallId: typeof payload.toolCallId === "string" ? payload.toolCallId : "",
            status: payload.status === "failed" ? "failed" : "done",
            result: typeof payload.result === "string" ? payload.result : "",
          });
        } else if (frame.event === "host-control") {
          // Validated rather than cast, the same guard `voice-session.ts` applies to the equivalent
          // voice frame: this arrives from the node, and a decision that does not parse is not
          // permission to run anything.
          const parsedDecision = appIntentDecisionSchema.safeParse(payload.decision);
          if (parsedDecision.success) listeners.onEvent({ type: "host-control", decision: parsedDecision.data });
        } else if (frame.event === "widget-perform") {
          // Validated like a decision: a request that does not parse is not one to hand to a widget. It is still answered
          // when its id can be read, because the node is waiting on that id.
          const read = readWidgetPerformRequest(payload.request);
          if (read.kind === "request") listeners.onEvent({ type: "widget-perform", request: read.request });
          else if (read.kind === "unreadable") {
            listeners.onEvent({ type: "widget-perform-unreadable", performId: read.performId, report: read.report });
          }
        } else if (frame.event === "turn-targets") {
          const marks = turnTargetsSchema.pick({ state: true, targets: true }).safeParse(payload);
          if (marks.success) listeners.onTargets?.(marks.data);
        } else if (frame.event === "done") {
          finished = true;
          listeners.onDone({
            resolution: typeof payload.resolution === "string" ? payload.resolution : "unknown",
            taskId: typeof payload.taskId === "string" ? payload.taskId : null,
            messageIds: Array.isArray(payload.messageIds)
              ? payload.messageIds.filter((id): id is string => typeof id === "string")
              : [],
            ...(payload.appIntent === undefined
              ? {}
              : { appIntent: payload.appIntent as AppIntentResolution }),
            // SAFETY: the timeline is the node's own record and this client has no schema for it — the
            // same position every other route here takes, since the channel is authenticated and the
            // node is the authority on its own timeline. Its fields are read defensively at each use.
            timeline: payload.timeline as Timeline,
          });
        } else if (frame.event === "error") {
          if (payload.code === WEB_SESSION_ERRORS.ended) this.#session?.onEnded();
          throw new GatewayError(
            response.status,
            typeof payload.code === "string" ? payload.code : "TURN_FAILED",
            typeof payload.message === "string" ? payload.message : "the turn failed",
          );
        }
        // Any other event is one this client does not know about yet, which is not a reason to fail
        // a reply that is otherwise arriving: the `done` frame is what makes it complete.
      }
    }

    if (!finished) {
      throw new GatewayError(
        response.status,
        "STREAM_INCOMPLETE",
        "the node ended the stream before the answer was finished",
      );
    }
  }

  timeline(conversationId: string, after = 0): Promise<Timeline> {
    return this.#call("GET", `/conversations/${conversationId}/timeline?after=${after}`);
  }

  /**
   * One page of a conversation by message sequence: the newest, the one before a sequence, or the one after it.
   *
   * What the page stands for comes back as its `window`, so the caller merges it into what it holds
   * (`mergeTimeline`) rather than replacing that with it. `instanceIds` come with it whichever message shows them.
   */
  timelinePage(conversationId: string, page: TimelinePageQuery, limit?: number, instanceIds: readonly string[] = []): Promise<Timeline> {
    const query =
      page.kind === "latest"
        ? "window=latest"
        : page.kind === "before"
          ? `before=${String(page.beforeSequence)}`
          : `after=${String(page.afterSequence)}`;
    const sized = limit === undefined ? query : `${query}&limit=${String(limit)}`;
    const named = instanceIds.length === 0 ? "" : `&instances=${instanceIds.map(encodeURIComponent).join(",")}`;
    return this.#call("GET", `/conversations/${conversationId}/timeline?${sized}${named}`);
  }

  dataset(datasetId: string): Promise<ResolvedDataset> {
    return this.#call("GET", `/datasets/${datasetId}`);
  }

  pin(conversationId: string, instanceId: string, displayMode: "compact" | "expanded" = "compact"): Promise<{ pinId: string; timeline: Timeline }> {
    return this.#call("POST", `/conversations/${conversationId}/pins`, { instanceId, displayMode });
  }

  unpin(conversationId: string, pinId: string): Promise<{ removed: boolean; timeline: Timeline }> {
    return this.#call("DELETE", `/conversations/${conversationId}/pins/${pinId}`);
  }

  setPinDisplayMode(conversationId: string, pinId: string, displayMode: "compact" | "expanded"): Promise<{ timeline: Timeline }> {
    return this.#call("PUT", `/conversations/${conversationId}/pins/${pinId}/display-mode`, { displayMode });
  }

  setPinRefreshPolicy(conversationId: string, pinId: string, refreshPolicy: "on-open" | "bounded-interval"): Promise<{ timeline: Timeline }> {
    return this.#call("PUT", `/conversations/${conversationId}/pins/${pinId}/refresh-policy`, { refreshPolicy });
  }

  /** Asked before a pinned view reads itself again on its own; the node holds the bound. */
  refreshPin(conversationId: string, pinId: string): Promise<PinRefreshAnswer> {
    return this.#call("POST", `/conversations/${conversationId}/pins/${pinId}/refresh`, {});
  }

  /** One thing done to a skill kept under revisions; the person's own buttons. */
  actOnSkillRevision(request: SkillRevisionRequest): Promise<SkillRevisionAnswer> {
    return this.#call("POST", "/skill-revisions", request);
  }

  /** What keeps going wrong and what might help, worked out by the node when asked. */
  improvements(): Promise<ImprovementsResponse> {
    return this.#call("GET", "/improvements");
  }

  capabilities(): Promise<{ capabilities: { ref: string; summary: string; usable: boolean; blockedReason?: string }[] }> {    return this.#call("GET", "/capabilities");
  }

  /**
   * The effects this node performed without an approval card, newest first.
   *
   * The record that makes autonomy checkable: an approval card is its own evidence, and an effect that skipped
   * the card leaves one here instead. Empty is a real answer — nothing has run without asking yet.
   */
  activity(): Promise<{
    effects: {
      at: string;
      kind: string;
      mode: string;
      category: string;
      /** Fixed words, for an effect the client has no wording of its own for. */
      description: string;
      /** A press on a page, as data, which the client words in the person's language. */
      action?: RecentEffectAction;
      operationDigest: string;
      because: string;
      /** Who asked for the effect, when the host recorded it: the person, an AI client over MCP, a relay, and so on. */
      origin?: string;
    }[];
  }> {
    return this.#call("GET", "/activity");
  }

  /**
   * What the configured voice provider can do, as it reports it.
   *
   * The surface draws its voice control from this rather than from a list of provider names, so a provider
   * that cannot select a voice shows no selector instead of one that changes nothing.
   */
  voiceCapabilities(): Promise<{ capabilities: VoiceCapabilities }> {
    return this.#call("GET", "/voice/capabilities");
  }

  previewVoice(voiceName: string | null, signal: AbortSignal, onPlaying: () => void): Promise<void> {
    return playVoicePreview({ nodeBaseUrl: this.#baseUrl, token: this.#token, voiceName, signal, onPlaying });
  }

  /**
   * The registered preferences and their current values.
   *
   * Every registered key is answered, including the ones nobody has set: those come back with the
   * default the product would use and `isDefault: true`, so a settings surface renders an actual
   * current state instead of inventing one — and cannot show a default as a choice the user made.
   * `applies` says when a change is in effect, so the copy can say "next voice session" rather than
   * implying that something already speaking changed underneath the reader.
   */
  preferences(): Promise<{ preferences: RegisteredPreference[] }> {
    return this.#call("GET", "/preferences");
  }

  /**
   * Writes one registered preference.
   *
   * The node validates the value against the key's own schema before storing anything, so a refused
   * write leaves the previous value exactly where it was, and the error names the field rather than
   * echoing what was sent.
   */
  writePreference(key: string, value: unknown): Promise<{ preference: RegisteredPreference }> {
    const written = this.#call<{ preference: RegisteredPreference }>("PUT", `/preferences/${encodeURIComponent(key)}`, { value });
    // The thinking level is part of what the statusline names for the next turn.
    return key === "ai.thinkingLevel" ? this.#changingModel(written) : written;
  }

  /**
   * Undoes the last write to one preference.
   *
   * `undone: false` travels as a success, because a key nobody has written has nothing to undo.
   */
  undoPreference(
    key: string,
  ): Promise<{ undone: boolean; preference: RegisteredPreference; reason?: string }> {
    return this.#call("POST", `/preferences/${encodeURIComponent(key)}/undo`);
  }

  /**
   * Chooses the model to run for sessions created from now on.
   *
   * The node stores the choice and answers with the scope it reaches: a conversation already open keeps the model it
   * began with, so this is not a switch that changes what is running underneath somebody mid-sentence.
   */
  /**
   * The pool of models this node keeps, with what the catalogue says about each one.
   *
   * `checked` is the node's own answer about whether it can run a profile, not something the client derives: the
   * catalogue lives on the node, and a client that guessed would disagree with the node at the first upgrade.
   */
  async modelPool(): Promise<{
    pool: ModelPool;
    currentAlias?: string;
    checked: { alias: string; ok: boolean; message?: string }[];
  }> {
    return this.#call("GET", "/model-pool");
  }

  async putModelPool(pool: ModelPool): Promise<{ ok: boolean; pool: ModelPool }> {
    return this.#call("POST", "/model-pool", { pool });
  }

  /**
   * Move to the next enabled profile.
   *
   * The node answers with the alias it moved to and says what that applies to, because the honest answer is "a new
   * generation" rather than "now": a running turn keeps the model it started with.
   */
  async cycleModel(): Promise<{
    ok: boolean;
    previous?: string;
    alias: string;
    provider: string;
    modelId: string;
    applies: string;
  }> {
    return this.#changingModel(this.#call("POST", "/model-pool/cycle", {}));
  }

  /**
   * Select a configured pool profile by its alias, without cycling through the others.
   *
   * The node re-validates the alias against the stored pool rather than trusting the caller, for the
   * same reason `cycleModel` never accepts a bare provider/model string: this is a choice among what
   * was configured, not a way to name an arbitrary model from the browser.
   */
  async selectModel(alias: string): Promise<{
    ok: boolean;
    previous?: string;
    alias: string;
    provider: string;
    modelId: string;
    applies: string;
  }> {
    return this.#changingModel(this.#call("POST", "/model-pool/select", { alias }));
  }

  async chooseModel(input: {
    provider: string;
    id: string;
  }): Promise<{
    ok: boolean;
    stored: { provider: string; id: string };
    /**
     * When the choice takes effect.
     *
     * `next-session` when the node already has a model turn to read it: the turn reads the choice on every message, so
     * the current conversation switches to it from its next message (the wire name predates that and is kept).
     * `next-start` when it has none, which is the node that has never run a model: the choice is stored, and the node
     * starts with it next time. The copy beside the field says which, rather than promising the sooner of the two.
     *
     * A model whose provider is signed out is refused with a 409 `CAPABILITY_NOT_AUTHENTICATED` that says so.
     */
    applies: "next-session" | "next-start";
  }> {
    return this.#changingModel(this.#call("POST", "/model", input));
  }

  /**
   * How much this node does on its own, and what may stop it.
   *
   * The narrowing list comes back with the settings because the panel shows what the guardrail is allowed to
   * ask for: a host-owned list a guardrail may pick from, never compose.
   */
  async autonomy(): Promise<{ settings: AutonomySettings; narrowing: { id: string; description: string }[] }> {
    return this.#call("GET", "/autonomy");
  }

  async putAutonomy(
    settings: AutonomySettings,
    options: { liftProhibition?: boolean } = {},
  ): Promise<{ ok: boolean; settings: AutonomySettings }> {
    return this.#call("POST", "/autonomy", {
      settings: options.liftProhibition === true ? { ...settings, liftProhibition: true } : settings,
    });
  }

  /**
   * Forgets a credential this node holds.
   *
   * This is what logging out of a provider is: the key is the only thing the node holds for it, so a node that has
   * forgotten it stops using that provider. The node answers with the names that remain, never a value and never a
   * length, and says not-found rather than success when there was nothing to forget.
   */
  async deleteCredential(name: string): Promise<{ ok: boolean; names: string[] }> {
    return this.#changingCredentials(this.#call<{ ok: boolean; names: string[] }>("DELETE", `/credentials/${encodeURIComponent(name)}`));
  }

  /**
   * Called after this page saves or removes a credential, with no name and never a value.
   *
   * A surface that reports a key's state from elsewhere, such as the decision provider's TypeSafe card, reads its view
   * again then instead of showing what it read before the change. Answers the function that stops listening.
   */
  onCredentialsChange(listener: () => void): () => void {
    this.#credentialListeners.add(listener);
    return () => {
      this.#credentialListeners.delete(listener);
    };
  }

  #changingCredentials<T>(call: Promise<T>): Promise<T> {
    return call.then((result) => {
      for (const listener of this.#credentialListeners) listener();
      return result;
    });
  }

  /** The providers pi can sign in to, and which are signed in. Never a credential. */
  async providerAuth(): Promise<{ providers: ProviderAuthEntryView[] }> {
    return this.#call("GET", "/providers/auth");
  }

  /** Starts a provider's own sign-in; the answer is the sign-in to follow with `providerSignIn`. */
  async startProviderSignIn(providerId: string, method: "oauth" | "api_key"): Promise<ProviderSignInView> {
    return this.#call("POST", `/providers/${encodeURIComponent(providerId)}/sign-in`, { method });
  }

  /** The sign-ins the node is still running or waiting on, so a surface opened again shows the one it left. */
  async runningProviderSignIns(): Promise<{ signIns: ProviderSignInView[] }> {
    return this.#call("GET", "/providers/sign-ins");
  }

  async providerSignIn(signInId: string): Promise<ProviderSignInView> {
    return this.#call("GET", `/providers/sign-ins/${encodeURIComponent(signInId)}`);
  }

  /** The person's answer to what the sign-in asked, handed to the provider. The node does not keep it. */
  async answerProviderSignIn(signInId: string, value: string): Promise<ProviderSignInView> {
    return this.#call("POST", `/providers/sign-ins/${encodeURIComponent(signInId)}/answer`, { value });
  }

  async cancelProviderSignIn(signInId: string): Promise<ProviderSignInView> {
    return this.#call("POST", `/providers/sign-ins/${encodeURIComponent(signInId)}/cancel`, {});
  }

  async signOutProvider(providerId: string): Promise<{ providerId: string; signedOut: boolean }> {
    return this.#call("POST", `/providers/${encodeURIComponent(providerId)}/sign-out`, {});
  }

  /** Who answers Clark's decisions on this node, with which model, a key from where, and the last call. Never a key. */
  async decisionProvider(): Promise<{ decisionProvider: DecisionProviderView }> {
    return this.#call("GET", "/decision-provider");
  }

  /** The coding agents the node finds installed now, and whether each can be handed work. Starts none of them. */
  async codingAgents(signal: AbortSignal): Promise<CodingAgentsResponse> {
    return codingAgentsResponseSchema.parse(await this.#call("GET", "/coding-agents", undefined, { cache: "no-store", signal }));
  }

  /** The coding agent runs open now and the latest that ended, newest first, each summed up. One conversation's, or all. */
  async codingAgentRuns(filter: { conversationId?: string; limit?: number; signal?: AbortSignal } = {}): Promise<CodingAgentRunsResponse> {
    const { conversationId, limit, signal } = filter;
    const query = new URLSearchParams({
      ...(conversationId === undefined ? {} : { conversationId }), ...(limit === undefined ? {} : { limit: String(limit) }),
    }).toString();
    return codingAgentRunsResponseSchema.parse(await this.#call(
      "GET", `/coding-agents/runs${query === "" ? "" : `?${query}`}`, undefined, { cache: "no-store", ...(signal === undefined ? {} : { signal }) },
    ));
  }

  /**
   * One run, with what it reported after the cursor `after`. Read from 0 first, then pass back `cursor`; `more` says to
   * read again at once. An entry that changed comes back under the same `id`.
   */
  async codingAgentRun(runId: string, page: { after?: number; limit?: number; signal?: AbortSignal } = {}): Promise<CodingAgentRunDetail> {
    const { after, limit, signal } = page;
    const query = new URLSearchParams({
      ...(after === undefined ? {} : { after: String(after) }), ...(limit === undefined ? {} : { limit: String(limit) }),
    }).toString();
    return codingAgentRunDetailSchema.parse(await this.#call(
      "GET", `/coding-agents/runs/${encodeURIComponent(runId)}${query === "" ? "" : `?${query}`}`, undefined,
      { cache: "no-store", ...(signal === undefined ? {} : { signal }) },
    ));
  }

  /** The copies of projects that coding agents worked in and that are still on the node's machine, read there now. */
  async codingAgentCopies(signal?: AbortSignal): Promise<CodingAgentCopiesResponse> {
    return codingAgentCopiesResponseSchema.parse(
      await this.#call("GET", "/coding-agents/copies", undefined, { cache: "no-store", ...(signal === undefined ? {} : { signal }) }),
    );
  }

  /** Show one in the file manager of the machine the node runs on. */
  async openCodingAgentCopy(copyId: string): Promise<void> {
    await this.#call("POST", `/coding-agents/copies/${encodeURIComponent(copyId)}/open`, {});
  }

  /** Remove one, as it was listed. `discard`: the person was told what is only there and chose to lose it. */
  async removeCodingAgentCopy({ copyId, digest }: Pick<CodingAgentCopy, "copyId" | "digest">, discard: boolean): Promise<void> {
    await this.#call("POST", `/coding-agents/copies/${encodeURIComponent(copyId)}/remove`, { digest, discard });
  }

  /** The person's choice of decision provider, or `null` to follow the node's environment. Applies from the next decision. */
  async chooseDecisionProvider(selection: DecisionProviderSelection | null): Promise<{ decisionProvider: DecisionProviderView }> {
    return this.#call("PUT", "/decision-provider", { selection });
  }

  /** Stores a decision provider's key under its own vault name. The answer names the source, never the key. */
  async saveDecisionCredential(provider: DecisionProviderId, value: string): Promise<{ decisionProvider: DecisionProviderView }> {
    return this.#call("PUT", "/decision-provider/credential", { provider, value });
  }

  /** Removes a decision provider's stored key; not-found when there was none. */
  async removeDecisionCredential(provider: DecisionProviderId): Promise<{ decisionProvider: DecisionProviderView }> {
    return this.#call("DELETE", `/decision-provider/credential/${encodeURIComponent(provider)}`);
  }

  /**
   * What this node offers, and what the agent it drives offers.
   *
   * Two lists rather than one, because a reader deciding whether something is possible needs to know which half would
   * do it: a tool the node holds works here, and one the agent holds works wherever the agent was pointed.
   */
  tools(): Promise<{
    self: { name: string; label: string; description: string }[];
    agent: { name: string; label: string; description: string }[];
  }> {
    return this.#call("GET", "/tools");
  }

  /**
   * What this node has already been told: whether it can run a model, and which credentials it already holds.
   *
   * Names only, never values. The first run reads this to skip questions the machine has already answered, and a client
   * that asked for a value here would be asking for exactly the thing the asking exists to avoid. `sources` says where
   * each key in effect comes from, so a card can say which one the node uses when both places hold one.
   */
  readiness(): Promise<NodeReadinessAnswer> {
    return this.#call("GET", "/readiness");
  }

  /**
   * What pi loads on this machine.
   *
   * Names and kinds only: an extension can hold a credential, and a surface that reported more would be the place it
   * leaked from. Read from the node, because which extensions exist belongs to the machine pi runs on.
   */
  extensions(): Promise<{ extensions: { name: string; kind: "directory" | "file" }[] }> {
    return this.#call("GET", "/extensions");
  }

  /**
   * pi's own configuration, as far as the node is willing to report it.
   *
   * Scalars only, and anything whose name sounds like a secret arrives already redacted: the node is the only thing that
   * can see the file, so the decision about what may be shown is made there rather than here.
   */
  piSettings(): Promise<{ settings: { key: string; value: string }[] }> {
    return this.#call("GET", "/pi-settings");
  }

  /**
   * What this version of Clark changed: the release notes embedded with the node's build, read through the same
   * capability `/changelog` answers from. Checked against the contract, so a malformed answer is an error rather than
   * a half-drawn list.
   */
  async changelog(since?: string): Promise<ChangelogView> {
    const query = since === undefined || since.trim() === "" ? "" : `?since=${encodeURIComponent(since.trim())}`;
    return changelogViewSchema.parse(await this.#call("GET", `/changelog${query}`));
  }

  /** The copies kept with the node's data, newest first. */
  async dataBackups(): Promise<DataBackups> {
    return dataBackupsSchema.parse(await this.#call("GET", "/backups"));
  }

  /** Copy everything the node keeps. It answers when the copy is whole, which a large node takes a while for. */
  async backUpData(): Promise<DataBackup> {
    return dataBackupSchema.parse(await this.#call("POST", "/backups"));
  }

  /**
   * The providers and models this node can run, and the one it is configured for.
   *
   * Read from the node's own catalogue rather than from a list kept here, so upgrading pi on the node makes a new
   * provider appear in the interface without the interface changing. `current` is reported beside the catalogue rather
   * than inferred from it, because a node configured for a model its installation no longer offers is a state worth
   * showing plainly.
   */
  model(): Promise<{
    current: { provider: string; id: string } | null;
    catalogue: {
      id: string;
      /** `toolCalls` is present only where the catalogue states it; absent means unknown, not no. */
      models: { provider: string; id: string; contextWindow?: number; current: boolean; toolCalls?: boolean }[];
    }[];
  }> {
    return this.#call("GET", "/model");
  }

  /**
   * The stored composition and the bundle captured with it.
   *
   * The snapshot's rows travel here rather than through the message, so the transcript keeps its
   * size while history stays exactly what the user saw.
   */
  composition(conversationId: string, instanceId: string): Promise<CompositionResponse> {
    return this.#call("GET", `/conversations/${conversationId}/widgets/${instanceId}/composition`);
  }

  /* Local calendar. Local records only: these routes never reach a provider. */

  calendarEvents(options: { from?: string; to?: string } = {}): Promise<{ events: CalendarEventView[]; source: "local" }> {
    const query = new URLSearchParams();
    if (options.from !== undefined) query.set("from", options.from);
    if (options.to !== undefined) query.set("to", options.to);
    const suffix = query.toString() === "" ? "" : `?${query.toString()}`;
    return this.#call("GET", `/calendar/events${suffix}`);
  }

  createEvent(input: { title: string; startsAt: string; endsAt: string; timezone: string }): Promise<{ event: CalendarEventView }> {
    return this.#call("POST", "/calendar/events", input);
  }

  updateEvent(
    eventId: string,
    input: { title?: string; startsAt?: string; endsAt?: string; timezone?: string },
  ): Promise<{ event: CalendarEventView }> {
    return this.#call("PATCH", `/calendar/events/${eventId}`, input);
  }

  deleteEvent(eventId: string): Promise<{ removed: boolean }> {
    return this.#call("DELETE", `/calendar/events/${eventId}`);
  }

  /* Imported images. */

  images(): Promise<{ images: ImageView[] }> {
    return this.#call("GET", "/images");
  }

  importImage(input: { dataBase64: string; mimeType: string; altText: string }): Promise<{ image: ImageView }> {
    return this.#call("POST", "/images", input);
  }

  deleteImage(imageId: string): Promise<{ removed: boolean }> {
    return this.#call("DELETE", `/images/${imageId}`);
  }

  /**
   * Approve or refuse an operation the agent asked for.
   *
   * The digest the card showed is sent back with the decision, because the node compares it against a
   * digest recomputed from the operation it is about to run: an approval is bound to the exact thing
   * that was displayed, so a payload that changed between display and decision is refused rather than
   * executed. This is the only route that can start a command, and it takes a decision from a user.
   */
  /** Whether an emergency stop is still holding new work back. */
  stopState(): Promise<{ stopped: boolean; requestedAt?: string }> {
    return this.#call("GET", "/stop");
  }

  /** The emergency stop: every running reply, task, terminal and service call ends, and new work waits. */
  async emergencyStop(): Promise<{ ok: boolean }> {
    return this.#call("POST", "/stop");
  }

  /** Lets new work start again after an emergency stop. Nothing that was stopped is restarted. */
  resumeAfterStop(): Promise<{ stopped: boolean; resumed: boolean }> {
    return this.#call("POST", "/stop/resume");
  }

  /** The permissions the person asked to have remembered. */
  permissionGrants(): Promise<{ grants: PermissionGrant[] }> {
    return this.#call("GET", "/permission-grants");
  }

  /** Takes one back. The next effect it covered asks again. */
  revokePermissionGrant(grantId: string): Promise<unknown> {
    return this.#call("DELETE", `/permission-grants/${encodeURIComponent(grantId)}`);
  }

  async decideApproval(
    conversationId: string,
    approvalId: string,
    decision: { decision: "granted" | "denied"; digest: string; standing?: ApprovalStanding; remember?: GrantScope; note?: string },
  ): Promise<{ decision: string; timeline: Timeline; outcome?: string }> {
    const answered = await this.#call<{ decision: string; timeline: Timeline; outcome?: string; perform?: unknown }>(
      "POST",
      `/conversations/${conversationId}/approvals/${approvalId}/decide`,
      decision,
      // An approved widget action is performed by the frame on this page, so the page says it can run one.
      { headers: { [WIDGET_PERFORM_HEADER]: String(WIDGET_PERFORM_VERSION) } },
    );
    const { perform, ...rest } = answered;
    if (perform === undefined) return rest;
    /*
     * The person approved an action Clark asked a widget to perform: the node handed it back here because only this page
     * reaches the frame. It is answered either way, and the receipt the node writes once it has the answer is read back.
     */
    const read = readWidgetPerformRequest(perform);
    if (read.kind === "none") return rest;
    await answerWidgetPerform(
      read.kind === "request"
        ? { type: "widget-perform", request: read.request }
        : { type: "widget-perform-unreadable", performId: read.performId, report: read.report },
      (performId, report) => this.reportWidgetPerform(performId, report),
    );
    return { ...rest, timeline: await this.timelinePage(conversationId, { kind: "latest" }) };
  }

  /**
   * Answer a question the agent asked, or drop it.
   *
   * The node records the answer and opens a new turn with it, which is why this route exists separately from the
   * turn that asked: nothing was waiting on the node for this answer, so nothing needs resuming. A click and a
   * spoken utterance post to this same route, so the two can never disagree about what an answer means.
   */
  async answerQuestion(
    conversationId: string,
    questionId: string,
    answer: { text?: string; optionIds?: string[]; confirmed?: boolean; viaVoice?: boolean },
    /** Run what Clark asks of the screen while it carries on, so it hears whether that was done. */
    onDecision?: (decision: AppIntentDecision) => void,
  ): Promise<{ ok: boolean; note: string; timeline: Timeline; hostControl: AppIntentDecision[] }> {
    const path = `/conversations/${conversationId}/questions/${encodeURIComponent(questionId)}/answer`;
    if (onDecision === undefined) {
      const result = await this.#call<{ ok: boolean; note: string; timeline: Timeline; hostControl?: unknown[] }>(
        "POST",
        path,
        answer,
        // The answer opens a turn, and it is the person's, clicked or said on this page.
        { composer: true },
      );
      return { ...result, hostControl: (result.hostControl ?? []).flatMap((sent) => appIntentDecisionSchema.safeParse(sent).data ?? []) };
    }

    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#token}`,
        "content-type": "application/json",
        accept: "text/event-stream",
        [COMPOSER_SURFACE_HEADER]: "composer",
      },
      body: JSON.stringify(answer),
    });
    const refused = (status: number, record: Record<string, unknown>): GatewayError =>
      new GatewayError(
        status,
        typeof record.code === "string" ? record.code : "UNKNOWN",
        typeof record.message === "string" ? record.message : "the request failed",
      );
    if (!response.ok) {
      let record: Record<string, unknown> = {};
      try {
        record = (await response.json()) as Record<string, unknown>;
      } catch {
        // The refusal is still a refusal; only its wording is missing.
      }
      throw refused(response.status, record);
    }
    const incomplete = (): GatewayError =>
      new GatewayError(response.status, "STREAM_INCOMPLETE", "the node ended the stream before the answer was finished");
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const chunk = await reader?.read().catch((): never => {
        throw incomplete();
      });
      if (chunk === undefined || chunk.done) throw incomplete();
      buffer += decoder.decode(chunk.value, { stream: true });
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.events) {
        const payload = JSON.parse(frame.data) as Record<string, unknown>;
        if (frame.event === "host-control") {
          const decision = appIntentDecisionSchema.safeParse(payload.decision);
          if (decision.success) onDecision(decision.data);
        } else if (frame.event === "error") {
          throw refused(typeof payload.status === "number" ? payload.status : response.status, payload);
        } else if (frame.event === "done") {
          // SAFETY: the node's own timeline, read defensively at each use, as on every other route here.
          return { ok: true, note: typeof payload.note === "string" ? payload.note : "", timeline: payload.timeline as Timeline, hostControl: [] };
        }
      }
    }
  }

  cancelQuestion(conversationId: string, questionId: string): Promise<{ ok: boolean; timeline: Timeline }> {
    return this.#call("POST", `/conversations/${conversationId}/questions/${encodeURIComponent(questionId)}/cancel`, {});
  }

  /** Puts a question that expired unanswered back in its conversation as a new question; refused once it was. */
  askQuestionAgain(conversationId: string, questionId: string): Promise<{ ok: boolean; questionId: string; timeline: Timeline }> {
    return this.#call("POST", `/conversations/${conversationId}/questions/${encodeURIComponent(questionId)}/ask-again`, {});
  }

  /** Resolve the live surface for an instance: current state, sections and ownership. */
  async liveWidget(
    conversationId: string,
    instanceId: string,
  ): Promise<LiveWidgetResponse | IsolatedFrameLiveResponse | McpAppLiveResponse> {
    // Read before the request goes out: the node starts the grant's lifetime later than this, so a deadline counted
    // from here can only be early, never late.
    const sentAt = Date.now();
    const live = await this.#call<LiveWidgetResponse | IsolatedFrameLiveResponse | McpAppLiveResponse>(
      "GET",
      `/conversations/${conversationId}/widgets/${instanceId}/live`,
    );
    return live.kind === "composition" ? live : withFrameExpiry(live, sentAt);
  }

  /** The immutable presentation a message captured. Never carries an action binding. */
  /**
   * Ask the node to start a worker session in a directory it found.
   *
   * The text is the user's own words. A node that cannot tell which directory is meant answers with a
   * question instead of starting one, and a node that was given a path it cannot use says which of the
   * two reasons applies — which is why the outcome is reported rather than assumed to be success.
   */
  startSession(conversationId: string, text: string): Promise<StartSessionResponse> {
    return this.#call("POST", `/conversations/${conversationId}/start-session`, { text });
  }

  /** Sends a message that was not sent again, on the model its recovery card offered, for that turn only. */
  retryWithModel(conversationId: string, messageId: string, model: { provider: string; id: string }): Promise<{ timeline: Timeline }> {
    return this.#call("POST", `/conversations/${conversationId}/messages/${encodeURIComponent(messageId)}/retry-with-model`, model, {
      headers: { [COMPOSER_SURFACE_HEADER]: "composer" },
    });
  }

  snapshotPresentation(conversationId: string, snapshotId: string): Promise<SnapshotPresentationResponse> {
    return this.#call("GET", `/conversations/${conversationId}/snapshots/${snapshotId}/presentation`);
  }

  /**
   * Invoke a bound view action.
   *
   * `expectedRevision` and `expectedBindingDigest` are what the client saw. A mismatch is refused
   * rather than applied, which is why the caller has to re-read on a conflict instead of retrying
   * with a fresh revision.
   */
  invokeAction(
    conversationId: string,
    instanceId: string,
    invocation: {
      actionBindingId: string;
      expectedRevision: number;
      expectedBindingDigest: string;
      input: Record<string, unknown>;
      invocationId: string;
      /** The name of the press the page saw the person make inside a frame, for that frame's call. */
      framePress?: string;
    },
    options: { keepalive?: boolean } = {},
  ): Promise<ActionInvocationResult> {
    return this.#call(
      "POST",
      `/conversations/${conversationId}/widgets/${instanceId}/actions`,
      { instanceId, ...invocation },
      // A press on this page is the person's: the node records them as who asked for whatever it starts.
      options.keepalive === true ? { keepalive: true, composer: true } : { composer: true },
    );
  }

  /**
   * Write a host-held player's playback state through the state-only variant of the action call.
   *
   * The node checks it as it checks a view action and answers with the state alone: the instance revision does not move
   * and no timeline comes back, so the page has nothing to re-render. Only the host's own players send it; a frame's
   * bridge has no way to. A node from before the variant answers as it does an ordinary call, with a timeline.
   */
  writeViewState(
    conversationId: string,
    instanceId: string,
    invocation: {
      actionBindingId: string;
      expectedRevision: number;
      expectedBindingDigest: string;
      input: Record<string, unknown>;
      invocationId: string;
      /** The player's write sequence: the node writes nothing for one that is not newer than the last it accepted. */
      sequence: number;
    },
    options: { keepalive?: boolean } = {},
  ): Promise<ViewStateWriteResult> {
    return this.#call(
      "POST",
      `/conversations/${conversationId}/widgets/${instanceId}/actions`,
      { instanceId, ...invocation, variant: "view-state" },
      options.keepalive === true ? { keepalive: true } : {},
    );
  }

  /** What this person typed into a note or form and has not saved or sent. */
  readWidgetDraft(conversationId: string, instanceId: string): Promise<WidgetDraftRead> {
    return this.#call("GET", `/conversations/${conversationId}/widgets/${instanceId}/draft`);
  }

  /** Keep or drop that draft. A newer one written elsewhere is refused with `DRAFT_CHANGED` and the one the node holds. */
  writeWidgetDraft(
    conversationId: string,
    instanceId: string,
    request: WidgetDraftWriteRequest,
    options: { keepalive?: true } = {},
  ): Promise<{ version: number }> {
    return this.#call("PUT", `/conversations/${conversationId}/widgets/${instanceId}/draft`, request, options);
  }

  /**
   * Write a frame's durable state.
   *
   * Resolves only once the node has committed the write. A refusal — stale, read-only, refused by the widget's schema
   * — is thrown as a `GatewayError` whose `details` carry the state the node holds, so the widget can be shown what was
   * saved rather than left believing its own write.
   */
  saveWidgetState(
    conversationId: string,
    instanceId: string,
    write: { expectedRevision: number; patch: Record<string, unknown> },
  ): Promise<{ stateRevision: number; state: Record<string, unknown> }> {
    return this.#call("POST", `/conversations/${conversationId}/widgets/${instanceId}/state`, write);
  }

  /**
   * Tell the node what a frame says it shows, for the next turn and for voice.
   *
   * The node bounds and cleans the proposal and adds the widget's actions from its own bindings; a frame's words are
   * never taken as actions or as instructions. `signal` aborts the request when the frame stops waiting for it.
   */
  publishWidgetSemantic(
    conversationId: string,
    instanceId: string,
    proposal: SemanticProposal,
    signal?: AbortSignal,
  ): Promise<{ accepted: true }> {
    return this.#call(
      "POST",
      `/conversations/${conversationId}/widgets/${instanceId}/semantic`,
      { proposal },
      signal === undefined ? {} : { signal },
    );
  }

  /**
   * Ask a task to stop.
   *
   * Resolves with what the node actually did, not with what was asked for. Cancellation is two steps so the
   * executor can confirm what happened, so `state: "cancel_requested"` with `confirmed: false` means the request
   * is recorded and the work may still be finishing — it does not mean the task stopped.
   */
  cancelTask(taskId: string): Promise<{ taskId: string; state: string; confirmed: boolean }> {
    return this.#call("POST", `/tasks/${encodeURIComponent(taskId)}/cancel`, {});
  }

  /** Compare both identifiers. Edits in a checkout can change the diff without moving HEAD. */
  async checkGitObservation(
    taskId: string, binding: GitObservationBinding, signal: AbortSignal, options?: { includeSelectedPatch?: true; includeChanges?: true },
  ): Promise<GitObservationResponse> {
    if (!this.hasToken) return { status: "unavailable" };
    const recorded = gitObservationBindingSchema.parse(binding);
    const wanted = [options?.includeSelectedPatch && "includeSelectedPatch=1", options?.includeChanges && "includeChanges=1"].filter(Boolean);
    const query = wanted.length === 0 ? "" : `?${wanted.join("&")}`;
    const path = `/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/diff-status${query}`;
    const answer = gitObservationResponseSchema.parse(await this.#call("POST", path, recorded, {
      cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS)]),
    }));
    if (answer.status === "unavailable") return answer;
    if (answer.canPreviewPatch && !options?.includeSelectedPatch) throw new Error("Unexpected patch capability");
    if (answer.canBringIn && !options?.includeChanges) throw new Error("Unexpected change capability");
    const matches = answer.headSha === recorded.headSha && answer.digest === recorded.digest;
    return matches === (answer.status === "current") ? answer : { status: "unavailable" };
  }

  /** What a coding agent changed, against the project folder as it is now. */
  async readAgentChanges(taskId: string, binding: GitObservationBinding, signal: AbortSignal): Promise<CodingAgentChangesResponse> {
    return codingAgentChangesResponseSchema.parse(await this.#agentChanges(taskId, "", codingAgentChangesRequestSchema.parse({ version: 2, binding }), signal));
  }

  /** Put the revision that was shown into the project folder, all of it or the files named. */
  async bringAgentChanges(taskId: string, request: BringCodingAgentChanges): Promise<MovedCodingAgentChanges> {
    return movedCodingAgentChangesSchema.parse(await this.#agentChanges(taskId, "/bring", bringCodingAgentChangesSchema.parse(request)));
  }

  /** Take out what was put in from that agent's copy, and nothing else. */
  async takeOutAgentChanges(taskId: string, binding: GitObservationBinding): Promise<MovedCodingAgentChanges> {
    return movedCodingAgentChangesSchema.parse(await this.#agentChanges(taskId, "/take-out", takeOutCodingAgentChangesSchema.parse({ version: 1, binding })));
  }

  #agentChanges(taskId: string, action: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    // A large project takes the node its whole minute to read twice and write.
    const limit = AbortSignal.timeout(AGENT_CHANGES_TIMEOUT_MS);
    return this.#call("POST", `/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/changes${action}`, body, {
      cache: "no-store", redirect: "error", signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
    });
  }

  /** Read the compared revision only. The saved binding may describe an earlier edit. */
  async previewSelectedPatch(
    taskId: string, request: SelectedPatchRequest, signal: AbortSignal, options?: { includeReview: true; sinceReview?: string },
  ): Promise<SelectedPatchResponse> {
    if (!this.hasToken) return { status: "unavailable" };
    const selected = selectedPatchRequestSchema.parse(request);
    let query = options?.includeReview ? "?includeReview=1" : "";
    if (options?.sinceReview) query += `&sinceReview=${encodeURIComponent(options.sinceReview)}`;
    const path = `/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/selected-patch${query}`;
    const answer = selectedPatchResponseSchema.parse(await this.#call("POST", path, selected, {
      cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS)]),
    }));
    if (answer.status === "available" || answer.status === "restored") {
      if (answer.status === "available" && answer.canReview && !options?.includeReview) throw new Error("Unexpected review capability");
      if (answer.sinceReview && !options?.sinceReview) throw new Error("Unexpected review comparison");
      if (answer.headSha !== selected.headSha || answer.digest !== selected.digest) return { status: "unavailable" };
      if (answer.sinceReview && answer.sinceReview.status !== "unavailable" && answer.sinceReview.workId !== options?.sinceReview) {
        return answer.status === "restored" ? { status: "unavailable" } : { ...answer, sinceReview: { status: "unavailable" } };
      }
    }
    return answer;
  }

  /** Send the reference once. Only the host can resolve the file or dispatch its patch. */
  async reviewSelectedPatch(taskId: string, request: SelectedPatchRequest): Promise<SelectedPatchReviewResponse> {
    if (!this.hasToken) return { status: "unavailable" };
    const selected = selectedPatchRequestSchema.parse(request);
    const path = `/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/review-selected-patch`;
    return selectedPatchReviewResponseSchema.parse(await this.#call("POST", path, selected, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS),
    }));
  }

  /** Read only the draft the host recorded on this task. A different digest cannot stand in for it. */
  async reviewReadme(taskId: string, binding: ReadmeReviewBinding, signal?: AbortSignal): Promise<ReadmeReviewResponse> {
    const recorded = readmeReviewBindingSchema.parse(binding);
    const answer = readmeReviewResponseSchema.parse(
      await this.#call("POST", `/tasks/${encodeURIComponent(taskId)}/readme-review?includeGitObservation=1`, recorded, signal === undefined ? {} : { signal }),
    );
    if (answer.status !== "unavailable" && answer.digest !== recorded.digest) return { status: "unavailable" };
    if (answer.status === "stale" && answer.gitObservation) {
      const git = answer.gitObservation;
      if (git.conversationId !== recorded.conversationId || git.runId !== recorded.runId ||
          git.taskRevision !== recorded.taskRevision || git.digest !== recorded.digest ||
          git.baseSha !== git.headSha) return { status: "unavailable" };
    }
    return answer;
  }

  /** Resolve the exact reviewed gallery, then check the draft again after the last PNG arrives. */
  async previewReadme(taskId: string, binding: ReadmeReviewBinding, signal: AbortSignal) {
    const recorded = readmeReviewBindingSchema.parse(binding);
    const path = `/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/readme-preview`;
    const read = async () => {
      const result = readmeGalleryResponseSchema.parse(await this.#call("POST", path, recorded, {
        cache: "no-store", redirect: "error", signal,
      }));
      return result.status === "current" && result.digest === recorded.digest ? result : undefined;
    };
    const snapshot = await read();
    if (!snapshot) return;
    const images = [];
    for (const image of snapshot.images) {
      signal.throwIfAborted();
      const response = await this.#fetch(`${this.#baseUrl}/attachments/${encodeURIComponent(image.attachmentId)}/content`, {
        headers: { authorization: `Bearer ${this.#token}` }, cache: "no-store", redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      const blob = await verifiedPreviewPng(response, { sizeBytes: image.sizeBytes, digest: image.sha256 }).catch(() => undefined);
      if (!blob) return;
      images.push({ path: image.path, alt: image.alt, blob });
    }
    if (JSON.stringify(await read()) !== JSON.stringify(snapshot)) return;
    signal.throwIfAborted();
    return { digest: snapshot.digest, images };
  }

  /** Ask the host to undo only the edit recorded on the original task. */
  async undoReadme(taskId: string, binding: ReadmeReviewBinding, signal?: AbortSignal): Promise<ReadmeUndoResponse> {
    const recorded = readmeReviewBindingSchema.parse(binding);
    const answer = readmeUndoResponseSchema.parse(
      await this.#call("POST", `/tasks/${encodeURIComponent(taskId)}/readme-undo`, recorded, signal === undefined ? {} : { signal }),
    );
    if (answer.status !== "unavailable" && answer.digest !== recorded.digest) return { status: "unavailable" };
    return answer;
  }

  /**
   * Decide an approval a dispatched task raised.
   *
   * The digest the waiting item showed is sent back with the decision, the same binding `decideApproval` gives a
   * command: an approval is bound to the exact operation it named, and a digest that no longer matches is refused
   * rather than acted on. `redispatched` says whether the grant actually turned into a run just now — a task that
   * no longer exists is left `false` rather than the call failing, since the decision itself still succeeded.
   * `waitsItsTurn` says it starts by itself once the task that uses the same executor has ended.
   */
  decideTaskApproval(
    taskId: string,
    approvalId: string,
    decision: { decision: "granted" | "denied"; digest: string; standing?: ApprovalStanding },
  ): Promise<{ decision: "granted" | "denied"; taskId: string; redispatched: boolean; waitsItsTurn?: true; timeline: Timeline }> {
    return this.#call(
      "POST",
      `/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}/decide`,
      decision,
    );
  }

  /**
   * Open an artifact.
   *
   * Resolves with facts about it and never with where its bytes live: the node's own data directory is not
   * something a client needs in order to show a file. `expired` is reported separately from a missing artifact,
   * because "the node had it and a retention window passed" and "there is no such file" are different answers
   * to the user.
   */
  artifact(artifactId: string): Promise<{ artifact: ArtifactView }> {
    return this.#call("GET", `/artifacts/${encodeURIComponent(artifactId)}`);
  }

  /** What the person and Clark made, for the library (`GET /library`). */
  library(query: ArtifactLibraryQuery = {}, signal?: AbortSignal): Promise<ArtifactLibraryResponse> {
    const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    const search = params.size === 0 ? "" : `?${params.toString()}`;
    return this.#call("GET", `/library${search}`, undefined, signal === undefined ? {} : { signal });
  }

  /**
   * Take the wheel of a controlled surface.
   *
   * Resolves with the session as the node now holds it, including the new lease epoch — which is the part that
   * makes the takeover real: the agent's already-planned action is refused because its lease is stale, not
   * because something was interrupted.
   */
  controlTakeover(sessionId: string): Promise<{ session: ControlSessionView }> {
    return this.#call("POST", `/control-sessions/${encodeURIComponent(sessionId)}/takeover`, {});
  }

  /** End a browser session. Refused rather than reported as done when there is nothing left to stop. */
  controlStop(sessionId: string): Promise<{ session: ControlSessionView }> {
    return this.#call("POST", `/control-sessions/${encodeURIComponent(sessionId)}/stop`, {});
  }

  /**
   * What is installed, with where each package came from and the lane it runs in.
   *
   * The digest is part of the answer on purpose: it is the only thing tying what is running to what was approved,
   * and a list that showed a version without one would be inviting trust it has not earned.
   */
  /**
   * A node-relative path as an absolute URL.
   *
   * The node hands out paths relative to itself, and the client is not always served by the node — in the browser
   * suite it is served by a different origin entirely — so a path put straight into a frame's `src` would resolve
   * against the wrong host. One place does the join, so a caller cannot forget it.
   */
  nodeUrl(path: string): string {
    return `${this.#baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  packages(): Promise<{ packages: InstalledPackageView[]; restorable?: RestorablePackageView[] }> {
    return this.#call("GET", "/packages");
  }

  /**
   * Uninstall, restore or roll back a package. None of the three deletes a widget's data, and each is undone by another.
   *
   * The id is percent-encoded because a package installed from disk is recorded under its path.
   */
  changePackage(packageId: string, action: PackageChangeResponse["action"]): Promise<PackageChangeResponse> {
    return this.#changedPackages(this.#call("POST", `/packages/${encodeURIComponent(packageId)}/${action}`));
  }

  /**
   * Turn one package's instructions off in one project. The node removes exactly that pair from what it stores now, so
   * a list this screen read earlier never overwrites a change made since; a pair already off answers `removed: false`.
   */
  turnOffPackageInstructions(packageId: string, project: string): Promise<{ packageId: string; project: string; removed: boolean }> {
    return this.#call("POST", "/packages/instructions/turn-off", { packageId, project });
  }

  /**
   * Start connecting a package's account. Answers the provider's authorization URL, which the caller opens in the system
   * browser; the provider sends that browser back to the node, which finishes the connection itself. Only from this
   * node's own machine, because the browser has to come back over loopback.
   */
  connectPackage(packageId: string): Promise<{ authorizationUrl: string }> {
    return this.#call("POST", `/packages/${encodeURIComponent(packageId)}/connection`, {});
  }

  /** A package's account connection, as the node holds it now. */
  packageConnection(packageId: string): Promise<{ connection: ConnectionStatus }> {
    return this.#call("GET", `/packages/${encodeURIComponent(packageId)}/connection`);
  }

  /** End a package's account connection, at the provider and on the node. What needs it stops being ready at once. */
  revokePackageConnection(packageId: string): Promise<{ connection: ConnectionStatus }> {
    return this.#call("POST", `/packages/${encodeURIComponent(packageId)}/connection/revoke`, {});
  }

  /**
   * Called after this client installs, updates, uninstalls, restores or rolls back a package.
   *
   * The node does not push package changes, so a surface that draws something a package provides — the theme above
   * all, which colours every other surface — would otherwise keep drawing the previous generation until reloaded.
   * Returns the function that stops listening.
   */
  onPackagesChanged(listener: () => void): () => void {
    this.#packageListeners.add(listener);
    return () => {
      this.#packageListeners.delete(listener);
    };
  }

  #changedPackages<T>(call: Promise<T>): Promise<T> {
    return call.then((result) => {
      for (const listener of this.#packageListeners) listener();
      return result;
    });
  }

  /** Every theme this node can draw, with who provides each, and the ones that could not be loaded. */
  themes(): Promise<ThemesResponse> {
    return this.#call("GET", "/themes");
  }

  /** The theme to draw now. A fallback names why it is not the one chosen. */
  appearance(previewRef?: string): Promise<AppearanceResponse> {
    return this.#call("GET", `/appearance${previewRef === undefined ? "" : `?themeRef=${encodeURIComponent(previewRef)}`}`);
  }

  capabilityApprovals(): Promise<{ approvals: PendingCapabilityApprovalView[] }> {
    return this.#call("GET", "/packages/approvals");
  }

  /** Answer one capability question with the digest it was shown under; a changed operation is refused, not granted. */
  decideCapabilityApproval(
    approval: Pick<PendingCapabilityApprovalView, "approvalId" | "operationDigest">,
    decision: "granted" | "denied",
  ): Promise<{ decision: "granted" | "denied"; ref: string; alreadyDecided: boolean }> {
    return this.#call("POST", `/packages/approvals/${encodeURIComponent(approval.approvalId)}/decision`, {
      decision,
      digest: approval.operationDigest,
    });
  }

  /**
   * Decide an install the execution policy asked about. Approving installs exactly the version the approval named,
   * through the node's own install; a refusal (the listing changed, the policy now forbids it, the install failed) is
   * thrown like any other. Either way what is installed may have changed, so the package listeners hear about it.
   */
  decideInstallApproval(
    approval: { approvalId: string; operationDigest: string },
    decision: "granted" | "denied",
    /** On a capability gap's question: which offered choice, and how long the yes lasts. */
    choice?: { candidateId?: string; scope?: ConsentScope },
  ): Promise<{
    decision: "granted" | "denied";
    installed?: { packageId: string; version: string };
    generationId?: string;
    pendingCapabilities?: readonly { ref: string; approvalId: string }[];
    deniedCapabilities?: readonly string[];
  }> {
    return this.#changedPackages(
      this.#call("POST", `/packages/approvals/${encodeURIComponent(approval.approvalId)}/decision`, {
        decision,
        digest: approval.operationDigest,
        ...choice,
      }),
    );
  }

  /** The yeses that outlast one question, until taken back. */
  standingPermissions(): Promise<{ consents: StandingPermission[] }> {
    return this.#call("GET", "/packages/consents");
  }

  revokeStandingPermission(consentId: string): Promise<{ revoked: boolean }> {
    return this.#call("POST", `/packages/consents/${encodeURIComponent(consentId)}/revoke`, {});
  }

  /**
   * The widget definitions of the packages installed on this node.
   *
   * Each package answers for itself: its widgets, or why this node could not read them. A caller that turned the
   * failure arm into an empty list would be reporting a package as having no widgets when the truth is that nobody
   * here can tell.
   */
  packageWidgets(): Promise<{ packages: InstalledPackageRead[] }> {
    return this.#call("GET", "/packages/widgets");
  }

  /**
   * Put an installed package's widget into a conversation, as a new message holding it: the same placement Clark makes.
   * `requestId` names this press, so a retry after a lost answer places nothing twice.
   */
  placeWidget(input: {
    conversationId: string;
    widgetId: string;
    packageId: string;
    requestId: string;
  }): Promise<{ conversationId: string; messageId: string; instanceId: string }> {
    return this.#call("POST", "/packages/widgets/place", input);
  }

  /**
   * Install a package a directory listed.
   *
   * Refusals are thrown, like every other call here: a caller that has to tell "refused" from "installed" by reading
   * a field inside a resolved promise is a caller that will one day not. An approval is not a refusal and arrives as
   * an ordinary answer with `code: "APPROVAL_REQUIRED"`, because nothing failed — the next step is a decision.
   *
   * `contentDigest` is what a listing by a path on this machine showed of its files, sent back so the node installs
   * those files or refuses (`DIGEST_MISMATCH`) when they changed since. The node digests the files itself either way.
   * `sourceId` is the directory source the listing's row named; the node installs only from that source.
   */
  installPackage(
    packageId: string,
    version: string,
    contentDigest?: string,
    sourceId?: string,
  ): Promise<{
    installed?: { packageId: string; version: string };
    code?: string;
    message?: string;
    approvalId?: string;
    generationId?: string;
    /** What the node actually checked. `digest-only` means the plan was bound to a published digest. */
    verified?: string;
    /** Permissions the package asked for that it runs without: waiting in the inbox, or refused by the policy. */
    pendingCapabilities?: readonly { ref: string; approvalId: string }[];
    deniedCapabilities?: readonly string[];
  }> {
    return this.#changedPackages(
      this.#call("POST", "/packages/install", {
        packageId,
        version,
        ...(contentDigest === undefined ? {} : { contentDigest }),
        ...(sourceId === undefined ? {} : { sourceId }),
      }),
    );
  }

  /** A live widget authoring session: its newest build, what runs, and whether that is the last good build. */
  async widgetDevSession(sessionId: string): Promise<WidgetDevSessionRead> {
    return this.#readDevSession(this.#call("GET", `/widget-dev/sessions/${encodeURIComponent(sessionId)}`));
  }

  /** The running build's fixtures, for previewing the widget's states beside it. */
  async widgetDevFixtures(sessionId: string): Promise<WidgetDevFixtures> {
    const read = widgetDevFixturesSchema.safeParse(await this.#call("GET", `/widget-dev/sessions/${encodeURIComponent(sessionId)}/fixtures`));
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /** Start developing the package in a folder on the node, placed in `conversationId` once a build of it runs. */
  async startWidgetDevSession(input: WidgetDevSessionCreate): Promise<WidgetDevSessionRead> {
    return this.#readDevSession(this.#call("POST", "/widget-dev/sessions", input));
  }

  /**
   * Take back the person's choice of a folder: Clark may no longer start sessions in it. Person-only on the node.
   *
   * Read strictly: the answer says what Clark can still reach (`stillCoveredBy`), and one read without a newer field
   * could tell the person Clark lost access it still has.
   */
  async forgetWidgetDevFolder(root: string): Promise<WidgetDevFolderForgetResult> {
    const read = widgetDevFolderForgetResultSchema.safeParse(await this.#call("POST", "/widget-dev/chosen-folders/forget", { root }));
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /** A session view, read tolerantly: a newer node's top-level field is left out and said (`unreadFields`). */
  async #readDevSession(answer: Promise<unknown>): Promise<WidgetDevSessionRead> {
    const read = readNodeView(widgetDevSessionViewSchema, await answer);
    if (!read.success) throw await this.#unreadable(read.error);
    return read.unreadFields === undefined ? read.data : { ...read.data, unreadFields: read.unreadFields };
  }

  /** Build the session's folder now, rather than on its next save. */
  async rebuildWidgetDevSession(sessionId: string): Promise<WidgetDevSessionRead> {
    return this.#readDevSession(this.#call("POST", `/widget-dev/sessions/${encodeURIComponent(sessionId)}/rebuild`));
  }

  /** Stop watching the folder. What runs keeps running where it was placed. */
  async stopWidgetDevSession(sessionId: string): Promise<WidgetDevSessionRead> {
    return this.#readDevSession(this.#call("DELETE", `/widget-dev/sessions/${encodeURIComponent(sessionId)}`));
  }

  claimLiveOwner(
    conversationId: string,
    instanceId: string,
    input: { ownerToken: string; surface: "inline" | "pin"; leaseMs?: number },
  ): Promise<{ claimed: boolean; surface: "inline" | "pin"; expiresAt: string; recovered?: boolean }> {
    return this.#call("POST", `/conversations/${conversationId}/widgets/${instanceId}/live-owner`, input);
  }

  releaseLiveOwner(conversationId: string, instanceId: string, ownerToken: string, options: { keepalive?: true } = {}): Promise<{ released: boolean }> {
    return this.#call("DELETE", `/conversations/${conversationId}/widgets/${instanceId}/live-owner`, { ownerToken }, options);
  }

  /**
   * Fetch an imported image's bytes and return an object URL for it.
   *
   * An `<img src="/images/x">` cannot carry the bearer token, so the bytes are fetched through the
   * authenticated client and handed to the DOM as a blob URL. The caller owns the URL and must
   * revoke it; the runtime is the only thing that ever sees the token.
   */
  async imageObjectUrl(imageId: string, signal?: AbortSignal): Promise<string> {
    // Bypass any copy a previous node version let the browser cache before the import was removed.
    const response = await this.#readBytes(`/images/${imageId}`, signal, { cache: "no-store" });
    if (!response.ok) {
      throw new GatewayError(response.status, "IMAGE_UNAVAILABLE", "that image could not be read");
    }
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  }

  /** Tell the node how a table is being looked at: its order, search, filters, page and selected rows, never rows. */
  async reportTableView(conversationId: string, instanceId: string, tableView: TableViewReport): Promise<void> {
    const response = await this.#fetch(
      `${this.#baseUrl}/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}/semantic`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        body: JSON.stringify({ tableView }),
      },
    );
    if (!response.ok) throw new GatewayError(response.status, "TABLE_VIEW_REFUSED", "the table view could not be reported");
  }

  /**
   * Ask the node for a CSV of a table instance's current view.
   *
   * Only the view travels: the node reads the instance's own dataset and writes the rows itself, so a
   * page cannot hand it rows to put in a file. The bytes come back through the authenticated client
   * because a download link cannot carry the bearer token; the caller turns the blob into a download.
   */
  async exportTable(
    conversationId: string,
    instanceId: string,
    view: TableExportRequest,
  ): Promise<{ blob: Blob; filename: string }> {
    const response = await this.#fetch(
      `${this.#baseUrl}/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}/export`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        body: JSON.stringify(view),
      },
    );
    if (!response.ok) {
      let code = "EXPORT_FAILED";
      let message = "the table could not be exported";
      try {
        const parsed = (await response.json()) as { code?: unknown; message?: unknown };
        if (typeof parsed.code === "string") code = parsed.code;
        if (typeof parsed.message === "string") message = parsed.message;
      } catch {
        // A refusal without a JSON body keeps the generic code and message above.
      }
      throw new GatewayError(response.status, code, message);
    }
    return {
      blob: await response.blob(),
      filename: attachmentFilename(response.headers.get("content-disposition")) ?? "table.csv",
    };
  }

  /**
   * Send one file to the node and get back the id a message may refer to it by.
   *
   * The body is base64 inside JSON rather than a multipart upload, because this node's transport already
   * speaks one content type and a second parser is a second thing to get right. The cost is a third more
   * bytes on the wire, which the route's body ceiling is sized for.
   *
   * A refusal throws `GatewayError` carrying the node's own code, so the composer can show the node's
   * sentence rather than inventing its own version of the same rule.
   */
  async uploadAttachment(input: {
    conversationId: string;
    filename: string;
    mime: string;
    contentBase64: string;
    /** This page's own name for the upload, which `cancelUpload` cancels it by. A node older than that ignores it. */
    uploadId?: string;
  }, init: { signal?: AbortSignal } = {}): Promise<{ attachmentId: string }> {
    const response = await this.#call<{ attachmentRef?: { attachmentId?: unknown } }>(
      "POST",
      "/attachments",
      input,
      init,
    );
    const attachmentId = response.attachmentRef?.attachmentId;
    if (typeof attachmentId !== "string") {
      throw new GatewayError(502, "MALFORMED_RESPONSE", "the node accepted the file but returned no attachment id");
    }
    return { attachmentId };
  }

  /**
   * Cancel an upload by the name it was sent under. Whether the node had finished reading it or not, nothing of it is
   * kept, unless a message already carries it.
   */
  async cancelUpload(uploadId: string): Promise<void> {
    await this.#call("DELETE", `/attachments/uploads/${encodeURIComponent(uploadId)}`);
  }

  /** Whether the node still holds a file uploaded earlier. False is its answer; no answer is a rejection. */
  async holdsAttachment(attachmentId: string): Promise<boolean> {
    try {
      await this.#call("GET", `/attachments/${encodeURIComponent(attachmentId)}`);
      return true;
    } catch (cause) {
      if (cause instanceof GatewayError && cause.status === 404) return false;
      throw cause;
    }
  }

  /** Every browser signed in to this node, and for the owner where a phone could open it. */
  async webSessions(): Promise<{ sessions: WebSessionView[]; openAt?: string | null | undefined }> {
    return webSessionListSchema.parse(await this.#call("GET", "/web-sessions"));
  }

  /** The one-time sign-in link for a phone, at the address it can reach. The answer is the only copy there is. */
  async makePhoneLink(openAt: string): Promise<PhoneLink> {
    const { links, ref } = webSignInCodeSchema.parse(await this.#call("POST", "/web-sessions/codes", {}));
    const url = links.find((link) => link.startsWith(`${openAt}/`));
    if (url !== undefined) return { url, ref };
    await this.withdrawPhoneLink(ref);
    throw new Error("no link opens at the address a phone can reach");
  }

  /** What became of it. One this node no longer knows is one nobody can use. */
  async phoneLinkState(ref: string): Promise<WebSignInCodeState> {
    return this.#phoneLink("GET", ref);
  }

  async withdrawPhoneLink(ref: string): Promise<WebSignInCodeState> {
    return this.#phoneLink("DELETE", ref);
  }

  async #phoneLink(method: "GET" | "DELETE", ref: string): Promise<WebSignInCodeState> {
    try {
      return webSignInCodeStateSchema.parse(await this.#call(method, `/web-sessions/codes/${encodeURIComponent(ref)}`)).state;
    } catch (cause) {
      if (cause instanceof GatewayError && cause.status === 404) return "expired";
      throw cause;
    }
  }

  /** Sign one browser out, closing what it has open. */
  async revokeWebSession(sessionId: string): Promise<void> {
    await this.#call("DELETE", `/web-sessions/${encodeURIComponent(sessionId)}`);
  }

  /** Sign every browser out; `keepThis` spares the one asking. */
  async revokeWebSessions(options: { keepThis: boolean }): Promise<void> {
    await this.#call("DELETE", options.keepThis ? "/web-sessions?keep=current" : "/web-sessions");
  }

  /** Sign this browser out. */
  async signOut(): Promise<void> {
    await this.#call("DELETE", "/web-session");
    this.#session?.onEnded("signed-out");
  }

  /** What the node has to work with. `node-newer` when it describes itself in a version this page does not read. */
  async environment(): Promise<{ kind: "known"; environment: NodeEnvironment } | { kind: "node-newer" }> {
    const answer = await this.#call<{ version?: unknown }>("GET", "/environment");
    if (typeof answer.version === "number" && environmentVersionFit(answer.version) !== "ok") return { kind: "node-newer" };
    return { kind: "known", environment: nodeEnvironmentSchema.parse(answer) };
  }

  /** The computers this one is paired with or was introduced to, and this one as they see it. */
  async pairedMachines(): Promise<PairingList | undefined> {
    const answer = pairingListSchema.safeParse(await this.#call("GET", "/peers"));
    // A Clark from before this answers with less, and cannot be paired from here.
    return answer.success ? answer.data : undefined;
  }

  /** A single-use code that introduces another computer to this one. `address` when this one cannot tell how it is reached. */
  async createPairingCode(address: string): Promise<string> {
    return pairingInviteAnswerSchema.parse(await this.#call("POST", "/peers/invites", address.trim() === "" ? {} : { endpoint: address.trim() })).code;
  }

  /** Use another computer's code here. Neither trusts the other until a person confirmed it on both. */
  async joinWithPairingCode(code: string, address: string): Promise<PairedMachine> {
    return pairingJoinAnswerSchema.parse(await this.#call("POST", "/peers/join", { code, ...(address.trim() === "" ? {} : { endpoint: address.trim() }) })).peer;
  }

  /** Trust the computer whose fingerprint the person just compared, and no other that may have taken its place. */
  async trustMachine(machine: Pick<PairedMachine, "nodeId" | "fingerprint" | "comparison">): Promise<void> {
    await this.#call("POST", `/peers/${encodeURIComponent(machine.nodeId)}/confirm`, { fingerprint: machine.fingerprint, comparison: machine.comparison });
  }

  /** The projects another computer could be let into here. */
  async projectsForMachine(machine: Pick<PairedMachine, "nodeId">): Promise<PeerAllowanceChoices["projects"]> {
    return peerAllowanceChoicesSchema.parse(await this.#call("GET", `/peers/${encodeURIComponent(machine.nodeId)}/allowance`)).projects;
  }

  /** Let another computer run work here, in all the folders named and no others, or, right after that was taken back, as it was. */
  async allowMachine(machine: Pick<PairedMachine, "nodeId">, what: PeerAllowanceRequest): Promise<PeerAllowanceAnswer> {
    return peerAllowanceAnswerSchema.parse(await this.#call("PUT", `/peers/${encodeURIComponent(machine.nodeId)}/allowance`, what));
  }

  /** Take that back. What had not started here never will; what runs goes on. */
  async withdrawMachine(machine: Pick<PairedMachine, "nodeId">): Promise<PeerAllowanceAnswer> {
    return peerAllowanceAnswerSchema.parse(await this.#call("DELETE", `/peers/${encodeURIComponent(machine.nodeId)}/allowance`));
  }

  async endPairing(machine: Pick<PairedMachine, "nodeId">): Promise<void> {
    await this.#call("POST", `/peers/${encodeURIComponent(machine.nodeId)}/revoke`, {});
  }

  /**
   * Fetch an attachment's bytes and return an object URL for it.
   *
   * The same reason `imageObjectUrl` exists: an `<img src="/attachments/x/content">` cannot carry the
   * bearer token, so the bytes come through the authenticated client and the DOM gets a blob URL. The
   * caller owns the URL and must revoke it.
   *
   * `signal` aborts the read, for a caller that no longer wants the bytes. A node that does not start answering within
   * `FIRST_RESPONSE_TIMEOUT_MS` fails the read (see `#readBytes`).
   */
  async attachmentObjectUrl(attachmentId: string, signal?: AbortSignal): Promise<string> {
    return URL.createObjectURL(await this.attachmentBlob(attachmentId, signal));
  }

  /** An attachment's bytes, through the authenticated client: what `attachmentObjectUrl` draws, and what a re-upload reads. */
  async attachmentBlob(attachmentId: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.#readBytes(`/attachments/${encodeURIComponent(attachmentId)}/content`, signal);
    if (!response.ok) {
      throw new GatewayError(response.status, "ATTACHMENT_UNAVAILABLE", "that attachment could not be read");
    }
    return response.blob();
  }

  /** A fresh, authenticated read for each preview or attachment. The response stays out of the HTTP cache. */
  async websitePreview(taskId: string, binding: WebsitePreviewBinding, signal: AbortSignal): Promise<Blob> {
    const recorded = websitePreviewSchema.parse(binding);
    if (Date.parse(recorded.expiresAt) <= Date.now()) throw new GatewayError(410, "PREVIEW_EXPIRED", "Screenshot expired");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS)]);
    const response = await this.#fetch(`${this.#baseUrl}/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/website-preview`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify(recorded),
      cache: "no-store",
      redirect: "error",
      signal: deadline,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new GatewayError(response.status, "PREVIEW_UNAVAILABLE", "Screenshot unavailable");
    }
    const png = await verifiedPreviewPng(response, recorded);
    deadline.throwIfAborted();
    if (Date.parse(recorded.expiresAt) <= Date.now()) throw new GatewayError(410, "PREVIEW_EXPIRED", "Screenshot expired");
    return png;
  }

  /** Hand over a picture of the person's own screen for the one shot it was captured for. The node answers with its card. */
  async takeDesktopShot(taskId: string, request: DesktopShotRequest): Promise<WebsitePreviewBinding | undefined> {
    const answer = await this.#call("POST", `/tasks/${encodeURIComponent(taskIdSchema.parse(taskId))}/desktop-shot`, desktopShotRequestSchema.parse(request));
    return websitePreviewSchema.safeParse((answer as { card?: { websitePreview?: unknown } } | undefined)?.card?.websitePreview).data;
  }

  /*
   * Artifacts: files a widget works with, through the node's broker.
   *
   * Every answer is parsed rather than trusted, and every call names the instance the grant belongs to: the node checks
   * the grant again on each one, so none of these is a permission this client holds. No path is ever sent or received.
   */

  #artifactPath(conversationId: string, instanceId: string, rest = ""): string {
    return `/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}/artifacts${rest}`;
  }

  #jobPath(conversationId: string, instanceId: string, jobId: string): string {
    return `/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}/jobs/${encodeURIComponent(jobId)}`;
  }

  async getWidgetJob(conversationId: string, instanceId: string, jobId: string): Promise<JobSnapshot> {
    return readWidgetJob(await this.#call<{ job?: unknown }>("GET", this.#jobPath(conversationId, instanceId, jobId)));
  }

  async cancelWidgetJob(conversationId: string, instanceId: string, jobId: string): Promise<void> {
    await this.#call("POST", this.#jobPath(conversationId, instanceId, jobId), {});
  }

  /** The jobs this widget's own bindings started, newest first, as the node owns them. */
  async listWidgetJobs(conversationId: string, instanceId: string): Promise<JobSnapshot[]> {
    return readWidgetJobs(
      await this.#call<{ jobs?: unknown }>(
        "GET",
        `/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}/jobs`,
      ),
    );
  }

  #browserTokenPath(conversationId: string, instanceId: string, rest = ""): string {
    return `/conversations/${encodeURIComponent(conversationId)}/widgets/${encodeURIComponent(instanceId)}/browser-tokens${rest}`;
  }

  /**
   * Ask the node for a token for the frame mounted under `session`. Person-only on the node: only the chrome that
   * mounted the frame asks, and the value goes to that frame and nowhere else.
   */
  async requestBrowserToken(conversationId: string, instanceId: string, session: string, request: TokenRequest): Promise<BrowserToken> {
    return readBrowserToken(
      await this.#call<{ token?: unknown }>("POST", this.#browserTokenPath(conversationId, instanceId), { session, request }),
    );
  }

  /** The frame mounted under `session` has gone: the node revokes what it was given. */
  async endBrowserTokens(conversationId: string, instanceId: string, session: string): Promise<void> {
    await this.#call("DELETE", this.#browserTokenPath(conversationId, instanceId, `/${encodeURIComponent(session)}`));
  }

  /** Store a file the person chose in host chrome, granted to this instance to read. Person-only on the node. */
  async pickArtifact(input: {
    conversationId: string;
    instanceId: string;
    accept: readonly string[];
    name: string;
    mimeType: string;
    contentBase64: string;
  }): Promise<ArtifactRef> {
    const { conversationId, instanceId, ...body } = input;
    return readArtifactRef(await this.#call("POST", this.#artifactPath(conversationId, instanceId, "/pick"), body));
  }

  /** An artifact as this instance may see it: refused when its grant is missing, expired or revoked. */
  async describeWidgetArtifact(conversationId: string, instanceId: string, artifactId: string): Promise<ArtifactRef> {
    return readArtifactRef(await this.#call("GET", this.#artifactPath(conversationId, instanceId, `/${encodeURIComponent(artifactId)}`)));
  }

  async createArtifact(conversationId: string, instanceId: string, input: { mimeType: string; name?: string }): Promise<ArtifactRef> {
    return readArtifactRef(await this.#call("POST", this.#artifactPath(conversationId, instanceId), input));
  }

  async readArtifactRange(
    conversationId: string,
    instanceId: string,
    artifactId: string,
    range: { offset: number; length: number },
  ): Promise<{ artifactRef: ArtifactRef; contentBase64: string; eof: boolean }> {
    const query = `?offset=${String(range.offset)}&length=${String(range.length)}`;
    return readArtifactRange(
      await this.#call<{ artifactRef?: unknown; contentBase64?: unknown; eof?: unknown }>(
        "GET",
        this.#artifactPath(conversationId, instanceId, `/${encodeURIComponent(artifactId)}/content${query}`),
      ),
    );
  }

  async writeArtifactChunk(
    conversationId: string,
    instanceId: string,
    artifactId: string,
    chunk: { offset: number; contentBase64: string },
  ): Promise<ArtifactRef> {
    return readArtifactRef(
      await this.#call("POST", this.#artifactPath(conversationId, instanceId, `/${encodeURIComponent(artifactId)}/chunks`), chunk),
    );
  }

  async finalizeArtifact(conversationId: string, instanceId: string, artifactId: string): Promise<ArtifactRef> {
    return readArtifactRef(
      await this.#call("POST", this.#artifactPath(conversationId, instanceId, `/${encodeURIComponent(artifactId)}/finalize`), {}),
    );
  }

  /** Make a finalized artifact an attachment of the conversation. The person still decides whether to send it. */
  async attachArtifact(
    conversationId: string,
    instanceId: string,
    artifactId: string,
    options: { name?: string | undefined } = {},
  ): Promise<{ artifactRef: ArtifactRef; attachmentRef: AttachmentRef }> {
    const body = await this.#call<{ artifactRef?: unknown; attachmentRef?: unknown }>(
      "POST",
      this.#artifactPath(conversationId, instanceId, `/${encodeURIComponent(artifactId)}/attach`),
      // The widget's proposed name, passed on as it is: the node sanitizes it.
      options.name === undefined ? {} : { name: options.name },
    );
    return readAttachedArtifact(body);
  }

  /** Give back an artifact this instance made. The node refuses one the person chose, or another widget's. */
  async discardArtifact(conversationId: string, instanceId: string, artifactId: string): Promise<void> {
    await this.#call<unknown>("DELETE", this.#artifactPath(conversationId, instanceId, `/${encodeURIComponent(artifactId)}`));
  }

  /** What the node holds for an artifact this principal owns: its reference, never where its bytes are. */
  async describeArtifact(artifactId: string): Promise<ArtifactRef> {
    return readArtifactRef(await this.#call("GET", `/artifacts/${encodeURIComponent(artifactId)}`));
  }

  /**
   * A finalized artifact's bytes, for the person to look at in host chrome.
   *
   * A blob rather than a URL for the same reason as `attachmentObjectUrl`: the route needs the bearer token.
   */
  async artifactContent(artifactId: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.#readBytes(`/artifacts/${encodeURIComponent(artifactId)}/content`, signal);
    if (!response.ok) throw await this.#binaryRefusal(response, "ARTIFACT_UNAVAILABLE", "that file could not be read");
    return response.blob();
  }

  /**
   * Export a finalized artifact for the person to save. Person-only on the node, and refused on every relay.
   *
   * The name the file is saved under is the one the node settled on, read from the response.
   */
  async exportArtifact(artifactId: string, suggestedName?: string): Promise<{ blob: Blob; filename: string; mimeType: string }> {
    const response = await this.#fetch(`${this.#baseUrl}/artifacts/${encodeURIComponent(artifactId)}/export`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify(suggestedName === undefined ? {} : { suggestedName }),
    });
    if (!response.ok) throw await this.#binaryRefusal(response, "ARTIFACT_EXPORT_FAILED", "that file could not be exported");
    return {
      blob: await response.blob(),
      filename: attachmentFilename(response.headers.get("content-disposition")) ?? suggestedName ?? "file",
      // The type the node sent the bytes as, which a save names the file by; empty when it sent none.
      mimeType: (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "",
    };
  }

  /**
   * Whether this node shows map tiles, and whose: the provider's origin, attribution and maximum zoom, or `null` with
   * the reason the maps are offline-only when the node gives one.
   *
   * Only what the node's tile policy says to show. Never a path template or a key.
   */
  async mapTilePolicy(): Promise<MapTilePolicyView> {
    const body = (await this.#call("GET", "/map-tiles")) as { provider?: unknown; offline?: unknown };
    const offline = MAP_TILES_OFFLINE_REASONS.find((reason) => reason === body.offline);
    const none: MapTilePolicyView = offline === undefined ? { provider: null } : { provider: null, offline };
    const provider = body.provider;
    if (typeof provider !== "object" || provider === null) return none;
    const { origin, attribution, maxZoom } = provider as Record<string, unknown>;
    if (typeof origin !== "string" || typeof attribution !== "string" || typeof maxZoom !== "number") return none;
    return { provider: { origin, attribution, maxZoom } };
  }

  /** Whether a map tile provider key is saved, and the one origin the node sends it to. Never the value. */
  async mapTileKey(): Promise<{ origin?: string } | null> {
    const body = (await this.#call("GET", "/map-tiles/key")) as { key?: unknown };
    if (typeof body.key !== "object" || body.key === null) return null;
    const origin = (body.key as { origin?: unknown }).origin;
    return typeof origin === "string" ? { origin } : {};
  }

  /**
   * Enter the map tile provider key, bound to the origin the person typed it for. The value travels once, in this
   * request; the answer names the origin only.
   */
  async putMapTileKey(input: { origin: string; value: string }): Promise<{ origin: string }> {
    const body = (await this.#call("PUT", "/map-tiles/key", input)) as { key?: { origin?: unknown } };
    return { origin: typeof body.key?.origin === "string" ? body.key.origin : input.origin };
  }

  /** Remove the map tile provider key. */
  async deleteMapTileKey(): Promise<{ removed: boolean }> {
    const body = (await this.#call("DELETE", "/map-tiles/key")) as { removed?: unknown };
    return { removed: body.removed === true };
  }

  /**
   * One map tile, read through the node's own tile route with the bearer token. The page names a tile by `z/x/y` only;
   * where it comes from is the node's tile policy.
   */
  async mapTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Blob> {
    const response = await this.#fetch(`${this.#baseUrl}/map-tiles/${String(z)}/${String(x)}/${String(y)}`, {
      headers: { authorization: `Bearer ${this.#token}` },
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) throw await this.#binaryRefusal(response, "MAP_TILE_FAILED", "that map tile could not be read");
    return response.blob();
  }

  /** The image service this node offers for photo edits, and what stands before a send. Never anything of its key. */
  async imageEditSetup(): Promise<ImageEditSetup> {
    return imageEditSetupSchema.parse(await this.#call("GET", "/image-edits/provider?copies=1", undefined, { cache: "no-store" }));
  }

  /** Save the image service's key. The value travels once, in this request. */
  async putImageEditKey(input: { provider: string; value: string }): Promise<ImageEditSetup> {
    return imageEditSetupSchema.parse(await this.#call("PUT", "/image-edits/key", input));
  }

  async deleteImageEditKey(): Promise<ImageEditSetup> {
    return imageEditSetupSchema.parse(await this.#call("DELETE", "/image-edits/key"));
  }

  /** Record that the owner allows photos to be sent to this service, on the disclosure they were just shown. */
  async allowImageEdits(offer: ImageEditSetup["offer"]): Promise<void> {
    await this.writePreference(IMAGE_EDIT_ALLOWANCE_PREFERENCE, { provider: offer.id, boundary: offer.boundary });
  }

  /** Send one photo edit. The same request again answers with what became of it; the node never submits it twice. */
  async sendImageEdit(request: ImageEditRequest): Promise<ImageEditView> {
    return imageEditResponseSchema.parse(await this.#call("POST", "/image-edits", request)).edit;
  }

  async imageEdit(requestId: string): Promise<ImageEditView> {
    return imageEditResponseSchema.parse(await this.#call("GET", `/image-edits/${encodeURIComponent(requestId)}`, undefined, { cache: "no-store" })).edit;
  }

  /** The photo edits of a conversation or of one attached picture, newest first. */
  async imageEdits(scope: { conversationId: string } | { attachmentId: string }): Promise<ImageEditView[]> {
    const query = "conversationId" in scope ? { conversation: scope.conversationId } : { attachment: scope.attachmentId };
    const path = `/image-edits?${new URLSearchParams({ ...query, copies: "1" }).toString()}`;
    return imageEditListSchema.parse(await this.#call("GET", path, undefined, { cache: "no-store" })).edits;
  }

  /** A finished edit's picture, as the service returned it. */
  async imageEditResult(requestId: string): Promise<Blob> {
    const response = await this.#readBytes(`/image-edits/${encodeURIComponent(requestId)}/result`);
    if (!response.ok) throw await this.#binaryRefusal(response, "IMAGE_EDIT_NO_RESULT", "that result could not be read");
    return response.blob();
  }

  /** Ask the service what became of an edit whose outcome is unknown. It is never sent again by this. */
  async checkImageEdit(requestId: string): Promise<ImageEditView> {
    return imageEditResponseSchema.parse(await this.#call("POST", `/image-edits/${encodeURIComponent(requestId)}/check`)).edit;
  }

  async decideImageEdit(requestId: string, decision: ImageEditDecision): Promise<ImageEditView> {
    return imageEditResponseSchema.parse(await this.#call("POST", `/image-edits/${encodeURIComponent(requestId)}/decision`, { decision })).edit;
  }

  async #binaryRefusal(response: Response, fallbackCode: string, fallbackMessage: string): Promise<GatewayError> {
    let code = fallbackCode;
    let message = fallbackMessage;
    try {
      const parsed = (await response.json()) as { code?: unknown; message?: unknown };
      if (typeof parsed.code === "string") code = parsed.code;
      if (typeof parsed.message === "string") message = parsed.message;
    } catch {
      // A refusal without a JSON body keeps the fallback code and sentence.
    }
    return new GatewayError(response.status, code, message);
  }
  /**
   * Object URL for the frame a session card was captured at.
   *
   * The same shape as an attachment read, and for the same reason: the route re-checks that the frame belongs to
   * the principal on every read, so this URL is not a capability that outlives the conversation it was issued for.
   * A card shows what the screen looked like when it was captured, never what it looks like now.
   */
  async previewObjectUrl(digest: string): Promise<string> {
    const response = await this.#fetch(`${this.#baseUrl}/previews/${encodeURIComponent(digest)}`, {
      headers: { authorization: `Bearer ${this.#token}` },
    });
    if (!response.ok) {
      throw new GatewayError(response.status, "PREVIEW_UNAVAILABLE", "that frame could not be read");
    }
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  }

  /**
   * Store a secret the person typed.
   *
   * The answer is a status, not the value: the node never hands a secret back, so there is nothing here to
   * cache, redisplay or log. The value travels once, in the request body, and that is the only place it exists
   * on this side of the wire.
   */
  async putCredential(input: {
    /** The form the values were typed on, so the node can refuse one that is no longer for the package it names. */
    requestId?: string;
    fields: { name: string; value: string; kind?: string; description?: string; consumer?: string }[];
  }): Promise<{ names: string[] }> {
    return this.#changingCredentials(this.#storeCredential(input));
  }

  async #storeCredential(input: {
    requestId?: string;
    fields: { name: string; value: string; kind?: string; description?: string; consumer?: string }[];
  }): Promise<{ names: string[] }> {
    const response = await this.#fetch(`${this.#baseUrl}/credentials`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId: input.requestId, fields: input.fields }),
    });
    if (!response.ok) {
      // Only the node's code is read: nothing about a request that carried a value is passed on in words.
      const refused = (await response.json().catch(() => undefined)) as { code?: unknown } | undefined;
      const code = typeof refused?.code === "string" ? refused.code : "CREDENTIAL_REFUSED";
      throw new GatewayError(response.status, code, "that credential was not stored");
    }
    const body = (await response.json()) as { names?: unknown };
    return {
      names: Array.isArray(body.names) ? body.names.filter((name): name is string => typeof name === "string") : [],
    };
  }

  /**
   * Ask the node what a command means.
   *
   * A click goes through the node for the same reason a spoken command does: the registry, the audit record and
   * the matching rules live there, so clicking Settings and saying "open Settings" produce the same event with the
   * same kind and only the source differing. It also means a click cannot run something the node would refuse.
   */
  async sendAppIntent(input: {
    kind?: AppIntentKind;
    tab?: SettingsTab;
    text?: string;
    source: "chat" | "click" | "voice";
    conversationId?: string;
    /** Only with `notice.act`: which notice, and which of its actions. */
    noticeId?: string;
    noticeAction?: NoticeOperationId;
    /** Only with `inbox.open`: the notice or waiting item a notification pointed at. */
    inboxTarget?: string;
    /** Only with `tools.save`: the mini-app the press was made under. */
    savedToolSource?: string;
    /** Only with `text`: how many things the page's context tray holds. */
    trayItems?: number | undefined;
  }): Promise<AppIntentResolution> {
    const body = {
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      ...(input.tab === undefined ? {} : { tab: input.tab }),
      ...(input.noticeId === undefined ? {} : { noticeId: input.noticeId }),
      ...(input.noticeAction === undefined ? {} : { noticeAction: input.noticeAction }),
      ...(input.inboxTarget === undefined ? {} : { inboxTarget: input.inboxTarget }),
      ...(input.savedToolSource === undefined ? {} : { savedToolSource: input.savedToolSource }),
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(input.trayItems === undefined || input.trayItems === 0 ? {} : { trayItems: input.trayItems }),
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      source: input.source,
    };
    const response = await this.#fetch(`${this.#baseUrl}/app-intents`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new GatewayError(response.status, "APP_INTENT_REFUSED", "the node refused that command");
    }
    const answer = (await response.json()) as { decision?: unknown };
    // `none` is a real answer - the sentence was not a command - so it is returned rather than treated as a
    // missing field. A caller that gets it must fall back to the ordinary path.
    return (answer.decision ?? { kind: "none" }) as AppIntentResolution;
  }

  /**
   * Answer a confirmation the node asked for.
   *
   * The token travels back to the node, which spends it and decides; this client never assembles an executable
   * decision of its own. A denial is a complete answer and comes back as a refusal, so the caller has something to
   * say rather than a silence to explain.
   */
  async deleteConversation(conversationId: string, deletionPermit?: string): Promise<import("@clarkcant/contracts").ConversationDeletionResult> {
    const response = await this.#fetch(`${this.#baseUrl}/conversations/${encodeURIComponent(conversationId)}/delete`, {
      method: "POST",
      headers: {authorization: `Bearer ${this.#token}`, "content-type": "application/json"},
      body: JSON.stringify(deletionPermit === undefined ? {} : {deletionPermit}),
    });
    const body = await response.json();
    // Read strictly: the answer may carry a confirmation the person decides on, which no field may be missing from.
    const parsed = conversationDeleteResultSchema.safeParse(body);
    if (!parsed.success && response.ok) throw await this.#unreadable(parsed.error);
    if (!parsed.success) throw new GatewayError(response.status, "DELETE_UNCONFIRMED", "The deletion result could not be confirmed. Reload the conversation before trying again.");
    return parsed.data;
  }

  async confirmAppIntent(input: {
    confirmationToken: string;
    decision: ConfirmationDecision;
    conversationId?: string;
  }): Promise<AppIntentDecision> {
    const response = await this.#fetch(`${this.#baseUrl}/app-intents/confirm`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify({
        confirmationToken: input.confirmationToken,
        decision: input.decision,
        ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { code?: unknown };
      throw new GatewayError(
        response.status,
        typeof detail.code === "string" ? detail.code : "CONFIRMATION_REFUSED",
        "that confirmation was not accepted",
      );
    }
    const body = (await response.json()) as { decision?: unknown };
    return (body.decision ?? { kind: "refused", say: "Nothing was carried out." }) as AppIntentDecision;
  }

  /**
   * Tell the node what this page did with an action the agent asked for.
   *
   * The agent's `control_app` is waiting on this answer to tell the model whether the screen changed, so it is sent
   * for every agent-issued decision, run or not. A node that stopped waiting answers 404, which is not this page's
   * problem to surface: the model was already told the action was unconfirmed.
   */
  async reportHostControl(controlId: string, report: { ran: boolean; say: string; clientId?: string | undefined }): Promise<void> {
    await this.#fetch(`${this.#baseUrl}/app-intents/host-control/${encodeURIComponent(controlId)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify({ ran: report.ran, say: report.say.slice(0, 2000) }),
    });
  }

  /**
   * Tell the node what a widget's frame on this page answered to an action Clark asked it to perform.
   *
   * Sent for every perform this page was handed, done or not: the node is waiting on it to tell Clark whether the widget
   * changed. A node that stopped waiting answers 404, and Clark was already told the outcome is unknown. A request that
   * never reached the node is sent once more: a report lost to a network blip would otherwise become "unknown" for an
   * action whose answer this page holds. Reporting the same id twice is harmless, the node takes the first.
   */
  async reportWidgetPerform(performId: string, report: WidgetPerformReport): Promise<void> {
    const send = (): Promise<Response> =>
      this.#fetch(`${this.#baseUrl}/app-intents/widget-perform/${encodeURIComponent(performId)}`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        body: JSON.stringify(report),
      });
    try {
      await send();
    } catch {
      await send().catch(() => undefined);
    }
  }
  /**
   * Starts one request in a worker of its own, so it happens while the conversation carries on.
   *
   * The node answers 409 when it has no model to run a worker with, and that is a refusal to report rather than an
   * error to hide: the alternative is a caller showing work that will never happen.
   */
  async startBackground(input: {
    conversationId: string;
    text: string;
  }): Promise<{ sessionId: string; state: "queued" | "running"; position?: number }> {
    const response = await this.#fetch(`${this.#baseUrl}/background-sessions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify({ conversationId: input.conversationId, text: input.text }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { message?: unknown };
      throw new GatewayError(
        response.status,
        "BACKGROUND_REFUSED",
        typeof detail.message === "string" ? detail.message : "the background task did not start",
      );
    }
    const body = (await response.json()) as { sessionId?: unknown; state?: unknown; position?: unknown };
    return {
      sessionId: typeof body.sessionId === "string" ? body.sessionId : "",
      state: body.state === "queued" ? "queued" : "running",
      ...(typeof body.position === "number" ? { position: body.position } : {}),
    };
  }

  /**
   * The work running behind the conversation, newest first.
   *
   * Polled rather than streamed, which is the honest description of what this is: a count that a person glances at,
   * not a value anything depends on. A stream for it would be a connection held open to watch a number change.
   */
  async backgroundSessions(): Promise<{
    running: number;
    /** Waiting for a place under the node's limit. */
    queued: number;
    sessions: { sessionId: string; title: string; status: string }[];
  }> {
    const body = (await this.#call("GET", "/background-sessions")) as {
      running?: unknown;
      queued?: unknown;
      sessions?: { sessionId?: unknown; title?: unknown; status?: unknown }[];
    };
    return {
      running: typeof body.running === "number" ? body.running : 0,
      queued: typeof body.queued === "number" ? body.queued : 0,
      sessions: (Array.isArray(body.sessions) ? body.sessions : []).flatMap((entry) =>
        typeof entry?.sessionId === "string" && typeof entry.title === "string"
          ? [{ sessionId: entry.sessionId, title: entry.title, status: typeof entry.status === "string" ? entry.status : "running" }]
          : [],
      ),
    };
  }

  /**
   * What is waiting for the person, and the notices from work that finished while nobody was looking.
   *
   * Parsed against the contract rather than cast: the inbox puts approve buttons on screen, and a button built from a
   * field that was not there is a button that sends the wrong digest. Parsed item by item (`parseInboxResponse`), so
   * one item that does not match leaves the rest readable.
   */
  async inbox(): Promise<InboxRead> {
    const body = await this.#call("GET", "/inbox");
    try {
      return parseInboxResponse(body);
    } catch (cause) {
      throw await this.#unreadable(cause);
    }
  }

  /** The two counts the header mark polls, without the lists behind them. */
  async inboxSummary(): Promise<InboxSummary> {
    // Two counts and nothing that binds: a newer node's field is left out. The mark has no room to say so; the inbox
    // it opens does.
    const read = readNodeView(inboxSummarySchema, await this.#call("GET", "/inbox/summary"));
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /** Marks the notices that were on screen as read; with no ids, every notice. */
  markInboxRead(noticeIds?: readonly string[]): Promise<{ marked: number }> {
    return this.#call("POST", "/inbox/read", noticeIds === undefined ? {} : { noticeIds });
  }

  /** Takes one notice out of the inbox. Waiting items cannot be dismissed: hiding a question is not answering it. */
  dismissNotice(noticeId: string): Promise<{ dismissed: true }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/dismiss`);
  }

  /** Marks notices unread again. Attention state only: it never brings back a dismissed one. */
  markInboxUnread(noticeIds: readonly string[]): Promise<{ marked: number }> {
    return this.#call("POST", "/inbox/unread", { noticeIds });
  }

  /** Undoes a dismissal the node still considers recent (`UNDO_EXPIRED` once it is not). */
  restoreNotice(noticeId: string): Promise<{ restored: true }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/restore`);
  }

  /** Puts a notice aside until `until` (at most 30 days ahead); it comes back unread then. */
  snoozeNotice(noticeId: string, until: string): Promise<{ snoozedUntil: string }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/snooze`, { until });
  }

  /** Brings a snoozed notice back now, unread. */
  unsnoozeNotice(noticeId: string): Promise<{ unsnoozed: true }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/unsnooze`);
  }

  /** Stops reporting the version an update notice names, and anything older; the notice leaves the list. */
  skipNoticeVersion(noticeId: string): Promise<{ skipped: true; name: string; version: string }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/skip-version`);
  }

  /** Takes a skip back: the version is reported again, and the notice returns while its dismissal can be undone. */
  unskipNoticeVersion(noticeId: string): Promise<{ skipped: false; restored: boolean }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/unskip-version`);
  }

  /** Takes a skip back from the list of skipped versions, whether or not its notice is still around. */
  removeSkippedVersion(skip: Pick<SkippedVersion, "subjectKind" | "name" | "version">): Promise<{ removed: true }> {
    const path = [skip.subjectKind, skip.name, skip.version].map(encodeURIComponent).join("/");
    return this.#call("DELETE", `/inbox/skipped-versions/${path}`);
  }

  /** Stops notifying about notices of this one's kind; they still arrive in the list, already read. */
  suppressNoticeKind(noticeId: string): Promise<{ suppression: NoticeSuppression }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/suppress`);
  }

  /** Notifies about this notice's kind again. */
  unsuppressNoticeKind(noticeId: string): Promise<{ unsuppressed: true }> {
    return this.#call("POST", `/inbox/notices/${encodeURIComponent(noticeId)}/unsuppress`);
  }

  /**
   * Record what the person saw of an effect whose outcome was unknown: it took effect, or it did not. `EFFECT_NOT_UNKNOWN`
   * (409) once it was already recorded; a person-only route, so this is only ever called from the person's own screen.
   */
  async reconcileEffect(
    effectId: string,
    outcome: "confirmed" | "failed",
    source: "click" | "chat" | "voice",
  ): Promise<EffectReconcileResponse> {
    const body = await this.#call<unknown>("POST", `/effects/${encodeURIComponent(effectId)}/reconcile`, { outcome, source });
    // Recorded by the time this is read, so a newer node's field is left out rather than turning a done answer into a
    // failure; `outcome` and `settled` keep their values strict.
    const read = readNodeView(effectReconcileResponseSchema, body);
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /**
   * Prepare a product report from the Feedback Composer: the exact title and body that would be filed, and the safe
   * diagnostics as the person reads them. Nothing is filed.
   */
  async prepareFeedback(request: FeedbackRequestInput, conversationId?: string): Promise<FeedbackPrepareResponse> {
    const body = await this.#call<unknown>("POST", "/feedback/reports", {
      request,
      ...(conversationId === undefined ? {} : { conversationId }),
    });
    // An answer this app cannot read is said as such (`NodeViewUnreadable`), never as the schema's own text.
    const read = feedbackPrepareResponseSchema.safeParse(body);
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /**
   * File a prepared report — the person's own Create issue — or find out what an earlier attempt came to. The result
   * card is written into the conversation and comes back in the timeline.
   */
  async publishFeedback(
    reportId: string,
    conversationId: string,
    options: { intent?: FeedbackPublishIntent; answers?: string } = {},
  ): Promise<FeedbackPublishResponse & { timeline: Timeline }> {
    const body = await this.#call<{ timeline: Timeline }>("POST", `/feedback/reports/${encodeURIComponent(reportId)}/publish`, {
      conversationId,
      ...(options.intent === undefined ? {} : { intent: options.intent }),
      ...(options.answers === undefined ? {} : { answers: options.answers }),
    });
    // The node answered, so the report may have been filed: an answer this app cannot read is `NodeViewUnreadable`, which
    // the card says as "not known whether it was filed", never as a failure with the schema's text.
    const read = feedbackPublishResponseSchema.safeParse(body);
    if (!read.success) throw await this.#unreadable(read.error);
    return { ...read.data, timeline: body.timeline };
  }

  /** The same, from the inbox's list of quieted kinds, for a kind with no notice left to act from. */
  removeNoticeSuppression(suppressionId: string): Promise<{ removed: true }> {
    return this.#call("DELETE", `/inbox/suppressions/${encodeURIComponent(suppressionId)}`);
  }

  /** Everything the node is working on, and what ended a short while ago. An entry this app cannot read is left out. */
  async work(): Promise<WorkEntry[]> {
    const body = await this.#call<{ work?: unknown }>("GET", "/work?includeFinished=1");
    return (Array.isArray(body?.work) ? body.work : []).flatMap((entry) => {
      const read = readNodeView(workEntrySchema, entry);
      return read.success ? [read.data] : [];
    });
  }

  /** Only a unique entry in the originating conversation can confirm the outcome of a background request. */
  async backgroundWorkState(
    conversationId: string, workId: string, signal: AbortSignal,
  ): Promise<TerminalOverview["background"][number]["status"] | undefined> {
    if (!this.hasToken || !conversationId || !workId) return;
    const path = `/work?includeFinished=1&conversationId=${encodeURIComponent(conversationId)}&finishedWorkId=${encodeURIComponent(workId)}`;
    const body = await this.#call<{ work?: unknown }>("GET", path, undefined, {
      cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(FIRST_RESPONSE_TIMEOUT_MS)]),
    });
    if (!Array.isArray(body?.work)) return;
    const matches = body.work.filter((entry: unknown): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null && "workId" in entry && entry.workId === workId);
    const [entry] = matches;
    if (matches.length !== 1 || entry?.kind !== "background" || entry.conversationId !== conversationId) return;
    const { state } = entry;
    if (state === "running" || state === "queued" || state === "done" || state === "failed" ||
        state === "interrupted" || state === "stopped") return state;
    return;
  }

  /**
   * Stop one piece of work by the id a listing showed: a background request, a command the model ran, or a task
   * worker. The same stop the agent's `stop_work` reaches, so a button and a sentence end the same way.
   */
  setAutomationState(intentId: string, state: "active" | "paused" | "removed"): Promise<{ intentId: string; state: string }> {
    return this.#call("POST", `/automations/${encodeURIComponent(intentId)}/state`, { state });
  }

  cancelWork(workId: string): Promise<{ workId: string; outcome: "requested" | "stopped" | "dequeued" | "already-ended" }> {
    return this.#call("POST", `/work/${encodeURIComponent(workId)}/cancel`, {});
  }

  /**
   * Carry out one of a notice's own actions on the node (`POST /inbox/notices/:id/actions/:action`): the same function
   * MCP, `clarkcant api` and both agents reach, which checks the action against what the notice offers now. `outcome`
   * is `approval-required` when an update's install waits for the person's approval; nothing is installed then.
   * `source` says where on this page it was asked for — a press, a typed or a spoken command — for the node's audit.
   */
  async actOnNotice(
    noticeId: string,
    action: NoticeOperationId,
    options: { until?: string; source?: NoticeOperationSource } = {},
  ): Promise<NoticeOperationResponse> {
    const body = await this.#call<unknown>(
      "POST",
      // The action is sent as it is: the node reads that segment raw and refuses an encoded one.
      `/inbox/notices/${encodeURIComponent(noticeId)}/actions/${action}`,
      {
        ...(options.until === undefined ? {} : { until: options.until }),
        ...(options.source === undefined ? {} : { source: options.source }),
      },
    );
    // Carried out by the time this is read, so a newer node's field is left out rather than turning a done answer into a
    // failure. `action`, `outcome` and `state` keep their values strict: `approval-required` is what tells the person an
    // install waits for them.
    const read = readNodeView(noticeOperationResponseSchema, body);
    if (!read.success) throw await this.#unreadable(read.error);
    return read.data;
  }

  /** Runs background work that failed or was stopped again, once, as new work with the same words. */
  retryWork(workId: string): Promise<{ accepted: true; workId: string; retriedFrom: string; state: "running" | "queued"; position?: number }> {
    return this.#call("POST", `/work/${encodeURIComponent(workId)}/retry`, {});
  }
}
