import type { DurablePilot } from "./durable-pilot.ts";
import { randomBytes } from "node:crypto";

import { type AppIntentLocale, type Instant, TIMELINE_PAGE_DEFAULT_LIMIT, TIMELINE_WINDOW_VERSION, type TimelinePageQuery, type TimelineWindow, type TurnOrigin, type VoiceCapabilities, type WidgetDefinition, nowInstant } from "@clarkcant/contracts";
import {
  type ConductorDeps,
  type WidgetDeps,
  getActionBinding,
  getInstance,
  listCapabilitySummaries,
  listPinsForConversation,
  liveOwnerOf,
  liveStateOf,
  registerCapability,
  createControlSessionRegistry,
  type ControlSessionRegistry,
} from "@clarkcant/core";
import {
  conversationMetadata,
  findCompositionByInstance,
  listActiveTasks,
  listSnapshotsForMessage,
  messagePage,
  upsertDataset,
  type UnreadableSnapshot,
} from "@clarkcant/storage";
import { readCredential } from "@clarkcant/storage";
import { CODE_SYMBOL_KIND, DECISION_CREDENTIAL_NAMES, type DecisionProviderSelection } from "@clarkcant/contracts";
import type { ModelCatalogue } from "@clarkcant/pi-adapter";
import type { ProviderAuthPort } from "./application/provider-sign-in.ts";
import { FAMILY_BY_DEFINITION, WIDGETS as CATALOG_WIDGETS } from "@clarkcant/data-canvas";
import { QUICK_PLAY_RECIPES, SAMPLE_DATASET } from "@clarkcant/data-canvas/sample";
import { CAPABILITIES as PROJECT_WORK_CAPABILITIES } from "@clarkcant/project-work";
import {
  CatalogRegistry,
  missingCompositionFamilies,
  registerCatalog,
  validateProps,
} from "@clarkcant/widget-host";

import { bindingAvailability } from "./application/action-bindings.ts";
import { forgetUninstalledPackageInstructions } from "./application/package-instructions.ts";
import { withCalendarViewBinding } from "./calendar-binding.ts";
import { withNoteSaveBinding } from "./note-binding.ts";
import { loadLocalEmbedder } from "./embeddings-local.ts";
import { readModelPool } from "./model-registry.ts";
import { allowedDataClassesForModel, hasLocalModelFor } from "./model-router.ts";
import { type NodeModelInfo, type Runtime, type RuntimeOptions, bootRuntime } from "./node.ts";
import type { SkillCatalog } from "./composer-references.ts";
import type { ServiceHost } from "./service-host.ts";
import type { PackageConnectionBroker } from "./package-connections.ts";
import type { PackageJobHost } from "./job-host.ts";
import type { BrowserTokenBroker } from "./browser-token-broker.ts";
import { BROWSER_TASK_CAPABILITY, BROWSER_TASK_NOT_ROUTABLE, PUBLIC_HOMEPAGE } from "./browser-capabilities.ts";
import type { CodingAgentHost } from "./coding-agents/run.ts";
import type { TaskDispatcher } from "./task-dispatch.ts";
import type { createPatchReviewer } from "./selected-patch-review.ts";
import type { ChannelService } from "./channels/channel-service.ts";
import {
  type VectorIndexService,
  createVectorIndexService,
  loadVectorExtension,
  semanticSearchFromEnv,
} from "./vector-index.ts";
import { homedir } from "node:os";
import { parse } from "node:path";

import { getPreference } from "@clarkcant/core";
import { preferredAppIntentLocale } from "./app-intents.ts";

import { type ComposeDeps } from "./compose-mini-app.ts";
import { createCompositionHost } from "./composition-host.ts";
import { codeSymbolReader } from "./code-symbols.ts";
import { type ProjectFinderDeps } from "./project-finder.ts";
import { resourceReferencesOf } from "./resource-references.ts";
import { resolveCorrectionAndOffer } from "./heard-name-offer.ts";
import { resolveLocalProject } from "./local-project-turn.ts";
import type { MemoryLearning } from "./memory-learning.ts";
import { forgetTakenBack } from "./memory.ts";
import type { MemoryReader } from "./memory-reader.ts";
import { skillFileFor } from "./skill-revisions.ts";
import { type ProjectSessionStarter, createProjectSessionStarter } from "./project-session.ts";
import { loadProjectWorkPack as loadPack, type PackLoadResult } from "./pack-load.ts";
import {
  decideRuntimeTarget,
  decisionTimeoutMsFromEnv,
  searchDeciderFromEnv,
  searchDecisionBudget,
} from "./jev-decider.ts";
import type { RuntimeCandidate } from "./runtime-candidates.ts";
import type { SessionSearchDeps } from "./session-search.ts";
import type { UsagePort } from "./application/usage-card.ts";
import type { BackgroundRunInput, VoiceSteerTarget } from "./model-turn.ts";
import { createMemorySessions, type MemorySessions } from "./memory-sessions.ts";
import { createTerminalRegistry, type TerminalRegistry } from "./terminal-sessions.ts";
import { createHostControlAcks, type HostControlAcks } from "./host-control-acks.ts";
import { createSecretForms, type SecretForms } from "./secret-forms.ts";
import { createWidgetPerformAcks, type WidgetPerformAcks } from "./widget-perform-acks.ts";
import type { WidgetDevSessions } from "./application/widget-dev-sessions.ts";
import { LOOPBACK_ONLY, type Exposure } from "./exposure.ts";
import { type BrowserHandoff, createBrowserHandoff } from "./browser-handoff.ts";
import { machineRoots } from "./fs-search.ts";
import { UploadLedger } from "./upload-ledger.ts";
import { WebAccess } from "./web-sessions.ts";
import { createPiSessionWatcher, defaultPiSessionRoots, type PiSessionWatcher } from "./pi-session-watch.ts";
import {
  type SessionStoreDeps,
  ensureSessionsDirectory,
  registerSessionFile,
  sessionStoreDepsFrom,
  sessionsDirectory,
} from "./session-store.ts";
import {
  type JevConfig,
  type JevDeps,
  type JevTelemetry,
  createFetchTransport,
  createJevBudget,
} from "./jev-selector.ts";
import { liveDecisionConfig, readDecisionSelection } from "./decision-config.ts";
import type { StoredCredential } from "./decision-provider.ts";
import type { FeedbackGithub } from "./application/feedback-github.ts";
import type { ImageEditTiming } from "./application/image-edits.ts";
import type { ImageEditProvider } from "./image-edits/provider.ts";

