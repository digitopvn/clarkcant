import {
  type CapabilityRef,
  describeUnsafePattern,
  type EffectCategory,
  effectCategorySchema,
  type Instant,
  MAX_PATTERN_INPUT_LENGTH,
  type MessageBlock,
  type JobRecord,
  nowInstant,
  overlongPatternInput,
  SERVICE_ARTIFACT_READ_BUDGET,
  serviceArtifactReadBudget,
  unsafeSchemaPattern,
  type TurnOrigin,
} from "@clarkcant/contracts";
import {
  type ApprovalRecord,
  type ExecutionIntent,
  type ExecutionQuestion,
  decideWithGrants,
  grantOfferFor,
  intentCovers,
  saveGrantOffer,
  getCapability,
  readExecutionPolicy,
  recordEffectExecution,
  requestApproval,
} from "@clarkcant/core";
import type { McpJsonObject, McpToolResult } from "@clarkcant/mcp-adapters";
import { asJsonValue, type Database, oneRow, payloadDigest } from "@clarkcant/storage";
import { z } from "zod";

import { preferredAppIntentLocale } from "../app-intents.ts";
import { describeArtifact, readArtifactRangeAsync } from "../artifact-broker.ts";
import { type HostText, hostText } from "../host-text.ts";
import { guardrailRefusal, nodeOperationGuard, type OperationGuard } from "../operation-guard.ts";
import { ServiceCallError, type ServiceArtifactInput, type ServiceHost } from "../service-host.ts";
import type { NodeServices } from "../services.ts";
import { capabilityName, type PackageJobHost, type JobRunOutcome } from "../job-host.ts";
import type { ApprovalAsked, FrameCall } from "./widget-frame-calls.ts";

/**
 * Calling a package's service capability, whoever asked.
 *
 * A button in a widget, a sentence to the agent and a spoken command are three ways of asking for the same thing, and
 * they end here so that there is one answer to "may this run": the registry says whether it can, the capability's own
 * input schema says whether these arguments are ones it accepts, and the execution policy says whether it may. Only
 * then is the service called. A second path would not be a second interface to that gate; it would be a way around it.
 *
 * What this refuses, before anything runs:
 *
 *   - a ref this node's service host does not serve — another node's capability, a built-in one, or one whose package
 *     is no longer active;
 *   - a call made on behalf of a binding compiled against a generation that is no longer the active one;
 *   - a capability the registry reports as not usable, with the registry's own reason;
 *   - arguments its schema does not accept, and any argument at all when the schema holds a pattern that could take
 *     unbounded time to check (`schema-patterns.ts` in `@clarkcant/contracts`).
 *
 * When the policy asks, the question is a host-owned approval card in the conversation, bound to a digest of exactly
 * this ref and these arguments; nothing a widget or the model says can answer it.
 */

export type CapabilityInvokeSource = "widget" | "agent" | "voice";

export type CapabilityInvokeRefusal =
  | "CAPABILITY_MISSING"
  | "CAPABILITY_NOT_READY"
  | "CAPABILITY_NOT_AUTHENTICATED"
  | "NOT_A_SERVICE_CAPABILITY"
  | "APP_ONLY"
  | "BINDING_STALE"
  | "INVALID_INPUT"
  | "POLICY_REFUSED"
  | "APPROVAL_UNAVAILABLE"
  | "APPROVALS_WAITING"
  | "APPROVAL_DENIED"
  | "APPROVAL_STALE"
  | "SERVICE_NOT_RUNNING"
  | "SERVICE_TOOL_FAILED"
  | "SERVICE_UNREACHABLE"
  | "SERVICE_TIMED_OUT"
  | "SERVICE_CANCELLED"
  | "LEDGER_UNAVAILABLE"
  | "JOB_HOST_UNAVAILABLE"
  | "JOB_LIMIT_REACHED"
  | "ARTIFACT_INPUT_REFUSED"
  | "ARTIFACT_INPUT_TOO_LARGE";

export type CapabilityInvokeOutcome =
  | {
      kind: "done";
      ref: CapabilityRef;
      effectCategory: EffectCategory;
      output: string;
      /**
       * The service's result as data, when it returned one this node kept (`serviceOutput`). Untrusted like `output`:
       * plain JSON for a program to read, never an instruction and never a block the host shows.
       */
      structuredContent?: McpJsonObject;
      description: string;
    }
  | { kind: "job"; ref: CapabilityRef; effectCategory: EffectCategory; job: JobRecord; description: string }
  | {
      kind: "approval-required";
      approval: Pick<ApprovalRecord, "approvalId">;
      /** The card to show; it carries the payload an approval runs. */
      card: Extract<MessageBlock, { type: "approval-card" }>;
      /** The card is already in the conversation, waiting on this same operation, so it is not placed again. */
      alreadyWaiting?: true;
    }
  | {
      kind: "refused";
      status: number;
      code: CapabilityInvokeRefusal;
      message: string;
      /**
       * Whether the call was written to the service before it failed. Every refusal decided on this node is `false`;
       * a service failure is `true` unless the transport knows the request never left (`ServiceCallError.sent`).
       */
      sent: boolean;
      /** The category the call was decided under, once it got that far. */
      effectCategory?: EffectCategory;
    };

