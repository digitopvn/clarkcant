import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

import {
  ARTIFACT_LIMITS,
  type CapabilityDescriptor,
  type CapabilityReadiness,
  type CapabilityRef,
  decideResourceProfile,
  DEFAULT_RESOURCE_PROFILE,
  describeUnsafePattern,
  type DirectoryEntry,
  type EffectCategory,
  type EngineCapacity,
  type InputArtifactsDeclaration,
  type Instant,
  networkOriginSchema,
  type PackageGeneration,
  RESOURCE_PROFILES,
  type ResourceGrant,
  type ResourceProfile,
  type ResourceProfileName,
  type ResourceRequest,
  SERVICE_ARTIFACT_ERROR_CODES,
  SERVICE_ARTIFACTS_CAPABILITY,
  SERVICE_ARTIFACTS_METHOD,
  SERVICE_ARTIFACTS_VERSION,
  type ServiceArtifactReadResult,
  type ServiceArtifactsOffer,
  serviceArtifactReadRequestSchema,
  type ServiceCapabilityDeclaration,
  type ServiceConnectionRequirement,
  type ToolsFacet,
  unsafeSchemaPattern,
} from "@clarkcant/contracts";
import {
  activeGenerations,
  decideExecution,
  getCapability,
  packageProvidedCapabilities,
  readExecutionPolicy,
  readPackage,
  registerCapability,
  type RegistryDeps,
  installedSource,
  updateReadiness,
} from "@clarkcant/core";
import {
  JSON_RPC_METHOD_NOT_FOUND,
  MAX_MESSAGE_CHARS,
  MCP_APP_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  type McpAppResource,
  mcpToolUi,
  McpRequestCancelled,
  McpRequestNotSent,
  McpRequestTimeout,
  McpServerRequestError,
  type McpToolMetadata,
  type McpToolResult,
  readMcpAppResource,
  MCP_APP_MAX_MESSAGE_CHARS,
  StdioMcpTransport,
  acceptOutputSchema,
  type StdioMcpTransportOptions,
} from "@clarkcant/mcp-adapters";

import { clarkVersion } from "./application/changelog.ts";
import {
  type ContainerEngineName,
  engineEnvironment,
  ensureServiceImage,
  NEEDS_ENGINE_REASON,
  remappingNotice,
  removeServiceContainer,
  type ServiceEngine,
  serviceContainerName,
  serviceContainerUser,
  serviceHostUser,
  serviceRunArgs,
  sweepServiceContainers,
} from "./service-container.ts";
import type { SecretBroker } from "./secret-broker.ts";
import { recordEarlierServiceData, serviceDataDirFor } from "./service-data.ts";
import { giveServiceDataDir, letServiceReadPackage } from "./service-data-owner.ts";
import { EGRESS_EXPERIMENTAL, type EgressAuditEvent, egressRequestHandler } from "./service-egress.ts";

export { engineEnvironment } from "./service-container.ts";

/**
 * The host for packages' service facets.
 *
 * One container per `tools` facet of every active generation, started when the node boots and whenever what is
 * installed changes, and stopped when the generation stops being active. Each has a private data folder that only its
 * package's source gets back (`service-data.ts`) and that the user it runs as can write (`service-data-owner.ts`). The
 * host is the only thing that talks to a service: a widget, the agent and voice reach one through `invokeCapability`,
 * which asks the policy first and calls `call` here only once the answer is to go ahead.
 *
 * What the registry says about a service capability is what the host has seen, never what the manifest hoped:
 *
 *   - `installed` — the generation that declares it is active on this node.
 *   - `loaded` — the service started, completed the handshake, and lists the tool under the declared name.
 *   - `authenticated` — every secret the facet's `egress` declares is stored for the package (`package:<id>`), may be
 *     sent as a header, and has a value. Rechecked before each call, at each health ping and when credentials change,
 *     so adding or removing a key changes it without restarting the service. A facet that declares no secret is.
 *     For a facet that declares a `connection`, it is also per capability: the connection is connected (or partial)
 *     and granted every scope that capability's `requiredScopes` names, as the connection broker reports. Connecting,
 *     revoking, an expiry and a provider's 401 each recheck it at once, and the reason names what is missing.
 *   - `authorized` — true: installing the package was the person's consent to what its manifest declares, and every
 *     call is still decided by the execution policy on its own.
 *   - `healthy` — the container is running and answers `ping`.
 *
 * Each service runs in the resource profile the host granted its package (`decideResourceProfile`): the container's
 * bounds, the call and job deadlines, the package's job limit and its artifact ceiling all come from it. A profile that
 * cannot be granted is not replaced by a smaller one: the service is not started, and its capabilities say why.
 *
 * A tool the service lists but the manifest does not declare is never registered: consent covered the declaration,
 * not whatever the code turned out to offer. A declared tool the service does not list is registered as not loaded,
 * with that as the reason, so a person reads why the button is off rather than a generic failure. So is a declared tool
 * whose input schema holds a pattern that could take unbounded time to check (`schema-patterns.ts` in `@clarkcant/contracts`): every
 * call is checked against that schema on the node's main thread, so the schema is refused rather than stored.
 *
 * A package only ever writes its own rows. A ref the registry already holds for something else — one of the node's own
 * capabilities, or another package's — is left as it is, and the facet does not serve it. Once that other package is no
 * longer active, the next reconcile claims the ref for this facet, without restarting its service.
 */

/**
 * A service that stops is restarted after one second, doubling each time; one that stops five times in ten minutes is
 * left stopped. A runtime image that cannot be fetched is not the service's fault: it is retried, backing off to a
 * minute, without counting towards that limit.
 */
const RESTART_BASE_MS = 1_000;
const RESTART_CEILING_MS = 60_000;
const CRASH_WINDOW_MS = 10 * 60_000;
const CRASH_LIMIT = 5;
const PING_INTERVAL_MS = 30_000;
/** How long a node that found no engine waits before asking again, so starting Docker later is noticed. */
const ENGINE_RETRY_MS = 60_000;
/** A container's first answer includes Node starting inside it, which is slower than a bare process. */
const HANDSHAKE_TIMEOUT_MS = 30_000;
/** How long a service may take to hand over an app document; a slower one is not shown, and the tools still start. */
const APP_READ_TIMEOUT_MS = 10_000;
/** What a service runs in when its package asks for nothing, or before a grant was decided. */
const LIGHT_PROFILE = RESOURCE_PROFILES[DEFAULT_RESOURCE_PROFILE];

/** The four categories that order by reach. The others are different axes and are never rewritten. */
const EFFECT_RANK: Partial<Record<EffectCategory, number>> = {
  read: 0,
  "local-write": 1,
  "external-write": 2,
  destructive: 3,
};

/**
 * The effect a call is decided under: the manifest's declaration, raised by what the tool says about itself.
 *
 * Both are the package author's words, so neither may lower the other. A tool that does not claim `readOnlyHint` may
 * write, whatever the manifest calls it; one that claims `destructiveHint` is destructive. A declaration outside the
 * read-to-destructive scale (financial, communication, media capture) is kept as declared: it already asks more than
 * any of those.
 */
export function serviceEffectCategory(declared: EffectCategory, tool: McpToolMetadata): EffectCategory {
  const declaredRank = EFFECT_RANK[declared];
  if (declaredRank === undefined) return declared;
  const annotations = tool.annotations ?? {};
  const implied: EffectCategory =
    annotations.destructiveHint === true ? "destructive" : annotations.readOnlyHint === true ? "read" : "local-write";
  return (EFFECT_RANK[implied] ?? 0) > declaredRank ? implied : declared;
}

/** What a running service does, as a unit test can stand in for it. */
export interface ServiceConnection {
  listTools(): Promise<McpToolMetadata[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal; onProgress?: (progress: { current: number; total?: number; message?: string }) => void },
  ): Promise<McpToolResult>;
  /** Absent in a stand-in connection that serves no resources; then no tool of the service has an app. */
  readResource?(uri: string, options?: { timeoutMs?: number; maxMessageChars?: number }): Promise<unknown>;
  ping(): Promise<void>;
  close(): Promise<void>;
  readonly stderrTail: string;
}

/**
 * How a service process is launched.
 *
 * Production passes the container engine's command line and nothing else; there is no other launcher in the node. A
 * test gives a plain process so the host's own logic — matching, readiness, restart — is exercised without an engine.
 */
export type ServiceLauncher = (spec: {
  engine: ContainerEngineName;
  nodeId: string;
  name: string;
  packageRoot: string;
  dataDir: string;
  entry: string;
  profile: ResourceProfile;
}) => { command: string; args: string[] };

