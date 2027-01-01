import { capabilityInvokeDeps } from "../application/capability-invoke.ts";
import { join } from "node:path";

import { type Instant } from "@clarkcant/contracts";
import { type CoordinationDeps, readExecutionPolicy, type TaskServiceDeps } from "@clarkcant/core";
import { RealPiAdapter } from "@clarkcant/pi-adapter";
import { appendAuditEvent, getTask, readCredential } from "@clarkcant/storage";

import { providerAuthPort } from "../application/provider-sign-in.ts";
import { createWidgetDevSessions } from "../application/widget-dev-sessions.ts";
import { readNodeDirectory } from "../application/widget-dev-store.ts";

import { DEFAULT_NARROWING } from "../autonomy-settings.ts";
import { contextBundlesFor } from "../context-bundle.ts";
import { contextPlannerFromEnv } from "../context-planner.ts";
import { interactionDepsFor } from "../gateway.ts";
import { nodeOperationGuard } from "../operation-guard.ts";
import { type InteractionDeps } from "../interactions.ts";
import { createModelCatalogue, type ModelTurn, type ViewDescriptor } from "../model-turn.ts";
import { nodeAllowedDataClasses, nodeConditionalInstructions, nodeModelForDataClass, workerModelCandidates } from "./model-bootstrap.ts";
import { type CommandToolDeps } from "../node-tools.ts";
import { executionScopesOf, workFoldersOf } from "../execution-scope.ts";
import { ownedResources } from "../preflight.ts";
import { refreshProjectIndex } from "../project-finder.ts";
import { startAutomationService } from "../automation-service.ts";
import { startChannelService } from "../channels/channel-service.ts";
import { resumeTasksWaitingOnCapability } from "../capability-waiters.ts";
import { startArtifactSweep } from "../artifact-broker.ts";
import { startExpiryNoticeSweep } from "../expiry-notices.ts";
import { startParkedTaskGapSweep } from "../gap-parked-tasks.ts";
import { followUpWorkSource, releaseFollowUps } from "../coding-agents/follow-up.ts";
import { releaseIsolationWaiters } from "../isolation-release.ts";
import { appendHostReply } from "../routes/conversations.ts";
import { createGithubPolling } from "../github-polling.ts";
import { createPackageSignalPolling, pollAll } from "../package-signal-polling.ts";
import { tellNoticeTurnedDown } from "../peer-notices.ts";
import { tellSkipped, tellStuck } from "../peer-skip.ts";
import { watchPeerOutages } from "../peer-outage.ts";
import { startPeerDelivery } from "../peer-signals.ts";
import { artifactIntakeDeps, resumeTaskInputs, settleUndeliveredTasks } from "../delegation-handlers.ts";
import { reportTaskEffects } from "../delegation.ts";
import { placeInputs } from "../delegated-inputs.ts";
import { watchMeshTasks } from "../mesh-reconcile.ts";
import { resumeHandOvers } from "../mesh-tasks.ts";
import { resumeArtifactIntake } from "../delegated-artifacts.ts";
import { createMemoryReader, type MemoryReader } from "../memory-reader.ts";
import { taskDispatchReports } from "../task-reporting.ts";
import { startMemory } from "./memory-bootstrap.ts";
import { createSecretBroker, nodeSecretBroker } from "../secret-broker.ts";
import { type RequestSecretDeps } from "../request-secret.ts";
import { detectServiceEngine, readEngineCapacity } from "../service-container.ts";
import { createServiceHost, engineContainers, packageRootFrom, resourceProfilePolicy } from "../service-host.ts";
import { type EgressAuditEvent, egressAllowsPrivateNetwork, egressSecretProblem } from "../service-egress.ts";
import { type ConnectionAuditEvent, createPackageConnectionBroker } from "../package-connections.ts";
import { type BrowserTokenAuditEvent, createBrowserTokenBroker } from "../browser-token-broker.ts";
import { sessionsDirectory } from "../session-store.ts";
import { type NodeServices } from "../services.ts";
import type { NodeWork } from "./work-bootstrap.ts";
import type { WorkSource } from "../work-supervisor.ts";
import { removeIdleTaskProfiles } from "../task-browser.ts";
import { createTaskDispatcher, stopTask, type TaskDispatcher } from "../task-dispatch.ts";
import { createCodingAgentHost } from "../coding-agents/host.ts";
import { ownerLocale } from "../host-text.ts";
import { startUpdateCheckTimer } from "../update-checks.ts";
import { buildViewCatalog } from "../view-catalog.ts";
import { mediaPolicyFromEnv } from "../media-views.ts";
import { nodeWorkerModel } from "../worker-model.ts";
import { createPatchReviewer } from "../selected-patch-review.ts";
import { type FixtureGates } from "./fixtures.ts";

/**
 * The wiring that runs once the node exists.
 *
 * The conductor is assembled with the model turn already in hand, but a turn reads most of what the node owns only
 * when a message arrives - the session store, the search index, the project finder, the command path, the
 * interaction manager, the secret broker. This is where each of those is published, after `bootNodeServices` has
 * returned, which is the first moment any of them exists.
 *
 * Nothing here changes what a route sees: the same fields are assigned in the same order as they were when this was
 * the middle of `main.ts`, including the startup lines and the bounded project index scan, which is started here
 * rather than awaited so the node is listening while it runs.
 */