export interface CapabilityInvokeDeps {
  db: Database;
  nodeId: string;
  principalId: string;
  newId: (prefix: string) => string;
  now?: () => Instant;
  serviceHost: ServiceHost | undefined;
  packageJobs?: PackageJobHost;
  /** The person's guardrails. Absent counts as a guardrail that cannot be reached. */
  guard?: OperationGuard;
  /** Where the node keeps artifact bytes. Absent, a capability that reads a widget's files is refused. */
  dataDir?: string;
}

/** The node's own answer to every field, read at the call so a service started a moment ago is the one reached. */
export function capabilityInvokeDeps(
  services: Pick<NodeServices, "runtime" | "conductor" | "serviceHost" | "packageJobs"> & Partial<Pick<NodeServices, "projects">>,
): CapabilityInvokeDeps {
  return {
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    newId: services.conductor.newId,
    serviceHost: services.serviceHost,
    dataDir: services.runtime.dataDir,
    guard: nodeOperationGuard(() => services.projects),
    ...(services.packageJobs === undefined ? {} : { packageJobs: services.packageJobs }),
  };
}

export interface CapabilityInvokeRequest {
  ref: string;
  args: Record<string, unknown>;
  source: CapabilityInvokeSource;
  conversationId?: string;
  /**
   * Who asked for the turn this call came from (`TurnOrigin`), set by the node — the agent's tool from its turn, never
   * from a body. Handed to the execution policy and written on the approval card and the activity record. Absent is
   * the person, which is what a widget press or a spoken command is.
   */
  origin?: TurnOrigin;
  /**
   * What a widget binding recorded as its package generation.
   *
   * When it names a generation of the package that provides the capability, the binding was made against that code
   * and does not reach a newer one. A binding that recorded something else — a widget definition's digest, which is
   * what a binding compiled without knowing the provider records — pinned no generation, and the registry alone decides.
   */
  bindingGeneration?: string;
  /**
   * Whether the policy's question has already been answered by a person on the host's approval card.
   *
   * Set only by `runApprovedCapability`, after `decideApproval` checked the decider and the digest.
   */
  approvedBy?: { approvalId: string; generation: string; effectCategory: EffectCategory };
  /**
   * Set for a call a widget's own frame made. The policy then decides it as that frame's request rather than the
   * person's, the card says which widget asked, and the view's waiting cards are bounded.
   */
  frame?: FrameCall;
  /** How long the service may take to answer, within the host's own ceiling. */
  timeoutMs?: number;
  /** Withdraws the call once it was sent: a person's Stop, or a workflow's deadline. */
  signal?: AbortSignal;
  /**
   * Called once the call is decided and about to be sent, with nothing awaited in between.
   *
   * The caller's chance to write down what is about to happen — a widget press opens its effect-ledger entry here — so
   * that a node which dies mid-call still has that record. When it throws, the call is not sent and the answer is
   * `LEDGER_UNAVAILABLE` with nothing sent.
   */
  beforeSend?: (call: { effectCategory: EffectCategory; description: string }) => void;
  /** Set by the node for a call a standing task's worker made: the effects its routine was given decide it. */
  intent?: ExecutionIntent;
  /** Nobody is watching this call: where the policy would ask, it is refused and no card is raised. */
  unattended?: true;
  /** Jobs are only started by a host-validated widget binding with a durable origin tuple. */
  jobOrigin?: JobOrigin;
  onJobSettled?: (outcome: JobRunOutcome) => void;
}

/**
 * The widget press a long-running capability call came from: its instance, its binding and the invocation id the
 * widget used. An approval for a job covers this too, so the job it starts belongs to that press and nothing else.
 */
export interface JobOrigin {
  instanceId: string;
  actionBindingId: string;
  invocationId?: string;
}

/** What an approval is also bound to besides the call: the code that would run it, and the effect it was shown as. */
export interface CapabilityApprovalContext {
  generation: string;
  effectCategory: EffectCategory;
  /** Present only for a long-running capability: the widget press whose job an approval would start. */
  jobOrigin?: JobOrigin;
}

/**
 * What an approval for a capability call is bound to: the ref, the arguments, the generation that would run them and
 * the effect the card showed. A newer package, or a service that now says it does more, is not what was approved.
 */
export function capabilityDigest(ref: string, args: Record<string, unknown>, context: CapabilityApprovalContext): string {
  return payloadDigest(
    asJsonValue({
      capabilityRef: ref,
      args,
      generation: context.generation,
      effectCategory: context.effectCategory,
      // Added only when present, so an approval for a request/response call keeps the digest it always had.
      ...(context.jobOrigin === undefined ? {} : { jobOrigin: canonicalOrigin(context.jobOrigin) }),
    }),
  );
}

function canonicalOrigin(origin: { instanceId: string; actionBindingId: string; invocationId?: string | undefined }): JobOrigin {
  return {
    instanceId: origin.instanceId,
    actionBindingId: origin.actionBindingId,
    ...(origin.invocationId === undefined ? {} : { invocationId: origin.invocationId }),
  };
}