export const containerLauncher: ServiceLauncher = (spec) => ({ command: spec.engine, args: serviceRunArgs(spec) });

export interface ServiceHostOptions {
  registry: RegistryDeps;
  /** Called each time a service has started and its capabilities are registered, so what waited on it can go on. */
  onStarted?: () => void;
  dataDir: string;
  /** Asked on first use, so a node never waits on the engine before it can listen, and again while it finds none. */
  engine: () => Promise<ServiceEngine>;
  /** Where an active generation's files are on this machine, or undefined when this node does not have them. */
  packageRoot: (generation: PackageGeneration) => string | undefined;
  now?: () => Instant;
  log?: (line: string) => void;
  launcher?: ServiceLauncher;
  connect?: (options: StdioMcpTransportOptions) => Promise<ServiceConnection>;
  /** Container housekeeping. Absent in a test whose launcher starts no container. */
  containers?: {
    ensureImage: (engine: ContainerEngineName) => Promise<{ ok: true } | { ok: false; reason: string }>;
    remove: (engine: ContainerEngineName, name: string) => Promise<void>;
    sweep: (engine: ContainerEngineName, nodeId: string) => Promise<string[]>;
  };
  /**
   * `artifactReadDelayMs` holds each answer to a service's file read back that long. Only a fixture node sets it
   * (`CC_MODEL_FIXTURE=1`), so a browser journey can watch a job's progress and stop it mid-way; a node never does.
   */
  timings?: { restartBaseMs?: number; pingIntervalMs?: number; engineRetryMs?: number; artifactReadDelayMs?: number };
  /** What the engine can hold. Asked once per engine; absent, a larger profile is granted with a note saying so. */
  capacity?: (engine: ContainerEngineName) => Promise<EngineCapacity>;
  /**
   * The execution policy's refusal of a profile larger than the light one, as the sentence a person reads, or
   * undefined when it does not refuse. Read at each start, so a rule the person changed applies at the next one.
   */
  profilePolicy?: (input: { packageId: string; profile: ResourceProfileName }) => string | undefined;
  /**
   * What a service's declared egress is made with (`service-egress.ts`). Absent, no service reaches anything, and a
   * facet that declares a secret reads as not signed in, with that as the reason.
   */
  egress?: {
    secrets: Pick<SecretBroker, "headersFor">;
    /** Why a declared secret cannot be used for a package now, or undefined; never reads the value. */
    secretProblem: (packageId: string, name: string) => string | undefined;
    audit?: (event: EgressAuditEvent) => void;
    fetch?: typeof fetch;
    /** Whether services may reach loopback, private and link-local origins: the node's setting, off by default. */
    allowPrivateNetwork?: boolean;
  };
  /**
   * The node's connection broker (`package-connections.ts`), for a facet that declares a `connection`. Absent, such a
   * facet reads as not signed in, with that as the reason. The host never hands a token to the service: it asks the
   * broker for one per egress request and adds it as the request's `authorization` header.
   */
  connections?: ServiceConnectionBroker;
}

/** What the service host needs from the node's connection broker. Status and per-request credentials only. */
export interface ServiceConnectionBroker {
  /** Why a capability needing these scopes cannot run on the package's connection now, or undefined. Reads status only. */
  problem(packageId: string, connection: ServiceConnectionRequirement, requiredScopes: readonly string[]): string | undefined;
  /** Refresh a lapsed access token before a call, so the readiness a call is checked against is current. */
  prepare(packageId: string, connection: ServiceConnectionRequirement): Promise<void>;
  /** The access token for one egress request, or why there is none. */
  credential(packageId: string, connection: ServiceConnectionRequirement): Promise<{ ok: true; token: string } | { ok: false; reason: string }>;
  /**
   * The provider answered 401 to a request carrying `sentToken`: refresh once, or mark the connection ended. Ignored
   * when that token is no longer the connection's, so a late answer to an old token cannot end a newer connection.
   */
  rejected(packageId: string, connection: ServiceConnectionRequirement, sentToken: string): Promise<void>;
}

/**
 * Why a call did not come back with an answer.
 *
 * `SERVICE_TIMED_OUT` and `SERVICE_CANCELLED` are their own codes rather than kinds of "unreachable": the request was
 * sent and the service was reachable, so what it was asked to do may have been done. A caller that recorded an effect
 * has to say that, not that nothing happened.
 */
export type ServiceCallFailure =
  | "SERVICE_NOT_RUNNING"
  | "SERVICE_TOOL_FAILED"
  | "SERVICE_UNREACHABLE"
  | "SERVICE_TIMED_OUT"
  | "SERVICE_CANCELLED";

/** How a caller bounds one call: a deadline shorter than the host's own, and a signal that withdraws it. */
export interface ServiceCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * The effect the execution policy decided this call as. It bounds the egress the service may make while the call is
   * in flight: a call decided as `read` gets only `GET` and `HEAD`, and one that also holds files (`artifactInput`)
   * gets no egress at all unless it was decided as external-write or higher. Without it, the effect the capability's
   * registry row says, and `read` when there is none.
   */
  effectCategory?: EffectCategory;
  onProgress?: (progress: { current: number; total?: number; message?: string }) => void;
  /**
   * The files this call may read, already checked by the caller against the widget's grant and the profile's input cap.
   * While the call is in flight the service may ask for their bytes with `clarkcant/artifacts.read`; each read goes
   * through `read`, which authorizes it again. Absent, the service is answered as if it held no file.
   */
  artifactInput?: ServiceArtifactInput;
}

/** The files one call may read, and the host's reader for them. */
export interface ServiceArtifactInput {
  ids: ReadonlySet<string>;
  /** Off the node's main thread where it touches the disk, so a service reading a large file does not stall the node. */
  read(range: { artifactId: string; offset: number; length: number }): Promise<
    | { ok: true; bytes: Uint8Array; offset: number; eof: boolean; sizeBytes: number; mimeType: string }
    | { ok: false; message: string }
  >;
}

/**
 * An MCP app a running service offers for one of its declared tools, with what the node lets it reach.
 *
 * The HTML is the server's own, read once when the service started. The domains are what the resource asks for,
 * narrowed to the origins the package's manifest declares: installing the package was consent to those and no others.
 */
export interface ServiceApp {
  packageId: string;
  version: string;
  generationId: string;
  generationDigest: string;
  /** The name in the package's own manifest. */
  packageName: string;
  /** Where the installed files came from: an npm name, a git address or the directory that listed a folder. */
  source?: string;
  ref: CapabilityRef;
  tool: McpToolMetadata;
  resource: McpAppResource;
  csp: { connectDomains: string[]; resourceDomains: string[] };
  /**
   * The facet's declared tools an app of this facet may call: listed by the running service, served by this node, and
   * not hidden from apps by their own `_meta.ui.visibility`.
   */
  appTools: { ref: CapabilityRef; tool: McpToolMetadata }[];
}

/**
 * The largest file one service answer can carry back: a result is one stdio message, base64 inflates bytes by a third,
 * and the rest of the answer needs room. Never above the granted profile's artifact ceiling.
 */
export const SERVICE_RESULT_MAX_BYTES = Math.floor((MAX_MESSAGE_CHARS - 64 * 1024) / 4) * 3;

/** What the host offers a service whose facet declares input artifacts, from the profile it was granted. */
export function serviceArtifactsOffer(profile: ResourceProfile): ServiceArtifactsOffer {
  return {
    version: SERVICE_ARTIFACTS_VERSION,
    methods: [SERVICE_ARTIFACTS_METHOD],
    chunkBytes: ARTIFACT_LIMITS.chunkBytes,
    maxInputBytes: profile.input.maxBytes,
    maxMediaSeconds: profile.input.maxMediaSeconds,
    maxResultBytes: Math.min(SERVICE_RESULT_MAX_BYTES, profile.artifactMaxBytes),
  };
}

export class ServiceCallError extends Error {
  readonly code: ServiceCallFailure;
  /**
   * Whether the request was written to the service before it failed. `false` means nothing reached it — it was not
   * running, or the call was withdrawn before it was written — so nothing can have happened; `true` means the service
   * may have acted, whatever came back.
   */
  readonly sent: boolean;
  constructor(code: ServiceCallFailure, message: string, sent = code !== "SERVICE_NOT_RUNNING") {
    super(message);
    this.code = code;
    this.sent = sent;
  }
}

