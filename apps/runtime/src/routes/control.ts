import {
  bringCodingAgentChangesSchema, codingAgentChangesRequestSchema, codingAgentChangesResponseSchema, gitObservationBindingSchema,
  type Instant, type Principal, machineSurfaceOf, movedCodingAgentChangesSchema, nowInstant, personOnlyRefusal,
  legacyBringCodingAgentChangesSchema, readmeReviewBindingSchema, selectedPatchRequestSchema, takeOutCodingAgentChangesSchema,
} from "@clarkcant/contracts";
import { listPermissionGrants, revokePermissionGrant } from "@clarkcant/core";
import { appendAuditEvent, getWorkRun } from "@clarkcant/storage";

import { performEmergencyStop, resumeAfterEmergencyStop, stopHolding } from "../application/emergency-stop.ts";
import { publishNodeEvent } from "../node-events.ts";
import { checkGitObservation, previewSelectedPatch } from "../git-observation.ts";
import { previewReadmeDraft, reviewReadmeDraft, undoReadmeDraft } from "../readme-review.ts";
import { agentNameOf, bringAgentChanges, canBringIn, readAgentChanges, takeOutAgentChanges } from "../coding-agents/bring.ts";
import { agentTexts } from "../coding-agents/texts.ts";
import { ownerHostText, ownerLocale } from "../host-text.ts";
import { buildTimeline, type NodeServices } from "../services.ts";
import { answerApprovalDecision } from "../delegation-handlers.ts";
import { workOf } from "../machine-names.ts";
import type { PlaceOutcome } from "../mesh-tasks.ts";
import { decideTaskApprovalForNode } from "../task-dispatch.ts";
import { stopTaskForPerson } from "../task-stop.ts";
import { nodeWork } from "../work-supervisor.ts";
import { STANDING_NOT_OFFERED, mayAnswerForGood, readStanding } from "./approval-standing.ts";
import { answerIsolationForGood, appendHostReply, retryBackgroundWork, startBackgroundWork } from "./conversations.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * The routes that start, stop and answer for work that is running.
 *
 * The stop, the background sessions a person asks for directly, the cancel of one task, and the takeover/stop of a
 * controlled surface. They are one family because they are the same decision seen from four sides: what is running,
 * and how it ends.
 *
 * `services` is narrowed to the fields this family needs rather than taken as the whole bundle the gateway was
 * itself handed: the node it runs on, the conductor, the controlled surfaces it stops or takes over, the turn
 * control a background request runs through, and the search service the reply it writes is indexed into. Every
 * field was injected at composition, so this is not a lookup, and nothing here can reach a seam the interface
 * does not name.
 *
 * `undefined` means "not one of mine", which is how the dispatch keeps the route order it had when these branches
 * lived in the gateway.
 */
export interface ControlRouteDeps {
  services: Pick<
    NodeServices,
    "runtime" | "conductor" | "projects" | "controlSessions" | "search" | "turnControl" | "taskDispatch" | "reviewSelectedPatch" | "terminals" | "serviceHost" | "peerDelivery" | "packageJobs" | "browser" | "machineRoots" | "memoryLearning"
  >;
  request: GatewayRequest;
  segments: string[];
  at: () => string;
  /** Go on with a task whose terms on another machine were just agreed to; nothing when the approval was not one. */
  goOnElsewhere: (taskId: string, operationDigest: string) => Promise<PlaceOutcome | undefined>;
}

/**
 * The control family. `undefined` means the request is not one of these routes.
 */