/**
 * Composition root.
 *
 * Everything the gateway needs is assembled here, so the transport layer stays thin and
 * the wiring is testable without a socket. Two decisions are deliberate:
 *
 *   - **Widget props are validated before they are stored.** The validator is injected
 *     rather than imported, because `@clarkcant/core` must not depend on
 *     `@clarkcant/widget-host`; the composition root is the right place to connect them.
 *   - **Registered capabilities start unavailable.** Declaring a capability is not the
 *     same as having a worker that can run it, and starting them healthy would let the
 *     conductor dispatch into nothing.
 */

export interface NodeServices {
  runtime: Runtime;
  /**
   * Who is driving each controlled surface — a browser session or a desktop session.
   *
   * On the services rather than in a module-level map, so a node's authority records live and die with the node
   * and two nodes in one process cannot answer for each other's sessions.
   */
  controlSessions: ControlSessionRegistry;
  /**
   * The shells opened in the conversation, and the Pi transcripts a terminal card can follow.
   *
   * On the services for the same reason as the control sessions: a terminal lives and dies with the node that
   * spawned it, and two nodes in one process must not answer for each other's shells.
   */
  terminals: TerminalRegistry;
  /**
   * The page's reports on agent-issued app-control actions, so `control_app` answers with what the screen did.
   *
   * On the services for the same reason as the control sessions: a report belongs to this node's screens and turns.
   */
  hostControl: HostControlAcks;
  /** The page's reports on actions Clark asked a widget's frame to perform, held per node like hostControl. */
  widgetPerforms: WidgetPerformAcks;
  /** Which package source each open secret form was asked for, so a value typed on it reaches no other source. */
  secretForms: SecretForms;
  /**
   * Live widget authoring sessions on this node (`/widget-dev/sessions`, `develop_widget`). Assigned after boot, beside
   * the service host its installs tell; absent on a node that has not started it, which the routes answer as unavailable.
   */
  widgetDev?: WidgetDevSessions;
  piSessions: PiSessionWatcher;
  /** The browsers signed in to this node. On the services because HTTP and every socket have to agree on who is. */
  webAccess: WebAccess;
  /** Uploads a person may still cancel, by the name their page gave them. */
  uploads: UploadLedger;
  /** The names a browser may reach this node by. Loopback only, until the entry point says otherwise. */
  exposure: Exposure;
  /** The browser of the person at this computer, when it has a desktop. */
  browser: BrowserHandoff;
  /** Where a search of the whole computer starts, once the person approved one: every drive, or the root. */
  machineRoots: () => readonly string[];
  conductor: ConductorDeps;
  /**
   * Control of the turn that is running for a conversation, when one is.
   *
   * Optional because a node with no model has no turns to control. Assigned after boot rather than passed in, because
   * the model turn is built before the services are and the wiring runs one way.
   */
  /**
   * Every provider and model this node can run, read from the SDK's own catalogue when asked.
   *
   * Optional and assigned after boot, like turn control: the model turn is built before the services are, so the
   * wiring runs one way. Absent on a node whose model turn failed to build, which the route reports as an empty list
   * rather than as an error - the node is still a node.
   */
  modelCatalogue?: () => Promise<ModelCatalogue>;
  /**
   * Signing in to and out of AI providers, through the same pi runtime the turns use (`/login`, `/logout`). Assigned
   * after boot beside the catalogue; absent where there is no pi to sign in through, which the commands say in words.
   */
  providerAuth?: ProviderAuthPort;
  /** What `/usage` reads from the running model turn. Assigned after boot; absent on a node that runs no model. */
  usage?: UsagePort;
  /**
   * The provider and model the next session runs: a pick made in Settings while the node is running, else the one it
   * booted with. Assigned after boot beside the catalogue; `model` alone is the boot snapshot and goes stale on a pick.
   */
  currentModel?: () => { provider: string; id: string; thinkingLevel?: string; maxWallClockMs?: number };

  /**
   * What the configured voice provider can do, as it reports it.
   *
   * Assigned after boot for the same reason as the catalogue: the voice gateway is attached to the server that
   * hosts these routes, so the wiring runs one way. Absent means this node has no voice gateway at all, which the
   * route reports as a provider that supports nothing rather than as an error.
   */
  voiceCapabilities?: () => VoiceCapabilities;

  /** What pi loads on this machine. Names and kinds, never contents. */
  extensions?: () => Promise<readonly { readonly name: string; readonly kind: "directory" | "file" }[]>;

  /** pi's own configuration, as far as it is safe to report it: scalars, secrets redacted. */
  piSettings?: () => Promise<readonly { readonly key: string; readonly value: string }[]>;
  /** The skills pi offers on this node, for the composer's slash. Absent on a node with no model. */
  skills?: SkillCatalog;

  /** The node's own model for a one-off text answer, which a skill evaluation runs its cases with. */
  skillModel?: MemoryReader;

  /**
   * The words a scripted voice provider will say, when this node is running one.
   *
   * Present only on a node started with the voice fixture, and that presence is the gate: the route that sets them
   * exists exactly when there is a fake to set them on, so a real node has no such endpoint to reach at all. The
   * fixture is otherwise a fixed sentence, and a browser journey that cannot say a command cannot test the command
   * path - which is what left phase 5's evidence unwritten.
   */
  voiceFixture?: { setWords(words: string, seconds?: number, speakingMs?: number): void };

  /**
   * A shorter lifetime for the frame grants this node mints, when it is running the frame-grant fixture.
   *
   * Present only on a node started with `CC_FRAME_GRANT_FIXTURE=1`, and that presence is the gate, as with the voice
   * fixture: a real node has no route that reaches it. It exists so a browser journey can watch a kept frame's grant
   * expire without waiting five minutes, and it can only shorten the lifetime, never lengthen it
   * (`test-support/fixture-frame-grant.ts`).
   */
  frameGrantFixture?: { lifetimeMs(): number | undefined; setLifetimeMs(lifetimeMs: number | undefined): void };