export interface ServiceHost {
  /** Bring the running services in line with what is installed. Serialised: a second call waits for the first. */
  reconcile(): Promise<void>;
  /** Call a registered service capability. The caller has already asked the policy; this only runs it. */
  call(ref: CapabilityRef, args: Record<string, unknown>, options?: ServiceCallOptions): Promise<McpToolResult>;
  /**
   * The active generation whose service facet declares this ref and owns its registry row, whatever state the service
   * is in.
   *
   * What makes a capability a service capability of this node: a ref some other part of the node registered, one
   * another package holds, or one a package no longer active declared, is not something this host runs.
   */
  serves(ref: CapabilityRef): { packageId: string; generationId: string } | undefined;
  /** The MCP app of a ref's tool on the running service, or undefined when it has none. */
  app?(ref: CapabilityRef): ServiceApp | undefined;
  /**
   * Whether the model may see and call a ref. False only for a tool its service declared app-only
   * (`_meta.ui.visibility` without "model"), which only that package's UI may call.
   */
  visibleToModel?(ref: CapabilityRef): boolean;
  /** The manifest's explicit execution mode; omission preserves synchronous capability calls. */
  execution?(ref: CapabilityRef): { kind: "job"; version: 1 } | undefined;
  /** The profile granted to the facet that serves a ref: its deadlines, job limit and artifact ceiling. */
  profile?(ref: CapabilityRef): ResourceProfile | undefined;
  /** The arguments of a ref that carry artifact ids the service may read, as its manifest declares; undefined for none. */
  inputArtifacts?(ref: CapabilityRef): InputArtifactsDeclaration | undefined;
  /** The latest resource decision for a package's services on this node; undefined before one was made. */
  resourceGrant?(packageId: string): ResourceGrant | undefined;
  /**
   * Read again whether each service's declared secrets can be used, for one package or all, and update its
   * capabilities' `authenticated` when that changed. Reads metadata only, never a value.
   */
  refreshAuthentication?(packageId?: string): void;
  /**
   * Bring a package's account connection up to date before a call — refresh a lapsed token — and write what changed
   * to its capabilities' readiness. A package without a connection resolves at once.
   */
  prepare?(packageId: string): Promise<void>;
  /** Stop every service. With `restart`, they are started again from scratch; without, the host stays stopped. */
  stopAll(options?: { restart?: boolean }): Promise<number>;
  /** What each facet is doing, for diagnostics and tests. */
  status(): { key: string; packageId: string; state: ServiceState; reason?: string; refs: CapabilityRef[]; grant?: ResourceGrant }[];
}

type ServiceState = "starting" | "running" | "restarting" | "stopped" | "failed";

interface ServiceEntry {
  key: string;
  generation: PackageGeneration;
  facet: ToolsFacet;
  packageRoot: string;
  /** The name in the package's own manifest. */
  packageName: string;
  /** What the package's manifest asks for; undefined asks for the light profile. */
  resources: ResourceRequest | undefined;
  /** The origins the package's manifest declares, which bound what one of its apps may reach. */
  networkOrigins: readonly string[];
  /** Declared ref → the app document its tool names, as read from the running service. */
  apps: Map<CapabilityRef, McpAppResource>;
  /** Refs whose tool is app-only, kept across restarts so a stopped service's tool stays hidden from the model. */
  appOnly: Set<CapabilityRef>;
  /** The decision made at the last start. */
  grant?: ResourceGrant | undefined;
  /** The stable part of the container's name; each run adds its epoch, so a late cleanup never removes a newer run. */
  containerName: string;
  state: ServiceState;
  reason?: string | undefined;
  connection?: ServiceConnection | undefined;
  /** The container of the run in progress or running, so a stop removes exactly that one. */
  runName?: string | undefined;
  /** Declared ref → the tool it runs, once matched against what the service listed. */
  tools: Map<CapabilityRef, string>;
  /** What the running service listed, by name, so a ref freed later is served without restarting it. */
  listed?: ReadonlyMap<string, McpToolMetadata> | undefined;
  crashes: number[];
  /** Consecutive image fetches that failed, for their own backoff. */
  fetchFailures: number;
  restartTimer?: ReturnType<typeof setTimeout> | undefined;
  pingTimer?: ReturnType<typeof setInterval> | undefined;
  /** Bumped on every start and stop, so a late answer from a previous run cannot change the current one. */
  epoch: number;
  /** Refs this facet declares that the registry holds for something else, already logged. */
  refused: Set<CapabilityRef>;
  /** Host calls in flight to this service; egress is answered only while there is one. */
  calls: number;
  /**
   * The effect each call in flight was decided as, one entry per call. An egress request cannot say which call it
   * serves, so these together bound what it may do: a write only while one of them was decided as one.
   */
  callEffects: EffectCategory[];
  /** Aborted when the last call in flight ends, so egress made for those calls stops with them. */
  callScope: AbortController;
  /** The files each call in flight may read; a read is answered only for an id one of them holds. */
  inputs: Set<ServiceArtifactInput>;
  /**
   * The effect each call in flight that holds files was decided as, one entry per call. While any of them is less than
   * external-write, the service's egress is refused (`egressInputProblem`): it could carry the files' bytes out.
   */
  inputEffects: EffectCategory[];
  /** Writes the egress refusals still being gathered for the trail; set while the service runs. */
  flushEgressAudit?: (() => void) | undefined;
  /**
   * Why each capability cannot be signed in — the facet's declared secrets, or its connection and the scopes the
   * capability needs — as last written to its row. Per capability, because a partial grant leaves some of a facet's
   * capabilities usable and not others.
   */
  authReasons: Map<CapabilityRef, string | undefined>;
}

/** Where a generation's files came from, in the words the person would recognise. */
function sourceOf(generation: PackageGeneration): string | undefined {
  const from = generation.fetchedFrom;
  if (from?.kind === "npm") return `npm ${from.name}`;
  if (from?.kind === "git") return from.url;
  return generation.directorySource?.label;
}