/** How late a fixture node answers each file read a package service makes (`ServiceHostOptions.timings`). */
const FIXTURE_ARTIFACT_READ_DELAY_MS = 700;

/** The mutable seams this module fills in, and the model turn reads back through getters. */
export interface RuntimeWiring {
  session: { index?: NodeServices["sessions"]; principalId?: string };
  search: { deps?: NodeServices["search"] };
  project: { deps?: NodeServices["projects"] };
  approval: { deps?: CoordinationDeps };
  command: { deps?: CommandToolDeps };
  interaction: { deps?: (conversationId: string) => InteractionDeps };
  secret: { deps?: RequestSecretDeps };
  model: { compose?: NodeServices["compose"] };
}

/** One empty seam per wiring, so the entry point never builds one of these itself. */
export function createRuntimeWiring(): RuntimeWiring {
  return { session: {}, search: {}, project: {}, approval: {}, command: {}, interaction: {}, secret: {}, model: {} };
}

/**
 * What the scripted composition offers here, typed structurally so this module never names `test-support/`.
 *
 * Each seam is called under a gate the entry point read from the environment, so a node without a gate is never
 * handed this object and no fixture code is reached.
 */
export interface ScriptedRuntimeSeams {
  arrangeModelNode: (input: { services: NodeServices; dataDir: string }) => void;
  applyScriptedTurnControl: (services: Pick<NodeServices, "turnControl">) => void;
  applyScriptedBackgroundControl: (services: NodeServices) => void;
  createMemoryFixture: () => MemoryReader;
}

export interface RuntimeBootstrapDeps {
  services: NodeServices;
  dataDir: string;
  wiring: RuntimeWiring;
  /** Read once, so a node either says it is running a fixture or it does not. */
  gates: FixtureGates;
  fixtures: ScriptedRuntimeSeams | undefined;
  modelTurn: ModelTurn | undefined;
  /** Filled here, so the model may show a surface from its first turn. */
  viewCatalog: ViewDescriptor[];
  /** The node's work supervisor and journal (`work-bootstrap.ts`); absent in a caller that runs no supervisor. */
  work?: NodeWork;
}

/** What `wireRuntime` starts that the entry point has to stop again when the node closes. */
export interface RuntimeHandles {
  /** Stops the periodic update-check timer (§ update-checks.ts). A no-op on a fixture node, which never starts one. */
  stopUpdateChecks: () => void;
  /**
   * Stops watching widget dev folders and waits, bounded, for work their sessions already started, such as removing a
   * superseded snapshot (`WidgetDevSessions.close`). Awaited before the database closes.
   */
  closeWidgetDev: () => Promise<void>;
}

/** Only a task held here is work on this node. A guessed id must never reach a parked task or a peer. */
export function taskWorkSource(coordination: TaskServiceDeps, dispatcher: TaskDispatcher): WorkSource {
  return {
    kind: "task",
    list: () => dispatcher.work(),
    cancel(taskId) {
      if (!dispatcher.holds(taskId)) return false;
      // A repeated request while the worker exits must not send another signal or claim it already stopped.
      const state = getTask(coordination.db, taskId)?.state;
      if (state === "cancel_requested") return "requested";
      if (state === "cancelled") return "stopped";
      // A parked run or one tidying up after its report can no longer confirm a new request.
      if (state === "waiting_approval" || !dispatcher.reportPending(taskId)) return false;
      const outcome = stopTask(coordination, dispatcher, taskId);
      if (!outcome.ok) return false;
      return outcome.confirmed ? "stopped" : "requested";
    },
  };
}

/**
 * Publish every seam the node owns, and report what the node is.
 */