  /** The Pi Durable pilot (#402). Absent unless it was turned on, and then background work runs on it. */
  durablePilot?: DurablePilot;
  /**
   * Queue utterances for processing by the live voice provider (test infrastructure only).
   *
   * Present only when CC_LIVE_PROVIDER_TEST=1 (an explicit test-only flag).
   * This allows opt-in live-provider tests to inject utterances that will be processed by the real
   * voice session and the real agent model, proving that the model can route spoken commands correctly.
   *
   * Test infrastructure only: never available in production. The flag must be explicitly set on the
   * node; merely having the real provider loaded does not enable this capability, since it allows
   * injecting utterances into a live voice session.
   */
  voiceLiveUtterance?: { enqueueUtterance(words: string): void };

  turnControl?: {
    /** The conversations a Stop can reach, including one whose turn is still being set up. */
    running(): string[];
    /**
     * The conversations whose turn is answering, not only being set up: what a new message may steer into or stop.
     * Absent, `running()` stands in.
     */
    answering?(): string[];
    /** Whether the exact answer observed before an asynchronous decision is still running. */
    watchAnswer?(conversationId: string): () => boolean;
    interrupt(conversationId: string): boolean;
    /** Answers false, without adding it, when the message's origin differs from the running turn's (absent is the person). */
    steer(conversationId: string, text: string, origin?: TurnOrigin, voice?: VoiceSteerTarget, asked?: boolean): Promise<boolean>;
    /** Runs one request in a worker of its own, answering with what it said. Honours `input.signal`. */
    runInBackground(input: BackgroundRunInput): Promise<string>;
    /** Stop workers the supervisor did not already signal. */
    stopBackgroundSessions?(reason?: "stop" | "shutdown"): Promise<number>;
    /** How long the conversation's running turn has gone on, when the control can tell. */
    runningMs?(conversationId: string): number | undefined;
  };
  /**
   * Load the project-work pack by running one worker session, and write what the run demonstrated.
   *
   * On the container rather than in the entry point because the container already holds the database
   * and the identity the readiness is keyed by, and because this is the app's own path — which is
   * precisely what was missing: the capability was registered, and nothing ever tried to load it.
   */
  loadProjectWorkPack: (options?: { timeoutMs?: number }) => Promise<PackLoadResult>;
  /** The model this node is configured for, or null when it has none. */
  model: NodeModelInfo | null;
  /** The selector, its wiring, and the counters a test or the health route can read. */
  jev: JevRuntime;
  /**
   * The catalog this node can actually draw.
   *
   * Registered with families so coverage can be checked against what a composed surface needs,
   * rather than discovered by a user looking at a region that never rendered.
   */
  catalog: CatalogRegistry;
  /** Required families this catalog cannot draw yet. Empty on a complete node. */
  missingFamilies: string[];
  /** Everything the composition step needs, assembled once so the turn pipeline stays thin. */
  compose: ComposeDeps;
  /**
   * The Session Manager surface: where worker transcripts live and what is indexed.
   *
   * Here rather than inside a worker because the supervisor swaps workers while this state has to
   * survive the swap.
   */
  sessions: SessionStoreDeps;
  /** Which notes each model session was given, and the end of the ones that hold a removed note. */
  memorySessions: MemorySessions;
  /** The lexical retrieval layer, scoped to this node's owner principal. */
  search: SessionSearchDeps;
  /**
   * The vector half of retrieval, when this machine can run it.
   *
   * A service rather than a flag because the model has to be loaded exactly once and the index has to
   * say whether it is current, behind, or absent — and "absent" is a state the node reports.
   */
  vectors: VectorIndexService;
  /** The workspace finder: what is on this machine, and what the user meant. */
  projects: ProjectFinderDeps;
  /** How a session starts in a directory the finder chose. */
  projectSessions: ProjectSessionStarter;
  /** Runtime description surfaced by the health route. Contains no node identity. */
  describe: () => { node: string; platform: string; arch: string };
  /**
   * The dispatcher that runs a task's capability in a worker process, once one is dispatched.
   *
   * Assigned after boot, like `turnControl` and `loadProjectWorkPack`: it needs `conductor.runTask`
   * wired to itself and the conversation-reporting closure that only exists once the rest of the node
   * does. Absent on a fixture node, which reports that honestly rather than spawning a worker a
   * scripted journey never asked to see.
   */
  taskDispatch?: TaskDispatcher;
  /** The coding agents installed on this node, as the dispatcher runs them. Absent on a fixture node, like the dispatcher. */
  codingAgents?: CodingAgentHost;
  /** Only a configured node can accept an explicit review of a selected-file patch. */
  reviewSelectedPatch?: ReturnType<typeof createPatchReviewer>;
  /**
   * The periodic sweep that notices an approval or question left unanswered past its deadline.
   *
   * Assigned after boot, like `taskDispatch`: `wireRuntime` starts it once the services it reads and writes
   * through both exist. Absent only in a test that builds `NodeServices` directly without going through
   * `wireRuntime` — those tests exercise the sweep function itself rather than the timer around it.
   */
  expirySweep?: { stop(): void };
  /**
   * Keeps useful things the owner says, in the background and only once they turned that on.
   *
   * Assigned after boot, like `expirySweep`. Absent in a test that builds `NodeServices` directly, where the notes still
   * work and nothing is ever checked.
   */
  memoryLearning?: MemoryLearning;
  /** Removes working artifacts whose time ran out. Assigned after boot like `expirySweep`, and stopped with it. */
  artifactSweep?: { stop(): void };
  /**
   * What makes a person's standing requests happen on their own: timers, signals matched into runs, runs started.
   *
   * Assigned after boot, like `expirySweep`. Absent in a test that builds `NodeServices` directly; a signal accepted
   * there is still recorded, and is matched the next time a service ticks.
   */
  automation?: { kick(): void; tick(): void; stop(): void };
  /**
   * What carries queued envelopes to paired nodes: a pass every so often, and one at once when something is queued.
   *
   * Assigned after boot, like `automation`. Absent in a test that builds `NodeServices` directly; what is queued there
   * stays in the outbox until a pass runs.
   */
  peerDelivery?: { kick(): void; stop(): void };
  /**
   * External messaging channels: the adapters this node has, deliveries received from them, and the turns and replies
   * they become.
   *
   * Assigned after boot, like `automation`, which it kicks when a channel message is recorded. Absent in a test that
   * builds `NodeServices` directly; a channel message recorded there waits for a service to route it.
   */
  channels?: ChannelService;
  /**
   * The containers that run installed packages' service facets.
   *
   * Assigned after boot, like `taskDispatch`: it reads what is installed and registers capabilities, so it starts once
   * the node's storage and identity exist. Absent in a test that builds `NodeServices` directly, where every service
   * capability is refused as not served by this node.
   */
  serviceHost?: ServiceHost;
  /**
   * The accounts package services work on (`package-connections.ts`): authorization in the system browser, tokens kept
   * on the node, a credential added per egress request. Assigned with the service host; absent in a test that builds
   * `NodeServices` directly, where a package's connection reads as one this node does not make.
   */
  connections?: PackageConnectionBroker;
  /** Durable jobs started by versioned long-running package capabilities. */
  packageJobs?: PackageJobHost;
  /**
   * Short-lived, scoped provider tokens for widget frames whose package declared them (`browser-token-broker.ts`).
   *
   * Assigned after boot. Absent in a test that builds `NodeServices` directly, where every request is answered as
   * unavailable. A node with no provider adapter registered refuses every request as having no adapter.
   */
  browserTokens?: BrowserTokenBroker;
  /**
   * The in-process providers a browser journey asks for tokens from, present only on a node started with
   * `CC_BROWSER_TOKEN_FIXTURE=1` (`test-support/fixture-browser-tokens.ts`). Its presence is the gate for the route
   * that lists what it minted.
   */
  browserTokenFixture?: { issued(): readonly { provider: string; tokenId: string; token: string; instanceId: string; revoked: boolean }[] };
  /**
   * One run of the package update check a browser journey starts when it is ready, present only on a node started with
   * `CC_UPDATE_CHECK_FIXTURE=1` (`test-support/fixture-update-check.ts`). Its presence is the gate for the route that
   * runs it.
   */
  updateCheckFixture?: { run(): Promise<{ packageUpdates: number }> };
  /**
   * Where product reports are filed (`application/product-feedback.ts`). Absent on a real node, which files to
   * ClarkCant's own repository with the person's `github_token`; present only in a test, or on a node started with
   * `CC_GITHUB_FIXTURE=1` (`test-support/fake-github.ts`), where it is an in-process GitHub that reaches no network.
   */
  feedbackGithub?: FeedbackGithub;
  /**
   * The image service photo edits are sent to (`application/image-edits.ts`), and how long the node waits for it. Absent
   * on a real node, which offers FLUX Erase; present in a test, or on a node started with `CC_IMAGE_EDIT_FIXTURE=1`, where
   * the same adapter talks to a stand-in on this machine.
   */
  imageEditProvider?: ImageEditProvider;
  imageEditTiming?: Partial<ImageEditTiming>;
}