const jobOriginSchema = z.strictObject({
  instanceId: z.string().min(1).max(128),
  actionBindingId: z.string().min(1).max(128),
  invocationId: z.string().min(1).max(128).optional(),
});

/** An approval card is left long enough to read and decide, and not so long it can be approved for a stale reason. */
const APPROVAL_TTL_MS = 15 * 60_000;
/** The card's payload field has a ceiling; arguments too large to show are too large to ask about. */
const PAYLOAD_LIMIT = 4000;
const OUTPUT_LIMIT = 16_000;
/**
 * The most JSON, in characters, of a service's structured result that is passed on. It is read by a program rather than
 * by the model, so it may be larger than the text; anything bigger belongs in a file, which a service returns as an
 * artifact instead.
 */
export const STRUCTURED_OUTPUT_LIMIT = 64 * 1024;

/**
 * What a call returned, as every caller is handed it: the text, and the structured value when this node keeps it.
 *
 * A structured value larger than `STRUCTURED_OUTPUT_LIMIT`, or one that does not match the output schema the service
 * declared, is left out and the text says so; the text the service returned is kept either way. A result with a
 * structured value and no text is given its JSON as text, so the model reading it is not handed nothing.
 */
export function serviceOutput(
  result: Pick<McpToolResult, "content" | "structuredContent">,
  outputSchema: Record<string, unknown> | undefined,
): { output: string; structuredContent?: McpJsonObject } {
  let structured = result.structuredContent;
  let json: string | undefined;
  let note: string | undefined;
  if (structured !== undefined) {
    json = JSON.stringify(structured);
    const matched = json.length > STRUCTURED_OUTPUT_LIMIT ? undefined : validateArgs(outputSchema, structured, "output");
    if (matched === undefined) {
      note = `The service's structured result was not kept because it is longer than ${String(STRUCTURED_OUTPUT_LIMIT)} characters of JSON.`;
    } else if (!matched.ok) {
      note = `The service's structured result was not kept because it does not match the output schema the service declared (${matched.message}).`;
    }
    if (note !== undefined) {
      structured = undefined;
      json = undefined;
    }
  }
  const text = result.content === "" && json !== undefined ? json : result.content;
  // The note is added after the cut, so a long text cannot push out the reason its structured value is missing.
  const output = [text.slice(0, OUTPUT_LIMIT), ...(note === undefined ? [] : [note])].filter((part) => part !== "").join("\n");
  return { output, ...(structured === undefined ? {} : { structuredContent: structured }) };
}

/** A refusal decided on this node, before anything was sent. */
function refused(status: number, code: CapabilityInvokeRefusal, message: string): CapabilityInvokeOutcome {
  return { kind: "refused", status, code, message, sent: false };
}

/** Why a schema refused the arguments, in one line a person or a model can act on. */
function schemaProblem(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.length === 0 ? "input" : issue.path.join(".")}: ${issue.message}`)
    .join("; ");
}

export function validateArgs(
  schema: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
  /** Which of the capability's schemas this is, so a refusal names the right one. */
  subject: "input" | "output" = "input",
): { ok: true } | { ok: false; message: string } {
  // A service that listed no schema accepts an object; that is all MCP promises about arguments.
  if (schema === undefined) return { ok: true };
  // Checked on every use, not only when the service registered the schema: a row an earlier version of the node wrote,
  // or a binding compiled against it, reaches here too, and a backtracking pattern would stall the node's main thread.
  const unsafe = unsafeSchemaPattern(schema);
  if (unsafe !== undefined) {
    return { ok: false, message: `the capability's ${subject} schema was refused: ${describeUnsafePattern(unsafe)}` };
  }
  const overlong = overlongPatternInput(schema, args);
  if (overlong !== undefined) {
    return {
      ok: false,
      message: `${overlong === "" ? "input" : overlong}: is longer than the ${String(MAX_PATTERN_INPUT_LENGTH)} characters a value checked against a pattern may have`,
    };
  }
  let parser: z.ZodType;
  try {
    parser = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    // A schema this node cannot read is not a reason to trust any input: the call is refused rather than unchecked.
    return {
      ok: false,
      message:
        subject === "input"
          ? "the capability's input schema could not be read, so no input can be checked against it"
          : "the capability's output schema could not be read, so no result can be checked against it",
    };
  }
  const parsed = parser.safeParse(args);
  return parsed.success ? { ok: true } : { ok: false, message: schemaProblem(parsed.error) };
}

/** Whether an id is one of the generations this node has recorded for a package, active or not. */
export function isGenerationOf(db: Database, packageId: string, generationId: string): boolean {
  return (
    oneRow(db, "SELECT 1 AS found FROM package_generations WHERE package_id = ? AND generation_id = ? LIMIT 1", packageId, generationId) !==
    undefined
  );
}