export async function handleControlRoutes(deps: ControlRouteDeps): Promise<GatewayResponse | undefined> {
  const { request, segments, services } = deps;
  const { runtime } = services;

  /*
   * The emergency stop.
   *
   * It kills rather than asks, because the point of a stop is that it works on something that is not listening. The
   * order is the order of reach, and the audit row is written by the flow: a stop is the event most likely to need
   * explaining later.
   */
  if (request.method === "POST" && request.path === "/stop") {
    const stopped = await performEmergencyStop({
      db: runtime.db,
      ownerPrincipalId: runtime.identity.ownerPrincipalId,
      nodeId: runtime.identity.nodeId,
      newId: services.conductor.newId,
      turnControl: services.turnControl,
      taskDispatch: services.taskDispatch,
      terminals: services.terminals,
      services: services.serviceHost,
      memoryLearning: services.memoryLearning,
    });
    publishNodeEvent(services, "emergency-stop.changed");
    return json(200, { ok: true, stopped });
  }

  // Whether a stop is still holding new work back, and lifting it. Lifting is the person's alone (`isPersonOnlyRoute`).
  if (request.method === "GET" && request.path === "/stop") {
    const holding = stopHolding(runtime.db, runtime.identity.nodeId);
    return json(200, holding === undefined ? { stopped: false } : { stopped: true, ...holding });
  }
  if (request.method === "POST" && request.path === "/stop/resume") {
    const resumed = resumeAfterEmergencyStop({
      db: runtime.db,
      ownerPrincipalId: runtime.identity.ownerPrincipalId,
      nodeId: runtime.identity.nodeId,
      newId: services.conductor.newId,
    });
    return json(200, { stopped: false, resumed });
  }

  /*
   * The permissions the person asked to have remembered. There is no route that creates one: only an answer on a host
   * card does. Listing and revoking only ever narrow what may run unasked.
   */
  if (segments[0] === "permission-grants") {
    const principalId = runtime.identity.ownerPrincipalId;
    if (request.method === "GET" && segments.length === 1) {
      return json(200, { grants: listPermissionGrants(runtime.db, principalId, deps.at() as Instant) });
    }
    if (request.method === "DELETE" && segments.length === 2) {
      const grantId = segments[1] as string;
      if (!revokePermissionGrant(runtime.db, { grantId, principalId, at: deps.at() as Instant })) {
        return fail(404, "RESOURCE_NOT_FOUND", "there is no saved permission with that id");
      }
      appendAuditEvent(runtime.db, {
        auditId: services.conductor.newId("audit"), principalId, nodeId: runtime.identity.nodeId, kind: "approval",
        summary: `revoked saved permission ${grantId}`, outcome: "done", ref: grantId, at: deps.at() as Instant,
      });
      return json(200, { revoked: true });
    }
  }

  /*
   * The work running behind the conversation.
   *
   * A count and a list rather than a single flag, because the useful question is not "is something running" but
   * "what is running, and did the last one finish". Newest first, and empty when nothing has been started - an
   * invented placeholder entry would make the count meaningless.
   */
  /*
   * One request, run somewhere else, asked for directly.
   *
   * The decider is one way a background request happens; a person highlighting a passage and saying "do this
   * elsewhere" is the other, and it must not depend on the decider having an opinion about it.
   */
  if (segments.length === 1 && segments[0] === "background-sessions" && request.method === "POST") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const text = typeof parsed.value.text === "string" ? parsed.value.text.trim() : "";
    const requested = typeof parsed.value.conversationId === "string" ? parsed.value.conversationId : "";
    if (text === "" || requested === "") {
      return fail(400, "INVALID_SCHEMA", "a background request needs a conversationId and a non-empty text");
    }
    // The owner of this node, built here because this route sits above the branch where the request's own principal is
    // resolved: a background request from a selection is the owner's, and there is no other person it could be.
    const owner: Principal = {
      principalId: runtime.identity.ownerPrincipalId as Principal["principalId"],
      kind: "user",
      nodeId: runtime.identity.nodeId as Principal["nodeId"],
    };
    const started = startBackgroundWork(services, owner, () => deps.at() as never, requested, text);
    if ("refusal" in started) {
      return started.busy === true
        ? fail(429, "BACKGROUND_BUSY", started.refusal)
        : fail(409, "BACKGROUND_UNAVAILABLE", started.refusal);
    }
    return json(202, {
      accepted: true,
      sessionId: started.sessionId,
      state: started.state,
      ...(started.position === undefined ? {} : { position: started.position }),
    });
  }

  if (segments.length === 1 && segments[0] === "background-sessions" && request.method === "GET") {
    const lane = nodeWork().background();
    return json(200, {
      running: lane.running,
      queued: lane.queued,
      limit: nodeWork().backgroundLimit(),
      sessions: lane.sessions,
    });
  }

  /*
   * What is running, of every kind, as one list — and stopping one of them by the id that list showed.
   *
   * The answer to "what is running" and "stop that" without the caller having to know which mechanism started the
   * work. Listed without pids, paths beyond the title, or environment: the id is the handle, and it is only good for
   * a stop on this node.
   */
  if (segments.length === 1 && segments[0] === "work" && request.method === "GET") {
    const conversationId = request.query["conversationId"];
    const includeFinished = request.query["includeFinished"] === "1";
    const finishedWorkId = request.query["finishedWorkId"];
    const work = nodeWork().list({ ...(conversationId === undefined ? {} : { conversationId }), includeFinished });
    // After a restart only the journal knows how a run ended. Never infer live work from it or return its retry text.
    if (includeFinished && conversationId && finishedWorkId && !work.some((item) => item.workId === finishedWorkId)) {
      const run = getWorkRun(runtime.db, finishedWorkId);
      if (run?.workId === finishedWorkId && run.nodeId === runtime.identity.nodeId &&
          run.conversationId === conversationId && run.kind === "background" && run.endedAt &&
          (run.state === "done" || run.state === "failed" || run.state === "stopped" || run.state === "interrupted")) {
        const { workId, kind, title, state, startedAt, endedAt } = run;
        work.push({ workId, kind, title, state, conversationId, startedAt, endedAt });
        work.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
      }
    }
    return json(200, {
      limit: nodeWork().backgroundLimit(),
      work: work.map((entry) => {
        const said = entry.kind === "task" && entry.state === "running" ? services.taskDispatch?.agentWords?.(entry.workId) : undefined;
        return said === undefined ? entry : { ...entry, lastWords: said.words };
      }),
    });
  }

  if (segments.length === 3 && segments[0] === "work" && segments[2] === "cancel" && request.method === "POST") {
    const workId = decodeURIComponent(segments[1] ?? "");
    const outcome = nodeWork().cancel(workId);
    if (outcome === "unknown") return fail(404, "WORK_NOT_FOUND", ownerHostText(runtime).tasks.workNotFound, { workId });
    if (outcome === "ambiguous") return fail(409, "WORK_AMBIGUOUS", ownerHostText(runtime).tasks.workAmbiguous, { workId });
    if (outcome === "failed") return fail(409, "WORK_STOP_FAILED", ownerHostText(runtime).tasks.workStopFailed, { workId });
    return json(200, { workId, outcome });
  }

  /*
   * Run background work again, by the id its notice or the work list showed.
   *
   * Scoped to the node's owner for the same reason a background request from a selection is: background work is the
   * owner's, and there is no other person it could be run for. What may be run again, and only once, is decided in
   * `retryBackgroundWork`.
   */
  if (segments.length === 3 && segments[0] === "work" && segments[2] === "retry") {
    if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "work is run again with POST");
    const workId = decodeURIComponent(segments[1] ?? "");
    const owner: Principal = {
      principalId: runtime.identity.ownerPrincipalId as Principal["principalId"],
      kind: "user",
      nodeId: runtime.identity.nodeId as Principal["nodeId"],
    };
    const retried = retryBackgroundWork(services, owner, () => deps.at() as never, workId);
    if (!retried.ok) return fail(retried.status, retried.code, retried.message, { workId });
    return json(202, {
      accepted: true,
      workId: retried.workId,
      retriedFrom: retried.retriedFrom,
      state: retried.state,
      ...(retried.position === undefined ? {} : { position: retried.position }),
    });
  }

  if (segments.length === 3 && segments[0] === "tasks" && request.method === "POST" &&
    (segments[2] === "diff-status" || segments[2] === "selected-patch" || segments[2] === "review-selected-patch" || segments[2] === "readme-review" || segments[2] === "readme-preview" || segments[2] === "readme-undo")) {
    const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
    if (surface !== undefined) {
      const refusal = personOnlyRefusal(surface, request.method, request.path);
      return fail(403, refusal.code, refusal.message, { surface });
    }
    const body = readJson(request);
    if (!body.ok) return body.response;
    if (segments[2] === "diff-status") {
      const binding = gitObservationBindingSchema.safeParse(body.value);
      if (!binding.success) return fail(400, "INVALID_SCHEMA", "Use the Git reference on the task result.");
      const taskId = segments[1] ?? "";
      const result = await checkGitObservation(services, taskId, binding.data, request.query.includeSelectedPatch === "1",
        request.query.includeChanges === "1" ? () => canBringIn(services, taskId, binding.data) : undefined);
      return { status: 200, cache: "no-store", body: result };
    }
    if (segments[2] === "selected-patch" || segments[2] === "review-selected-patch") {
      const target = selectedPatchRequestSchema.safeParse(body.value);
      if (!target.success) return fail(400, "INVALID_SCHEMA", "Compare the task's Git revisions before opening the patch.");
      const taskId = segments[1] ?? "";
      if (segments[2] === "review-selected-patch") {
        const result = await services.reviewSelectedPatch?.(taskId, target.data);
        return { status: 200, cache: "no-store", body: result ?? { status: "unavailable" } };
      }
      const since = request.query.includeReview === "1" ? request.query.sinceReview : undefined;
      if (since !== undefined && (!since.length || since.length > 128)) {
        return fail(400, "INVALID_SCHEMA", "Use the work ID on the selected review.");
      }
      const preview = await previewSelectedPatch(services, taskId, target.data, { sinceReview: since });
      const offer = request.query.includeReview === "1" && services.reviewSelectedPatch && preview.status === "available";
      return { status: 200, cache: "no-store", body: offer ? { ...preview, canReview: true } : preview };
    }
    const binding = readmeReviewBindingSchema.safeParse(body.value);
    if (!binding.success) return fail(400, "INVALID_SCHEMA", "Use the review reference on the draft task.");
    if (segments[2] === "readme-preview") {
      return { status: 200, cache: "no-store", body: await previewReadmeDraft(services, segments[1] ?? "", binding.data) };
    }
    if (segments[2] === "readme-undo") return json(200, await undoReadmeDraft(services, segments[1] ?? "", binding.data));
    const review = await reviewReadmeDraft(services, segments[1] ?? "", binding.data, request.query.includeGitObservation === "1");
    return { status: 200, cache: "no-store", body: review };
  }

  /*
   * What a coding agent changed, against the project folder; putting it there; and taking it out again. The person's own
   * press each time (`isPersonOnlyRoute`), for the revision they were shown. What was done is written in the conversation.
   */
  if (segments[0] === "tasks" && segments[2] === "changes" && (segments.length === 3 || segments.length === 4) && request.method === "POST") {
    const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
    if (surface !== undefined) {
      const refusal = personOnlyRefusal(surface, request.method, request.path);
      return fail(403, refusal.code, refusal.message, { surface });
    }
    const taskId = segments[1] ?? "";
    const action = segments[3];
    if (action !== undefined && action !== "bring" && action !== "take-out") return undefined;
    const body = readJson(request);
    if (!body.ok) return body.response;
    if (action === "bring") {
      const asked = bringCodingAgentChangesSchema.safeParse(body.value);
      if (!asked.success && legacyBringCodingAgentChangesSchema.safeParse(body.value).success) return json(200, { status: "changed" });
      if (!asked.success) return fail(400, "INVALID_SCHEMA", "Name the revision that was shown, and only files it changed.");
      const outcome = await bringAgentChanges(services, taskId, asked.data, "person");
      if (outcome.status === "done") {
        const text = agentTexts(ownerLocale(runtime)).broughtIn(agentNameOf(services, taskId), outcome.project, outcome.branch, outcome.files);
        appendHostReply(services, { conversationId: asked.data.binding.conversationId, at: nowInstant(), text });
      }
      return json(200, movedCodingAgentChangesSchema.parse(outcome));
    }
    const asked = (action === undefined ? codingAgentChangesRequestSchema : takeOutCodingAgentChangesSchema).safeParse(body.value);
    if (!asked.success) return fail(400, "INVALID_SCHEMA", "Use the Git reference on the task result.");
    const { binding } = asked.data;
    if (action === undefined) {
      const changes = codingAgentChangesResponseSchema.parse(await readAgentChanges(services, taskId, binding));
      if (asked.data.version === 1 && changes.status === "available") {
        const { destination: _destination, ...legacy } = changes;
        return { status: 200, cache: "no-store", body: legacy };
      }
      return { status: 200, cache: "no-store", body: changes };
    }
    const outcome = await takeOutAgentChanges(services, taskId, binding, "person");
    if (outcome.status === "done") {
      const text = agentTexts(ownerLocale(runtime)).takenOut(agentNameOf(services, taskId), outcome.project, outcome.files, outcome.left);
      appendHostReply(services, { conversationId: binding.conversationId, at: nowInstant(), text });
    }
    return json(200, movedCodingAgentChangesSchema.parse(outcome));
  }

  /*
   * Ask a task to stop, and record the answer in the conversation.
   *
   * A stop that only lived in the response to this call would leave the transcript showing a task still going,
   * so the node writes what it did. `confirmed` is the part a caller must not round up: with an executor still
   * running the task holds `cancel_requested` until that executor says what happened.
   */
  if (segments.length === 3 && segments[0] === "tasks" && segments[2] === "cancel" && request.method === "POST") {
    const taskId = decodeURIComponent(segments[1] ?? "");
    const outcome = stopTaskForPerson(services, nowInstant, taskId);
    if (!outcome.ok) return fail(409, outcome.code, outcome.message, { taskId });
    appendHostReply(services, {
      conversationId: outcome.task.conversationId,
      at: nowInstant(),
      text: outcome.confirmed
        ? ownerHostText(runtime).tasks.stopped(workOf(runtime.db, taskId))
        : ownerHostText(runtime).tasks.stopRequested(workOf(runtime.db, taskId)),
    });
    return json(200, { taskId: outcome.task.taskId, state: outcome.task.state, confirmed: outcome.confirmed });
  }

  /*
   * Decide an approval a dispatched task raised through the execution-policy gate.
   *
   * There is no card for this kind of approval — the worker process that needed the capability has no way to
   * write one — so the digest the caller says it saw is checked against the row alone, the same binding a card
   * gives a command. A grant is not just recorded: it is what turns a task that was left refused ("can be
   * retried once it is granted") back into a run, on the same task's execution node, this time authorized by
   * the approval just decided rather than asked for again.
   */
  if (
    segments.length === 5 &&
    segments[0] === "tasks" &&
    segments[2] === "approvals" &&
    segments[4] === "decide" &&
    request.method === "POST"
  ) {
    // The relays, MCP and the CLI refuse this before it gets here. What it can allow includes a coding agent with full
    // access to this machine, so a request one of them marked is refused here as well.
    const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
    if (surface !== undefined) {
      const refusal = personOnlyRefusal(surface, request.method, request.path);
      return fail(403, refusal.code, refusal.message, { surface });
    }
    const taskId = decodeURIComponent(segments[1] ?? "");
    const approvalId = decodeURIComponent(segments[3] ?? "");
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const decisionValue = parsed.value.decision;
    const decision = decisionValue === "granted" || decisionValue === "denied" ? decisionValue : undefined;
    const digest = typeof parsed.value.digest === "string" ? parsed.value.digest : "";
    if (taskId === "" || approvalId === "" || decision === undefined || digest === "") {
      return fail(400, "INVALID_SCHEMA", "a decision must carry decision: granted|denied and the digest it was shown");
    }
    const given = readStanding(request, parsed.value.standing);
    if (!given.ok) return given.response;
    const { standing } = given;

    const owner: Principal = {
      principalId: runtime.identity.ownerPrincipalId as Principal["principalId"],
      kind: "user",
      nodeId: runtime.identity.nodeId as Principal["nodeId"],
    };
    const at = deps.at() as never;
    if (standing !== undefined && !mayAnswerForGood(services, { standing, decision, digest, principal: owner })) {
      return fail(409, STANDING_NOT_OFFERED.code, STANDING_NOT_OFFERED.message);
    }
    // A question from a coding agent that is running now: the answer goes to its process, and its task runs on.
    const answered = services.taskDispatch?.decideAgentRequest?.({
      taskId, approvalId, decision, decidingPrincipal: owner, seenOperationDigest: digest,
    });
    if (answered !== undefined) {
      if (!answered.ok) return fail(409, answered.code, answered.message);
      const { conversationId, agent } = answered;
      const words = agentTexts(ownerLocale(runtime));
      appendHostReply(services, { conversationId, at, text: (decision === "granted" ? words.requestGranted : words.requestDenied)(agent) });
      return json(200, { decision, taskId, redispatched: false, timeline: buildTimeline(services, { conversationId }) });
    }
    // Refused before the approval is used, so it is still there to answer once new work is allowed again.
    if (decision === "granted" && stopHolding(runtime.db, runtime.identity.nodeId) !== undefined) {
      return fail(409, "EMERGENCY_STOPPED", "an emergency stop is holding new work back; nothing was decided, so resume first");
    }
    const decided = decideTaskApprovalForNode(
      {
        coordination: { db: runtime.db, nodeId: runtime.identity.nodeId, now: () => at, newId: services.conductor.newId },
        ...(services.taskDispatch === undefined
          ? {}
          : {
              dispatch: (input) => services.taskDispatch?.dispatch(input) ?? false,
              ready: (capabilityRef) => services.taskDispatch?.ready?.(capabilityRef) ?? true,
            }),
      },
      { taskId, approvalId, decision, decidingPrincipal: owner, seenOperationDigest: digest },
    );
    // A task a peer handed over: that peer hears what was decided here, and its own task goes on or settles.
    const answerPeer = answerApprovalDecision(services, () => at);
    if (!decided.ok) {
      // The approval's own deadline passed before this decision landed. Nobody decided anything, but the
      // task was already settled by that expiry (`decideTaskApprovalForNode`'s own `run.approval_expired`);
      // the conversation gets to hear that honestly rather than staying silent because the HTTP call failed.
      if ((decided.code === "APPROVAL_EXPIRED" || decided.code === "INTENT_CHANGED") && decided.conversationId !== undefined) {
        answerPeer(taskId, "expired");
        const words = ownerHostText(runtime).tasks;
        appendHostReply(services, {
          conversationId: decided.conversationId,
          at,
          text: decided.code === "INTENT_CHANGED" ? words.approvalOutdated : words.approvalExpired,
        });
      }
      return fail(decided.code === "TASK_NOT_FOUND" ? 404 : 409, decided.code, decided.message);
    }

    if (standing !== undefined) answerIsolationForGood(services, { conversationId: decided.conversationId, approvalId, at });
    // Terms of running it on another machine, agreed to: it goes there now, or the person is asked again when that
    // machine's terms got worse meanwhile. What came of it is told instead of the usual line about a run here.
    const placed = decision === "granted" ? await deps.goOnElsewhere(taskId, digest) : undefined;
    if (placed !== undefined) {
      // One that ended without leaving was told by its own settlement.
      if (placed.kind !== "refused") appendHostReply(services, { conversationId: decided.conversationId, at: nowInstant(), text: placed.text });
      return json(200, {
        decision,
        taskId,
        redispatched: placed.kind === "started",
        timeline: buildTimeline(services, { conversationId: decided.conversationId }),
      });
    }

    if (decision === "denied") answerPeer(taskId, "denied");
    else if (decided.redispatched) answerPeer(taskId, "granted");
    const say = ownerHostText(runtime).tasks;
    const text =
      decision === "denied"
        ? say.approvalDenied
        : decided.redispatched
          ? say.approvalRerunning
          : decided.waitsItsTurn === true
            ? say.approvalWaitsItsTurn
            : say.approvalNotRerun;
    appendHostReply(services, { conversationId: decided.conversationId, at, text });

    return json(200, {
      decision,
      taskId,
      redispatched: decided.redispatched,
      ...(decided.waitsItsTurn === true ? { waitsItsTurn: true } : {}),
      timeline: buildTimeline(services, { conversationId: decided.conversationId }),
    });
  }

  /*
   * Who is driving a controlled surface — a browser session or a desktop session.
   *
   * Takeover hands the wheel to the user by bumping the lease epoch, which invalidates the action the agent had
   * already planned rather than reaching into a process this node does not control. Stop ends the session and
   * bumps the epoch for the same reason: an action already in flight must not land on a session that has ended.
   *
   * A session that is missing or already stopped is refused rather than quietly reported as done, because a
   * takeover that silently did nothing leaves the user believing they have the wheel.
   */
  if (
    segments.length === 3 &&
    segments[0] === "control-sessions" &&
    (segments[2] === "takeover" || segments[2] === "stop") &&
    request.method === "POST"
  ) {
    const sessionId = decodeURIComponent(segments[1] ?? "");
    const at = nowInstant();
    const session =
      segments[2] === "takeover"
        ? services.controlSessions.takeover(sessionId, at)
        : services.controlSessions.stop(sessionId, at);
    if (session === undefined) {
      return fail(409, "CONTROL_SESSION_UNAVAILABLE", "Không đổi được vì việc điều khiển này không còn hoặc đã dừng.", {
        sessionId,
      });
    }
    return json(200, { session });
  }

  return undefined;
}
