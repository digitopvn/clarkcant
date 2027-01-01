import { randomUUID } from "node:crypto";

import { type Instant, isPersonOnlyRoute, machineSurfaceOf, nowInstant, personOnlyRefusal } from "@clarkcant/contracts";
import { verifyFrameGrant } from "@clarkcant/core";

import { peerDelegationHandlers, settleLostResults } from "./delegation-handlers.ts";
import { recordNodeNotice } from "./notices.ts";
import { receivePeerNotice } from "./peer-notices.ts";
import { receivePeerSkip } from "./peer-skip.ts";
import { type PairingDeps } from "./peers.ts";
import { type NodeServices } from "./services.ts";
import { type Caller, identifyRequest, refusedToBrowsers, sessionEnded } from "./authorization.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./routes/http.ts";
import { handleEnvironmentRoute } from "./routes/environment.ts";
import { handleWebSessionRoute, handleWebSessionsRoutes } from "./routes/web-session.ts";
import { servesWebApp } from "./routes/web-app.ts";
import { answerForWebSession } from "./web-session-answers.ts";
import { refusedBrowserPath } from "./browser-paths.ts";
import { meshReadinessDepsOf } from "./mesh-readiness.ts";
import { goOnAfterTerms } from "./mesh-tasks.ts";
import { handleMeshRoutes } from "./routes/mesh.ts";
import { endPairing } from "./pairing-end.ts";
import { pairingEndedThere, tellPairingEnded } from "./pairing-farewell.ts";
import { handlePeerAllowanceRoutes } from "./routes/peer-allowance.ts";
import { handlePairingJoinRoutes } from "./routes/peer-join.ts";
import { handlePeerMeshRoutes } from "./routes/peer-mesh.ts";
import { handlePairingRoutes, handlePeerUplinkRoutes } from "./routes/peers.ts";
import { handlePublicRoutes } from "./routes/public.ts";
import { handleBackupRoutes } from "./routes/backups.ts";
import { handleNodeRoutes } from "./routes/node.ts";
import { handleVoiceRoutes } from "./routes/voice.ts";
import { handleFrameGrantFixtureRoutes } from "./routes/frame-grant-fixture.ts";
import { handleBrowserTokenFixtureRoutes, handleBrowserTokenRoutes } from "./routes/browser-tokens.ts";
import { handleUpdateCheckFixtureRoutes } from "./routes/update-check-fixture.ts";
import { dashboardPreviewBytes } from "./dashboard-review.ts";
import { acceptDesktopShot, desktopShotBytes } from "./desktop-shot.ts";
import { websitePreviewBytes } from "./website-capture-task.ts";
import { handleControlRoutes } from "./routes/control.ts";
import { handleTerminalRoutes } from "./routes/terminals.ts";
import { handleProviderRoutes } from "./routes/providers.ts";
import { handleCredentialRoutes } from "./routes/credentials.ts";
import { handleCodingAgentRoutes } from "./routes/coding-agents.ts";
import { handleDecisionProviderRoutes } from "./routes/decision-provider.ts";
import { handleRecordReadRoutes } from "./routes/record-read.ts";
import { handleMiniAppDataRoutes } from "./routes/mini-app-data.ts";
import { handleMemoryControlRoutes } from "./routes/memory-control.ts";
import { handleMemoryRoutes, handleSearchRoutes } from "./routes/search-memory.ts";
import { handleWidgetServingRoutes } from "./routes/widget-serving.ts";
import { handleArtifactRoutes } from "./routes/artifacts.ts";
import { handleImageEditRoutes } from "./routes/image-edits.ts";
import { handleJobRoutes } from "./routes/jobs.ts";
import { handleMapTileRoutes } from "./routes/map-tiles.ts";
import { handleAttachmentRoutes } from "./routes/attachments.ts";
import { handlePreviewRoutes } from "./routes/previews.ts";
import { handlePreferenceRoutes } from "./routes/preferences.ts";
import { handlePackageRoutes } from "./routes/packages.ts";
import { resumeAfterGapDecision } from "./capability-gap-resume.ts";
import { handleWidgetPlacementRoute } from "./routes/widget-placement.ts";
import { handleConnectionCallback, handleConnectionRoutes } from "./routes/package-connections.ts";
import { handleThemeRoutes } from "./routes/themes.ts";
import { handleWidgetDevRoutes } from "./routes/widget-dev-sessions.ts";
import { handleComposerRoutes } from "./routes/composer.ts";
import { handleInboxRoutes } from "./routes/inbox.ts";
import { handleEffectRoutes } from "./routes/effects.ts";
import { handleFeedbackRoutes } from "./routes/feedback.ts";
import { handleSignalRoutes } from "./routes/signals.ts";
import { handleGithubSignalRoute } from "./routes/github-signals.ts";
import { handlePackageSignalRoute } from "./routes/package-signals.ts";
import { handleWebhookSignalRoute } from "./routes/webhook-signals.ts";
import { handleInteractionRoutes } from "./routes/interactions.ts";
import { handleReferenceRoutes, handleWorkspaceRoutes } from "./routes/workspace.ts";
import { handleWorkspaceScreenRoutes } from "./routes/workspace-screens.ts";
import { handleSavedToolRoutes } from "./routes/saved-tools.ts";
import { handleLibraryRoutes } from "./routes/library.ts";
import { handleMcpRoute } from "./routes/mcp.ts";
import { handleEventsRoute } from "./routes/events.ts";
import { openNodeEventHub } from "./node-event-hub.ts";
import { handleConversationRoutes, handleRawCommand, letIsolationWaitersGo } from "./routes/conversations.ts";
import { handleDiffAnchorRoutes } from "./routes/diff-anchor.ts";