export async function invokeCapability(
  deps: CapabilityInvokeDeps,
  request: CapabilityInvokeRequest,
): Promise<CapabilityInvokeOutcome> {
  const now = deps.now ?? nowInstant;
  const ref = request.ref as CapabilityRef;
  const host = deps.serviceHost;
  const served = host?.serves(ref);
  if (host === undefined || served === undefined) {
    return refused(
      404,
      "NOT_A_SERVICE_CAPABILITY",
      `${request.ref} is not a service capability of an active package on this node`,
    );
  }
  // A tool its service declares app-only (MCP Apps `visibility: ["app"]`) is for that package's own view; a sentence
  // typed or spoken to the model does not reach it.
  if (request.source !== "widget" && host.visibleToModel?.(ref) === false) {
    return refused(403, "APP_ONLY", `${request.ref} is only for its package's own view, so it is not called from the conversation; nothing was run`);
  }
  if (
    request.bindingGeneration !== undefined &&
    request.bindingGeneration !== served.generationId &&
    isGenerationOf(deps.db, served.packageId, request.bindingGeneration)
  ) {
    return refused(
      409,
      "BINDING_STALE",
      "the package behind this action changed since the action was made; ask for the widget again",
    );
  }

  // Whether the package's secrets and connection can be used is read now, not at the last ping: a key added or removed,
  // or a connection that lapsed or was revoked a moment ago, decides this call. A lapsed token is renewed first.
  await host.prepare?.(served.packageId);
  host.refreshAuthentication?.(served.packageId);
  const descriptor = getCapability({ db: deps.db, nodeId: deps.nodeId }, ref, deps.nodeId);
  if (descriptor === undefined) {
    return refused(404, "CAPABILITY_MISSING", `capability ${request.ref} is not registered on this node yet`);
  }
  const { readiness } = descriptor;
  const execution = host.execution?.(ref);
  // The granted profile bounds this package's own jobs and the files they keep, inside the node's own limits.
  const granted = host.profile?.(ref);
  const jobScope = {
    packageId: served.packageId,
    maxActive: granted?.maxActiveJobs ?? Number.POSITIVE_INFINITY,
    ...(granted === undefined ? {} : { artifactMaxBytes: granted.artifactMaxBytes }),
  };
  if (execution?.kind === "job") {
    if (deps.packageJobs === undefined || request.jobOrigin === undefined || request.bindingGeneration === undefined) {
      return refused(503, "JOB_HOST_UNAVAILABLE", "this long-running capability needs its originating widget binding and node job host");
    }
    if (!deps.packageJobs.canAdmit()) {
      return refused(429, "JOB_LIMIT_REACHED", "the node is at its active package job limit; this job was not sent");
    }
    if (!deps.packageJobs.canAdmit(jobScope)) {
      return refused(
        429,
        "JOB_LIMIT_REACHED",
        `this package runs at most ${String(jobScope.maxActive)} job${jobScope.maxActive === 1 ? "" : "s"} at once in its resource profile; this job was not sent`,
      );
    }
  }
  // Said only of a capability that is otherwise ready, so the reason is the sign-in's, not a restart's.
  if (!readiness.authenticated && readiness.installed && readiness.loaded && readiness.healthy) {
    return refused(
      409,
      "CAPABILITY_NOT_AUTHENTICATED",
      `${descriptor.summary} is not signed in: ${readiness.blockedReason ?? "it needs its connection signed in"}`,
    );
  }
  if (!(readiness.installed && readiness.loaded && readiness.authorized && readiness.healthy)) {
    return refused(
      503,
      "CAPABILITY_NOT_READY",
      `${descriptor.summary} is not available: ${readiness.blockedReason ?? "the service is not ready"}`,
    );
  }

  const checked = validateArgs(descriptor.inputSchema, request.args);
  if (!checked.ok) return refused(400, "INVALID_INPUT", `${request.ref} does not accept that input: ${checked.message}`);

  const inputFields = host.inputArtifacts?.(ref)?.fields;
  const inputs = checkInputArtifacts(deps, request, inputFields, granted?.input.maxBytes);
  if (!inputs.ok) return inputs.outcome;
  const artifactInput = inputs.input;

  const context: CapabilityApprovalContext = {
    generation: served.generationId,
    effectCategory: descriptor.effectCategory,
    // A job belongs to the press that started it, and a call that reads a widget's files may only come from that
    // widget's press: an approval for either is bound to the press too, and its replay is that press, checked again.
    ...((execution?.kind === "job" || inputFields !== undefined) && request.jobOrigin !== undefined ? { jobOrigin: request.jobOrigin } : {}),
  };
  const approvedBy = request.approvedBy;
  if (
    approvedBy !== undefined &&
    (approvedBy.generation !== context.generation || approvedBy.effectCategory !== context.effectCategory)
  ) {
    const change =
      approvedBy.generation !== context.generation ? "its package was updated" : `it is now ${context.effectCategory}`;
    return refused(409, "APPROVAL_STALE", `${request.ref} changed since it was approved (${change}); nothing was run — ask again`);
  }
  const operationDigest = capabilityDigest(request.ref, request.args, context);
  const description = `${descriptor.summary} (${request.ref}, ${request.source})`;
  const policy = readExecutionPolicy({ db: deps.db, now }, deps.principalId);
  const policyQuestion: ExecutionQuestion = {
    policy,
    action: { kind: "effect", category: descriptor.effectCategory, operationDigest },
    // A click, a sentence or a spoken command is the person asking; the policy still decides whether that is
    // enough, and a prohibition or a hard boundary is read before the intent matters. A frame's own call is not the
    // person asking unless they pressed inside it, and one press stands behind one call that changes something.
    intent:
      request.intent !== undefined
        ? request.intent
        : request.frame !== undefined
        ? { kind: "frame", pressed: request.frame.press() === "fresh" }
        : request.origin === undefined
          ? { kind: "interactive" }
          : { kind: "interactive", origin: request.origin },
  };
  const policyDecision = decideWithGrants(
    { db: deps.db, principalId: deps.principalId, now, ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }) },
    policyQuestion,
    { kind: "capability", capabilityRef: request.ref, generation: served.generationId },
  );
  // An approval answers the policy's question; it does not outrank a refusal the person set after the card was shown.
  const decided =
    approvedBy === undefined || policyDecision.kind === "deny"
      ? policyDecision
      : ({
          kind: "execute",
          reason: `approved by the person on the host's card ${approvedBy.approvalId}`,
          audit: true,
        } as const);

  if (decided.kind === "deny") return refused(403, "POLICY_REFUSED", decided.reason);
  // A routine is held to the effects it was given: a rule that lets a category run unasked does not give it to one.
  if (decided.kind === "execute" && request.unattended === true && request.intent?.kind === "persistent" &&
      descriptor.effectCategory !== "read" && !intentCovers(request.intent, descriptor.effectCategory)) {
    return refused(403, "POLICY_REFUSED", `this routine was not given ${descriptor.effectCategory} effects; nothing was run`);
  }
  if (request.frame !== undefined && request.frame.refusedRecently(operationDigest, decided.kind !== "execute")) {
    return refused(403, "APPROVAL_DENIED", "you refused what this widget asked a few minutes ago, so this was not asked; nothing was run");
  }
  // Claimed as the call is decided, before anything is awaited, so no other call runs on the same press.
  if (decided.kind === "execute" && descriptor.effectCategory !== "read") request.frame?.spendPress();

  // Judged once, before a card is raised or anything is sent; what a person then approved on its card is theirs.
  if (approvedBy === undefined) {
    const refusedByGuard = await guardrailRefusal(deps.guard, policy, {
      effectCategory: descriptor.effectCategory,
      intent: descriptor.summary,
      operation: `Call the capability ${request.ref}`,
      state: { capability: request.ref },
    });
    if (refusedByGuard !== undefined) return refused(403, "POLICY_REFUSED", `${refusedByGuard}; nothing was run`);
  }

  if (decided.kind === "ask" && request.unattended === true) {
    return refused(
      409,
      "APPROVAL_UNAVAILABLE",
      `${decided.approvalSpec.because}, so it needs a person's approval, and a background task does not wait on a card; nothing was run`,
    );
  }

  if (decided.kind === "ask") {
    // `source` is for the receipt only; the digest covers the ref and the arguments, which are what would run.
    const payload = JSON.stringify({
      kind: "capability",
      capabilityRef: request.ref,
      args: request.args,
      source: request.source,
      generation: context.generation,
      effectCategory: context.effectCategory,
      ...(context.jobOrigin === undefined ? {} : { jobOrigin: canonicalOrigin(context.jobOrigin) }),
      ...(request.frame === undefined ? {} : { widgetInstanceId: request.frame.instanceId }),
    });
    if (payload.length > PAYLOAD_LIMIT) {
      return refused(
        400,
        "APPROVAL_UNAVAILABLE",
        `${decided.reason}; the input is too large to show on an approval card, so nothing was run`,
      );
    }
    const words = approvalWords(deps, now);
    const mint = (): ApprovalAsked => {
      const approval = requestApproval(
        { db: deps.db, nodeId: deps.nodeId, now, newId: deps.newId },
        {
          operationDigest,
          operationDescription:
            request.frame === undefined
              ? words.capabilityCall(descriptor.summary, request.ref)
              : words.widgetCapabilityCall(descriptor.summary, request.ref, request.frame.widget, request.frame.press()),
          effectCategory: descriptor.effectCategory,
          ttlMs: APPROVAL_TTL_MS,
        },
      );
      const offer = grantOfferFor(policyQuestion, { kind: "capability", capabilityRef: request.ref, generation: served.generationId });
      if (offer !== undefined) saveGrantOffer(deps.db, { approvalId: approval.approvalId, principalId: deps.principalId, offer });
      return {
        approval,
        card: {
          type: "approval-card",
          owner: "host",
          approvalId: approval.approvalId,
          operationDescription: approval.operationDescription,
          operationDigest: approval.operationDigest,
          payload,
          effectCategory: descriptor.effectCategory,
          expiresAt: approval.expiresAt,
          decider: approval.decider,
          decision: approval.decision,
          ...(request.origin === undefined ? {} : { origin: request.origin }),
          ...(offer === undefined ? {} : { remember: offer }),
        } as Extract<MessageBlock, { type: "approval-card" }>,
      };
    };
    if (request.frame === undefined) return { kind: "approval-required", ...mint() };
    const question = request.frame.ask(operationDigest, mint);
    if (question === undefined) {
      return refused(
        429,
        "APPROVALS_WAITING",
        "this widget already has questions waiting for your answer; answer them before it asks again. Nothing was run",
      );
    }
    return { kind: "approval-required", ...question };
  }

  if (request.beforeSend !== undefined) {
    try {
      request.beforeSend({ effectCategory: descriptor.effectCategory, description });
    } catch (cause) {
      return refused(
        503,
        "LEDGER_UNAVAILABLE",
        `this node could not record the call before sending it (${cause instanceof Error ? cause.message : String(cause)}); nothing was sent`,
      );
    }
  }

  // Written before the call, so a node that dies mid-call still shows what it started.
  recordEffectExecution(
    { db: deps.db, nodeId: deps.nodeId, now, newId: deps.newId },
    {
      principalId: deps.principalId,
      mode: policy.mode,
      decision: decided,
      category: descriptor.effectCategory,
      operationDigest,
      description,
      ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
      ...(request.origin === undefined ? {} : { origin: request.origin }),
    },
  );

  try {
    if (execution?.kind === "job") {
      const origin = request.jobOrigin;
      const packageJobs = deps.packageJobs;
      if (origin === undefined || packageJobs === undefined) {
        return refused(503, "JOB_HOST_UNAVAILABLE", "the node could not start this package job; nothing was sent");
      }
      let job: JobRecord;
      try {
        job = packageJobs.start({
        job: {
          jobId: deps.newId("job") as JobRecord["jobId"],
          nodeId: deps.nodeId,
          ownerPrincipalId: deps.principalId as JobRecord["ownerPrincipalId"],
          ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId as JobRecord["conversationId"] }),
          instanceId: origin.instanceId,
          actionBindingId: origin.actionBindingId,
          packageId: served.packageId as JobRecord["packageId"],
          // The generation of the binding that authorized the press, so every later read is checked against the same
          // tuple the press was. A binding made for another known generation was refused as stale above.
          packageGeneration: request.bindingGeneration ?? served.generationId,
          capabilityRef: ref,
          effectCategory: descriptor.effectCategory,
        },
        scope: jobScope,
        // A press's deadline bounds how long the press waits for an answer, and a job answers at once with its ref; the
        // job itself runs under the service host's job ceiling, and Stop, emergency Stop and shutdown still end it.
        run: (signal, onProgress) =>
          host.call(ref, request.args, {
            signal,
            onProgress,
            effectCategory: descriptor.effectCategory,
            ...(artifactInput === undefined ? {} : { artifactInput }),
          }),
        ...(request.onJobSettled === undefined ? {} : { onSettled: request.onJobSettled }),
        });
      } catch (cause) {
        // The job host refuses before the service request is dispatched, so nothing reached the service.
        return refused(
          503,
          "JOB_HOST_UNAVAILABLE",
          `the node could not start this package job (${cause instanceof Error ? cause.message : String(cause)}); nothing was sent`,
        );
      }
      return { kind: "job", ref, effectCategory: descriptor.effectCategory, job, description };
    }
    const result = await host.call(ref, request.args, {
      // What the policy decided on above, which bounds the egress the service may make during this call.
      effectCategory: descriptor.effectCategory,
      ...(artifactInput === undefined ? {} : { artifactInput }),
      ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    return {
      kind: "done",
      ref,
      effectCategory: descriptor.effectCategory,
      ...serviceOutput(result, descriptor.outputSchema),
      description,
    };
  } catch (cause) {
    if (cause instanceof ServiceCallError) {
      const status =
        cause.code === "SERVICE_TOOL_FAILED"
          ? 502
          : cause.code === "SERVICE_NOT_RUNNING"
            ? 503
            : cause.code === "SERVICE_CANCELLED"
              ? 409
              : 504;
      return { kind: "refused", status, code: cause.code, message: cause.message, sent: cause.sent, effectCategory: descriptor.effectCategory };
    }
    // An error this layer does not know came from inside the call, so the request may have left: said as sent.
    return {
      kind: "refused",
      status: 504,
      code: "SERVICE_UNREACHABLE",
      message: cause instanceof Error ? cause.message : String(cause),
      sent: true,
      effectCategory: descriptor.effectCategory,
    };
  }
}