export function createServiceHost(options: ServiceHostOptions): ServiceHost {
  const { registry } = options;
  const now = options.now ?? (() => new Date().toISOString() as Instant);
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const launcher = options.launcher ?? containerLauncher;
  const connect =
    options.connect ??
    (async (transportOptions: StdioMcpTransportOptions) => {
      const transport = new StdioMcpTransport(transportOptions);
      await transport.start();
      return transport;
    });
  const restartBaseMs = options.timings?.restartBaseMs ?? RESTART_BASE_MS;
  const pingIntervalMs = options.timings?.pingIntervalMs ?? PING_INTERVAL_MS;
  const engineRetryMs = options.timings?.engineRetryMs ?? ENGINE_RETRY_MS;
  const readDelayMs = Math.max(0, options.timings?.artifactReadDelayMs ?? 0);

  const entries = new Map<string, ServiceEntry>();
  let engine: ServiceEngine | undefined;
  let engineAskedAt = 0;
  let detecting: Promise<ServiceEngine> | undefined;
  let swept = false;
  let queue: Promise<unknown> = Promise.resolve();
  let halted = false;
  const capacities = new Map<ContainerEngineName, Promise<EngineCapacity>>();

  /**
   * What the engine can hold, kept once the engine has answered. An engine that does not answer reports nothing, and
   * is asked again at the next start: one slow or failed `info` must not leave every later start unchecked.
   */
  function engineCapacity(name: ContainerEngineName): Promise<EngineCapacity> | undefined {
    const ask = options.capacity;
    if (ask === undefined) return undefined;
    let known = capacities.get(name);
    if (known === undefined) {
      const forget = (): void => {
        if (capacities.get(name) === known) capacities.delete(name);
      };
      known = ask(name).then(
        (capacity) => {
          const reported = capacity.memoryBytes !== undefined || capacity.cpus !== undefined || capacity.enforcesLimits !== undefined;
          if (!reported) forget();
          return capacity;
        },
        (): EngineCapacity => {
          forget();
          return {};
        },
      );
      capacities.set(name, known);
    }
    return known;
  }

  /** The profile a facet's package is granted on this engine, decided afresh at every start. */
  async function decideGrant(entry: ServiceEntry, name: ContainerEngineName): Promise<ResourceGrant> {
    const requested = entry.resources?.profile ?? DEFAULT_RESOURCE_PROFILE;
    const capacity = await engineCapacity(name);
    let policyRefusal: string | undefined;
    if (requested !== DEFAULT_RESOURCE_PROFILE) {
      try {
        policyRefusal = options.profilePolicy?.({ packageId: entry.generation.packageId, profile: requested });
      } catch (cause) {
        // A policy that cannot be read does not grant more of the machine than the light profile.
        policyRefusal = `the execution policy could not be read (${cause instanceof Error ? cause.message : String(cause)})`;
      }
    }
    return decideResourceProfile({ request: entry.resources, needsContainer: true, capacity, policyRefusal });
  }

  // Before anything is installed on this run: a data folder written before its source was recorded is told whose it is.
  recordEarlierServiceData(registry, options.dataDir, log);

  /*
   * What the registry said about a service when the node last ran is not what is true now: nothing has started yet on
   * this run. Rows a package service registered are marked so before anything reads them, and each is brought up to
   * date as its service starts.
   */
  for (const row of packageProvidedCapabilities(registry)) {
    updateReadiness(registry, {
      ref: row.ref,
      executionNodeId: registry.nodeId,
      change: { loaded: false, healthy: false, blockedReason: "the service has not started yet" },
      at: now(),
    });
  }

  /**
   * The engine that runs services. One that was found is kept; an answer that there is none is asked again once it is
   * a minute old, so a person who starts Docker after the node does not have to restart the node too.
   */
  function currentEngine(): Promise<ServiceEngine> {
    if (engine?.available === true) return Promise.resolve(engine);
    if (engine !== undefined && Date.now() - engineAskedAt < engineRetryMs) return Promise.resolve(engine);
    detecting ??= options
      .engine()
      .catch(
        (cause: unknown): ServiceEngine => ({
          available: false,
          reason: NEEDS_ENGINE_REASON,
          detail: cause instanceof Error ? cause.message : String(cause),
        }),
      )
      .then((found) => {
        const changed = engine === undefined || engine.available !== found.available;
        engine = found;
        engineAskedAt = Date.now();
        if (changed) {
          if (found.available) {
        log(`services: ${found.engine} ${found.version}${found.rootless === true ? " (rootless)" : ""} runs package services on this node`);
        const notice = remappingNotice(found);
        if (notice !== undefined) log(`services: ${notice}`);
      }
          else log(`services: not started — ${found.reason} (${found.detail})`);
        }
        return found;
      })
      .finally(() => {
        detecting = undefined;
      });
    return detecting;
  }

  function readiness(change: Partial<CapabilityReadiness>): CapabilityReadiness {
    return {
      installed: true,
      loaded: false,
      authenticated: true,
      authorized: true,
      healthy: false,
      ...change,
      lastProbeAt: now(),
    };
  }

  /**
   * Why a capability of the facet cannot be signed in now, or undefined: the first declared secret that cannot be
   * used, by its name, and then the facet's connection — not connected, expired, revoked, or missing a scope this
   * capability needs, named.
   */
  function authProblem(
    entry: Pick<ServiceEntry, "facet" | "generation">,
    declaration: Pick<ServiceCapabilityDeclaration, "requiredScopes">,
  ): string | undefined {
    const secrets = entry.facet.egress?.secrets ?? [];
    if (secrets.length > 0) {
      if (options.egress === undefined) {
        return "this node does not make requests for services, so the secrets this service declares cannot be used";
      }
      for (const secret of secrets) {
        const problem = options.egress.secretProblem(entry.generation.packageId, secret.name);
        if (problem !== undefined) return problem.slice(0, 500);
      }
    }
    const connection = entry.facet.connection;
    if (connection === undefined) return undefined;
    if (options.egress === undefined || options.connections === undefined) {
      return `this node does not connect accounts for services, so ${connection.displayName} cannot be used`;
    }
    return options.connections.problem(entry.generation.packageId, connection, declaration.requiredScopes ?? [])?.slice(0, 500);
  }

  /**
   * Write a change in whether each capability can be signed in to its row, keeping everything else the row says. A
   * reason the row gave for the old answer is removed with it; any other reason stays.
   */
  function refreshEntryAuthentication(entry: ServiceEntry): void {
    for (const declaration of entry.facet.capabilities) {
      const previous = entry.authReasons.get(declaration.ref);
      if (authProblem(entry, declaration) === previous) continue;
      if (entry.refused.has(declaration.ref) || !owns(entry, declaration.ref)) continue;
      const row = getCapability(registry, declaration.ref, registry.nodeId);
      if (row === undefined) continue;
      const { blockedReason, ...rest } = row.readiness;
      register(entry, declaration, {
        readiness: {
          ...rest,
          ...(blockedReason !== undefined && blockedReason !== previous ? { blockedReason } : {}),
          lastProbeAt: now(),
        },
        effectCategory: row.effectCategory,
        ...(row.inputSchema === undefined ? {} : { inputSchema: row.inputSchema }),
        ...(row.outputSchema === undefined ? {} : { outputSchema: row.outputSchema }),
      });
    }
  }

  /**
   * The requests a service may send the host: egress, when its package declares it and this node makes requests, and
   * reads of the files a call in flight was given, when a capability of the facet declares input artifacts.
   */
  function serverRequestsFor(entry: ServiceEntry): Pick<StdioMcpTransportOptions, "serverRequests"> {
    const egress = egressRequestsFor(entry);
    const reads = entry.facet.capabilities.some((declaration) => declaration.inputArtifacts !== undefined);
    if (egress === undefined && !reads) return {};
    const experimental: Record<string, unknown> = {
      ...(egress === undefined ? {} : egress.experimental),
      ...(reads ? { [SERVICE_ARTIFACTS_CAPABILITY]: serviceArtifactsOffer(grantedProfile(entry)) } : {}),
    };
    return {
      serverRequests: {
        experimental,
        handle: async (request) => {
          if (reads && request.method === SERVICE_ARTIFACTS_METHOD) return readInputArtifact(entry, request.params);
          if (egress !== undefined) return egress.handle(request);
          throw new McpServerRequestError(JSON_RPC_METHOD_NOT_FOUND, `the host does not answer ${request.method.slice(0, 80)}`);
        },
      },
    };
  }

  /** One range of a file a call in flight was given, read through that call's own reader. */
  async function readInputArtifact(entry: ServiceEntry, params: unknown): Promise<ServiceArtifactReadResult> {
    const parsed = serviceArtifactReadRequestSchema.safeParse(params);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new McpServerRequestError(
        SERVICE_ARTIFACT_ERROR_CODES.invalid,
        `the read request is not one the host answers: ${issue === undefined ? "invalid" : `${issue.path.join(".") || "params"}: ${issue.message}`}`,
      );
    }
    const { artifactId, offset, length } = parsed.data;
    const input = [...entry.inputs].find((candidate) => candidate.ids.has(artifactId));
    if (input === undefined) {
      throw new McpServerRequestError(
        SERVICE_ARTIFACT_ERROR_CODES.notAnInput,
        "that artifact is not an input of a call in flight; a service reads only the files a call was given",
      );
    }
    const read = await input.read({ artifactId, offset, length });
    if (readDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, readDelayMs));
    // The read was awaited, so the call may have ended meanwhile: its bytes are not handed over after it.
    if (!entry.inputs.has(input)) {
      throw new McpServerRequestError(SERVICE_ARTIFACT_ERROR_CODES.notAnInput, "the call that was given that artifact has ended; nothing was read");
    }
    if (!read.ok) throw new McpServerRequestError(SERVICE_ARTIFACT_ERROR_CODES.refused, read.message.slice(0, 300));
    return {
      artifactId,
      offset: read.offset,
      bytes: Buffer.from(read.bytes).toString("base64"),
      eof: read.eof,
      sizeBytes: read.sizeBytes,
      mimeType: read.mimeType,
    };
  }

  /** Egress, when the facet declares it and this node makes requests. */
  function egressRequestsFor(
    entry: ServiceEntry,
  ): NonNullable<StdioMcpTransportOptions["serverRequests"]> | undefined {
    const egress = entry.facet.egress;
    const connection = entry.facet.connection;
    const deps = options.egress;
    const broker = options.connections;
    if ((egress === undefined && connection === undefined) || deps === undefined) return undefined;
    const packageId = entry.generation.packageId;
    const handle = egressRequestHandler({
      packageId,
      ...(egress === undefined ? {} : { egress }),
      ...(connection === undefined || broker === undefined
        ? {}
        : {
            connection: {
              provider: connection.provider,
              endpoints: connection.endpoints,
              credential: () => broker.credential(packageId, connection),
              rejected: async (sentToken) => {
                await broker.rejected(packageId, connection, sentToken);
                refreshEntryAuthentication(entry);
              },
            },
          }),
      secrets: deps.secrets,
      secretProblem: (name) => deps.secretProblem(packageId, name),
      inCall: () =>
        entry.calls > 0
          ? { signal: entry.callScope.signal, effects: [...entry.callEffects], inputEffects: [...entry.inputEffects] }
          : undefined,
      allowPrivateNetwork: deps.allowPrivateNetwork === true,
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      ...(deps.audit === undefined ? {} : { audit: deps.audit }),
    });
    entry.flushEgressAudit?.();
    entry.flushEgressAudit = handle.flush;
    return { experimental: EGRESS_EXPERIMENTAL, handle };
  }

  function providerIdOf(entry: Pick<ServiceEntry, "generation">): string {
    return entry.generation.packageId.slice(0, 160);
  }

  /**
   * Whether a ref's registry row is free or already this package's. Read only; `claim` is the one that reports.
   *
   * A row another package wrote outlives that package: it stays, marked not installed, after the package is removed. It
   * is free again once that package has no active generation on this node; an update of it still holds the row. A row
   * the node wrote itself is never free.
   */
  function owns(entry: Pick<ServiceEntry, "generation">, ref: CapabilityRef): boolean {
    const existing = getCapability(registry, ref, registry.nodeId);
    if (existing === undefined || existing.providedBy?.packageId === providerIdOf(entry)) return true;
    const holder = existing.providedBy?.packageId;
    return holder !== undefined && !activeGenerations(registry).some((generation) => providerIdOf({ generation }) === holder);
  }

  /**
   * Whether this facet may write a ref's row. A row the node or another package holds is not overwritten: the facet
   * does not serve that ref, and the log says so once per facet. A ref refused once stays refused until a reconcile
   * finds it free (`reclaimFreed`), so a restart in between does not quietly take it.
   */
  function claim(entry: ServiceEntry, ref: CapabilityRef): boolean {
    if (entry.refused.has(ref)) return false;
    if (owns(entry, ref)) return true;
    if (!entry.refused.has(ref)) {
      entry.refused.add(ref);
      log(`services: ${entry.key} declares ${ref}, which is already registered by something else on this node; not served`);
    }
    return false;
  }

  function register(
    entry: ServiceEntry,
    declaration: ServiceCapabilityDeclaration,
    state: {
      readiness: CapabilityReadiness;
      effectCategory?: EffectCategory;
      inputSchema?: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
    },
  ): void {
    if (!claim(entry, declaration.ref)) return;
    const problem = authProblem(entry, declaration);
    entry.authReasons.set(declaration.ref, problem);
    // A capability that is otherwise ready says why it is not signed in; one that is not keeps its own reason.
    const readinessNow: CapabilityReadiness =
      problem === undefined
        ? { ...state.readiness, authenticated: true }
        : { ...state.readiness, authenticated: false, blockedReason: state.readiness.blockedReason ?? problem };
    const descriptor: CapabilityDescriptor = {
      ref: declaration.ref,
      providedBy: {
        packageId: providerIdOf(entry),
        version: entry.generation.version,
        digest: entry.generation.digest,
        generation: entry.generation.generationId,
      },
      executionNodeId: registry.nodeId,
      summary: declaration.summary,
      ...(state.inputSchema === undefined ? {} : { inputSchema: state.inputSchema }),
      ...(state.outputSchema === undefined ? {} : { outputSchema: state.outputSchema }),
      resourceKinds: [],
      effectCategory: state.effectCategory ?? declaration.effectCategory,
      supportsCancellation: false,
      requiresConnection: (entry.facet.egress?.secrets.length ?? 0) > 0 || entry.facet.connection !== undefined,
      readiness: readinessNow,
      uiAffordances: [],
    };
    registerCapability(registry, descriptor);
  }

  /** Register one declared tool against what the running service listed: ready, or not loaded with the reason. */
  function registerListed(
    entry: ServiceEntry,
    declaration: ServiceCapabilityDeclaration,
    listed: ReadonlyMap<string, McpToolMetadata>,
  ): void {
    const tool = listed.get(declaration.tool);
    entry.appOnly.delete(declaration.ref);
    if (tool !== undefined && !mcpToolUi(tool).visibility.includes("model")) entry.appOnly.add(declaration.ref);
    if (tool === undefined) {
      register(entry, declaration, {
        readiness: readiness({
          loaded: false,
          healthy: true,
          blockedReason: `the service does not provide the tool ${declaration.tool} its package declares`,
        }),
      });
      return;
    }
    const unsafe = unsafeSchemaPattern(tool.inputSchema);
    if (unsafe !== undefined) {
      // Not run, and its schema not kept: every call would be checked against it on the node's main thread.
      const reason = `the input schema the service lists for ${declaration.tool} was refused, and a version of the package with a simpler pattern will load: ${describeUnsafePattern(unsafe)}`;
      register(entry, declaration, { readiness: readiness({ loaded: false, healthy: true, blockedReason: reason.slice(0, 500) }) });
      log(`services: ${entry.key} ${reason}`);
      return;
    }
    if (!claim(entry, declaration.ref)) return;
    // An output schema the node cannot use is dropped and the tool still runs: its results then reach a caller as text.
    const output = acceptOutputSchema(tool.outputSchema);
    if (!output.ok) log(`services: ${entry.key} ${declaration.tool}: ${output.reason}`);
    entry.tools.set(declaration.ref, declaration.tool);
    register(entry, declaration, {
      readiness: readiness({ loaded: true, healthy: true }),
      effectCategory: serviceEffectCategory(declaration.effectCategory, tool),
      inputSchema: tool.inputSchema,
      ...(output.ok && output.schema !== undefined ? { outputSchema: output.schema } : {}),
    });
  }

  /**
   * Claim the refs a facet was refused because something else held them, once that owner is gone.
   *
   * A running service is not restarted for it: the ref is registered against what the service already listed. One that
   * is not running registers the ref with its own current reason, and its next start registers it like the others.
   */
  function reclaimFreed(entry: ServiceEntry): void {
    for (const declaration of entry.facet.capabilities) {
      if (!entry.refused.has(declaration.ref) || !owns(entry, declaration.ref)) continue;
      entry.refused.delete(declaration.ref);
      log(`services: ${entry.key} now serves ${declaration.ref}; what registered it before is no longer on this node`);
      if (entry.state === "running" && entry.listed !== undefined) {
        registerListed(entry, declaration, entry.listed);
        continue;
      }
      const reason = (entry.reason ?? "the service has not started yet").slice(0, 500);
      register(entry, declaration, { readiness: readiness({ loaded: false, healthy: false, blockedReason: reason }) });
    }
  }

  /** Mark every capability of a facet with one readiness change, keeping what was learned about each tool. */
  function markAll(entry: ServiceEntry, change: Partial<CapabilityReadiness>): void {
    for (const declaration of entry.facet.capabilities) {
      if (!claim(entry, declaration.ref)) continue;
      const problem = authProblem(entry, declaration);
      entry.authReasons.set(declaration.ref, problem);
      const changed = { ...change, authenticated: problem === undefined };
      if (getCapability(registry, declaration.ref, registry.nodeId) === undefined) {
        register(entry, declaration, { readiness: readiness(changed) });
        continue;
      }
      updateReadiness(registry, { ref: declaration.ref, executionNodeId: registry.nodeId, change: changed, at: now() });
    }
  }

  /** Say why a generation's service is not started, on the rows it registered on an earlier run. */
  function markGeneration(generationId: string, reason: string): void {
    for (const row of packageProvidedCapabilities(registry)) {
      if (row.generation !== generationId) continue;
      updateReadiness(registry, {
        ref: row.ref,
        executionNodeId: registry.nodeId,
        change: { loaded: false, healthy: false, blockedReason: reason.slice(0, 500) },
        at: now(),
      });
    }
  }

  /**
   * Read the app documents the declared tools name, once per run of the service.
   *
   * One that cannot be read, or is not an MCP app, is logged and left out: the tool still works and answers in text.
   */
  async function readApps(
    entry: ServiceEntry,
    connection: ServiceConnection,
    listed: ReadonlyMap<string, McpToolMetadata>,
    stillCurrent: () => boolean,
  ): Promise<Map<CapabilityRef, McpAppResource>> {
    const apps = new Map<CapabilityRef, McpAppResource>();
    const read = new Map<string, McpAppResource | undefined>();
    for (const declaration of entry.facet.capabilities) {
      const tool = listed.get(declaration.tool);
      const uri = tool === undefined ? undefined : mcpToolUi(tool).resourceUri;
      if (uri === undefined || connection.readResource === undefined) continue;
      if (!read.has(uri)) {
        let resource: McpAppResource | undefined;
        try {
          const answer = await connection.readResource(uri, { timeoutMs: APP_READ_TIMEOUT_MS, maxMessageChars: MCP_APP_MAX_MESSAGE_CHARS });
          const result = readMcpAppResource(answer, uri);
          if (result.ok) {
            resource = result.resource;
            if (resource.refused.length > 0) {
              log(`services: ${entry.key} ${uri} asks for ${resource.refused.join(", ")}, which this node does not give an app`);
            }
          } else log(`services: ${entry.key} app not shown: ${result.reason}`);
        } catch (cause) {
          log(`services: ${entry.key} app not shown: ${uri} could not be read (${(cause instanceof Error ? cause.message : String(cause)).slice(0, 200)})`);
        }
        if (!stillCurrent()) return apps;
        read.set(uri, resource);
      }
      const resource = read.get(uri);
      if (resource !== undefined) apps.set(declaration.ref, resource);
    }
    return apps;
  }

  /** The requested origins the package declared, compared as origins; anything else is dropped, never widened. */
  function declaredOrigins(entry: ServiceEntry, requested: readonly string[]): string[] {
    const declared = new Set(entry.networkOrigins.map((origin) => new URL(origin).origin));
    const approved = new Set<string>();
    for (const candidate of requested) {
      if (!networkOriginSchema.safeParse(candidate).success) continue;
      const origin = new URL(candidate).origin;
      if (declared.has(origin)) approved.add(origin);
    }
    return [...approved];
  }

  type Wanted = Pick<
    ServiceEntry,
    "key" | "generation" | "facet" | "packageRoot" | "packageName" | "containerName" | "resources" | "networkOrigins"
  >;

  function desired(): Map<string, Wanted> {
    const wanted = new Map<string, Wanted>();
    for (const generation of activeGenerations(registry)) {
      const root = options.packageRoot(generation);
      if (root === undefined) {
        markGeneration(generation.generationId, "the package's files are not on this node");
        continue;
      }
      let manifest;
      try {
        // Without what this generation's install skipped: a service nobody consented to is never started for it.
        manifest = readPackage(root, { skippedAtInstall: generation.skippedFacets }).manifest;
      } catch (cause) {
        const why = cause instanceof Error ? cause.message : String(cause);
        markGeneration(generation.generationId, `the package's manifest could not be read: ${why}`);
        continue;
      }
      for (const facet of manifest.facets ?? []) {
        if (facet.kind !== "tools") continue;
        const key = `${generation.generationId}#${facet.id}`;
        wanted.set(key, {
          key,
          generation,
          facet,
          packageRoot: resolve(root),
          packageName: manifest.displayName,
          resources: manifest.resources,
          networkOrigins: manifest.permissions?.networkOrigins ?? [],
          containerName: serviceContainerName({
            nodeId: registry.nodeId,
            generationId: generation.generationId,
            facetId: facet.id,
          }),
        });
      }
    }
    return wanted;
  }

  /** Whether an entry is still the one the host runs for its key, and the host is not stopped. */
  function current(entry: ServiceEntry, epoch: number): boolean {
    return !halted && entries.get(entry.key) === entry && entry.epoch === epoch;
  }

  function clearTimers(entry: ServiceEntry): void {
    if (entry.restartTimer !== undefined) clearTimeout(entry.restartTimer);
    if (entry.pingTimer !== undefined) clearInterval(entry.pingTimer);
    entry.restartTimer = undefined;
    entry.pingTimer = undefined;
  }

  async function removeContainer(name: string | undefined): Promise<void> {
    const known = engine;
    if (name === undefined || known?.available !== true || options.containers === undefined) return;
    await options.containers.remove(known.engine, name).catch(() => undefined);
  }

  async function stop(entry: ServiceEntry, finalState: ServiceState, reason: string): Promise<void> {
    entry.epoch += 1;
    clearTimers(entry);
    entry.state = finalState;
    entry.reason = reason;
    const connection = entry.connection;
    const runName = entry.runName;
    entry.connection = undefined;
    entry.runName = undefined;
    entry.listed = undefined;
    entry.apps.clear();
    entry.callScope.abort(new Error(reason));
    entry.callScope = new AbortController();
    entry.flushEgressAudit?.();
    entry.flushEgressAudit = undefined;
    await connection?.close().catch(() => undefined);
    // Closing the engine's command line does not stop the container on every engine; removing it does.
    await removeContainer(runName);
  }

  /** Start the entry again after `delay`, unless something else started or stopped it in the meantime. */
  function later(entry: ServiceEntry, delay: number): void {
    const epoch = entry.epoch;
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = undefined;
      if (!current(entry, epoch)) return;
      void start(entry);
    }, delay);
    entry.restartTimer.unref?.();
  }

  function scheduleRestart(entry: ServiceEntry, why: string): void {
    const at = Date.now();
    entry.crashes = [...entry.crashes.filter((time) => at - time < CRASH_WINDOW_MS), at];
    if (entry.crashes.length >= CRASH_LIMIT) {
      const reason = `the service stopped ${String(CRASH_LIMIT)} times in 10 minutes and was left stopped: ${why}`;
      entry.state = "failed";
      entry.reason = reason;
      markAll(entry, { healthy: false, blockedReason: reason.slice(0, 500) });
      log(`services: ${entry.key} ${reason}`);
      return;
    }
    const delay = Math.min(RESTART_CEILING_MS, restartBaseMs * 2 ** (entry.crashes.length - 1));
    entry.state = "restarting";
    entry.reason = `the service stopped and restarts in ${String(Math.round(delay / 1000))}s: ${why}`;
    markAll(entry, { healthy: false, blockedReason: entry.reason.slice(0, 500) });
    later(entry, delay);
  }

  function onGone(entry: ServiceEntry, epoch: number, runName: string, reason: Error): void {
    if (!current(entry, epoch)) return;
    entry.epoch += 1;
    const next = entry.epoch;
    clearTimers(entry);
    entry.connection = undefined;
    entry.runName = undefined;
    entry.apps.clear();
    entry.state = "restarting";
    log(`services: ${entry.key} stopped: ${reason.message.slice(0, 300)}`);
    // What a person reads: the MCP client names the server by its internal generation id, which says nothing to them.
    const why = reason.message.replace(/^mcp server \S+ /u, "").slice(0, 300);
    entry.reason = `the service stopped: ${why}`;
    // Down from this moment, not from when the container is gone: a call in between would be sent nowhere.
    markAll(entry, { healthy: false, blockedReason: entry.reason.slice(0, 500) });
    // The container may outlive its command line on some engines; it is removed before a new run starts.
    void removeContainer(runName).then(() => {
      if (current(entry, next)) scheduleRestart(entry, why);
    });
  }

  async function start(entry: ServiceEntry): Promise<void> {
    const found = await currentEngine();
    if (halted || entries.get(entry.key) !== entry) return;
    entry.epoch += 1;
    const epoch = entry.epoch;
    clearTimers(entry);
    if (!found.available) {
      entry.state = "stopped";
      entry.reason = found.reason;
      markAll(entry, { loaded: false, healthy: false, blockedReason: found.reason });
      // Asked again later: an engine started after the node is picked up without a restart.
      later(entry, engineRetryMs);
      return;
    }

    const grant = await decideGrant(entry, found.engine);
    if (!current(entry, epoch)) return;
    entry.grant = grant;
    if (grant.status === "degraded") {
      // Not restarted on a timer: nothing about the engine or the policy changes by waiting. The next reconcile, an
      // install or a node restart decides again.
      entry.state = "stopped";
      entry.reason = grant.reason;
      markAll(entry, { loaded: false, healthy: false, blockedReason: grant.reason.slice(0, 500) });
      log(`services: ${entry.key} not started: ${grant.reason}`);
      return;
    }
    for (const note of grant.notes) log(`services: ${entry.key} ${grant.requested}: ${note}`);

    entry.state = "starting";
    entry.reason = "the service is starting";
    markAll(entry, { installed: true, loaded: false, healthy: false, blockedReason: "the service is starting" });

    if (options.containers !== undefined) {
      const image = await options.containers.ensureImage(found.engine);
      if (!current(entry, epoch)) return;
      if (!image.ok) {
        const delay = Math.min(RESTART_CEILING_MS, restartBaseMs * 2 ** entry.fetchFailures);
        entry.fetchFailures += 1;
        entry.state = "restarting";
        entry.reason = `${image.reason}; trying again in ${String(Math.round(delay / 1000))}s`;
        markAll(entry, { loaded: false, healthy: false, blockedReason: entry.reason.slice(0, 500) });
        later(entry, delay);
        return;
      }
      entry.fetchFailures = 0;
    }

    const runName = `${entry.containerName}-${String(epoch)}`;
    let launch: { command: string; args: string[] };
    let dataDir: string;
    try {
      const kept = serviceDataDirFor(registry, options.dataDir, { generation: entry.generation, facetId: entry.facet.id, at: now() });
      dataDir = kept.folder;
      if (kept.keptForAnother) {
        log(`services: ${entry.key} starts with an empty private folder; the data kept under this id came from another source and stays for it`);
      }
      const runsAs = serviceHostUser(found);
      // Without Docker's remapping the service would be this user here, so what was handed to it then is still its own.
      const unmapped = found.remapped === undefined ? undefined : serviceContainerUser(found).uid;
      const unwritable = runsAs === undefined ? undefined : await giveServiceDataDir(dataDir, runsAs, unmapped);
      const unreadable = runsAs === undefined
        ? undefined
        : await letServiceReadPackage(entry.packageRoot, join(options.dataDir, "package-cache"), runsAs);
      if (!current(entry, epoch)) return;
      if (unwritable !== undefined) log(`services: ${entry.key} may be unable to write its private folder: ${unwritable}`);
      if (unreadable !== undefined) log(`services: ${entry.key} may be unable to read its package: ${unreadable}`);
      launch = launcher({
        engine: found.engine,
        ...(found.rootless === true ? { rootless: true } : {}),
        nodeId: registry.nodeId,
        name: runName,
        packageRoot: entry.packageRoot,
        dataDir,
        entry: entry.facet.entry,
        profile: grant.profile,
      });
    } catch (cause) {
      // Not something a restart changes: the package's folder or the node's data folder cannot be given to a container.
      const why = cause instanceof Error ? cause.message : String(cause);
      entry.state = "failed";
      entry.reason = why.slice(0, 500);
      markAll(entry, { loaded: false, healthy: false, blockedReason: entry.reason });
      log(`services: ${entry.key} cannot start: ${why}`);
      return;
    }
    entry.runName = runName;

    let connection: ServiceConnection | undefined;
    let listed: McpToolMetadata[];
    try {
      connection = await connect({
        serverId: entry.key,
        clientVersion: clarkVersion(),
        command: launch.command,
        args: launch.args,
        env: engineEnvironment(),
        inheritEnv: false,
        requestTimeoutMs: HANDSHAKE_TIMEOUT_MS,
        onExit: (reason) => onGone(entry, epoch, runName, reason),
        // What MCP Apps servers read before offering their UI (`io.modelcontextprotocol/ui`).
        extensions: { [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
        ...serverRequestsFor(entry),
      });
      if (!current(entry, epoch)) throw new Error("superseded");
      listed = await connection.listTools();
    } catch (cause) {
      await connection?.close().catch(() => undefined);
      // This run's container, and only this run's: a newer run has its own name.
      await removeContainer(runName);
      if (!current(entry, epoch)) return;
      const why = cause instanceof Error ? cause.message : String(cause);
      entry.epoch += 1;
      entry.runName = undefined;
      scheduleRestart(entry, why.slice(0, 300));
      return;
    }
    if (!current(entry, epoch)) {
      await connection.close().catch(() => undefined);
      await removeContainer(runName);
      return;
    }

    const byName = new Map(listed.map((tool) => [tool.name, tool]));
    // Read before the tools are registered, so a call that can run can also show its app.
    const apps = await readApps(entry, connection, byName, () => current(entry, epoch));
    if (!current(entry, epoch)) {
      await connection.close().catch(() => undefined);
      await removeContainer(runName);
      return;
    }

    entry.connection = connection;
    entry.state = "running";
    entry.reason = undefined;
    entry.tools.clear();
    entry.listed = byName;
    entry.apps = apps;
    const declaredNames = new Set(entry.facet.capabilities.map((declaration) => declaration.tool));
    for (const declaration of entry.facet.capabilities) registerListed(entry, declaration, entry.listed);
    const undeclared = listed.filter((tool) => !declaredNames.has(tool.name)).map((tool) => tool.name);
    if (undeclared.length > 0) {
      log(`services: ${entry.key} offers ${undeclared.join(", ")}, which its package does not declare; not registered`);
    }
    entry.pingTimer = setInterval(() => {
      if (!current(entry, epoch) || entry.connection === undefined) return;
      refreshEntryAuthentication(entry);
      const pinged = entry.connection;
      pinged.ping().catch((cause: unknown) => {
        if (!current(entry, epoch)) return;
        const why = `it stopped answering: ${cause instanceof Error ? cause.message : String(cause)}`;
        onGone(entry, epoch, runName, new Error(why));
        void pinged.close().catch(() => undefined);
      });
    }, pingIntervalMs);
    entry.pingTimer.unref?.();
    try {
      options.onStarted?.();
    } catch (cause) {
      log(`services: ${entry.key} started, but what waited on it was not resumed: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  function grantedProfile(entry: ServiceEntry): ResourceProfile {
    return entry.grant?.status === "granted" ? entry.grant.profile : LIGHT_PROFILE;
  }

  async function reconcileNow(): Promise<void> {
    if (halted) return;
    const wanted = desired();
    const found = wanted.size > 0 || entries.size > 0 ? await currentEngine() : engine;
    if (!swept && found?.available === true && options.containers !== undefined) {
      swept = true;
      const removed = await options.containers.sweep(found.engine, registry.nodeId).catch(() => []);
      if (removed.length > 0) log(`services: removed ${String(removed.length)} container(s) a previous run left behind`);
    }

    // Stopped first, so a new generation's registration of the same ref is the one that remains.
    for (const [key, entry] of entries) {
      if (wanted.has(key)) continue;
      entries.delete(key);
      await stop(entry, "stopped", "the package that provides it is no longer active");
      const stillProvided = new Set(
        [...wanted.values()].flatMap((next) => next.facet.capabilities.map((declaration) => declaration.ref)),
      );
      for (const declaration of entry.facet.capabilities) {
        if (stillProvided.has(declaration.ref)) continue;
        // Only the rows this generation wrote: a ref it was refused is someone else's, and stays as it is.
        const existing = getCapability(registry, declaration.ref, registry.nodeId);
        if (existing?.providedBy?.generation !== entry.generation.generationId) continue;
        updateReadiness(registry, {
          ref: declaration.ref,
          executionNodeId: registry.nodeId,
          change: {
            installed: false,
            loaded: false,
            healthy: false,
            blockedReason: "the package that provides it is no longer installed",
          },
          at: now(),
        });
      }
    }

    // A ref a running facet was refused is claimed once what held it is gone, in this reconcile rather than at a restart.
    for (const entry of entries.values()) reclaimFreed(entry);

    for (const [key, next] of wanted) {
      if (entries.has(key)) continue;
      const entry: ServiceEntry = {
        ...next,
        state: "starting",
        tools: new Map(),
        crashes: [],
        fetchFailures: 0,
        epoch: 0,
        refused: new Set(),
        authReasons: new Map(),
        apps: new Map(),
        appOnly: new Set(),
        calls: 0,
        callEffects: [],
        callScope: new AbortController(),
        inputs: new Set(),
        inputEffects: [],
      };
      entries.set(key, entry);
      // Each service starts on its own: one that takes a minute to fetch its image does not hold the others.
      void start(entry).catch((cause: unknown) => {
        log(`services: ${key} could not start: ${cause instanceof Error ? cause.message : String(cause)}`);
      });
    }
  }

  /** Run one step after every step already asked for, so a stop and a reconcile never interleave. */
  function serialised<T>(step: () => Promise<T>): Promise<T> {
    const run = queue.then(step, step);
    queue = run.catch(() => undefined);
    return run;
  }

  async function stopNow(): Promise<number> {
    const running = [...entries.values()].filter((entry) => entry.connection !== undefined).length;
    await Promise.all(
      [...entries.values()].map(async (entry) => {
        await stop(entry, "stopped", "the node stopped its services");
        markAll(entry, { loaded: false, healthy: false, blockedReason: "the node stopped its services" });
      }),
    );
    entries.clear();
    return running;
  }

  return {
    reconcile: () => serialised(reconcileNow),

    async call(ref, args, options = {}) {
      const entry = [...entries.values()].find((candidate) => candidate.tools.has(ref));
      const tool = entry?.tools.get(ref);
      if (entry === undefined || tool === undefined || entry.state !== "running" || entry.connection === undefined) {
        const reason = entry?.reason ?? "no running service provides it on this node";
        throw new ServiceCallError("SERVICE_NOT_RUNNING", `${ref} cannot run now: ${reason}`);
      }
      // The effect this call was decided as. A row that is gone counts as a read, the narrowest answer.
      const effect: EffectCategory = options.effectCategory ?? getCapability(registry, ref, registry.nodeId)?.effectCategory ?? "read";
      entry.calls += 1;
      entry.callEffects.push(effect);
      if (options.artifactInput !== undefined) {
        entry.inputs.add(options.artifactInput);
        entry.inputEffects.push(effect);
      }
      const scope = entry.callScope;
      try {
        // A caller may ask for less time than the granted profile allows, never for more.
        const jobMode = entry.facet.capabilities.some((declaration) => declaration.ref === ref && declaration.execution?.kind === "job");
        const profile = grantedProfile(entry);
        const ceiling = jobMode ? profile.jobDeadlineMs : profile.callDeadlineMs;
        const timeoutMs = Math.max(1, Math.min(options.timeoutMs ?? ceiling, ceiling));
        return await entry.connection.callTool(tool, args, {
          timeoutMs,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
        });
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        // A tool that answered with an error is the service's own verdict; a request that ran out of time or was
        // withdrawn was sent and never answered; anything else is the service failing.
        // A request that never reached the service changed nothing, whatever else is true, so it is said first.
        if (cause instanceof McpRequestNotSent || (cause instanceof McpRequestCancelled && !cause.sent)) {
          throw new ServiceCallError(
            cause instanceof McpRequestNotSent ? "SERVICE_NOT_RUNNING" : "SERVICE_CANCELLED",
            message.slice(0, 500),
            false,
          );
        }
        const code: ServiceCallFailure =
          cause instanceof McpRequestCancelled || options.signal?.aborted === true
            ? "SERVICE_CANCELLED"
            : cause instanceof McpRequestTimeout
              ? "SERVICE_TIMED_OUT"
              : message.includes("reported an error")
                ? "SERVICE_TOOL_FAILED"
                : "SERVICE_UNREACHABLE";
        throw new ServiceCallError(code, message.slice(0, 500), true);
      } finally {
        entry.calls -= 1;
        entry.callEffects.splice(entry.callEffects.indexOf(effect), 1);
        // The call is over: whatever it was given can no longer be read, even by a request already on its way.
        if (options.artifactInput !== undefined) {
          entry.inputs.delete(options.artifactInput);
          entry.inputEffects.splice(entry.inputEffects.indexOf(effect), 1);
        }
        // The last call ended: whatever the service still has the host fetching for it stops now.
        if (entry.calls === 0 && entry.callScope === scope) {
          scope.abort(new Error("no call to the service is in flight"));
          entry.callScope = new AbortController();
        }
      }
    },

    refreshAuthentication(packageId) {
      for (const entry of entries.values()) {
        if (packageId === undefined || entry.generation.packageId === packageId) refreshEntryAuthentication(entry);
      }
    },

    async prepare(packageId) {
      const broker = options.connections;
      if (broker === undefined) return;
      for (const entry of [...entries.values()]) {
        const connection = entry.facet.connection;
        if (entry.generation.packageId !== packageId || connection === undefined) continue;
        await broker.prepare(packageId, connection);
        refreshEntryAuthentication(entry);
      }
    },

    serves(ref) {
      for (const entry of entries.values()) {
        if (!entry.facet.capabilities.some((declaration) => declaration.ref === ref)) continue;
        // Another facet may declare the same ref and hold it; this one does not serve it, that one might. A ref this
        // facet was refused stays refused until a reconcile claims it.
        if (entry.refused.has(ref) || !owns(entry, ref)) continue;
        return { packageId: entry.generation.packageId, generationId: entry.generation.generationId };
      }
      return undefined;
    },

    profile(ref) {
      const entry = [...entries.values()].find((candidate) => candidate.tools.has(ref));
      return entry === undefined ? undefined : grantedProfile(entry);
    },

    app(ref) {
      const entry = [...entries.values()].find((candidate) => candidate.tools.has(ref));
      if (entry === undefined || entry.state !== "running") return undefined;
      const resource = entry.apps.get(ref);
      const tool = entry.listed?.get(entry.tools.get(ref) ?? "");
      if (resource === undefined || tool === undefined) return undefined;
      const appTools: ServiceApp["appTools"] = [];
      for (const [declared, name] of entry.tools) {
        const listed = entry.listed?.get(name);
        if (listed !== undefined && owns(entry, declared) && mcpToolUi(listed).visibility.includes("app")) {
          appTools.push({ ref: declared, tool: listed });
        }
      }
      return {
        packageId: entry.generation.packageId,
        version: entry.generation.version,
        generationId: entry.generation.generationId,
        generationDigest: entry.generation.digest,
        packageName: entry.packageName,
        ...(sourceOf(entry.generation) === undefined ? {} : { source: sourceOf(entry.generation) as string }),
        ref,
        tool,
        resource,
        csp: {
          connectDomains: declaredOrigins(entry, resource.csp.connectDomains),
          resourceDomains: declaredOrigins(entry, resource.csp.resourceDomains),
        },
        appTools,
      };
    },

    visibleToModel(ref) {
      return ![...entries.values()].some((entry) => entry.appOnly.has(ref) && !entry.refused.has(ref));
    },

    resourceGrant(packageId) {
      return [...entries.values()].find((entry) => entry.generation.packageId === packageId && entry.grant !== undefined)?.grant;
    },

    inputArtifacts(ref) {
      for (const entry of entries.values()) {
        if (!entry.facet.capabilities.some((declaration) => declaration.ref === ref) || entry.refused.has(ref) || !owns(entry, ref)) continue;
        return entry.facet.capabilities.find((declaration) => declaration.ref === ref)?.inputArtifacts;
      }
      return undefined;
    },

    execution(ref) {
      for (const entry of entries.values()) {
        if (!entry.facet.capabilities.some((declaration) => declaration.ref === ref) || entry.refused.has(ref) || !owns(entry, ref)) continue;
        return entry.facet.capabilities.find((declaration) => declaration.ref === ref)?.execution;
      }
      return undefined;
    },

    async stopAll(stopOptions = {}) {
      // Halted at once, so a restart timer that fires while earlier steps finish starts nothing.
      halted = true;
      const stopped = await serialised(stopNow);
      if (stopOptions.restart === true) {
        halted = false;
        await serialised(reconcileNow);
      }
      return stopped;
    },

    status() {
      return [...entries.values()].map((entry) => ({
        key: entry.key,
        packageId: entry.generation.packageId,
        state: entry.state,
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        refs: entry.facet.capabilities.map((declaration) => declaration.ref),
        ...(entry.grant === undefined ? {} : { grant: entry.grant }),
      }));
    },
  };
}

/**
 * Where an active generation's files are, from the node's directory listing.
 *
 * The same join the frame route makes: a local entry is the snapshot its generation was installed from (or its own path,
 * for a generation installed before snapshots), and a git or npm entry is the cache folder the install fetched it into.
 * Matched on version and digest, because a listing that now names different bytes for the same version is not the code
 * that was consented to.
 */
export function packageRootFrom(entries: readonly DirectoryEntry[], cacheRoot: string) {
  return (
    generation: Pick<PackageGeneration, "packageId" | "version" | "digest" | "snapshotDigest" | "directorySource">,
  ): string | undefined => {
    const entry = entries.find(
      (candidate) =>
        candidate.version === generation.version &&
        candidate.digest === generation.digest &&
        (candidate.packageId === generation.packageId ||
          (candidate.source.kind === "local" && candidate.source.path === generation.packageId)),
    );
    if (entry === undefined) return undefined;
    const source = installedSource(entry, cacheRoot, generation);
    return source?.kind === "local" ? source.path : undefined;
  };
}

/**
 * The execution policy's answer to a profile larger than the light one.
 *
 * Installing the package was the person's consent to what its manifest declares, the profile among it, so the policy
 * is asked the question installing asked (a `local-write` effect the person started) and only a refusal counts: a rule
 * or a node-wide refusal set after the install is the person's later decision about their machine. An answer to ask
 * is not a refusal here, because there is no one to ask while a node starts its services, and consent already exists.
 */
export function resourceProfilePolicy(deps: { db: RegistryDeps["db"]; principalId: string; now: () => Instant }) {
  return (input: { packageId: string; profile: ResourceProfileName }): string | undefined => {
    const policy = readExecutionPolicy({ db: deps.db, now: deps.now }, deps.principalId);
    const decision = decideExecution({
      policy,
      action: {
        kind: "effect",
        category: "local-write",
        operationDigest: createHash("sha256").update(`resource-profile\n${input.packageId}\n${input.profile}`).digest("hex"),
      },
      intent: { kind: "interactive" },
    });
    return decision.kind === "deny" ? decision.reason : undefined;
  };
}

/** The production housekeeping, bound to the engine's command line. */
export const engineContainers: NonNullable<ServiceHostOptions["containers"]> = {
  ensureImage: (engine) => ensureServiceImage(engine),
  remove: (engine, name) => removeServiceContainer(engine, name),
  sweep: (engine, nodeId) => sweepServiceContainers(engine, nodeId),
};