/*
 * Re-exported from the module that now owns them, so the voice session keeps importing the same
 * symbols from the same place: the decision these make has to be identical in both callers, and a
 * second copy written beside the first is a second copy that can drift.
 */
export { answerQuestionForNode, decideApprovalForNode, interactionDepsFor } from "./routes/conversations.ts";
export {
  invokeWidgetAction,
  widgetActionTarget,
  type WidgetActionRequest,
  type WidgetActionResult,
} from "./application/widget-actions.ts";

export type { GatewayRequest, GatewayResponse } from "./routes/http.ts";
/**
 * Authenticated command gateway.
 *
 * The gateway's main job is to refuse things, and to build the caller's identity from the
 * transport rather than from the request body. A payload that names its own principal is
 * data, not authority, which is why no route below reads an identity out of JSON.
 *
 * The transport is `node:http` with no framework so the authorization path has nowhere to
 * hide: every authenticated route goes through exactly one check.
 */

export interface GatewayDeps {
  services: NodeServices;
  /** Injected so tests can make time deterministic. */
  now?: () => string;
  /** Injected so conversation identifiers are deterministic in tests. */
  newConversationId?: () => string;
  /**
   * Who is calling, when that was already decided. Set only by `handleRequestAs`, whose callers made the credential
   * check themselves: this function for a request, and a socket for the frames it carries.
   */
  caller?: Caller;
}

/**
 * Handle a request from a caller whose credential was already checked.
 *
 * A browser session reaches only the routes that answer a person, and its answer passes one guard on the way out:
 * nothing is cached past the session, and a stream ends when the session does.
 */
export async function handleRequestAs(deps: GatewayDeps, caller: Caller, request: GatewayRequest): Promise<GatewayResponse> {
  if (caller.kind !== "web-session") return handleRequest({ ...deps, caller }, request);
  const { session } = caller;
  const { webAccess } = deps.services;
  const over = webAccess.whyOver(session.sessionId);
  if (over !== undefined) return sessionEnded(over);
  const refused = refusedToBrowsers(request.path);
  if (refused !== undefined) return refused;
  return answerForWebSession(webAccess, session, request, () => handleRequest({ ...deps, caller }, { ...request, webSession: session }));
}

/**
 * Handle one request.
 *
 * Returning a discriminated result rather than throwing keeps every refusal visible in one
 * place, which is what makes the negative tests meaningful.
 */