/**
 * The files a call names in the arguments its capability declares as input artifacts, checked before anything is sent.
 *
 * Only a widget press can name one, because a file is held by a widget instance: the instance must hold a grant on
 * each, the file must belong to the conversation the press happened in, the bytes must be sealed so the service reads
 * what was checked, and each must fit the input cap of the profile the host granted the package. A host that cannot
 * name that profile is refused rather than trusted with no cap. The reader handed to the call re-authorizes every range
 * against the same instance and principal, so a grant revoked or expired mid-call stops the next read; it reads off the
 * main thread, and only within the call's read budget (`serviceArtifactReadBudget`).
 */
function checkInputArtifacts(
  deps: CapabilityInvokeDeps,
  request: CapabilityInvokeRequest,
  fields: readonly string[] | undefined,
  maxBytes: number | undefined,
): { ok: true; input?: ServiceArtifactInput } | { ok: false; outcome: CapabilityInvokeOutcome } {
  if (fields === undefined) return { ok: true };
  const named = fields.map((field) => request.args[field]).filter((value) => value !== undefined);
  if (named.length === 0) return { ok: true };
  const instanceId = request.jobOrigin?.instanceId;
  const conversationId = request.conversationId;
  const dataDir = deps.dataDir;
  if (instanceId === undefined || conversationId === undefined || dataDir === undefined) {
    return {
      ok: false,
      outcome: refused(403, "ARTIFACT_INPUT_REFUSED", `${request.ref} reads a file a widget holds, so only that widget's button can start it; nothing was sent`),
    };
  }
  // No profile, no cap: a host that cannot say what the package was granted is not trusted with a size at all.
  if (maxBytes === undefined) {
    return {
      ok: false,
      outcome: refused(
        403,
        "ARTIFACT_INPUT_REFUSED",
        `this node cannot tell which resource profile ${request.ref} runs in, so it cannot bound the files it reads; nothing was sent`,
      ),
    };
  }
  const broker = {
    db: deps.db,
    dataDir,
    nodeId: deps.nodeId,
    newId: deps.newId,
    now: () => new Date((deps.now ?? nowInstant)()),
  };
  const ids = new Set<string>();
  const sizes: number[] = [];
  for (const value of named) {
    if (typeof value !== "string") {
      return { ok: false, outcome: refused(400, "INVALID_INPUT", `${request.ref} takes an artifact id where it reads a file`) };
    }
    const described = describeArtifact(broker, { principalId: deps.principalId, instanceId, artifactId: value, conversationId });
    if (!described.ok) {
      return { ok: false, outcome: refused(403, "ARTIFACT_INPUT_REFUSED", `${described.message}; nothing was sent`) };
    }
    if (described.ref.kind === "working") {
      return {
        ok: false,
        outcome: refused(403, "ARTIFACT_INPUT_REFUSED", "that file is still being written; finalize it before a service reads it; nothing was sent"),
      };
    }
    if (described.ref.sizeBytes > maxBytes) {
      return {
        ok: false,
        outcome: refused(
          413,
          "ARTIFACT_INPUT_TOO_LARGE",
          `${described.ref.name} is ${String(described.ref.sizeBytes)} bytes, over the ${String(maxBytes)} byte input this package's resource profile allows; nothing was sent`,
        ),
      };
    }
    if (!ids.has(value)) sizes.push(described.ref.sizeBytes);
    ids.add(value);
  }
  // What this call may read in all: each file a few times over, in a bounded number of reads, so a service cannot keep
  // the node's disk busy for the length of its deadline re-reading the same bytes.
  const budget = serviceArtifactReadBudget(sizes);
  let reads = 0;
  let bytesRead = 0;
  return {
    ok: true,
    input: {
      ids,
      read: async ({ artifactId, offset, length }) => {
        if (reads >= budget.reads || bytesRead >= budget.bytes) {
          return {
            ok: false,
            message: `this call has used its read budget (${String(budget.reads)} reads or ${String(budget.bytes)} bytes, ${String(SERVICE_ARTIFACT_READ_BUDGET.passes)} times its files); nothing more is read`,
          };
        }
        reads += 1;
        const read = await readArtifactRangeAsync(broker, { principalId: deps.principalId, instanceId, artifactId, offset, length });
        if (!read.ok) return { ok: false, message: read.message };
        bytesRead += read.bytes.byteLength;
        return { ok: true, bytes: read.bytes, offset: read.offset, eof: read.eof, sizeBytes: read.ref.sizeBytes, mimeType: read.ref.mimeType };
      },
    },
  };
}