/**
 * The selector as the rest of the node sees it.
 *
 * `providerCallCount` exists so that "this path never calls the provider" is an assertion rather
 * than a claim: rendering history, changing a filter, opening a pin and replaying a turn all have
 * to be provably silent, and the only honest way to show that is to count the calls.
 */
export interface JevRuntime {
  config: JevConfig;
  deps: JevDeps;
  providerCallCount: () => number;
  telemetry: () => readonly JevTelemetry[];
}

/**
 * A discriminator unique to this process.
 *
 * A counter alone is not enough. It restarts at one whenever the node restarts, and the rows the
 * previous process wrote are still in the database — so the first message after every restart
 * collides with an id that already exists. That is not an edge case; it is what happens every
 * time the node is started a second time against an existing data directory.
 *
 * The start time separates two runs and the random suffix separates two runs that began in the
 * same millisecond.
 */
const idDiscriminator = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let idCounter = 0;

/**
 * Mint an identifier for a record.
 *
 * Exported so its uniqueness across restarts can be tested directly. The property is not
 * incidental: this is the function whose counter-based predecessor took the node down on the
 * first message after a restart.
 */
export function newId(prefix: string): string {
  idCounter += 1;
  // Still short, still readable, and still ordered within a run, which keeps logs and fixtures
  // legible while making the value unique across runs.
  return `${prefix}_${idDiscriminator}${idCounter.toString(36)}`;
}

/**
 * Wire the selector.
 *
 * The telemetry sink is bounded and in-memory on purpose: it is an operator's window into what the
 * node asked a provider to decide, and it holds no request body, so nothing here needs retention
 * or redaction at rest. It is also the counter the tests read.
 */
function buildJevRuntime(
  options: RuntimeOptions,
  storedCredential?: StoredCredential,
  selection?: () => DecisionProviderSelection | null,
): JevRuntime {
  // The credential and the provider are read per decision, so a key or a provider chosen in Settings applies without a
  // restart.
  const config: JevConfig = liveDecisionConfig(process.env, storedCredential, options.jev?.config, selection);
  const telemetry: JevTelemetry[] = [];
  let providerCalls = 0;

  const deps: JevDeps = {
    config,
    transport: options.jev?.transport ?? createFetchTransport(),
    newRequestId: () => newId("jevreq"),
    onTelemetry: (event) => {
      if (event.event === "call" || event.event === "error" || event.event === "model_drift") {
        providerCalls += 1;
      }
      telemetry.push(event);
      if (telemetry.length > 200) telemetry.shift();
      options.jev?.onTelemetry?.(event);
    },
  };

  return { config, deps, providerCallCount: () => providerCalls, telemetry: () => telemetry };
}

/**
 * Where the project index looks.
 *
 * Not every drive, which is what it looked like it should be. One of this machine's roots is a cloud mount, and
 * a walk that waits for it never finishes: the index spent minutes still holding the previous run's contents,
 * because a scan that does not complete is not allowed to apply its results. That guard is deliberate - a scan
 * that did not see everything cannot say what is gone - so the answer is to look somewhere a walk can finish.
 *
 * So the index covers where work happens: the home folder and the drive this node runs from, which for an
 * operator who started the app inside their project tree is where their projects are. Anywhere else is a
 * preference away (workspace.roots), and the agent can rebuild the index on request. Searching the whole
 * machine is a separate path and still covers every drive.
 */
function indexRoots(): string[] {
  const drive = parse(process.cwd()).root;
  return [...new Set([homedir(), drive])].filter((root) => root !== "");
}