export async function handleRequest(deps: GatewayDeps, request: GatewayRequest): Promise<GatewayResponse> {
  const at = deps.now ?? (() => nowInstant());
  const { services } = deps;
  const { runtime } = services;

  /*
   * The routes that answer before the token check: the preflight, the readiness probe and the web build.
   *
   * Answered first because a browser sends `OPTIONS` without credentials before any request that carries an
   * `Authorization` header, so requiring a token there would make every cross-origin request fail at the preflight
   * and look like a network error in the client. The preflight grants nothing: the actual request still has to
   * present the token.
   */
  const publicResponse = handlePublicRoutes({ services, request, at });
  if (publicResponse !== undefined) return publicResponse;

  /*
   * One route accepts a scoped grant instead of the bearer token, and it is the only one.
   *
   * A widget's document is fetched by the browser as a navigation, and a navigation cannot carry an
   * `Authorization` header — so without this the frame would be served a 401 and nothing would ever render. The grant
   * is checked here, before the token, and it has to name the exact package the URL asks for: a grant that read
   * "some instance" could be replayed against any other package on the node.
   */
  /*
   * The frame grant travels as a **path segment**, not as a cookie and not as a query.
   *
   * A cookie is an ambient credential, and this one would have to be `SameSite=None` to be sent from a sandboxed
   * frame — whose opaque origin makes every request cross-site — which is a worse trade than it looks. A query would
   * only cover the document itself: a subresource URL is the author's, so `./main.js` arrives with nothing attached
   * and the widget's own module would be refused.
   *
   * A path segment covers both, because relative URLs inherit it: `/frame/<grant>/widgets/main/index.html` asks for
   * `/frame/<grant>/widgets/main/main.js` next, and the same grant authorizes it for exactly the package it names.
   */
  const grantSegment =
    request.method === "GET" && request.path.startsWith("/frame/") ? request.path.split("/")[2] : undefined;
  const grant =
    grantSegment === undefined || grantSegment === ""
      ? undefined
      : verifyFrameGrant({
          grant: grantSegment,
          secret: runtime.identity.localToken,
          nowMs: Date.parse(nowInstant()),
        });
  const grantCovers = grant?.ok === true;
  /*
   * A grant that was presented and did not verify is refused as itself, not as "no token".
   *
   * The difference is the whole reason the codes exist: "your grant expired" is something a person can act on, and
   * "unauthenticated" for a URL the node itself just minted reads like a bug in the node.
   */
  if (grantSegment !== undefined && grantSegment !== "" && grant !== undefined && !grant.ok) {
    return fail(403, grant.code, grant.message);
  }

  /*
   * The two routes another node calls, answered before the local token check.
   *
   * A peer does not hold this node's local token and must not: that token authorizes commands on this
   * machine. What a peer presents is a token derived from its own identity when the pairing was made,
   * and the peer that token identifies is the only value `authenticatedSenderNodeId` is ever allowed
   * to be - an envelope that names its own sender is exactly the mistake acceptance test T08 covers.
   */
  const pairing: PairingDeps = {
    db: runtime.db,
    identity: runtime.identity,
    now: () => at() as Instant,
    newId: (prefix) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
  };

  const peerUplinkResponse = handlePeerUplinkRoutes({
    pairing,
    runtime,
    request,
    onSignal: () => services.automation?.kick(),
    onPairingEnded: (peerNodeId) => pairingEndedThere(services, () => at() as Instant, peerNodeId),
    delegation: peerDelegationHandlers(services, () => at() as Instant),
    notice: (envelope) =>
      receivePeerNotice(
        {
          db: runtime.db,
          nodeId: runtime.identity.nodeId,
          now: () => at() as Instant,
          record: (notice) => recordNodeNotice(services, notice),
        },
        envelope,
      ),
    skip: (envelope) =>
      receivePeerSkip(
        {
          db: runtime.db,
          nodeId: runtime.identity.nodeId,
          ownerPrincipalId: runtime.identity.ownerPrincipalId,
          now: () => at() as Instant,
          record: (notice) => recordNodeNotice(services, notice),
          settleLostResult: settleLostResults(services, () => at() as Instant),
        },
        envelope,
      ),
  });
  if (peerUplinkResponse !== undefined) return peerUplinkResponse;
  // What a paired node may ask before and after it hands work here, under the same peer token.
  const peerMeshResponse = handlePeerMeshRoutes({
    pairing,
    readiness: () => meshReadinessDepsOf(services, () => at() as Instant),
    request,
    segments: request.path.split("/").filter((segment) => segment.length > 0),
  });
  if (peerMeshResponse !== undefined) return peerMeshResponse;

  /*
   * GitHub's webhook, also before the local token check and for the same reason: GitHub does not hold this node's
   * token. It presents a signature over the delivery made with the webhook secret instead, and the route refuses
   * anything whose signature does not verify before reading a byte of it.
   */
  const githubResponse = handleGithubSignalRoute({ services, request, at });
  if (githubResponse !== undefined) return githubResponse;
  // Any other signed webhook, the same way: the shared secret stands in for the token the sender never holds.
  const webhookResponse = handleWebhookSignalRoute({ services, request, at });
  if (webhookResponse !== undefined) return webhookResponse;
  const packageSignalResponse = handlePackageSignalRoute({ services, request, at });
  if (packageSignalResponse !== undefined) return packageSignalResponse;
  /*
   * A provider sending the person's browser back after they connected a package's account, also before the token
   * check: a browser following a redirect holds no token. The single-use state this node issued for that authorization
   * is what the route checks, before the code goes anywhere.
   */
  const connectionCallback = await handleConnectionCallback({
    services,
    request,
    segments: request.path.split("/").filter((segment) => segment.length > 0),
  });
  if (connectionCallback !== undefined) return connectionCallback;

  // A browser signing in has nothing to present yet, and one asking whether it is signed in has only its cookie.
  const webSessionResponse = handleWebSessionRoute({ services, request });
  if (webSessionResponse !== undefined) return webSessionResponse;

  /*
   * The one check every route below stands behind: the owner's bearer, or a browser the owner signed in. A browser's
   * request comes back here with its caller named, so what a browser may reach and keep is decided in one place.
   */
  if (!grantCovers && deps.caller === undefined) {
    const who = identifyRequest(services, request);
    if (!who.ok) return sessionEnded(who.ended);
    if (who.caller.kind === "web-session") return handleRequestAs(deps, who.caller, request);
  }
  const caller: Caller = deps.caller ?? { kind: "owner-token" };
  // A path written in a browser means the person's own device, so nothing below is allowed to look for it here.
  const pathRefusal = refusedBrowserPath(runtime.identity.label, request);
  if (pathRefusal !== undefined) return pathRefusal;

  /*
   * The node as an MCP server, for any MCP client.
   *
   * After the token check and handed this function back as its only way to act: every tool is a request to a route
   * below, carrying the caller's own credential, so MCP is another way in to the same routes rather than beside them.
   */
  const mcpResponse = await handleMcpRoute({ request, dispatch: (inner) => handleRequest(deps, inner) });
  if (mcpResponse !== undefined) return mcpResponse;

  const segments = request.path.split("/").filter((segment) => segment.length > 0);

  /*
   * A route that is the person's (`isPersonOnlyRoute`) refuses a request a machine surface marked, here for all of them.
   * The relay, MCP and `clarkcant api` refuse it before it gets here; this keeps it refused without each route having to
   * remember. A notice action refuses for itself instead, so that who asked for an update is written to its audit.
   */
  const markedBy = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  const recordsItsOwnRefusal = segments[0] === "inbox" && segments[3] === "actions";
  if (markedBy !== undefined && !recordsItsOwnRefusal && isPersonOnlyRoute(request.method, request.path)) {
    const refusal = personOnlyRefusal(markedBy, request.method, request.path);
    return fail(403, refusal.code, refusal.message, { surface: refusal.surface });
  }

  const eventsResponse = handleEventsRoute({ request, hub: () => openNodeEventHub(services) });
  if (eventsResponse !== undefined) return eventsResponse;

  // The browsers signed in to this node, and what this node has to offer one, kept apart from what the browser has.
  const webSessionsResponse = handleWebSessionsRoutes({ services, request, segments, caller, servesPage: servesWebApp() });
  if (webSessionsResponse !== undefined) return webSessionsResponse;
  const environmentResponse = await handleEnvironmentRoute({ services, request, segments });
  if (environmentResponse !== undefined) return environmentResponse;

  /*
   * Pairing, from the side a person drives.
   *
   * Each of these is a decision about this machine, which is why they sit after the token check and
   * none of them is reachable by a peer. The module owns the routes, this only hands them the pairing
   * seam it already built.
   */
  const pairingResponse = handlePairingRoutes({
    pairing,
    runtime,
    exposure: services.exposure,
    endPairing: (peerNodeId) => {
      const ended = endPairing(services, () => at() as Instant, peerNodeId);
      if (ended) tellPairingEnded(services, peerNodeId);
      return ended;
    },
    now: at,
    request,
    segments,
    onQueued: () => services.peerDelivery?.kick(),
  });
  if (pairingResponse !== undefined) return pairingResponse;
  const allowanceResponse = handlePeerAllowanceRoutes({
    work: {
      db: runtime.db, identity: runtime.identity, now: () => at() as Instant, newId: services.conductor.newId,
      taskDispatch: services.taskDispatch, kickDelivery: () => services.peerDelivery?.kick(), dataDir: runtime.dataDir,
    },
    roots: () => [...services.projects.roots(), runtime.dataDir, process.cwd()], now: () => at() as Instant, request, segments,
  });
  if (allowanceResponse !== undefined) return allowanceResponse;
  const joinResponse = await handlePairingJoinRoutes({ pairing, exposure: services.exposure, request });
  if (joinResponse !== undefined) return joinResponse;
  // Where a task runs among the person's machines, and what is known of one on another.
  const meshResponse = await handleMeshRoutes({ services, now: () => at() as Instant, request, segments });
  if (meshResponse !== undefined) return meshResponse;

  /*
   * The node, what it can do, and the settings that decide what it runs.
   *
   * Called here, where `/node` used to be: every path in the family is a distinct path or top-level segment, so the
   * order between families is not observable, and the control family below is reached before the settings routes
   * for the same reason.
   */
  const nodeResponse = await handleNodeRoutes({ services, request, segments, at });
  if (nodeResponse !== undefined) return nodeResponse;

  const backupResponse = await handleBackupRoutes({ services, request });
  if (backupResponse !== undefined) return backupResponse;

  const voiceResponse = handleVoiceRoutes({ services, request, segments, env: process.env });
  if (voiceResponse !== undefined) return voiceResponse;

  const frameGrantFixtureResponse = handleFrameGrantFixtureRoutes({ services, request, segments });
  if (frameGrantFixtureResponse !== undefined) return frameGrantFixtureResponse;
  const browserTokenFixtureResponse = handleBrowserTokenFixtureRoutes({ services, request, segments });
  if (browserTokenFixtureResponse !== undefined) return browserTokenFixtureResponse;
  const updateCheckFixtureResponse = await handleUpdateCheckFixtureRoutes({ services, request, segments });
  if (updateCheckFixtureResponse !== undefined) return updateCheckFixtureResponse;

  if (request.method === "POST" && segments.length === 3 && segments[0] === "tasks" && (segments[2] === "website-preview" || segments[2] === "desktop-shot")) {
    const body = readJson(request);
    if (!body.ok) return body.response;
    if (segments[2] === "desktop-shot") {
      const answer = await acceptDesktopShot(services, segments[1] ?? "", body.value);
      return answer.ok ? { ...json(200, { card: answer.card }), cache: "no-store" } : fail(answer.status, answer.code, answer.message);
    }
    const bytes = websitePreviewBytes(services.conductor, services.projects, services.runtime.identity.ownerPrincipalId,
      segments[1] ?? "", body.value) ?? dashboardPreviewBytes(services, segments[1] ?? "", body.value) ??
      desktopShotBytes(services, segments[1] ?? "", body.value);
    if (!bytes) return fail(410, "PREVIEW_NOT_FOUND", "This preview is no longer available.");
    return { status: 200, body: null, binary: { bytes, contentType: "image/png", cache: "no-store" } };
  }

  const controlResponse = await handleControlRoutes({
    services,
    request,
    segments,
    at,
    goOnElsewhere: (taskId, digest) => goOnAfterTerms(services, () => at() as Instant, taskId, digest),
  });
  if (controlResponse !== undefined) return controlResponse;

  const terminalResponse = await handleTerminalRoutes({ services, request, segments });
  if (terminalResponse !== undefined) return terminalResponse;

  const providerResponse = await handleProviderRoutes({ services, request, segments });
  if (providerResponse !== undefined) return providerResponse;

  const preferenceResponse = handlePreferenceRoutes({
    services, request, segments, at, onPolicyWritten: () => { letIsolationWaitersGo(services, at() as Instant); },
  });
  if (preferenceResponse !== undefined) return preferenceResponse;

  const recordResponse = handleRecordReadRoutes({ services, request, segments, at });
  if (recordResponse !== undefined) return recordResponse;

  const miniAppDataResponse = handleMiniAppDataRoutes({ services, request, segments, at });
  if (miniAppDataResponse !== undefined) return miniAppDataResponse;

  if (segments[0] === "attachments") {
    return handleAttachmentRoutes({ services, request, segments, at });
  }

  // Files a widget holds by reference, and the person's Open and Save As on them. Before the conversation family,
  // which would otherwise answer `/conversations/:id/widgets/:instance/artifacts…` with its own 404.
  const artifactResponse = handleArtifactRoutes({ services, request, segments });
  if (artifactResponse !== undefined) return artifactResponse;
  const jobResponse = handleJobRoutes({ services, request, segments });
  if (jobResponse !== undefined) return jobResponse;
  // Map tiles from the provider the person's tile policy names, and only then (`map-tiles.ts`).
  const mapTileResponse = await handleMapTileRoutes({ services, request, segments, at });
  if (mapTileResponse !== undefined) return mapTileResponse;
  // Photo edits an image service carries out. Every write is person-only: see `isPersonOnlyRoute`.
  const imageEditResponse = handleImageEditRoutes({ services, request, segments });
  if (imageEditResponse !== undefined) return imageEditResponse;
  const browserTokenResponse = await handleBrowserTokenRoutes({ services, request, segments });
  if (browserTokenResponse !== undefined) return browserTokenResponse;

  if (segments[0] === "previews") {
    return handlePreviewRoutes({ services, request, segments });
  }

  const searchResponse = await handleSearchRoutes({ services, request, segments });
  if (searchResponse !== undefined) return searchResponse;

  const memoryControlResponse = await handleMemoryControlRoutes({ services, request, segments });
  if (memoryControlResponse !== undefined) return memoryControlResponse;
  const memoryResponse = handleMemoryRoutes({ services, request, segments });
  if (memoryResponse !== undefined) return memoryResponse;

  // What is waiting for the person, and what happened while they were elsewhere. Every decision it offers goes back
  // through the route that already owns that decision; a notice's own actions go through `performNoticeOperation`.
  const inboxResponse = await handleInboxRoutes({ services, request, segments, at });
  if (inboxResponse !== undefined) return inboxResponse;

  // What the person saw of an effect whose outcome was unknown. Person-only: see `isPersonOnlyRoute`.
  const effectResponse = handleEffectRoutes({ services, request, segments, at });
  if (effectResponse !== undefined) return effectResponse;

  // Product reports from the host's Feedback Composer. Publishing is person-only: see `isPersonOnlyRoute`.
  const feedbackResponse = await handleFeedbackRoutes({ services, request, segments, at });
  if (feedbackResponse !== undefined) return feedbackResponse;

  // What the composer offers after / or @. Read only; a reference is checked again when the message is sent.
  const composerResponse = await handleComposerRoutes({ services, request, segments });
  if (composerResponse !== undefined) return composerResponse;

  // Something happened that a standing request may answer. Recorded first, matched after, so the sender is answered at once.
  const signalResponse = handleSignalRoutes({ services, request, segments, at });
  if (signalResponse !== undefined) return signalResponse;

  const interactionResponse = await handleInteractionRoutes({ services, request, segments, at });
  if (interactionResponse !== undefined) return interactionResponse;

  // What is on the person's workspace. It names conversations, tasks and widgets, and can change none of them.
  const workspaceResponse =
    handleWorkspaceScreenRoutes({ services, request, segments, at }) ??
    (await handleReferenceRoutes({ services, request, segments, at })) ?? handleWorkspaceRoutes({ services, request, segments, at });
  if (workspaceResponse !== undefined) return workspaceResponse;

  // The mini-apps the person kept to use again, without the data they were made with.
  const savedToolResponse = handleSavedToolRoutes({ services, request, segments });
  if (savedToolResponse !== undefined) return savedToolResponse;

  const libraryResponse = handleLibraryRoutes({ services, request, segments });
  if (libraryResponse !== undefined) return libraryResponse;

  const diffAnchorResponse = await handleDiffAnchorRoutes({ services, request, segments });
  if (diffAnchorResponse !== undefined) return diffAnchorResponse;

  if (segments[0] === "conversations") {
    return await handleConversationRoutes({
      services,
      request,
      segments,
      at,
      // Passed through rather than dropped: a test that injects it is the reason the id is not a clock.
      ...(deps.newConversationId === undefined ? {} : { newConversationId: deps.newConversationId }),
    });
  }

  const credentialResponse = handleCredentialRoutes({ services, request, segments });
  if (credentialResponse !== undefined) return credentialResponse;
  // Who answers Clark's typed decisions, and its key. Writes are person-only: see `isPersonOnlyRoute`.
  const decisionProviderResponse = handleDecisionProviderRoutes({ services, request, segments, at });
  if (decisionProviderResponse !== undefined) return decisionProviderResponse;
  const codingAgentResponse = await handleCodingAgentRoutes({ services, request, segments });
  if (codingAgentResponse !== undefined) return codingAgentResponse;

  const connectionResponse = await handleConnectionRoutes({ services, request, segments });
  if (connectionResponse !== undefined) return connectionResponse;
  const placementResponse = handleWidgetPlacementRoute({ services, request, segments });
  if (placementResponse !== undefined) return placementResponse;
  const packageResponse = await handlePackageRoutes({
    services,
    request,
    segments,
    // Not awaited: the turn that follows may run for minutes, and the person's answer is already recorded.
    gapAnswered: (answered) => {
      void resumeAfterGapDecision(services, answered).catch((cause: unknown) => {
        process.stderr.write(`capability gap: could not carry the conversation on: ${cause instanceof Error ? cause.message : String(cause)}\n`);
      });
    },
  });
  if (packageResponse !== undefined) return packageResponse;
  const widgetDevResponse = await handleWidgetDevRoutes({ services, request, segments });
  if (widgetDevResponse !== undefined) return widgetDevResponse;

  const themeResponse = handleThemeRoutes({ services, request, segments });
  if (themeResponse !== undefined) return themeResponse;


  /*
   * A package's files, reached through a frame grant.
   *
   * The grant was verified above and is handed on unchanged: this is the only route that serves package bytes to
   * a navigation, and the module refuses anything the grant does not name.
   */
  const widgetResponse = handleWidgetServingRoutes({
    request,
    segments,
    grant: grantCovers ? grant : undefined,
    runtime: services.runtime,
    serviceHost: services.serviceHost,
  });
  if (widgetResponse !== undefined) return widgetResponse;

  if (request.method === "POST" && request.path === "/command") {
    return handleRawCommand({ services, request, at });
  }

  return fail(404, "NOT_FOUND", `no handler for ${request.method} ${request.path}`);
}