/**
 * The words of an approval and of the row its call leaves, in the interface language of the principal the call is for,
 * read when they are written. Vietnamese when that person never chose one.
 */
function approvalWords(deps: Pick<CapabilityInvokeDeps, "db" | "principalId">, now: () => Instant): HostText["approvals"] {
  return hostText(preferredAppIntentLocale({ db: deps.db, now }, deps.principalId)).approvals;
}

/** Whether an approval card's payload is a capability call rather than a command. */
export function isCapabilityPayload(payload: string): boolean {
  try {
    const parsed = JSON.parse(payload) as { kind?: unknown };
    return parsed.kind === "capability";
  } catch {
    return false;
  }
}

/**
 * The host's re-check of the widget press an approved job names, made when the approval is used rather than trusted
 * from the card: the instance must still be in this conversation and the person's, and the binding must still be its
 * `invoke` binding for this capability. Its answer is the generation the binding was compiled against.
 */
export type ApprovedJobOriginCheck = (
  origin: JobOrigin,
  ref: string,
) => { ok: true; bindingGeneration: string } | { ok: false; message: string };

/** The effect-ledger hooks a caller wraps around the call, the same ones a widget press uses. */
export type CapabilityLedgerHooks = Pick<CapabilityInvokeRequest, "beforeSend" | "onJobSettled">;