export function bootNodeServices(options: RuntimeOptions): NodeServices {
  // Opened by the entry point when it needs the choice before this container exists; see `RuntimeOptions.runtime`.
  const runtime = options.runtime ?? bootRuntime(options);
  const nodeId = runtime.identity.nodeId;
  // The key a person typed into the interface, so the decider uses it without a restart. Read from the vault at each
  // decision rather than passed in as a value, because the point of storing one is that the node is already running.
  // The provider chosen in Settings is read the same way, at each decision, so choosing one needs no restart either.
  const jevRuntime = buildJevRuntime(
    options,
    (provider) => readCredential(runtime.db, runtime.identity.ownerPrincipalId, DECISION_CREDENTIAL_NAMES[provider]),
    () => readDecisionSelection({ db: runtime.db, now: () => nowInstant() }, runtime.identity.ownerPrincipalId),
  );
  const catalog = registerCatalog(
    new CatalogRegistry(),
    CATALOG_WIDGETS.map((definition) => ({ definition, family: FAMILY_BY_DEFINITION[definition.id] ?? "unknown" })),
  );

  // A capability is registered so the conductor can park a task on it honestly, but it
  // starts not-installed: no worker has loaded it yet.
  for (const capability of PROJECT_WORK_CAPABILITIES) {
    registerCapability(
      { db: runtime.db, nodeId },
      {
        ...capability,
        executionNodeId: nodeId as never,
        readiness: {
          installed: false,
          loaded: false,
          authenticated: false,
          authorized: false,
          healthy: false,
          blockedReason: "the pack is declared but no worker has loaded it on this node",
        },
      },
    );
  }
  // The browser is registered so the dispatcher's policy gate can read its effect category, and never usable: only a
  // browser task the person asked for is dispatched to it, never a message the conductor routes on its own.
  for (const capability of [BROWSER_TASK_CAPABILITY, PUBLIC_HOMEPAGE]) registerCapability(
    { db: runtime.db, nodeId },
    {
      ...capability,
      executionNodeId: nodeId as never,
      readiness: {
        installed: false,
        loaded: false,
        authenticated: false,
        authorized: false,
        healthy: false,
        blockedReason: BROWSER_TASK_NOT_ROUTABLE,
      },
    },
  );

  // The sample dataset is registered through the same path a real one would use, so the
  // renderer never special-cases demo data and the freshness label comes from one place.
  upsertDataset(runtime.db, {
    datasetId: SAMPLE_DATASET.datasetId,
    originNodeId: nodeId,
    rowCount: SAMPLE_DATASET.rows.length,
    freshness: "sample",
    updatedAt: nowInstant() satisfies Instant,
    document: SAMPLE_DATASET,
  });

  const base = {
    db: runtime.db,
    nodeId,
    now: () => nowInstant() satisfies Instant,
    newId,
  } satisfies WidgetDeps & { db: Runtime["db"]; nodeId: string };

  /*
   * A package's instructions pairs are forgotten right after it is uninstalled; one that stopped or failed in between
   * left pairs for a package that is no longer here. They go now, before any turn, so installing or restoring that id
   * later never states its rules again without a new decision. A failure here is said, and the node still starts.
   */
  try {
    forgetUninstalledPackageInstructions({ ...base, principalId: runtime.identity.ownerPrincipalId });
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({ event: "package-instructions-boot-cleanup-failed", reason: error instanceof Error ? error.message : String(error) })}\n`,
    );
  }
  // Where a turn and a composed surface learn the person's interface language: Settings' `experience.language`, read
  // when they are written, so the words the host puts in a conversation are in the language the person reads.
  const localeOf = (principalId: string): AppIntentLocale => preferredAppIntentLocale({ db: runtime.db, now: base.now }, principalId);

  const memorySessions = createMemorySessions({ db: runtime.db, dataDir: runtime.dataDir });

  const conductor: ConductorDeps = {
    ...base,
    sampleRecipes: QUICK_PLAY_RECIPES,
    locale: localeOf,
    resolveProjectCorrection: (input, locale) =>
      resolveCorrectionAndOffer({ projects, principalId: runtime.identity.ownerPrincipalId }, input, locale),
    onUserMessage: (message) => {
      // Before the message is answered, so the answer does not come from a session that still holds the note.
      if (forgetTakenBack({ db: runtime.db, nodeId, principalId: runtime.identity.ownerPrincipalId, now: base.now, newId }, message)) memorySessions.refresh();
    },
    resolveLocalProject: (input, message, locale) =>
      resolveLocalProject(projects, runtime.identity.ownerPrincipalId, input, message, locale),
    ...(options.respondWithModel === undefined ? {} : { respondWithModel: options.respondWithModel }),
    // Forwarded explicitly: accepting an option in the API and not wiring it into the conductor is
    // how a test seam silently does nothing.
    ...(options.composeFromIntent === undefined ? {} : { composeFromIntent: options.composeFromIntent }),
    // A host card that fails its own contract is a node bug; the operator's log says which card and where, never a value.
    reportRejectedHostCard: (diagnostic) => {
      process.stderr.write(`host card dropped: it does not match its contract ${JSON.stringify(diagnostic)}\n`);
    },
    /**
     * Route A: when more than one capability could do the work, Jev picks which one.
     *
     * The candidates are the capabilities the conductor has already filtered as usable — this is
     * "who does this work", not "what is running" — so only the registry's own summary and effect
     * class are described to the selector. A pair that cannot be re-read from the registry when the
     * answer comes back is dropped rather than dispatched to, and anything other than a decisive
     * selection returns `undefined` so the conductor keeps its deterministic order.
     */
    chooseExecutionNode: async ({ intent, candidates }) => {
      const pairs = new Map<string, { capabilityRef: string; executionNodeId: string }>();
      const offered: RuntimeCandidate[] = candidates.map((candidate) => {
        // Opaque handle: something to echo back, never something to construct. The mapping back to
        // the pair stays here rather than being parsed out of the id, so a ref that happens to
        // contain the separator cannot be read as two fields.
        const id = `${candidate.capabilityRef}@${candidate.executionNodeId}`;
        pairs.set(id, {
          capabilityRef: candidate.capabilityRef,
          executionNodeId: candidate.executionNodeId,
        });
        return {
          id,
          kind: "capability",
          label: candidate.capabilityRef,
          describe: `${candidate.capabilityRef} — ${candidate.effectCategory}`,
          capabilities: [candidate.capabilityRef],
          live: true,
          load: 0,
        };
      });

      const decision = await decideRuntimeTarget(
        {
          jev: jevRuntime.deps,
          // Choosing which capability does the work is a decision, not a composition, so it gets the
          // decision deadline the plan sets for the selector — and a fresh one per decision, because
          // a budget captured once carries an absolute `deadlineAt` that expires two seconds into the
          // node's life, after which every decision refuses and it reads like a provider outage.
          budget: () => searchDecisionBudget(jevRuntime.config, { timeoutMs: decisionTimeoutMsFromEnv(process.env) }),
        },
        {
          intent,
          candidates: offered,
          // Re-read the registry rather than trusting the list this closure was handed: a capability
          // can be unloaded while the selector is thinking, and dispatching to it afterwards would
          // be dispatching to something the node no longer offers.
          verify: (id) => {
            const pair = pairs.get(id);
            if (pair === undefined) return false;
            return listCapabilitySummaries({ db: runtime.db, nodeId }, { usableOnly: true }).some(
              (summary) =>
                summary.ref === pair.capabilityRef && summary.executionNodeId === pair.executionNodeId,
            );
          },
        },
      );

      if (decision.status === "none") return "none";
      if (decision.status !== "selected") return undefined;
      return pairs.get(decision.id);
    },
    validateProps: (
      definition: WidgetDefinition,
      props: Record<string, unknown>,
    ): { ok: true } | { ok: false; problems: string[] } => {
      const result = validateProps(definition, props);
      return result.ok ? { ok: true } : { ok: false, problems: result.problems };
    },
    compositionHost: createCompositionHost({ db: runtime.db, registry: catalog, locale: localeOf }),
  };

  const sessions = sessionStoreDepsFrom({
    db: runtime.db,
    nodeId,
    dataDir: runtime.dataDir,
    now: () => nowInstant() satisfies Instant,
  });
  // Created before anything can write into it, so a session created later cannot be the first thing
  // to discover that the directory is missing.
  ensureSessionsDirectory(runtime.dataDir);

  // The extension is loaded into the connection the node actually uses, once. A node without it
  // searches lexically and says so, which is why this returns a status rather than throwing.
  const vectorExtension = loadVectorExtension(runtime.db);
  const vectors: VectorIndexService = createVectorIndexService(
    {
      db: runtime.db,
      principalId: runtime.identity.ownerPrincipalId,
      enabled: semanticSearchFromEnv(process.env),
      now: () => nowInstant(),
    },
    vectorExtension,
    async () => (await loadLocalEmbedder()).provider,
  );

  const search: SessionSearchDeps = {
    db: runtime.db,
    nodeId,
    // The node's own principal. Search is authorized by the transport, and this record is what the
    // repository filters on, so the two cannot disagree.
    principalId: runtime.identity.ownerPrincipalId,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    now: () => nowInstant() satisfies Instant,
    // The decision layer is wired but off by default: the Phase 8 baseline answered 96.8% of lexical
    // queries with BM25 alone, and a selector that cannot repair missing vocabulary is not worth a
    // call per search until the calibration says otherwise.
    decider: {
      jev: jevRuntime.deps,
      // Per search, not per boot: the deadline is absolute, so a value captured here would already
      // have expired by the time the first query arrived.
      budget: () => searchDecisionBudget(jevRuntime.config, { timeoutMs: decisionTimeoutMsFromEnv(process.env) }),
    },
    deciderMode: searchDeciderFromEnv(process.env),
    // A getter, not a snapshot: the model is loaded after boot, and a search issued in the meantime
    // must see the state as it is now rather than the state at startup.
    get semantic() {
      return vectors.semantic();
    },
  };

  // Started but deliberately not awaited. A node still opening its database has to answer searches,
  // and a model that takes ten seconds to load must not hold up the health route. The catch is not
  // decoration: an unhandled rejection ends the process on Node, and the vector index is optional —
  // a node that cannot load it searches lexically and says so through `vectors.status()`.
  void vectors.ensure().catch(() => undefined);

  const preferences = {
    db: runtime.db,
    nodeId,
    now: () => nowInstant() satisfies Instant,
    newId,
  };
  /**
   * Approved roots and ignores, from the user's own preferences.
   *
   * The default root is the home directory — the user's decision, because this application is for
   * more than code — and the default ignore list is the system one in the scanner. A preference
   * shaped like an array of strings is read defensively: a malformed value falls back to the default
   * rather than crashing a scan.
   */
  const stringList = (key: string, fallback: readonly string[]): string[] => {
    const record = getPreference(preferences, {
      principalId: runtime.identity.ownerPrincipalId,
      key,
      scope: "global",
    });
    const value = record?.value;
    if (!Array.isArray(value)) return [...fallback];
    const strings = value.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
    return strings.length === 0 ? [...fallback] : strings;
  };

  const projects: ProjectFinderDeps = {
    db: runtime.db,
    nodeId,
    now: () => nowInstant() satisfies Instant,
    newId,
    roots: () => stringList("workspace.roots", indexRoots()),
    ignore: () => stringList("workspace.ignore", []),
    home: homedir,
    decider: {
      jev: jevRuntime.deps,
      // Choosing a directory is a decision, not a composition, so it gets the decision deadline —
      // and a fresh one per lookup, because an absolute deadline captured at boot would mean the
      // finder never asks the selector at all.
      budget: () => searchDecisionBudget(jevRuntime.config, { timeoutMs: decisionTimeoutMsFromEnv(process.env) }),
    },
  };
  resourceReferencesOf(runtime).register(CODE_SYMBOL_KIND, codeSymbolReader(projects));

  const projectSessions = options.projectSessions ?? createProjectSessionStarter({
    sessionDir: sessionsDirectory(runtime.dataDir),
    ...(options.model === undefined
      ? {}
      : { model: { provider: options.model.provider, id: options.model.id } }),
    ...(process.env.CC_PI_AGENT_DIR === undefined ? {} : { agentDir: process.env.CC_PI_AGENT_DIR }),
    ...(options.projectSessionAdapter === undefined ? {} : { createAdapter: options.projectSessionAdapter }),
    skillFile: (name, filePath) => skillFileFor({ runtime, conductor }, name, filePath),
    // What the session's model may be sent, read from the pool when the session starts.
    allowedDataClasses: (model) =>
      allowedDataClassesForModel(readModelPool(runtime.db, runtime.identity.ownerPrincipalId), model),
    hasLocalModel: (dataClass) => hasLocalModelFor(readModelPool(runtime.db, runtime.identity.ownerPrincipalId), dataClass),
    onSessionFile: ({ sessionId, sessionFile, conversationId }) => {
      registerSessionFile(sessions, {
        sessionId,
        principalId: runtime.identity.ownerPrincipalId,
        ...(conversationId === undefined ? {} : { conversationId }),
        path: sessionFile,
      });
    },
  });

  const compose: ComposeDeps = {
    ...base,
    dataDir: runtime.dataDir,
    registry: catalog,
    jev: {
      deps: jevRuntime.deps,
      // A fresh budget per composition step, so one turn's selector calls cannot spend the next
      // turn's deadline.
      budget: () => createJevBudget(jevRuntime.config),
    },
    // The node's own display timezone, falling back to UTC so a value is always returned rather
    // than a guess dressed up as a fact.
    timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    locale: localeOf,
  };

  return {
    runtime,
    controlSessions: createControlSessionRegistry(),
    terminals: createTerminalRegistry({ dataDir: runtime.dataDir }),
    hostControl: createHostControlAcks(),
    widgetPerforms: createWidgetPerformAcks(),
    secretForms: createSecretForms({ db: runtime.db, nodeId: runtime.identity.nodeId }),
    piSessions: createPiSessionWatcher({ roots: () => defaultPiSessionRoots(runtime.dataDir) }),
    webAccess: new WebAccess({ db: runtime.db, identity: runtime.identity, dataDir: runtime.dataDir, now: () => nowInstant() }),
    uploads: new UploadLedger(),
    exposure: LOOPBACK_ONLY,
    browser: createBrowserHandoff(),
    machineRoots,
    conductor,
    model: options.model ?? null,
    jev: jevRuntime,
    catalog,
    missingFamilies: missingCompositionFamilies(catalog),
    compose,
    sessions,
    memorySessions,
    search,
    vectors,
    projects,
    projectSessions,
    loadProjectWorkPack: (loadOptions) =>
      loadPack({
        deps: { db: runtime.db, nodeId },
        refs: PROJECT_WORK_CAPABILITIES.map((capability) => capability.ref),
        ...(loadOptions?.timeoutMs === undefined ? {} : { timeoutMs: loadOptions.timeoutMs }),
      }),
    describe: () => ({ node: process.version, platform: process.platform, arch: process.arch }),
  };
}

/* ------------------------------------------------------------------ *
 * Timeline assembly
 * ------------------------------------------------------------------ */

export interface TimelineInstanceView {
  instanceId: string;
  definitionId: string;
  definitionVersion: string;
  /** Digest of the exact definition this instance was created against. */
  definitionDigest: string;
  lifecycle: string;
  revision: number;
  props: Record<string, unknown>;
  dataRefs: string[];
  actionBindingIds: string[];
  /** Live state, so a control renders at the value the server holds rather than a guess. */
  state?: Record<string, unknown>;
  stateRevision?: number;
  /**
   * Which surface currently owns the live instance.
   *
   * The surface only, never the owner token: a token in a payload is a token that ends up in a log,
   * and holding one is what authorizes releasing somebody else's claim.
   */
  ownerSurface?: "inline" | "pin" | "detached";
  /** Set when this instance is a composed surface, so the client can fetch its spec and bundle. */
  compositionId?: string;
  /**
   * The actions this instance holds, each with the digest a click must send back and whether it can run now.
   *
   * Present only when the instance holds one. The kind of each action is left out on purpose: a surface draws a button
   * from what it shows and whether it is usable, and the node decides what pressing it does.
   */
  actions?: TimelineActionView[];
}

/** One bound action as a surface may show it. */
export interface TimelineActionView {
  actionBindingId: string;
  label: string;
  effectCategory: string;
  bindingDigest: string;
  viewOperation?: string;
  available: boolean;
  /** Why it cannot run now, when it cannot: the reason a click would be refused with. */
  unavailableCode?: string;
  unavailableReason?: string;
  /**
   * The names what a use sends goes under, when it sends something: a form's field names, or the one key a list item's
   * id goes to. Absent for a button, which sends nothing.
   */
  inputKeys?: string[];
}

/**
 * A historical capture, separate from the live instance above.
 *
 * They are deliberately two lists. A message renders a snapshot — immutable values at a revision —
 * while the live instance is wherever the data has got to since. Merging them is exactly how a
 * transcript ends up showing today's numbers under yesterday's timestamp.
 */
export interface TimelineSnapshotView {
  snapshotId: string;
  messageId: string;
  instanceId?: string;
  capturedRevision: number;
  capturedAt: string;
  stale: boolean;
  presentationRef: string;
  bundleRef?: string;
  catalogDigest?: string;
  /** Empty when the snapshot is unreadable. */
  textAlternative: string;
  /**
   * The stored snapshot could not be read back, so the message's widget is shown as unreadable rather than drawn.
   *
   * One such row must not stop the rest of the conversation from opening; it is logged on the node, and the page says
   * what failed in the person's language.
   */
  unreadable?: true;
}

export interface Timeline {
  conversationId: string;
  /** Client replay cursor: the highest event sequence already reflected. */
  cursor: number;
  messages: unknown[];
  pins: ReturnType<typeof listPinsForConversation>;
  /**
   * Widget instances the messages reference, with the props needed to render them.
   *
   * The client resolves the renderer from its own catalog bundle rather than being sent
   * component code, so a definition reference stays a reference instead of becoming a
   * delivery mechanism for executable payloads.
   */
  instances: TimelineInstanceView[];
  snapshots: TimelineSnapshotView[];
  metadata: { messageCount: number; taskCount: number; updatedAt: string };
  /** Tasks the client should show as in flight, so it never invents a status. */
  activeTaskIds: string[];
  /** Which part of the conversation `messages` is, by message sequence (`TimelineWindow`). */
  window: TimelineWindow;
}

/** Widget dependencies for read-only lookups. Only the node's own runtime is read, so that is all it asks for. */
function readDeps(services: Pick<NodeServices, "runtime">): WidgetDeps {
  return {
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    now: () => nowInstant() satisfies Instant,
    newId,
  };
}

/**
 * Build a timeline page.
 *
 * Messages and the instances they reference are returned together. A message rendering a
 * widget whose props are missing would show an empty surface, and fetching the two halves
 * separately would let them disagree while the user is looking at them.
 *
 * Narrowed to the node's runtime because that is the whole of what it reads: a caller holding only part of the
 * services bundle can still build a page.
 *
 * The page is the newest one unless the caller asks for another (`TimelinePageQuery`). Every route that answers a
 * change with the conversation answers with the newest page: that is where the change shows, and a client holding
 * older history merges the page into what it holds by the window's sequences instead of being sent back to the start.
 *
 * Instances come with the page for every message on it, for every pin, and for `instanceIds`: a widget acted on far
 * up the conversation is not on the newest page, and the client still has to draw it as it now is.
 */
export function buildTimeline(
  services: Pick<NodeServices, "runtime"> & Partial<Pick<NodeServices, "serviceHost">>,
  input: { conversationId: string; page?: TimelinePageQuery; limit?: number; instanceIds?: readonly string[] },
): Timeline {
  const { db } = services.runtime;
  const deps = readDeps(services);
  const read = messagePage(db, input.conversationId, input.page ?? { kind: "latest" }, input.limit ?? TIMELINE_PAGE_DEFAULT_LIMIT);
  const messages = read.messages;
  const pins = listPinsForConversation(deps, input.conversationId);

  const instanceIds = new Set<string>(input.instanceIds ?? []);
  for (const pin of pins) instanceIds.add(pin.instanceId);
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === "widget-ref") instanceIds.add(block.instanceId);
      if (block.type === "surface" && block.snapshot.instanceId) instanceIds.add(block.snapshot.instanceId);
    }
  }

  const instances: TimelineInstanceView[] = [];
  for (const instanceId of instanceIds) {
    const placed = getInstance(deps, instanceId);
    if (!placed) continue;
    // A calendar placed before it had views gets the view binding a new one is placed with, so what a person switches
    // to is saved and described like on any other calendar.
    // A note placed before notes could be saved is given the binding its Save writes through, the same way.
    const instance = withNoteSaveBinding(deps, withCalendarViewBinding(deps, placed));
    // A built-in widget's state saved by an older version of it is read in the shape its renderer draws today.
    const definition = CATALOG_WIDGETS.find((candidate) => candidate.id === instance.definitionRef.id);
    const state = liveStateOf(deps, instance.instanceId, definition);
    const owner = liveOwnerOf(deps, instance.instanceId);
    const composition = findCompositionByInstance(db, instance.instanceId, instance.ownerPrincipalId);
    const actions = instance.actionBindingIds.flatMap((bindingId): TimelineActionView[] => {
      const binding = getActionBinding(deps, bindingId);
      if (binding === undefined) return [];
      const inputKeys = Object.keys((binding.inputSchema.properties ?? {}) as Record<string, unknown>);
      const availability = bindingAvailability(
        { db, nodeId: services.runtime.identity.nodeId, serviceHost: services.serviceHost },
        binding,
      );
      return [
        {
          actionBindingId: binding.actionBindingId,
          label: binding.label,
          effectCategory: binding.effectCategory,
          bindingDigest: binding.bindingDigest,
          ...(binding.proposal.kind === "view" ? { viewOperation: binding.proposal.operation } : {}),
          available: availability.available,
          ...(availability.available ? {} : { unavailableCode: availability.code, unavailableReason: availability.reason }),
          ...(inputKeys.length === 0 ? {} : { inputKeys }),
        },
      ];
    });
    instances.push({
      instanceId: instance.instanceId,
      definitionId: instance.definitionRef.id,
      definitionVersion: instance.definitionRef.version,
      definitionDigest: instance.definitionRef.packageDigest,
      lifecycle: instance.lifecycle,
      revision: instance.revision,
      props: instance.props,
      dataRefs: instance.dataRefs,
      actionBindingIds: instance.actionBindingIds,
      ...(state === undefined ? {} : { state: state.body, stateRevision: state.revision }),
      ...(owner === undefined ? {} : { ownerSurface: owner.surface }),
      ...(composition === undefined ? {} : { compositionId: composition.compositionId }),
      ...(actions.length === 0 ? {} : { actions }),
    });
  }

  const snapshots: TimelineSnapshotView[] = [];
  for (const message of messages) {
    const unreadable = (row: UnreadableSnapshot): void => {
      process.stderr.write(
        `timeline: snapshot ${row.snapshotId} of message ${row.messageId} in ${input.conversationId} could not be read; ` +
          `it is shown as unreadable and the rest of the conversation opens (${row.problem.replaceAll("\n", " ").slice(0, 500)})\n`,
      );
      snapshots.push({
        snapshotId: row.snapshotId,
        messageId: row.messageId,
        ...(row.instanceId === undefined ? {} : { instanceId: row.instanceId }),
        capturedRevision: row.capturedRevision,
        capturedAt: row.capturedAt,
        stale: row.stale,
        presentationRef: "",
        textAlternative: "",
        unreadable: true,
      });
    };
    for (const snapshot of listSnapshotsForMessage(db, message.messageId, unreadable)) {
      snapshots.push({
        snapshotId: snapshot.snapshotId,
        messageId: snapshot.messageId,
        ...(snapshot.instanceId === undefined ? {} : { instanceId: snapshot.instanceId }),
        capturedRevision: snapshot.capturedRevision,
        capturedAt: snapshot.capturedAt,
        stale: snapshot.stale,
        presentationRef: snapshot.presentationRef,
        ...(snapshot.bundleRef === undefined ? {} : { bundleRef: snapshot.bundleRef }),
        ...(snapshot.catalogDigest === undefined ? {} : { catalogDigest: snapshot.catalogDigest }),
        textAlternative: snapshot.textAlternative,
      });
    }
  }

  const metadata = conversationMetadata(db, input.conversationId);

  return {
    conversationId: input.conversationId,
    cursor: metadata.cursor,
    messages,
    pins,
    instances,
    snapshots,
    metadata: {
      messageCount: metadata.messageCount,
      taskCount: metadata.taskCount,
      updatedAt: metadata.updatedAt,
    },
    activeTaskIds: listActiveTasks(db, input.conversationId).map((task) => task.taskId),
    window: {
      version: TIMELINE_WINDOW_VERSION,
      fromSequence: read.fromSequence,
      toSequence: read.toSequence,
      hasOlder: read.hasOlder,
      hasNewer: read.hasNewer,
      sequences: read.sequences,
    },
  };
}