export function wireRuntime(deps: RuntimeBootstrapDeps): RuntimeHandles {
  const { wiring } = deps;
  const modelTurn = deps.modelTurn;
  const modelFixture = deps.gates.model;
  const sessionFixture = deps.gates.session;
  const fixtures = deps.fixtures;

  wiring.session.index = deps.services.sessions;
  wiring.session.principalId = deps.services.runtime.identity.ownerPrincipalId;
  wiring.search.deps = deps.services.search;
  // The turn control the gateway needs to answer a message that arrives while something is running. Assigned here
  // rather than passed into bootNodeServices, because the model turn is built above and the services just below it,
  // and this is the first line where both exist.
  if (modelTurn !== undefined) {
    deps.services.memorySessions.runsOn(() => modelTurn.dropOutdatedSessions());
    deps.services.turnControl = {
      running: () => modelTurn.running(),
      answering: () => modelTurn.answering(),
      watchAnswer: (conversationId) => modelTurn.watchAnswer(conversationId),
      interrupt: (conversationId) => modelTurn.interrupt(conversationId),
      steer: (conversationId, text, origin, voice, asked) => modelTurn.steer(conversationId, text, origin, voice, asked),
      runInBackground: (input) => modelTurn.runInBackground(input),
      stopBackgroundSessions: (reason) => modelTurn.stopBackgroundSessions(reason),
      runningMs: (conversationId) => modelTurn.runningMs(conversationId),
    };
    // The same line, for the same reason: the adapter exists above this and the services below it.
    deps.services.extensions = modelTurn.extensions;
    deps.services.piSettings = modelTurn.piSettings;
    deps.services.skills = { list: modelTurn.skills, body: modelTurn.skillBody, source: modelTurn.skillSource };
  }
  /*
   * A turn control for a fixture node.
   *
   * Starting a background session is the one path a node cannot answer from a recipe: it goes through the turn control,
   * which only exists when a model turn does — and a fixture node has none by design, because it answers with scripts
   * rather than a provider. Without this, the browser half of that path is untestable: the client would report the
   * node's refusal, which is correct behaviour and not the thing a test of the selection menu should be measuring.
   *
   * It is not a model. It says so, waits a moment, and answers with a fixture sentence. The wait is the point: a session
   * that starts and finishes inside the same millisecond is a session no client can ever draw, and drawing it — the
   * chip in the header, the reply in the conversation — is exactly what the browser test asserts.
   */
  if (modelFixture) {
    fixtures?.applyScriptedTurnControl(deps.services);
  }

  /*
   * The catalogue is published whether or not a turn exists, because it is how a node stops having no model: the
   * picker that fills that gap reads it, and publishing it only alongside a turn is what left every fresh node with an
   * empty list and no way to choose. Published as a function rather than a snapshot, so a provider added by upgrading
   * pi is visible without restarting the node.
   *
   * Not on a fixture node. That one deliberately reports no model and no catalogue, and other journeys assert exactly
   * that; reading whatever pi the machine running the suite happens to have would also make the suite depend on the
   * machine it runs on.
   */
  if (modelTurn !== undefined) {
    deps.services.modelCatalogue = modelTurn.catalogue;
    if (modelTurn.usage !== undefined) deps.services.usage = modelTurn.usage;
    if (modelTurn.providerAuth !== undefined) deps.services.providerAuth = modelTurn.providerAuth;
    deps.services.currentModel = () => {
      const limitMs = modelTurn.turnLimitMs();
      return { ...modelTurn.configuredModel(), ...(limitMs === undefined ? {} : { maxWallClockMs: limitMs }) };
    };
  } else if (!modelFixture) {
    // One adapter for both, so a sign-in made before any model is chosen is visible to the catalogue that follows it.
    const adapter = new RealPiAdapter({ cwd: process.cwd(), builtinTools: [] });
    deps.services.modelCatalogue = createModelCatalogue({ cwd: process.cwd(), adapter });
    const providerAuth = providerAuthPort(adapter);
    if (providerAuth !== undefined) deps.services.providerAuth = providerAuth;
  }
  wiring.project.deps = deps.services.projects;
  wiring.approval.deps = {
    db: deps.services.runtime.db,
    nodeId: deps.services.runtime.identity.nodeId,
    now: () => new Date().toISOString() as never,
    // The conductor's own id generator, so an approval id looks like every other id this node writes.
    newId: deps.services.conductor.newId,
  };
  const scopes = executionScopesOf(deps.services);
  wiring.command.deps = {
    // Omitted when the node has no approval route at all, so `confirm` refuses honestly instead of
    // throwing from inside the tool.
    ...(wiring.approval.deps === undefined ? {} : { approvals: () => wiring.approval.deps as CoordinationDeps }),
    // The one canonical reader, at the proposal rather than at boot: a mode change has to change what happens to
    // the next command, not the next process. It answers whether or not this node has ever stored a policy — a node
    // that stored one of the two legacy families gets that family, joined pointwise and stored.
    autonomy: () =>
      readExecutionPolicy(
        { db: deps.services.runtime.db, now: () => new Date().toISOString() as Instant },
        deps.services.runtime.identity.ownerPrincipalId,
      ),
    // Where a command may start: the workspace roots from settings, the node's own data directory, and the directory
    // the operator launched it from. The last one matters because a node started inside a checkout is being pointed at
    // that checkout by a person. How far it may go from there is `scopes`.
    resources: () => workFoldersOf(deps.services),
    scopes,
    grants: () => ({
      db: deps.services.runtime.db,
      principalId: deps.services.runtime.identity.ownerPrincipalId,
      now: () => new Date().toISOString() as Instant,
    }),
    fallbackCwd: () => scopes.startFolder(process.cwd()),
    // The owner's interface language, read per command, for the card's description and the row a command leaves.
    language: () => ownerLocale(deps.services.runtime),
    // The same decision layer the finder uses: one adapter, one policy, one fallback chain. A node with
    // no configured selector reports `unavailable`, and the person's fail-open setting decides what that
    // means — which is not the same thing as a guardrail that said yes.
    guardrails: nodeOperationGuard(() => deps.services.projects),
    narrowing: DEFAULT_NARROWING,
    /**
     * The secret broker, with the trail attached.
     *
     * Wired here rather than inside the tool because the broker is the only thing that reads a value: every use of a
     * secret passes through `withSecret` or `environmentFor`, so this is the one place an audit entry cannot be
     * forgotten.
     */
    broker: nodeSecretBroker({
      db: deps.services.runtime.db,
      principalId: deps.services.runtime.identity.ownerPrincipalId,
      nodeId: deps.services.runtime.identity.nodeId,
      newId: (prefix) => deps.services.conductor.newId(prefix),
    }),
    newId: () => deps.services.conductor.newId("run"),
    // Where a finished command is written down. The trail is the node's, and the sink is how a tool that does not know
    // about the database still ends up in it.
    audit: (event) =>
      appendAuditEvent(deps.services.runtime.db, {
        auditId: deps.services.conductor.newId("audit"),
        principalId: deps.services.runtime.identity.ownerPrincipalId,
        nodeId: deps.services.runtime.identity.nodeId,
        kind: "command",
        summary: event.summary,
        outcome: event.outcome,
        ...(event.ref === undefined ? {} : { ref: event.ref }),
        ...(event.origin === undefined ? {} : { origin: event.origin }),
        at: new Date().toISOString() as Instant,
      }),
  };
  wiring.interaction.deps = (conversationId) => interactionDepsFor(deps.services, conversationId);
  wiring.secret.deps = {
    db: deps.services.runtime.db,
    principalId: deps.services.runtime.identity.ownerPrincipalId,
    newId: deps.services.conductor.newId,
    now: () => new Date().toISOString() as Instant,
    nodeId: deps.services.runtime.identity.nodeId,
    forms: deps.services.secretForms,
  };

  // A fixture node arranges its own precondition: the scripted command proposal has to have somewhere to
  // run, and a browser run must never depend on a developer's real approved folders.
  if (modelFixture) {
    fixtures?.arrangeModelNode({ services: deps.services, dataDir: deps.dataDir });
  }
  wiring.model.compose = deps.services.compose;

  /*
   * The dispatch vertical slice: a dispatched task now has a worker behind it.
   *
   * Not on a fixture node, for the same reason the pack probe skips it: `CC_SESSION_FIXTURE` exists so
   * a scripted node never spawns a real process, and a task the fixture path dispatches should stay
   * honestly parked in `dispatched` rather than quietly running a worker no browser test expects.
   *
   * The reporting closure is built here, not inside `task-dispatch.ts`, because it is the one place
   * both the dispatcher and `appendHostReply` exist — the module that owns the route family already
   * exports it for exactly this reason (`startBackgroundWork` uses the same shape).
   */
  let memoryReader = modelFixture ? fixtures?.createMemoryFixture() : undefined;
  // A fixture node evaluates skills with the same scripted reader it checks memory with.
  if (memoryReader !== undefined) deps.services.skillModel = memoryReader;
  if (!sessionFixture) {
    const workerModel = nodeWorkerModel({
      modelTurn,
      candidates: () => workerModelCandidates(deps.services, modelTurn?.configuredModel()),
      env: process.env,
      storedCredential: (name) =>
        readCredential(deps.services.runtime.db, deps.services.runtime.identity.ownerPrincipalId, name),
    });
    if (workerModel.available()) {
      deps.services.reviewSelectedPatch = createPatchReviewer(deps.services, workerModel,
        (model) => nodeAllowedDataClasses(deps.services, model));
    }
    memoryReader ??= createMemoryReader(deps.services, workerModel, (model) => nodeAllowedDataClasses(deps.services, model));
    deps.services.skillModel = memoryReader;
    const codingAgents = createCodingAgentHost(deps.services);
    deps.services.codingAgents = codingAgents;
    const dispatcher = createTaskDispatcher({
      conductor: deps.services.conductor,
      guard: nodeOperationGuard(() => deps.services.projects),
      workerModel,
      codingAgents,
      dataDir: deps.services.runtime.dataDir,
      projectRoots: () => deps.services.projects.roots(),
      ownedRoots: () =>
        ownedResources([...deps.services.projects.roots(), deps.services.runtime.dataDir, process.cwd()]).roots,
      ownerPrincipalId: () => deps.services.runtime.identity.ownerPrincipalId,
      // What the conversation holds about the task's goal, read by its worker on demand; the same bundles a background
      // run reads, so both share a retrieval pass. Off with the context planner.
      contextBundles: () =>
        contextPlannerFromEnv(process.env) === "off" ? undefined : contextBundlesFor(deps.services.runtime.db),
      // Narrowed to the model the worker launched on, so retrieved context above what it may receive is never offered.
      allowedDataClasses: (model) => nodeAllowedDataClasses(deps.services, model),
      // Project guidance for the folders a task is given, read by the same reader the conversation's turns use.
      conditionalInstructions: () => nodeConditionalInstructions(process.env, deps.services),
      // A task that changes a repository works in a worktree kept here, never in the person's own tree.
      worktreesDir: () => join(deps.services.runtime.dataDir, "worktrees"),
      websiteProjects: deps.services.projects,
      scheduledProjects: deps.services.projects,
      readmeImages: { dataDir: deps.services.runtime.dataDir, projects: deps.services.projects },
      // The same command path the conversation uses, so a worker's command is decided and recorded the same way.
      commandDeps: () => wiring.command.deps,
      // A routine with no folder calls its capabilities through the same gate the conversation does.
      capabilities: () => capabilityInvokeDeps(deps.services),
      // A browser task's managed profile lives under the node's own data, one directory per task, removed when it ends.
      browser: () => ({ services: deps.services, profilesDir: join(deps.services.runtime.dataDir, "browser-profiles") }),
      ...taskDispatchReports(deps.services),
      // The files that came with a task, copied to where its worker reads them.
      taskInputs: (input) => placeInputs({ db: deps.services.runtime.db, dataDir: deps.services.runtime.dataDir }, input),
      // A task a paired node handed over: that node keeps how its effects stand, for when this one stops answering.
      onTaskEffect: (taskId) => {
        const { runtime, conductor } = deps.services;
        const told = reportTaskEffects(
          { db: runtime.db, identity: runtime.identity, now: () => new Date().toISOString() as Instant, newId: conductor.newId },
          taskId,
        );
        if (told) deps.services.peerDelivery?.kick();
      },
      // A task the person allowed while another held its executor starts now that one has ended.
      onRunEnded: () => {
        const now = new Date().toISOString() as Instant;
        releaseIsolationWaiters(deps.services, now, (conversationId, text) => {
          appendHostReply(deps.services, { conversationId, text, at: now });
        });
        releaseFollowUps(deps.services);
      },
      ...(deps.work === undefined ? {} : { journal: deps.work.journal }),
    });
    deps.services.taskDispatch = dispatcher;
    // A profile a previous process left behind when it went down mid-run holds that run's cookies: removed now, while
    // no task of this process is running yet. Reported, never fatal.
    void removeIdleTaskProfiles(
      join(deps.services.runtime.dataDir, "browser-profiles"),
      dispatcher.work().filter((work) => work.state === "running").map((work) => work.workId),
    );
    // Task workers are listed and stopped with everything else, by task id.
    deps.work?.addSource(taskWorkSource(deps.services.conductor, dispatcher));
    deps.work?.addSource(followUpWorkSource(deps.services));
    deps.services.conductor.runTask = (input) => dispatcher.dispatch(input);
  }

  /*
   * A person who never looked deserves to learn that something they might have wanted to run never ran, or
   * that a question went unanswered - not silence. Runs on every node, fixture or not: it only reads the
   * approvals table and the transcript, and reuses `expireQuestions`, the same idempotent close a real answer
   * route would race against.
   */
  const expirySweep = startExpiryNoticeSweep(deps.services);
  // Background tasks parked on a capability a listed package would provide are asked about, on the same cadence.
  const parkedGapSweep = startParkedTaskGapSweep(deps.services);
  deps.services.expirySweep = {
    stop: () => {
      expirySweep.stop();
      parkedGapSweep.stop();
    },
  };

  // A message not sent for its data class offers a model of the pool that may receive it.
  deps.services.conductor.dataClassRecovery = (input) => nodeModelForDataClass(deps.services, process.env, input);

  // Keeping useful things the owner says, once they turn that on, and the names they corrected.
  startMemory(deps.services, memoryReader);

  // Working artifacts a widget never finalized, removed with their staged bytes once their time runs out.
  deps.services.artifactSweep = startArtifactSweep({ db: deps.services.runtime.db, dataDir: deps.services.runtime.dataDir });

  /*
   * Standing requests: "from now on, when X happens, do Y". Started after the dispatcher above so a run it starts has a
   * worker to go to, and on a fixture node too, where a reminder needs no worker and a task stays honestly dispatched.
   * Its first tick is asked for by the entry point once recovery has settled what the previous process left running.
   *
   * Its ticks also poll the GitHub repositories the person's automations are about, for a node GitHub cannot deliver
   * to — but not on a fixture node, for the same reason update checks are skipped below: a browser suite must never
   * depend on github.com answering.
   */
  deps.services.automation = startAutomationService(
    deps.services,
    sessionFixture ? {} : { pollSignals: pollAll(createGithubPolling(deps.services), createPackageSignalPolling(deps.services)) },
  );

  /*
   * External messaging channels. No provider adapter ships with the node yet, so the registry starts empty; the
   * service still settles what a previous process left (a turn it was running, a reply it was sending) and routes any
   * channel message already recorded.
   */
  deps.services.channels = startChannelService(deps.services);
  deps.services.channels.kick();

  /*
   * What carries queued envelopes to paired nodes. A node that has paired with nothing finds nothing to send, and one
   * that queued something before it stopped sends it on the first pass.
   */
  const deliveryNow = (): Instant => new Date().toISOString() as Instant;
  const outages = watchPeerOutages(deps.services, deliveryNow());
  // The tasks other machines hold for this one: asked about when nothing was heard, and said once when one goes silent.
  const meshTasks = watchMeshTasks(deps.services, deliveryNow);
  deps.services.peerDelivery = startPeerDelivery(
    { db: deps.services.runtime.db, identity: deps.services.runtime.identity, now: deliveryNow },
    {
      // A hand-over or a stop given up on settles the task that waited on it.
      onDeadLettered: settleUndeliveredTasks(deps.services, deliveryNow),
      // A notice a peer acknowledged and did not take is told here, since the route that queued it already answered.
      onTurnedDown: (turned) => tellNoticeTurnedDown(deps.services, turned, deliveryNow()),
      // What a peer skipped, and a pairing too old to skip: the owner hears either once, in the inbox.
      onSkipped: (report) => tellSkipped(deps.services, report, deliveryNow()),
      onStuck: (peerNodeId) => tellStuck(deps.services, peerNodeId, deliveryNow()),
      // A peer that stays unreachable is told once per outage, and the notice goes when it answers again.
      afterPass: () => {
        outages.reconcile(deliveryNow());
        // Files a task here still waits for, fetched again from a node that did not answer before.
        resumeTaskInputs(deps.services, deliveryNow);
        void meshTasks.pass().catch((cause: unknown) => {
          process.stderr.write(`mesh: could not ask about a task another machine holds — ${cause instanceof Error ? cause.message : String(cause)}\n`);
        });
      },
      // Time asleep is not time an outage was watched.
      onWake: (at) => outages.woke(at),
    },
  );
  deps.services.peerDelivery.kick();

  /*
   * Installed packages' service facets, each in a container.
   *
   * On every node, fixture or not: a node with no package that declares a service asks no engine anything, and a
   * browser journey that installs one is exercising exactly this path. Started after the node is listening and never
   * awaited, because the first image fetch can take minutes; until a service answers, its capabilities read as
   * starting, and without an engine they read as needing one.
   */
  const services = deps.services;
  services.connections = createPackageConnectionBroker({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    newId: services.conductor.newId,
    // The same node setting that lets services reach loopback providers lets the node connect to one.
    allowPrivateNetwork: egressAllowsPrivateNetwork(process.env),
    audit: connectionAudit(services),
  });
  services.serviceHost = createServiceHost({
    registry: { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
    dataDir: services.runtime.dataDir,
    engine: () => detectServiceEngine(),
    // The listing is read at each change rather than captured, so a directory edited while the node runs is followed.
    packageRoot: (generation) => {
      // The node's view, so a widget dev session's generation is found like any other installed package.
      const index = readNodeDirectory(services.runtime.dataDir);
      if (index.kind !== "configured") return undefined;
      return packageRootFrom(index.entries, join(services.runtime.dataDir, "package-cache"))(generation);
    },
    containers: engineContainers,
    // A task parked while its package's service was starting goes on now, as does a routine's run.
    onStarted: () => {
      if (!services.runtime.db.isOpen) return;
      resumeTasksWaitingOnCapability(services);
      services.automation?.kick();
    },
    capacity: (engine) => readEngineCapacity(engine),
    profilePolicy: resourceProfilePolicy({
      db: services.runtime.db,
      principalId: services.runtime.identity.ownerPrincipalId,
      now: () => new Date().toISOString() as Instant,
    }),
    egress: serviceEgressDeps(services),
    connections: services.connections,
    /*
     * A fixture node answers each file read a service makes a moment late, so a browser journey can watch a job's
     * progress and stop it mid-way. The package itself has no pacing knob: a node that is not a fixture never waits.
     */
    ...(modelFixture ? { timings: { artifactReadDelayMs: FIXTURE_ARTIFACT_READ_DELAY_MS } } : {}),
  });
  void services.serviceHost.reconcile().catch((cause: unknown) => {
    process.stderr.write(`services: not started — ${cause instanceof Error ? cause.message : String(cause)}\n`);
  });
  /*
   * Browser tokens for widget frames. No provider adapter ships with the node, so until one is registered every request
   * is refused as having none; the broker exists anyway so uninstall and frame disposal have one place to revoke.
   */
  services.browserTokens = createBrowserTokenBroker({
    audit: browserTokenAudit(services),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  /*
   * Live widget authoring sessions, after the service host and token broker their installs tell. Sessions that were live
   * when the node stopped watch their folders again, in the background: a folder that is gone stops its session.
   */
  const widgetDev = createWidgetDevSessions(() => services);
  services.widgetDev = widgetDev;
  void widgetDev.resume().catch((cause: unknown) => {
    process.stderr.write(`widget dev: sessions not resumed — ${cause instanceof Error ? cause.message : String(cause)}\n`);
  });

  if (sessionFixture) {
    process.stderr.write(
      "project sessions: FIXTURE starter loaded — a session is reported, and no worker is spawned\n",
    );
  }

  /*
   * The periodic update-check job: installed packages/widgets against the directory index.
   *
   * Not on a fixture node, for the same reason the task dispatcher skips it above: a scripted node has nothing
   * installed worth checking, and a journey that needs a check runs one itself (`fixture-update-check.ts`). The timer
   * is unref'd (see `update-checks.ts`) so it never holds the process open on its own; `stopUpdateChecks` below is
   * what the entry point calls when the node closes, the same as every other resource this function starts.
   */
  const updateChecks = sessionFixture
    ? undefined
    : startUpdateCheckTimer({
        services: deps.services,
        dataDir: deps.services.runtime.dataDir,
        installDeps: {
          db: deps.services.runtime.db,
          nodeId: deps.services.runtime.identity.nodeId,
          now: () => new Date().toISOString() as Instant,
          newId: deps.services.conductor.newId,
        },
      });

  if (modelFixture) {
    // Said out loud, because a fixture that is indistinguishable from a model is worse than no
    // fixture: a screenshot from this node must not be read as model output.
    process.stderr.write(
      "overview: FIXTURE composer loaded — overview requests are scripted, and no provider is called for them\n",
    );
    fixtures?.applyScriptedBackgroundControl(deps.services);
  }

  // The model may now ask for these views. When there are none the `show_view` tool is not
  // registered at all, which is why this is reported rather than left to be discovered: a node
  // that cannot show anything should say so once at startup, not fail a turn later.
  const mediaPolicy = mediaPolicyFromEnv(process.env, (line) => process.stderr.write(line));
  deps.viewCatalog.push(
    ...buildViewCatalog(
      deps.services.conductor,
      deps.services.compose,
      () => ({
        db: deps.services.runtime.db,
        nodeId: deps.services.runtime.identity.nodeId,
        serviceHost: deps.services.serviceHost,
        now: () => new Date().toISOString(),
        newId: deps.services.conductor.newId,
      }),
      { dataDir: deps.services.runtime.dataDir, policy: () => mediaPolicy },
    ),
  );
  // Said out loud because it is a capability with a privacy shape: the model may search the person's folders, the walk
  // is read-only and bounded, and the lines it finds go to the provider as the tool's result. An operator who did not
  // want that should be able to learn it from the startup line.
  process.stderr.write(
    "file search: read-only, in the authorised folders and known projects; the whole computer only after an approval — no index is built; matches are sent to the model provider\n",
  );

  // Files a paired node offered back for a task this one handed it, accepted and not yet arrived when this node last
  // stopped: fetched now, in the background like one just accepted, so an accepted file is not silently lost to a restart.
  const collecting = resumeArtifactIntake(artifactIntakeDeps(deps.services, () => new Date().toISOString() as Instant));
  if (collecting > 0) process.stderr.write(`fetching ${String(collecting)} file(s) a paired node offered back\n`);
  // Tasks meant for a paired node that had not left when this one last stopped go on from where they were.
  void resumeHandOvers(deps.services, deliveryNow, (conversationId, text) => {
    appendHostReply(deps.services, { conversationId, text, at: deliveryNow() });
  }).catch((cause: unknown) => {
    process.stderr.write(`mesh: could not go on with a task meant for another machine — ${cause instanceof Error ? cause.message : String(cause)}\n`);
  });

  /*
   * Build the project index, in the background and after the node is listening.
   *
   * Nothing at runtime ever refreshed it before this: it was written only when somebody picked a project, so
   * asking which projects are on this machine answered with the two folders that had already been opened, and an
   * agent looking for a folder it could see on disk found nothing.
   *
   * Bounded in time as well as in entries, because one of this machine's roots is a cloud drive and a scan that
   * waits for it can run for minutes. An aborted scan is not allowed to prune - the finder checks that itself -
   * so stopping early leaves the previous index alone rather than emptying it.
   */
  const indexScan = new AbortController();
  const indexBudget = setTimeout(() => indexScan.abort(), 60_000);
  void refreshProjectIndex(deps.services.projects, { signal: indexScan.signal })
    .then((outcome) => {
      clearTimeout(indexBudget);
      process.stderr.write(
        `project index: ${outcome.scanned} scanned, ${outcome.kept} kept, ${outcome.removed} removed` +
          (outcome.truncated || outcome.stoppedEarly ? " — the scan stopped early, so the index is partial\n" : "\n"),
      );
    })
    .catch((cause: unknown) => {
      clearTimeout(indexBudget);
      process.stderr.write(
        `project index: not built — ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
    });

  /*
   * Load the project-work pack, in the background and after the node is listening.
   *
   * The pack's capabilities are registered at boot and used to stay exactly as they were registered:
   * `loaded: false` for the life of the process, with the reason "the pack is declared but no worker
   * has loaded it on this node". That sentence was true only because nothing ever tried. This is the
   * thing that tries — one worker session with the pack's capabilities granted, and then the
   * readiness written from the record that came back rather than from the intention behind it.
   *
   * Not on a fixture node. `CC_SESSION_FIXTURE` exists so that a scripted node never spawns a worker,
   * and that reason does not stop applying because this spawn happens once at boot instead of per
   * request. A fixture node keeps reporting the pack as one no worker has loaded, which is the truth
   * about it.
   *
   * Bounded, because a wedged worker must not hold a boot open; and reported rather than thrown,
   * because a node whose pack cannot be loaded is still a node.
   */
  if (!sessionFixture) {
    void deps.services
      .loadProjectWorkPack({ timeoutMs: 60_000 })
      .then((outcome) => {
        if (!outcome.ran) {
          process.stderr.write(
            `project-work pack: not loaded — ${outcome.readiness.blockedReason ?? "no reason given"}\n`,
          );
          return;
        }
        process.stderr.write(
          outcome.readiness.healthy
            ? "project-work pack: loaded; a run demonstrated something\n"
            : `project-work pack: loaded; ${outcome.readiness.blockedReason ?? "no run demonstrated anything"}\n`,
        );
        // A task asked for while the pack was still loading has been waiting on it; it goes ahead now, once. This runs
        // after the entry point's recovery, which is synchronous after wiring, so a resumed task is never the one
        // recovery calls uncertain.
        deps.services.automation?.kick();
        const resumed = resumeTasksWaitingOnCapability(deps.services);
        if (resumed.length > 0) {
          process.stderr.write(`resumed ${String(resumed.length)} task(s) that were waiting on the pack\n`);
        }
      })
      .catch((cause: unknown) => {
        process.stderr.write(
          `project-work pack: not loaded — ${cause instanceof Error ? cause.message : String(cause)}\n`,
        );
      });
  }
  process.stderr.write(
    deps.viewCatalog.length === 0
      ? "no widget definitions on this node; the model can answer in words only\n"
      : `views: ${deps.viewCatalog.length} definition(s) the model may show — ${deps.viewCatalog.map((view) => view.id).join(", ")}\n`,
  );
  process.stderr.write(
    deps.services.missingFamilies.length === 0
      ? "catalog: every family a composed surface needs is drawable\n"
      : `catalog: a composed surface would be missing ${deps.services.missingFamilies.join(", ")}\n`,
  );
  process.stderr.write(`session transcripts: ${sessionsDirectory(deps.dataDir)}\n`);
  process.stderr.write(
    deps.services.jev.config.enabled
      ? `selector: ${deps.services.jev.config.model} pinned${
          // Named only when it is not the default, so a default node prints the line it always has.
          deps.services.jev.config.provider === undefined || deps.services.jev.config.provider === "typesafe"
            ? ""
            : ` on ${deps.services.jev.config.provider}`
        }, ${deps.services.jev.config.timeoutMs} ms per turn\n`
      : "selector: disabled (no credential or local-only); composed surfaces use the deterministic path\n",
  );
  process.stderr.write(
    sessionFixture
      ? "update check: FIXTURE — no periodic job started, no registry is called\n"
      : // The Pi SDK is not checked: it is pinned and ships with ClarkCant (see update-checks.ts), so the line says so
        // rather than claiming a registry call the job no longer makes.
        "update check: periodic job started — installed packages/widgets against the directory index; the Pi SDK ships pinned with ClarkCant and is not checked\n",
  );

  return {
    stopUpdateChecks: () => {
      updateChecks?.stop();
    },
    closeWidgetDev: () => widgetDev.close(),
  };
}

/**
 * What package services' egress is made with: the secret broker, whose own use is written to the trail as it is for
 * every other consumer, and a trail row for each request the host made, by package, method, origin and secret name.
 */
/** What the broker issued, refused or withdrew, by provider and instance: never the token or the provider's id for it. */
function browserTokenAudit(services: NodeServices): (event: BrowserTokenAuditEvent) => void {
  const db = services.runtime.db;
  return (event) =>
    appendAuditEvent(db, {
      auditId: services.conductor.newId("audit"),
      principalId: services.runtime.identity.ownerPrincipalId,
      nodeId: services.runtime.identity.nodeId,
      kind: "browser-token",
      summary: `${event.provider} token ${event.outcome} for ${event.instanceId} (${event.packageId})${event.code === undefined ? "" : `: ${event.code}`}`.slice(0, 500),
      outcome: event.outcome === "refused" ? "refused" : event.outcome === "issued" ? "done" : "stopped",
      ref: event.instanceId,
      at: new Date().toISOString() as Instant,
    });
}

/** Connections started, made, renewed and ended, in the node's trail by package and provider. Never a token or code. */
function connectionAudit(services: NodeServices): (event: ConnectionAuditEvent) => void {
  const db = services.runtime.db;
  return (event) =>
    appendAuditEvent(db, {
      auditId: services.conductor.newId("audit"),
      principalId: services.runtime.identity.ownerPrincipalId,
      nodeId: services.runtime.identity.nodeId,
      kind: "connection",
      summary: `${event.packageId}: ${event.summary}`.slice(0, 500),
      outcome: event.outcome,
      ref: event.packageId,
      at: new Date().toISOString() as Instant,
    });
}

function serviceEgressDeps(services: NodeServices) {
  const db = services.runtime.db;
  const principalId = services.runtime.identity.ownerPrincipalId;
  const nodeId = services.runtime.identity.nodeId;
  const now = () => new Date().toISOString() as Instant;
  return {
    secrets: createSecretBroker({
      db,
      principalId,
      nodeId,
      now,
      audit: (event: { summary: string; ref: string }) =>
        appendAuditEvent(db, {
          auditId: services.conductor.newId("audit"),
          principalId,
          nodeId,
          kind: "secret-use",
          summary: event.summary,
          outcome: "done",
          ref: event.ref,
          at: now(),
        }),
    }),
    secretProblem: (packageId: string, name: string) => egressSecretProblem({ db, principalId, nodeId }, packageId, name),
    // Loopback, private and link-local origins only when the person started the node saying so.
    allowPrivateNetwork: egressAllowsPrivateNetwork(process.env),
    audit: (event: EgressAuditEvent) =>
      appendAuditEvent(db, {
        auditId: services.conductor.newId("audit"),
        principalId,
        nodeId,
        kind: "egress",
        summary: `${event.packageId} ${event.method} ${event.origin}${event.secret === undefined ? "" : ` with ${event.secret}`}${event.connection === undefined ? "" : ` with the ${event.connection} connection`}${event.status === undefined ? "" : ` → ${String(event.status)}`}${event.count === undefined ? "" : ` (×${String(event.count)})`}${event.reason === undefined ? "" : `: ${event.reason}`}`.slice(0, 500),
        outcome: event.outcome,
        ref: event.packageId,
        at: now(),
      }),
  };
}