/**
 * Run a capability call a person approved on the host's card.
 *
 * The payload is the card's own, and it is hashed again against the digest the decision covered before anything
 * runs; the registry and the arguments are checked again too, because a service can stop between the question and the
 * answer. A long-running capability's card also names the widget press it came from; that press is checked again by
 * `checkJobOrigin`, and the job it starts belongs to it.
 */
export async function runApprovedCapability(
  deps: CapabilityInvokeDeps,
  input: {
    payload: string;
    expectedDigest: string;
    approvalId: string;
    conversationId: string;
    checkJobOrigin?: ApprovedJobOriginCheck;
    ledger?: (call: { ref: string; args: Record<string, unknown> }) => CapabilityLedgerHooks;
    /** Who asked for the call, read from the card: the person decided it, but the record keeps who asked. */
    origin?: TurnOrigin;
  },
): Promise<
  | {
      ok: true;
      blocks: MessageBlock[];
      description: string;
      succeeded: boolean;
      /** What the call came back with, so the caller can settle the ledger entry its hooks opened. */
      outcome: CapabilityInvokeOutcome;
      job?: { record: JobRecord; origin: JobOrigin };
    }
  | { ok: false; code: string; message: string }
> {
  let parsed: {
    capabilityRef?: unknown;
    args?: unknown;
    source?: unknown;
    generation?: unknown;
    effectCategory?: unknown;
    jobOrigin?: unknown;
  };
  try {
    parsed = JSON.parse(input.payload) as typeof parsed;
  } catch {
    return { ok: false, code: "APPROVAL_PAYLOAD_UNREADABLE", message: "the approved payload is not readable" };
  }
  const ref = typeof parsed.capabilityRef === "string" ? parsed.capabilityRef : "";
  const args =
    parsed.args !== null && typeof parsed.args === "object" && !Array.isArray(parsed.args)
      ? (parsed.args as Record<string, unknown>)
      : undefined;
  const generation = typeof parsed.generation === "string" ? parsed.generation : "";
  const effect = effectCategorySchema.safeParse(parsed.effectCategory);
  const origin = parsed.jobOrigin === undefined ? undefined : jobOriginSchema.safeParse(parsed.jobOrigin);
  if (ref === "" || args === undefined || generation === "" || !effect.success || origin?.success === false) {
    return { ok: false, code: "APPROVAL_PAYLOAD_UNREADABLE", message: "the approved payload names no capability" };
  }
  const jobOrigin = origin?.data === undefined ? undefined : canonicalOrigin(origin.data);
  const context: CapabilityApprovalContext = {
    generation,
    effectCategory: effect.data,
    ...(jobOrigin === undefined ? {} : { jobOrigin }),
  };
  if (capabilityDigest(ref, args, context) !== input.expectedDigest) {
    return {
      ok: false,
      code: "APPROVAL_FORGED",
      message: "the operation changed after it was displayed; the decision does not cover what would run",
    };
  }
  let bindingGeneration: string | undefined;
  if (jobOrigin !== undefined) {
    const checked = input.checkJobOrigin?.(jobOrigin, ref) ?? {
      ok: false as const,
      message: "this node cannot check the widget this job was approved for",
    };
    if (!checked.ok) {
      return { ok: false, code: "APPROVAL_STALE", message: `${checked.message}; nothing was run — ask again from the widget` };
    }
    bindingGeneration = checked.bindingGeneration;
  }

  const now = deps.now ?? nowInstant;
  const startedAt = now();
  const outcome = await invokeCapability(deps, {
    ref,
    args,
    source: parsed.source === "widget" || parsed.source === "voice" ? parsed.source : "agent",
    conversationId: input.conversationId,
    approvedBy: { approvalId: input.approvalId, generation, effectCategory: effect.data },
    ...(jobOrigin === undefined ? {} : { jobOrigin }),
    ...(bindingGeneration === undefined ? {} : { bindingGeneration }),
    ...(input.origin === undefined ? {} : { origin: input.origin }),
    ...(input.ledger?.({ ref, args }) ?? {}),
  });
  const succeeded = outcome.kind === "done" || outcome.kind === "job";
  const result =
    outcome.kind === "done"
      ? outcome.output
      : outcome.kind === "job"
        ? `job ${outcome.job.jobId}`
        : outcome.kind === "refused"
          ? outcome.message
          : "not run";
  const label = approvalWords(deps, now).capabilityRan(
    outcome.kind === "job" ? "job" : succeeded ? "done" : "failed",
    capabilityName(deps.db, deps.nodeId, ref),
  );
  const block: MessageBlock = {
    type: "tool-activity",
    toolCallId: `invoke-${input.approvalId}`,
    name: "invoke_capability",
    label,
    status: succeeded ? "done" : "failed",
    // The approval id travels with the receipt so the card it answered reads as decided, including after a reload.
    args: {
      capabilityRef: ref,
      approvalId: input.approvalId,
      decision: "granted",
      outcome: outcome.kind === "job" ? "job" : succeeded ? "done" : "refused",
      ...(outcome.kind === "job" ? { jobId: outcome.job.jobId } : {}),
    },
    result,
    startedAt,
    endedAt: now(),
  } as MessageBlock;
  return {
    ok: true,
    blocks: [block],
    description: outcome.kind === "job" ? `started job ${outcome.job.jobId} for ${ref}` : succeeded ? `invoked ${ref}` : `could not invoke ${ref}: ${result}`,
    succeeded,
    outcome,
    ...(outcome.kind === "job" && jobOrigin !== undefined ? { job: { record: outcome.job, origin: jobOrigin } } : {}),
  };
}
