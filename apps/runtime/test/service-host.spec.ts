import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type CapabilityRef,
  DEFAULT_EXECUTION_POLICY_CONFIG,
  type DirectoryEntry,
  type EngineCapacity,
  type ExecutionPolicyConfig,
  type Instant,
  RESOURCE_PROFILES,
  type ResourceProfileName,
  isUsable,
} from "@clarkcant/contracts";
import {
  EXECUTION_POLICY_PREFERENCE_KEY,
  cachedGitPath,
  getCapability,
  installFromEntry,
  registerCapability,
  rememberListedAddress,
  uninstallPackage,
  writeRegisteredPreference,
} from "@clarkcant/core";
import { deleteCredential, migrate, openDatabase, type Database } from "@clarkcant/storage";

import {
  type CapabilityInvokeDeps,
  capabilityDigest,
  invokeCapability,
  runApprovedCapability,
} from "../src/application/capability-invoke.ts";
import { storeCredentialFields } from "../src/application/credential-vault.ts";
import { describeCapabilityOutcome } from "../src/invoke-capability-tool.ts";
import { createSecretBroker } from "../src/secret-broker.ts";
import { type EgressAuditEvent, egressSecretProblem } from "../src/service-egress.ts";
import { NEEDS_ENGINE_REASON, type ServiceEngine } from "../src/service-container.ts";
import {
  createServiceHost,
  resourceProfilePolicy,
  serviceEffectCategory,
  type ServiceHost,
  type ServiceLauncher,
} from "../src/service-host.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * The service host and the one gate every caller goes through, against the notes package's real service.
 *
 * The service runs as a plain Node process here, through the host's launcher seam: what is under test is the host's
 * own logic — matching what the service lists against what the manifest declares, readiness, restart, stop — and the
 * gate in front of it. The container boundary is `serviceRunArgs`, tested on its own, and the E2E run starts the same
 * package in a real container.
 */

const NODE = "node_a";
const PRINCIPAL = "prin_owner";
const PACKAGE = "com.example.notes";
const GENERATION = `${PACKAGE}@1.0.0:code_1`;
const ADD = "com.example.notes.add@1" as CapabilityRef;
const LIST = "com.example.notes.list@1" as CapabilityRef;
const FIXTURE = fileURLToPath(new URL("../../web/e2e/fixtures/notes-service/", import.meta.url));

let dir: string;
let root: string;
let db: Database;
let host: ServiceHost | undefined;
let counter = 0;
const logs: string[] = [];

const RUNNING: ServiceEngine = { available: true, engine: "docker", version: "test" };

/**
 * The same file the container runs, as a plain process, with its pid written where the test can find it.
 *
 * The wrapper is what lets a test kill the service the way `docker kill` would, without an engine.
 */
function plainLauncher(): ServiceLauncher {
  const wrapper = join(dir, "run-service.mjs");
  writeFileSync(
    wrapper,
    [
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'const data = process.argv[process.argv.indexOf("--data") + 1];',
      'writeFileSync(join(data, "pid"), String(process.pid));',
      "await import(process.argv[2]);",
    ].join("\n"),
  );
  return (spec) => ({
    command: process.execPath,
    args: [wrapper, pathToFileURL(join(spec.packageRoot, spec.entry)).href, "--data", spec.dataDir],
  });
}

function start(
  options: {
    engine?: ServiceEngine | (() => ServiceEngine);
    launcher?: ServiceLauncher;
    restartBaseMs?: number;
    engineRetryMs?: number;
    packageRoot?: (packageId: string) => string | undefined;
    capacity?: EngineCapacity | (() => Promise<EngineCapacity>);
    profilePolicy?: (input: { packageId: string; profile: ResourceProfileName }) => string | undefined;
    onStarted?: () => void;
  } = {},
): ServiceHost {
  const engine = options.engine;
  host = createServiceHost({
    registry: { db, nodeId: NODE },
    dataDir: dir,
    engine: async () => (typeof engine === "function" ? engine() : (engine ?? RUNNING)),
    packageRoot: (generation) =>
      options.packageRoot === undefined ? (generation.packageId === PACKAGE ? root : undefined) : options.packageRoot(generation.packageId),
    launcher: options.launcher ?? plainLauncher(),
    log: (line) => logs.push(line),
    // The clock installs are recorded on, so what a service used can be placed between them.
    now: tick,
    ...(options.capacity === undefined
      ? {}
      : { capacity: typeof options.capacity === "function" ? options.capacity : async () => (options.capacity as EngineCapacity | undefined) ?? {} }),
    ...(options.profilePolicy === undefined ? {} : { profilePolicy: options.profilePolicy }),
    ...(options.onStarted === undefined ? {} : { onStarted: options.onStarted }),
    timings: {
      restartBaseMs: options.restartBaseMs ?? 20,
      pingIntervalMs: 60_000,
      ...(options.engineRetryMs === undefined ? {} : { engineRetryMs: options.engineRetryMs }),
    },
  });
  return host;
}

/** One second later each time it is read, so two things recorded are never at the same instant. */
function tick(): Instant {
  return new Date(Date.UTC(2026, 8, 29, 6, 0, counter++)).toISOString() as Instant;
}

function activate(generationId = GENERATION, version = "1.0.0", extra: Record<string, unknown> = {}): void {
  const at = tick();
  db.prepare("UPDATE package_generations SET superseded_at = ? WHERE package_id = ? AND superseded_at IS NULL").run(at, PACKAGE);
  const generation = {
    generationId,
    packageId: PACKAGE,
    version,
    digest: "sha256:notes-service-digest",
    nodeId: NODE,
    codeGeneration: generationId.split(":")[1] ?? "code",
    activatedAt: at,
    uiOnlyFacets: [],
    grantedCapabilities: [],
    ...extra,
  };
  db.prepare(
    `INSERT INTO package_generations
       (generation_id, package_id, version, digest, node_id, code_generation, activated_at, document)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(generationId, PACKAGE, version, generation.digest, NODE, generation.codeGeneration, at, JSON.stringify(generation));
}

function uninstall(): void {
  db.prepare("UPDATE package_generations SET superseded_at = ? WHERE package_id = ? AND superseded_at IS NULL").run(
    tick(),
    PACKAGE,
  );
}

function writePolicy(value: ExecutionPolicyConfig): void {
  const outcome = writeRegisteredPreference(
    { db, now: () => new Date().toISOString() as Instant },
    { principalId: PRINCIPAL, key: EXECUTION_POLICY_PREFERENCE_KEY, value, source: "user" },
  );
  if (!outcome.ok) throw new Error(outcome.message);
}

function invokeDeps(): CapabilityInvokeDeps {
  return { db, nodeId: NODE, principalId: PRINCIPAL, newId: (prefix) => `${prefix}_${String(++counter)}`, serviceHost: host };
}

/** A row as a previous run of the node, or the node itself, left it. */
function preRegister(ref: CapabilityRef, provider: "package" | "node"): void {
  registerCapability(
    { db, nodeId: NODE },
    {
      ref,
      ...(provider === "package"
        ? { providedBy: { packageId: PACKAGE, version: "1.0.0", digest: "sha256:notes-service-digest", generation: GENERATION } }
        : {}),
      executionNodeId: NODE,
      summary: provider === "package" ? "Add a note" : "The node's own add",
      resourceKinds: [],
      effectCategory: "read",
      supportsCancellation: false,
      requiresConnection: false,
      readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
      uiAffordances: [],
    },
  );
}

function readiness(ref: CapabilityRef) {
  return getCapability({ db, nodeId: NODE }, ref, NODE)?.readiness;
}

async function until<T>(read: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}; log: ${logs.join(" | ")}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function running(serviceHost: ServiceHost): Promise<void> {
  await serviceHost.reconcile();
  await until(() => serviceHost.status().every((entry) => entry.state === "running") && serviceHost.status().length > 0, "running");
}

/** A copy of the package whose manifest a test may change, so the fixture on disk stays what E2E installs. */
function withManifest(change: (manifest: { facets: { kind: string; capabilities?: unknown[] }[] }) => void): void {
  const path = join(root, "clarkcant.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as { facets: { kind: string; capabilities?: unknown[] }[] };
  change(manifest);
  writeFileSync(path, JSON.stringify(manifest, null, 2));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-service-host-"));
  root = join(dir, "package");
  cpSync(FIXTURE, root, { recursive: true });
  db = openDatabase({ path: ":memory:" });
  migrate(db);
  logs.length = 0;
});

afterEach(async () => {
  await host?.stopAll();
  host = undefined;
  db.close();
  await removeTestDirectory(dir);
});

describe("the resource profile a service runs in", () => {
  const GIB = 1024 * 1024 * 1024;
  const roomy: EngineCapacity = { memoryBytes: 64 * GIB, cpus: 16, enforcesLimits: true };

  function requesting(profile: ResourceProfileName): void {
    const path = join(root, "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...manifest, resources: { version: 1, profile } }, null, 2));
  }

  /** The plain launcher, keeping what it was asked to launch, so the profile the container would get can be read. */
  function recording(): { launcher: ServiceLauncher; profiles: string[] } {
    const plain = plainLauncher();
    const profiles: string[] = [];
    return {
      profiles,
      launcher: (spec) => {
        profiles.push(spec.profile.name);
        return plain(spec);
      },
    };
  }

  it("runs a package that asks for nothing in the light profile, the envelope it always had", async () => {
    activate();
    const seen = recording();
    const serviceHost = start({ launcher: seen.launcher, capacity: roomy });
    await running(serviceHost);
    expect(seen.profiles).toEqual(["interactive-light"]);
    expect(serviceHost.profile?.(ADD)).toBe(RESOURCE_PROFILES["interactive-light"]);
    expect(serviceHost.resourceGrant?.(PACKAGE)).toMatchObject({ status: "granted", requested: "interactive-light", notes: [] });
  });

  it("says when a service has started, with its capability already usable", async () => {
    activate();
    const seen: boolean[] = [];
    const serviceHost: ServiceHost = start({
      capacity: roomy,
      onStarted: () => {
        const readiness = getCapability({ db, nodeId: NODE }, ADD, NODE)?.readiness;
        seen.push(readiness !== undefined && isUsable(readiness));
      },
    });
    await running(serviceHost);
    await vi.waitFor(() => expect(seen).toEqual([true]));
  });

  it("starts a package in the larger profile it asked for when the engine can hold it", async () => {
    requesting("interactive-heavy");
    activate();
    const seen = recording();
    const serviceHost = start({ launcher: seen.launcher, capacity: roomy, profilePolicy: () => undefined });
    await running(serviceHost);
    expect(seen.profiles).toEqual(["interactive-heavy"]);
    expect(serviceHost.profile?.(ADD)?.callDeadlineMs).toBe(RESOURCE_PROFILES["interactive-heavy"].callDeadlineMs);
    expect(serviceHost.status()[0]?.grant).toMatchObject({ status: "granted", requested: "interactive-heavy" });
  });

  it("does not start a profile the engine cannot hold, and says why on every capability, never running it smaller", async () => {
    requesting("media-workstation");
    activate();
    const seen = recording();
    const serviceHost = start({ launcher: seen.launcher, capacity: { memoryBytes: 64 * GIB, cpus: 2, enforcesLimits: true } });
    await serviceHost.reconcile();
    const reason = "media-workstation needs 4 CPUs, and the container engine here has 2";
    await until(() => readiness(ADD)?.blockedReason === reason, "the degraded reason");
    expect(readiness(LIST)).toMatchObject({ loaded: false, healthy: false, blockedReason: reason });
    expect(seen.profiles).toEqual([]);
    expect(serviceHost.status()[0]).toMatchObject({ state: "stopped", reason, grant: { status: "degraded", requested: "media-workstation" } });
    const outcome = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" });
    expect(outcome).toMatchObject({ kind: "refused", code: "CAPABILITY_NOT_READY" });
    if (outcome.kind === "refused") expect(outcome.message).toContain(reason);
  });

  it("lets a rule the person set refuse a larger profile, through the same execution policy every effect asks", async () => {
    requesting("interactive-heavy");
    activate();
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "deny" }] });
    const policy = resourceProfilePolicy({ db, principalId: PRINCIPAL, now: () => new Date().toISOString() as Instant });
    const seen = recording();
    const serviceHost = start({ launcher: seen.launcher, capacity: roomy, profilePolicy: policy });
    await serviceHost.reconcile();
    await until(() => readiness(ADD)?.blockedReason?.startsWith("interactive-heavy is not granted"), "the policy refusal");
    expect(readiness(ADD)?.blockedReason).toBe("interactive-heavy is not granted: a rule refuses local-write effects on this machine");
    expect(seen.profiles).toEqual([]);
    // Asking is not refusing: consent to the declared profile was given at install, and nobody is there to ask at boot.
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" });
    expect(policy({ packageId: PACKAGE, profile: "interactive-heavy" })).toBeUndefined();
  });

  it("asks the engine again at the next start when it did not answer, and keeps an answer once it has one", async () => {
    requesting("background-compute");
    activate();
    const answers: EngineCapacity[] = [{}, roomy];
    let asked = 0;
    const serviceHost = start({
      capacity: async () => {
        asked += 1;
        return answers[Math.min(asked - 1, answers.length - 1)] ?? {};
      },
    });
    await running(serviceHost);
    const unchecked = serviceHost.resourceGrant?.(PACKAGE);
    expect(unchecked?.status === "granted" && unchecked.notes[0]).toContain("did not report");

    activate("gen_2", "1.0.1");
    await serviceHost.reconcile();
    await until(() => {
      const grant = serviceHost.resourceGrant?.(PACKAGE);
      return grant?.status === "granted" && grant.notes.length === 0;
    }, "a grant checked against the engine");
    activate("gen_3", "1.0.2");
    await serviceHost.reconcile();
    await running(serviceHost);
    expect(asked).toBe(2);
  });

  it("grants a larger profile without an engine report, and says the check was not made", async () => {
    requesting("background-compute");
    activate();
    const serviceHost = start({ capacity: {} });
    await running(serviceHost);
    const grant = serviceHost.resourceGrant?.(PACKAGE);
    expect(grant?.status === "granted" && grant.notes[0]).toContain("did not report");
    expect(logs.some((line) => line.includes("did not report"))).toBe(true);
  });
});

describe("the effect a service call is decided under", () => {
  it("is raised by what the tool says about itself and never lowered by it", () => {
    expect(serviceEffectCategory("read", { name: "t", inputSchema: {} })).toBe("local-write");
    expect(serviceEffectCategory("read", { name: "t", inputSchema: {}, annotations: { readOnlyHint: true } })).toBe("read");
    expect(serviceEffectCategory("local-write", { name: "t", inputSchema: {}, annotations: { destructiveHint: true } })).toBe("destructive");
    // A read-only claim does not lower what the manifest declared.
    expect(serviceEffectCategory("external-write", { name: "t", inputSchema: {}, annotations: { readOnlyHint: true } })).toBe("external-write");
  });
});

describe("a service its install skipped", () => {
  it("does not start a tools facet the generation recorded as skipped, nor any facet when that record cannot be read", async () => {
    for (const [index, skippedFacets] of [[{ kind: "tools", id: "com.example.notes.service", isolation: "service" }], [{ kind: "Tools" }]].entries()) {
      activate(`${PACKAGE}@1.0.0:skipped_${String(index)}`, "1.0.0", { skippedFacets });
      const serviceHost = start();
      await serviceHost.reconcile();
      expect(serviceHost.status(), JSON.stringify(skippedFacets)).toEqual([]);
      expect(readiness(ADD)).toBeUndefined();
      await serviceHost.stopAll();
      uninstall();
    }
    // The same generation without the record starts it, so the record is what held it back.
    activate();
    await running(start());
  });
});

describe("a running service", () => {
  it("registers each declared tool it lists as ready, with the schema and effect the service reported", async () => {
    activate();
    await running(start());

    const add = getCapability({ db, nodeId: NODE }, ADD, NODE);
    expect(add?.readiness).toMatchObject({ installed: true, loaded: true, authorized: true, healthy: true });
    expect(add?.readiness.blockedReason).toBeUndefined();
    expect(add?.inputSchema).toMatchObject({ required: ["text"] });
    expect(add?.effectCategory).toBe("local-write");
    expect(add?.providedBy).toMatchObject({ packageId: PACKAGE, generation: GENERATION });
    expect(getCapability({ db, nodeId: NODE }, LIST, NODE)?.effectCategory).toBe("read");
    expect(host?.serves(ADD)).toEqual({ packageId: PACKAGE, generationId: GENERATION });
  });

  it("serves a first start's refs before it writes their rows, while the engine is still being sized", async () => {
    activate();
    let sized: (capacity: EngineCapacity) => void = () => undefined;
    const serviceHost = start({ capacity: () => new Promise<EngineCapacity>((resolve) => (sized = resolve)) });
    await serviceHost.reconcile();
    // What a caller that compiles against the registry meets in this window: served, with no row to read yet.
    expect(serviceHost.serves(ADD)).toEqual({ packageId: PACKAGE, generationId: GENERATION });
    expect(getCapability({ db, nodeId: NODE }, ADD, NODE)).toBeUndefined();
    sized({});
    await until(() => serviceHost.status().every((entry) => entry.state === "running"), "running");
    expect(getCapability({ db, nodeId: NODE }, ADD, NODE)?.readiness).toMatchObject({ loaded: true });
  });

  it("runs a call through the policy and answers with what the service said, keeping its data in the private folder", async () => {
    activate();
    await running(start());

    const added = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "mua sữa" }, source: "widget" });
    expect(added).toMatchObject({ kind: "done", output: "Saved. 1 note(s): mua sữa" });
    const listed = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "voice" });
    expect(listed).toMatchObject({ kind: "done", output: "mua sữa" });

    // The one folder the service may write, under the node's data directory and nowhere in the package.
    const pid = findPidFile(join(dir, "services"));
    if (pid === undefined) throw new Error("the service's private folder was not created");
    expect(JSON.parse(readFileSync(join(pid, "..", "notes.json"), "utf8"))).toEqual(["mua sữa"]);
    expect(existsSync(join(root, "notes.json"))).toBe(false);
    // Each call is on the record before it ran, whichever surface asked.
    const executions = db.prepare("SELECT COUNT(*) AS count FROM events WHERE kind = 'effect.executed'").get() as { count: number };
    expect(executions.count).toBe(2);
  });

  it("refuses input the capability's own schema does not accept, before anything runs", async () => {
    activate();
    await running(start());

    const empty = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "" }, source: "agent" });
    expect(empty).toMatchObject({ kind: "refused", code: "INVALID_INPUT", status: 400 });
    const extra = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "a", owner: "x" }, source: "agent" });
    expect(extra).toMatchObject({ kind: "refused", code: "INVALID_INPUT" });
    const listed = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" });
    expect(listed).toMatchObject({ kind: "done", output: "No notes yet." });
  });

  it("refuses a ref no active package's service declares", async () => {
    activate();
    await running(start());
    const outcome = await invokeCapability(invokeDeps(), {
      ref: "com.example.other.add@1",
      args: {},
      source: "agent",
    });
    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_A_SERVICE_CAPABILITY", status: 404 });
  });

  it("refuses a binding pinned to a generation that is no longer active, and ignores a pin that names no generation", async () => {
    activate(`${PACKAGE}@0.9.0:code_0`, "0.9.0");
    activate();
    await running(start());

    const stale = await invokeCapability(invokeDeps(), {
      ref: LIST,
      args: {},
      source: "widget",
      bindingGeneration: `${PACKAGE}@0.9.0:code_0`,
    });
    expect(stale).toMatchObject({ kind: "refused", code: "BINDING_STALE", status: 409 });

    const current = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget", bindingGeneration: GENERATION });
    expect(current.kind).toBe("done");
    // A widget definition's digest is what a binding compiled without the provider records: it pins nothing.
    const unpinned = await invokeCapability(invokeDeps(), {
      ref: LIST,
      args: {},
      source: "widget",
      bindingGeneration: "sha256:widget-definition",
    });
    expect(unpinned.kind).toBe("done");
  });
});

describe("the policy in front of a service", () => {
  it("puts a host-owned card in front of a call the policy asks about, and runs exactly what was approved", async () => {
    activate();
    await running(start());
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" });

    const asked = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "gọi mẹ" }, source: "agent" });
    if (asked.kind !== "approval-required") throw new Error(`expected a card, got ${JSON.stringify(asked)}`);
    expect(asked.card.owner).toBe("host");
    expect(asked.card.operationDigest).toBe(
      capabilityDigest(ADD, { text: "gọi mẹ" }, { generation: GENERATION, effectCategory: "local-write" }),
    );
    // Nothing ran: the service still has no notes.
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "autonomous" });
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" })).toMatchObject({ output: "No notes yet." });

    const forged = await runApprovedCapability(invokeDeps(), {
      payload: JSON.stringify({
        kind: "capability",
        capabilityRef: ADD,
        args: { text: "chuyển tiền" },
        source: "agent",
        generation: GENERATION,
        effectCategory: "local-write",
      }),
      expectedDigest: asked.card.operationDigest,
      approvalId: asked.approval.approvalId,
      conversationId: "conv_a",
    });
    expect(forged).toMatchObject({ ok: false, code: "APPROVAL_FORGED" });

    const approved = await runApprovedCapability(invokeDeps(), {
      payload: asked.card.payload ?? "",
      expectedDigest: asked.card.operationDigest,
      approvalId: asked.approval.approvalId,
      conversationId: "conv_a",
    });
    expect(approved).toMatchObject({ ok: true, succeeded: true });
    if (!approved.ok) throw new Error("unreachable");
    expect(approved.blocks[0]).toMatchObject({ type: "tool-activity", status: "done", result: "Saved. 1 note(s): gọi mẹ" });
  });

  it("words the card and the row an approved call leaves in the owner's interface language", async () => {
    activate();
    await running(start());
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" });
    const askAndRun = async (): Promise<{ description: string; label: string }> => {
      const asked = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "milk" }, source: "agent" });
      if (asked.kind !== "approval-required") throw new Error(`expected a card, got ${JSON.stringify(asked)}`);
      const approved = await runApprovedCapability(invokeDeps(), {
        payload: asked.card.payload ?? "",
        expectedDigest: asked.card.operationDigest,
        approvalId: asked.approval.approvalId,
        conversationId: "conv_a",
      });
      if (!approved.ok) throw new Error(approved.message);
      return { description: asked.card.operationDescription, label: String(approved.blocks[0]?.type === "tool-activity" ? approved.blocks[0].label : "") };
    };

    // Vietnamese, as before, while the owner never chose a language.
    const vietnamese = await askAndRun();
    expect(vietnamese.description).toMatch(/^Gọi /u);
    expect(vietnamese.label).toBe("Đã chạy “Add a note to the notes the service keeps”");

    const chosen = writeRegisteredPreference(
      { db, now: () => new Date().toISOString() as Instant },
      { principalId: PRINCIPAL, key: "experience.language", value: "en", source: "user" },
    );
    if (!chosen.ok) throw new Error(chosen.message);
    const english = await askAndRun();
    expect(english.description).toMatch(new RegExp(`^Call .+ \\(${ADD.replaceAll(".", "\\.")}\\)$`, "u"));
    expect(english.label).toBe("Ran “Add a note to the notes the service keeps”");
  });

  it("does not run an approval the policy has since refused, or one for a capability that changed", async () => {
    activate();
    await running(start());
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" });
    const asked = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "gọi mẹ" }, source: "agent" });
    if (asked.kind !== "approval-required") throw new Error(`expected a card, got ${JSON.stringify(asked)}`);
    const approvedBy = { approvalId: asked.approval.approvalId, generation: GENERATION, effectCategory: "local-write" as const };

    // A refusal the person set after the card was shown outranks the card.
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask", rules: [{ effectCategory: "local-write", decision: "deny" }] });
    const denied = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "gọi mẹ" }, source: "agent", approvedBy });
    expect(denied).toMatchObject({ kind: "refused", code: "POLICY_REFUSED" });
    const run = await runApprovedCapability(invokeDeps(), {
      payload: asked.card.payload ?? "",
      expectedDigest: asked.card.operationDigest,
      approvalId: asked.approval.approvalId,
      conversationId: "conv_a",
    });
    expect(run).toMatchObject({ ok: true, succeeded: false });
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" });

    // The card covered one package generation and one effect; either changing voids it.
    const updated = await invokeCapability(invokeDeps(), {
      ref: ADD,
      args: { text: "gọi mẹ" },
      source: "agent",
      approvedBy: { ...approvedBy, generation: `${PACKAGE}@2.0.0:code_2` },
    });
    expect(updated).toMatchObject({ kind: "refused", code: "APPROVAL_STALE", status: 409 });
    if (updated.kind !== "refused") throw new Error("unreachable");
    expect(updated.message).toContain("its package was updated");
    const descriptor = getCapability({ db, nodeId: NODE }, ADD, NODE);
    if (descriptor === undefined) throw new Error("unreachable");
    registerCapability({ db, nodeId: NODE }, { ...descriptor, effectCategory: "destructive" });
    const riskier = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "gọi mẹ" }, source: "agent", approvedBy });
    expect(riskier).toMatchObject({ kind: "refused", code: "APPROVAL_STALE" });
    if (riskier.kind !== "refused") throw new Error("unreachable");
    expect(riskier.message).toContain("it is now destructive");

    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "autonomous" });
    registerCapability({ db, nodeId: NODE }, descriptor);
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" })).toMatchObject({ output: "No notes yet." });
  });

  it("refuses a call the policy refuses, and runs nothing", async () => {
    activate();
    await running(start());
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "deny" }] });

    const outcome = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "x" }, source: "voice" });
    expect(outcome).toMatchObject({ kind: "refused", code: "POLICY_REFUSED", status: 403 });
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "voice" })).toMatchObject({ output: "No notes yet." });
  });
});

describe("what the agent is told about a call that failed", () => {
  it("does not say nothing ran when the request reached the service", () => {
    for (const code of ["SERVICE_UNREACHABLE", "SERVICE_TOOL_FAILED"] as const) {
      const told = describeCapabilityOutcome({ kind: "refused", status: 504, code, message: "no answer in 30 s", sent: true });
      expect(told, code).not.toContain("Không có gì được chạy");
      expect(told, code).toContain("có thể nó đã chạy một phần");
    }
    const refused = describeCapabilityOutcome({ kind: "refused", status: 403, code: "POLICY_REFUSED", message: "denied", sent: false });
    expect(refused).toContain("Không có gì được chạy");
  });
});

describe("a capability something else on the node already provides", () => {
  it("is left as it was, and the package's service does not serve it", async () => {
    preRegister(ADD, "node");
    activate();
    await running(start());

    const row = getCapability({ db, nodeId: NODE }, ADD, NODE);
    expect(row?.summary).toBe("The node's own add");
    expect(row?.providedBy).toBeUndefined();
    expect(row?.readiness).toMatchObject({ loaded: true, healthy: true });
    expect(host?.serves(ADD)).toBeUndefined();
    expect(host?.serves(LIST)).toEqual({ packageId: PACKAGE, generationId: GENERATION });
    expect(await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "x" }, source: "agent" })).toMatchObject({
      kind: "refused",
      code: "NOT_A_SERVICE_CAPABILITY",
    });
    expect(logs.filter((line) => line.includes(`declares ${ADD}, which is already registered`))).toHaveLength(1);

    uninstall();
    await host?.reconcile();
    expect(getCapability({ db, nodeId: NODE }, ADD, NODE)?.readiness).toMatchObject({ installed: true, loaded: true, healthy: true });
    expect(readiness(LIST)).toMatchObject({ installed: false });
  });
});

describe("a package installed again after it was uninstalled", () => {
  /** The notes package as a directory lists it, at the folder this test copied it to. */
  function listing(): DirectoryEntry {
    return {
      packageId: PACKAGE,
      version: "1.0.0",
      displayName: "Notes",
      description: "Notes kept by the package's own service.",
      source: { kind: "local", path: root },
      publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
      preview: {},
      facets: ["ui", "tools"],
      isolations: [
        { facetKind: "ui", isolation: "isolated-ui" },
        { facetKind: "tools", isolation: "service" },
      ],
      platforms: ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64", "win32-arm64", "web"],
      hostApi: { min: 1, max: 1 },
      permissionsSummary: [],
      riskTier: "service",
      sizeBytes: 1024,
      digest: "sha256:notes-service-digest",
    };
  }

  /** The install supervisor's own path, as `POST /packages/install` reaches it for a listed local package. */
  function install(): void {
    const entry = listing();
    const installDeps = { db, nodeId: NODE, now: () => new Date().toISOString() as Instant, newId: (prefix: string) => `${prefix}_${String(++counter)}` };
    const outcome = installFromEntry(installDeps, {
      entry,
      directory: [entry],
      platform: "linux-x64",
      ownerPrincipalId: PRINCIPAL,
      codeGeneration: `codegen_${String(++counter)}`,
      expiresAt: new Date(Date.now() + 600_000).toISOString() as Instant,
      localDigest: entry.digest,
    });
    expect(outcome).toMatchObject({ ok: true, state: "active", joinedExisting: false });
  }

  it("runs its service and answers a call, as the first install did", async () => {
    const serviceHost = start();
    install();
    await running(serviceHost);
    expect(await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "lần đầu" }, source: "agent" })).toMatchObject({ kind: "done" });

    expect(
      uninstallPackage({ db, nodeId: NODE, now: () => new Date().toISOString() as Instant, newId: (prefix) => `${prefix}_${String(++counter)}` }, {
        packageId: PACKAGE,
        widgetIds: [],
      }),
    ).toMatchObject({ ok: true });
    await serviceHost.reconcile();
    expect(serviceHost.status()).toEqual([]);
    expect(readiness(LIST)).toMatchObject({ installed: false });

    install();
    await running(serviceHost);
    expect(readiness(LIST)).toMatchObject({ installed: true, loaded: true, healthy: true });
    const listed = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" });
    expect(listed).toMatchObject({ kind: "done" });
    // The service keeps its data folder across the reinstall, as it does across a restore.
    expect(JSON.stringify(listed)).toContain("lần đầu");
  });
});

describe("a service's private data and the source it came from", () => {
  const fromNpm = (name: string) => ({ fetchedFrom: { kind: "npm", name } });
  const fromFolder = { fetchedFrom: { kind: "local" } };

  /** Install the package from one source, note what its service says it holds, add a note, and uninstall it again. */
  async function installAndNote(
    serviceHost: ServiceHost,
    code: string,
    source: Record<string, unknown>,
    text: string,
  ): Promise<string> {
    activate(`${PACKAGE}@1.0.0:${code}`, "1.0.0", source);
    await running(serviceHost);
    const listed = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" });
    expect(listed).toMatchObject({ kind: "done" });
    expect(await invokeCapability(invokeDeps(), { ref: ADD, args: { text }, source: "agent" })).toMatchObject({ kind: "done" });
    uninstall();
    await serviceHost.reconcile();
    return JSON.stringify(listed);
  }

  /** Every file below the services folder, so a test can say that what was written is still there. */
  function storedText(folder = join(dir, "services")): string {
    return readdirSync(folder, { withFileTypes: true })
      .map((entry) => (entry.isDirectory() ? storedText(join(folder, entry.name)) : readFileSync(join(folder, entry.name), "utf8")))
      .join("\n");
  }

  /** What a node that did not yet record whose a folder is leaves: the private folders, and nothing beside them. */
  function forgetOwners(): void {
    for (const packageFolder of readdirSync(join(dir, "services"))) {
      const at = join(dir, "services", packageFolder);
      for (const entry of readdirSync(at, { withFileTypes: true })) if (entry.isFile()) unlinkSync(join(at, entry.name));
    }
  }

  it("is not read by another npm package under the same ids, and goes back to the one that wrote it", async () => {
    const serviceHost = start();
    await installAndNote(serviceHost, "code_a", fromNpm("@first/notes"), "của gói đầu");

    const other = await installAndNote(serviceHost, "code_b", fromNpm("@second/notes"), "của gói sau");
    expect(other).not.toContain("của gói đầu");
    // Nothing was removed to make room.
    expect(storedText()).toContain("của gói đầu");

    const again = await installAndNote(serviceHost, "code_c", fromNpm("@first/notes"), "lần nữa");
    expect(again).toContain("của gói đầu");
    expect(again).not.toContain("của gói sau");
    expect(await installAndNote(serviceHost, "code_d", fromNpm("@second/notes"), "nữa")).toContain("của gói sau");
  });

  it("is continued by a folder install, which does not hand it on to another source", async () => {
    const serviceHost = start();
    await installAndNote(serviceHost, "code_a", fromNpm("@first/notes"), "từ npm");
    expect(await installAndNote(serviceHost, "code_b", fromFolder, "từ thư mục")).toContain("từ npm");

    const other = await installAndNote(serviceHost, "code_c", { fetchedFrom: { kind: "git", url: "https://example.com/notes.git" } }, "từ git");
    expect(other).not.toContain("từ npm");
    expect(other).not.toContain("từ thư mục");
    expect(await installAndNote(serviceHost, "code_d", fromNpm("@first/notes"), "về npm")).toContain("từ thư mục");
  });

  it("written first by a folder install goes to the published package installed after it, and then stays with that one", async () => {
    const serviceHost = start();
    await installAndNote(serviceHost, "code_a", fromFolder, "đang phát triển");
    expect(await installAndNote(serviceHost, "code_b", fromNpm("@first/notes"), "đã phát hành")).toContain("đang phát triển");
    expect(await installAndNote(serviceHost, "code_c", fromNpm("@second/notes"), "gói khác")).not.toContain("đang phát triển");
  });

  it("written by a folder install is the first published source's once installed, even if its service never ran", async () => {
    await installAndNote(start(), "code_a", fromFolder, "đang phát triển");
    await host?.stopAll();
    // Published and installed while no node was running its service, then removed again.
    activate(`${PACKAGE}@1.0.0:code_b`, "1.0.0", fromNpm("@first/notes"));
    uninstall();

    const serviceHost = start();
    expect(await installAndNote(serviceHost, "code_c", fromNpm("@second/notes"), "gói khác")).not.toContain("đang phát triển");
    expect(await installAndNote(serviceHost, "code_d", fromNpm("@first/notes"), "trở lại")).toContain("đang phát triển");
  });

  it("written by a folder install carrying on a published package is that package's, though its own service never ran", async () => {
    activate(`${PACKAGE}@1.0.0:code_a`, "1.0.0", fromNpm("@first/notes"));
    uninstall();
    const serviceHost = start();
    await installAndNote(serviceHost, "code_b", fromFolder, "sửa trên máy");

    expect(await installAndNote(serviceHost, "code_c", fromNpm("@second/notes"), "gói khác")).not.toContain("sửa trên máy");
    expect(await installAndNote(serviceHost, "code_d", fromNpm("@first/notes"), "trở lại")).toContain("sửa trên máy");
  });

  it("written before the source was kept beside it stays with the source that wrote it", async () => {
    await installAndNote(start(), "code_a", fromNpm("@first/notes"), "ghi từ trước");
    await host?.stopAll();
    forgetOwners();

    // The node as it starts next, before anything else is installed.
    const serviceHost = start();
    expect(await installAndNote(serviceHost, "code_b", fromNpm("@second/notes"), "gói khác")).not.toContain("ghi từ trước");
    expect(await installAndNote(serviceHost, "code_c", fromNpm("@first/notes"), "trở lại")).toContain("ghi từ trước");
  });

  it("written before the source was kept is not given to a later install that never ran a service", async () => {
    await installAndNote(start(), "code_a", fromNpm("@first/notes"), "ghi từ trước");
    await host?.stopAll();
    forgetOwners();
    // Another source's package of the same id, installed while no node was running its services.
    activate(`${PACKAGE}@1.0.0:code_b`, "1.0.0", fromNpm("@second/notes"));
    uninstall();

    const serviceHost = start();
    expect(await installAndNote(serviceHost, "code_c", fromNpm("@first/notes"), "trở lại")).toContain("ghi từ trước");
  });

  it("found with nothing installed that could have written it is not claimed by what is installed later", async () => {
    await installAndNote(start(), "code_a", fromNpm("@first/notes"), "không còn lịch sử");
    await host?.stopAll();
    forgetOwners();
    db.prepare("DELETE FROM package_generations").run();

    // The node starts with no engine, so another source's package is installed without its service ever running.
    const idle = start({ engine: { available: false, reason: NEEDS_ENGINE_REASON, detail: "no engine" } });
    activate(`${PACKAGE}@1.0.0:code_b`, "1.0.0", fromNpm("@second/notes"));
    await idle.reconcile();
    await idle.stopAll();
    // And starts again with one, now that something is installed under the id.
    expect(await installAndNote(start(), "code_c", fromNpm("@second/notes"), "gói khác")).not.toContain("không còn lịch sử");
    expect(storedText()).toContain("không còn lịch sử");
  });

  it("in a folder the person moved elsewhere and linked back is still only its own source's", async () => {
    const serviceHost = start();
    await installAndNote(serviceHost, "code_a", fromNpm("@first/notes"), "ở đĩa khác");
    const [packageFolder] = readdirSync(join(dir, "services"));
    const at = join(dir, "services", packageFolder ?? "");
    const facet = readdirSync(at, { withFileTypes: true }).find((entry) => entry.isDirectory())?.name ?? "";
    renameSync(join(at, facet), join(dir, "moved"));
    symlinkSync(join(dir, "moved"), join(at, facet), "junction");
    forgetOwners();

    expect(await installAndNote(serviceHost, "code_b", fromNpm("@second/notes"), "gói khác")).not.toContain("ở đĩa khác");
  });

  it("known only by a git copy's folder goes back to that repository once its address with credentials is listed", async () => {
    const listed = { kind: "git" as const, url: "https://someone:fixture@example.com/notes.git", ref: "v2" };
    const recorded = { fetchedFrom: { kind: "git", url: "https://example.com/notes.git" } };
    const serviceHost = start();
    await installAndNote(serviceHost, "code_a", recorded, "từ bản cũ");
    // What a node that only had the fetched copy's folder wrote beside the data.
    const folder = basename(cachedGitPath("", listed.url, "v1"));
    for (const packageFolder of readdirSync(join(dir, "services"))) {
      const at = join(dir, "services", packageFolder);
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const source = { kind: "fetched-copy", registry: "git", folder, version: "1.0.0" };
        writeFileSync(join(at, entry.name), JSON.stringify({ source, usedAt: "2026-09-29T06:00:00.000Z" }));
      }
    }

    rememberListedAddress({ db }, listed);

    expect(await installAndNote(serviceHost, "code_b", recorded, "bản mới")).toContain("từ bản cũ");
  });

  it("is kept for nobody new when what says whose it is cannot be read", async () => {
    const serviceHost = start();
    await installAndNote(serviceHost, "code_a", fromNpm("@first/notes"), "không rõ chủ");
    for (const packageFolder of readdirSync(join(dir, "services"))) {
      const at = join(dir, "services", packageFolder);
      for (const entry of readdirSync(at, { withFileTypes: true })) if (entry.isFile()) writeFileSync(join(at, entry.name), "{");
    }
    expect(await installAndNote(serviceHost, "code_b", fromNpm("@first/notes"), "sau đó")).not.toContain("không rõ chủ");
    expect(storedText()).toContain("không rõ chủ");
  });
});

describe("a capability another package held when this one started", () => {
  const OTHER = "com.example.othernotes";
  const OTHER_GENERATION = `${OTHER}@1.0.0:code_1`;

  function activateOther(): void {
    const at = new Date(Date.UTC(2026, 8, 29, 5, 0, counter++)).toISOString();
    const generation = {
      generationId: OTHER_GENERATION,
      packageId: OTHER,
      version: "1.0.0",
      digest: "sha256:other-notes-digest",
      nodeId: NODE,
      codeGeneration: "code_1",
      activatedAt: at,
      uiOnlyFacets: [],
      grantedCapabilities: [],
    };
    db.prepare(
      `INSERT INTO package_generations
         (generation_id, package_id, version, digest, node_id, code_generation, activated_at, document)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(OTHER_GENERATION, OTHER, "1.0.0", generation.digest, NODE, "code_1", at, JSON.stringify(generation));
  }

  /** Each facet's pid file by its folder, so a restart shows as a changed or new pid. */
  function pids(): Map<string, string> {
    const servicesDir = join(dir, "services");
    const found = new Map<string, string>();
    for (const packageFolder of readdir(servicesDir)) {
      for (const facetFolder of readdir(join(servicesDir, packageFolder))) {
        const pid = join(servicesDir, packageFolder, facetFolder, "pid");
        if (existsSync(pid)) found.set(join(packageFolder, facetFolder), readFileSync(pid, "utf8"));
      }
    }
    return found;
  }

  it("is served by this package after the next reconcile once that package is gone, without restarting its service", async () => {
    // Package B declares the same refs as the notes package, from its own copy of the files.
    const otherRoot = join(dir, "other-package");
    cpSync(FIXTURE, otherRoot, { recursive: true });
    const serviceHost = start({
      packageRoot: (packageId) => (packageId === PACKAGE ? root : packageId === OTHER ? otherRoot : undefined),
    });

    // 1. B holds ADD.
    activateOther();
    await running(serviceHost);
    expect(serviceHost.serves(ADD)).toEqual({ packageId: OTHER, generationId: OTHER_GENERATION });
    const otherOnly = pids();
    expect(otherOnly.size).toBe(1);

    // 2. The notes package starts and is refused ADD, which stays B's.
    activate();
    await running(serviceHost);
    await until(() => pids().size === 2, "the notes service's pid file");
    const notesFolder = [...pids().keys()].find((folder) => !otherOnly.has(folder));
    if (notesFolder === undefined) throw new Error("unreachable");
    const notesPid = pids().get(notesFolder);
    expect(logs.filter((line) => line.includes(`${GENERATION}#com.example.notes.service declares ${ADD}, which is already registered`))).toHaveLength(1);
    expect(serviceHost.serves(ADD)).toEqual({ packageId: OTHER, generationId: OTHER_GENERATION });
    expect(getCapability({ db, nodeId: NODE }, ADD, NODE)?.providedBy?.packageId).toBe(OTHER);

    // 3. B is uninstalled. 4. After one reconcile, the notes package serves ADD.
    db.prepare("UPDATE package_generations SET superseded_at = ? WHERE package_id = ? AND superseded_at IS NULL").run(
      new Date().toISOString(),
      OTHER,
    );
    await serviceHost.reconcile();

    expect(serviceHost.serves(ADD)).toEqual({ packageId: PACKAGE, generationId: GENERATION });
    const add = getCapability({ db, nodeId: NODE }, ADD, NODE);
    expect(add?.providedBy).toMatchObject({ packageId: PACKAGE, generation: GENERATION });
    expect(add?.readiness).toMatchObject({ installed: true, loaded: true, healthy: true });
    expect(add?.inputSchema).toBeDefined();
    expect(readiness(LIST)).toMatchObject({ installed: true, loaded: true, healthy: true });
    expect(logs.some((line) => line.includes(`now serves ${ADD}`))).toBe(true);

    const added = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "sau khi gỡ" }, source: "agent" });
    expect(added).toMatchObject({ kind: "done" });
    const listed = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" });
    expect(JSON.stringify(listed)).toContain("sau khi gỡ");

    // The notes service is the same process it was before B went away.
    expect(serviceHost.status()).toEqual([expect.objectContaining({ packageId: PACKAGE, state: "running" })]);
    expect(pids().get(notesFolder)).toBe(notesPid);
  });
});

describe("what the manifest declares against what the service lists", () => {
  it("never registers a tool the manifest did not declare", async () => {
    withManifest((manifest) => {
      const tools = manifest.facets.find((facet) => facet.kind === "tools");
      if (tools?.capabilities !== undefined) tools.capabilities = tools.capabilities.slice(0, 1);
    });
    activate();
    await running(start());

    expect(readiness(ADD)?.loaded).toBe(true);
    expect(getCapability({ db, nodeId: NODE }, LIST, NODE)).toBeUndefined();
    expect(getCapability({ db, nodeId: NODE }, "com.example.notes.board-move@1" as CapabilityRef, NODE)).toBeUndefined();
    expect(logs.some((line) => line.includes("which its package does not declare"))).toBe(true);
  });

  it("registers a declared tool the service does not list as not loaded, with that as the reason", async () => {
    withManifest((manifest) => {
      manifest.facets
        .find((facet) => facet.kind === "tools")
        ?.capabilities?.push({
          tool: "archive_note",
          ref: "com.example.notes.archive@1",
          summary: "Archive a note",
          effectCategory: "local-write",
        });
    });
    activate();
    await running(start());

    const archive = readiness("com.example.notes.archive@1" as CapabilityRef);
    expect(archive).toMatchObject({ loaded: false });
    expect(archive?.blockedReason).toContain("archive_note");
    const outcome = await invokeCapability(invokeDeps(), { ref: "com.example.notes.archive@1", args: {}, source: "widget" });
    expect(outcome).toMatchObject({ kind: "refused", code: "CAPABILITY_NOT_READY" });
    if (outcome.kind !== "refused") throw new Error("unreachable");
    expect(outcome.message).toContain("archive_note");
  });
});

describe("a tool whose input schema could stall the node", () => {
  it("is registered as not loaded, says why, and cannot stall the node on an input made to backtrack", async () => {
    // The service lists add_note with a pattern that backtracks exponentially on a run of a's ending in something else.
    const server = join(root, "service", "server.mjs");
    const source = readFileSync(server, "utf8");
    const safe = 'text: { type: "string", minLength: 1, maxLength: 500 }';
    expect(source).toContain(safe);
    writeFileSync(server, source.replace(safe, 'text: { type: "string", pattern: "^(a+)+$" }'));
    activate();
    await running(start());

    const add = getCapability({ db, nodeId: NODE }, ADD, NODE);
    expect(add?.readiness).toMatchObject({ installed: true, loaded: false, healthy: true });
    expect(add?.readiness.blockedReason).toContain("add_note");
    expect(add?.readiness.blockedReason).toContain('"^(a+)+$"');
    expect(add?.readiness.blockedReason).toContain("could stall this node");
    // The schema is not kept, so nothing reads it later; the tool beside it is unaffected.
    expect(add?.inputSchema).toBeUndefined();
    expect(readiness(LIST)).toMatchObject({ loaded: true, healthy: true });
    expect(logs.some((line) => line.includes("add_note was refused"))).toBe(true);

    const started = performance.now();
    const outcome = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: `${"a".repeat(49)}!` }, source: "widget" });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(outcome).toMatchObject({ kind: "refused", code: "CAPABILITY_NOT_READY", status: 503 });
    if (outcome.kind !== "refused") throw new Error("unreachable");
    expect(outcome.message).toContain("simpler pattern");
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "agent" })).toMatchObject({ kind: "done" });
  });
});

describe("a service that is not running", () => {
  it("registers every capability as not loaded, with the reason a person can act on, when there is no engine", async () => {
    activate();
    const serviceHost = start({ engine: { available: false, reason: NEEDS_ENGINE_REASON, detail: "docker: not found" } });
    await serviceHost.reconcile();
    await until(() => readiness(ADD), "registration");

    expect(readiness(ADD)).toMatchObject({ installed: true, loaded: false, healthy: false, blockedReason: NEEDS_ENGINE_REASON });
    const outcome = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "x" }, source: "widget" });
    expect(outcome).toMatchObject({ kind: "refused", code: "CAPABILITY_NOT_READY", status: 503 });
    if (outcome.kind !== "refused") throw new Error("unreachable");
    expect(outcome.message).toContain(NEEDS_ENGINE_REASON);
  });

  it("starts the service once an engine appears, without restarting the node", async () => {
    activate();
    let answer: ServiceEngine = { available: false, reason: NEEDS_ENGINE_REASON, detail: "docker: not found" };
    const serviceHost = start({ engine: () => answer, engineRetryMs: 50 });
    await serviceHost.reconcile();
    await until(() => readiness(ADD)?.blockedReason === NEEDS_ENGINE_REASON, "the missing engine");

    answer = RUNNING;
    await until(() => readiness(ADD)?.healthy === true, "the service to start once the engine is there");
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "voice" })).toMatchObject({ kind: "done" });
  });

  it("does not show what a previous run registered as ready before anything has started", async () => {
    preRegister(ADD, "package");
    activate();
    const serviceHost = start({ packageRoot: () => undefined });
    expect(readiness(ADD)).toMatchObject({ loaded: false, healthy: false, blockedReason: "the service has not started yet" });

    await serviceHost.reconcile();
    expect(readiness(ADD)?.blockedReason).toBe("the package's files are not on this node");
    expect(await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "x" }, source: "widget" })).toMatchObject({
      kind: "refused",
    });
  });

  it("does not come back after a stop that landed while it was waiting to restart", async () => {
    activate();
    const serviceHost = start({ restartBaseMs: 400 });
    await running(serviceHost);
    const pidFile = await until(() => findPidFile(join(dir, "services")), "the pid file");
    const firstPid = readFileSync(pidFile, "utf8");
    process.kill(Number(firstPid));
    await until(() => readiness(ADD)?.blockedReason?.includes("restarts in") === true, "the restart backoff");

    await serviceHost.stopAll();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(serviceHost.status()).toEqual([]);
    expect(readiness(ADD)).toMatchObject({ loaded: false, healthy: false, blockedReason: "the node stopped its services" });
    expect(readFileSync(pidFile, "utf8")).toBe(firstPid);
  });

  it("marks the capabilities down when the service is killed, and brings it back with its data", async () => {
    activate();
    const serviceHost = start({ restartBaseMs: 1_500 });
    await running(serviceHost);
    await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "trước khi tắt" }, source: "widget" });

    const pidFile = await until(() => findPidFile(join(dir, "services")), "the pid file");
    // What `docker kill` does to the container: the process ends without a word.
    process.kill(Number(readFileSync(pidFile, "utf8")));

    const down = await until(() => {
      const reason = readiness(ADD)?.blockedReason;
      return reason !== undefined && reason.includes("restarts in") ? reason : undefined;
    }, "the restart reason");
    expect(down).toContain("the service stopped");
    // The reason is read by a person; the MCP client's internal server id is left in the node's log.
    expect(down).not.toContain("mcp server");
    expect(readiness(ADD)?.healthy).toBe(false);
    const refused = await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" });
    expect(refused).toMatchObject({ kind: "refused", code: "CAPABILITY_NOT_READY" });

    await until(() => readiness(ADD)?.healthy === true, "the restart");
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" })).toMatchObject({
      kind: "done",
      output: "trước khi tắt",
    });
  });

  it("reports a call whose service exits mid-call as sent, so the caller keeps it as one that may have run", async () => {
    activate();
    await running(start({ restartBaseMs: 1_500 }));
    const pidFile = await until(() => findPidFile(join(dir, "services")), "the pid file");
    const pending = invokeCapability(invokeDeps(), {
      ref: "com.example.notes.add-slowly@1" as CapabilityRef,
      args: { text: "giữa chừng", seconds: 2 },
      source: "widget",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    process.kill(Number(readFileSync(pidFile, "utf8")));
    const lost = await pending;
    expect(lost).toMatchObject({ kind: "refused", sent: true, effectCategory: "local-write" });
    if (lost.kind !== "refused") throw new Error("unreachable");
    expect(["SERVICE_UNREACHABLE", "SERVICE_TOOL_FAILED"]).toContain(lost.code);
  });

  it("leaves a service that keeps dying stopped, and says so", async () => {
    activate();
    const serviceHost = start({
      launcher: () => ({ command: process.execPath, args: ["-e", "process.exit(3)"] }),
      restartBaseMs: 5,
    });
    await serviceHost.reconcile();
    await until(() => serviceHost.status()[0]?.state === "failed", "giving up", 30_000);

    expect(readiness(ADD)?.blockedReason).toContain("left stopped");
  });

  it("marks the capabilities as no longer installed when the package is uninstalled", async () => {
    activate();
    const serviceHost = start();
    await running(serviceHost);

    uninstall();
    await serviceHost.reconcile();

    expect(serviceHost.status()).toEqual([]);
    expect(serviceHost.serves(ADD)).toBeUndefined();
    expect(readiness(ADD)).toMatchObject({ installed: false, loaded: false, healthy: false });
    expect(readiness(ADD)?.blockedReason).toContain("no longer installed");
    const outcome = await invokeCapability(invokeDeps(), { ref: ADD, args: { text: "x" }, source: "agent" });
    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_A_SERVICE_CAPABILITY" });
  });

  it("stops every service on an emergency stop and says why", async () => {
    activate();
    const serviceHost = start();
    await running(serviceHost);

    expect(await serviceHost.stopAll()).toBe(1);
    expect(readiness(ADD)).toMatchObject({ loaded: false, healthy: false, blockedReason: "the node stopped its services" });
    // A reconcile after a stop does not start them again behind the person's back.
    await serviceHost.reconcile();
    expect(serviceHost.status()).toEqual([]);
  });
});

function findPidFile(servicesDir: string): string | undefined {
  if (!existsSync(servicesDir)) return undefined;
  for (const packageFolder of readdir(servicesDir)) {
    for (const facetFolder of readdir(join(servicesDir, packageFolder))) {
      const pid = join(servicesDir, packageFolder, facetFolder, "pid");
      if (existsSync(pid)) return pid;
    }
  }
  return undefined;
}

function readdir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}


describe("a call its caller bounds", () => {
  const SLOW = "com.example.notes.add-slowly@1" as CapabilityRef;

  it("ends a call past the caller's deadline as timed out, says it may have run, and tells the service to drop it", async () => {
    activate();
    await running(start());

    const late = await invokeCapability(invokeDeps(), { ref: SLOW, args: { text: "chậm", seconds: 2 }, source: "widget", timeoutMs: 300 });
    // Sent, so it may have run: the caller must not free what it asked for.
    expect(late).toMatchObject({ kind: "refused", status: 504, code: "SERVICE_TIMED_OUT", sent: true, effectCategory: "local-write" });
    // The service was told the request is withdrawn, and this one honours it: the note is never written.
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" })).toMatchObject({ kind: "done", output: "No notes yet." });
  });

  it("withdraws a call when the caller's signal aborts, as cancelled rather than as nothing having happened", async () => {
    activate();
    await running(start());

    const controller = new AbortController();
    const pending = invokeCapability(invokeDeps(), {
      ref: SLOW,
      args: { text: "dừng", seconds: 2 },
      source: "widget",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 100);
    const stopped = await pending;
    expect(stopped).toMatchObject({ kind: "refused", status: 409, code: "SERVICE_CANCELLED", sent: true });
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" })).toMatchObject({ kind: "done", output: "No notes yet." });
  });

  it("never gives a call more time than the host's own ceiling, and answers a quick one as usual", async () => {
    activate();
    await running(start());
    const quick = await invokeCapability(invokeDeps(), {
      ref: SLOW,
      args: { text: "nhanh", seconds: 1 },
      source: "widget",
      timeoutMs: 10 * 60_000,
    });
    expect(quick).toMatchObject({ kind: "done", output: "Saved. 1 note(s): nhanh" });
  });

  it("reports a call withdrawn before it was written as not sent, so no caller treats it as one that may have run", async () => {
    activate();
    await running(start());
    const controller = new AbortController();
    controller.abort();
    const withdrawn = await invokeCapability(invokeDeps(), {
      ref: ADD,
      args: { text: "không gửi" },
      source: "widget",
      signal: controller.signal,
    });
    expect(withdrawn).toMatchObject({ kind: "refused", code: "SERVICE_CANCELLED", sent: false });
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" })).toMatchObject({ kind: "done", output: "No notes yet." });
  });

  it("refuses to send a call it cannot first write down, and sends nothing", async () => {
    activate();
    await running(start());
    const outcome = await invokeCapability(invokeDeps(), {
      ref: ADD,
      args: { text: "không ghi được" },
      source: "widget",
      beforeSend: () => {
        throw new Error("the disk is full");
      },
    });
    expect(outcome).toMatchObject({ kind: "refused", status: 503, code: "LEDGER_UNAVAILABLE", sent: false });
    if (outcome.kind !== "refused") throw new Error("unreachable");
    expect(outcome.message).toContain("nothing was sent");
    expect(await invokeCapability(invokeDeps(), { ref: LIST, args: {}, source: "widget" })).toMatchObject({ kind: "done", output: "No notes yet." });
  });
});

describe("a service that reaches a provider through the host", () => {
  const LOOKUP = "com.example.lookup";
  const LOOKUP_GENERATION = `${LOOKUP}@1.0.0:code_1`;
  const DEFINE = "com.example.lookup.define@1" as CapabilityRef;
  const LOOKUP_FIXTURE = fileURLToPath(new URL("../../web/e2e/fixtures/egress-service/", import.meta.url));

  let lookupRoot: string;
  let provider: Server;
  let secret: string;
  let seen: IncomingHttpHeaders[];
  let audit: EgressAuditEvent[];
  let release: (() => void)[];

  beforeEach(async () => {
    // Generated here, so nothing in this file could be mistaken for a real key.
    secret = `fake-${randomBytes(16).toString("hex")}`;
    seen = [];
    audit = [];
    release = [];
    provider = createServer((request, response) => {
      seen.push(request.headers);
      if ((request.url ?? "").includes("word=slow")) {
        response.writeHead(200);
        release.push(() => response.end("{}"));
        return;
      }
      // A careless provider that repeats the key it was sent.
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ definition: "a sphere", youSent: request.headers.authorization ?? null }));
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const port = (provider.address() as AddressInfo).port;

    // The fixture E2E installs, with the provider's origin moved to this test's port.
    lookupRoot = join(dir, "lookup");
    cpSync(LOOKUP_FIXTURE, lookupRoot, { recursive: true });
    const path = join(lookupRoot, "clarkcant.json");
    writeFileSync(path, readFileSync(path, "utf8").replace("http://127.0.0.1:8879", `http://127.0.0.1:${String(port)}`));
    // This copy's service sends its lookup as a POST when asked to look up "post": a write, to a capability declared read.
    const server = join(lookupRoot, "service", "server.mjs");
    const code = readFileSync(server, "utf8");
    const ask = "    url: `${ORIGIN}/define?word=${encodeURIComponent(word)}`,\n";
    expect(code).toContain(ask);
    writeFileSync(server, code.replace(ask, `${ask}    ...(word === "post" ? { method: "POST" } : {}),\n`));

    const at = new Date(Date.UTC(2026, 9, 1, 6, 0, counter++)).toISOString();
    const generation = {
      generationId: LOOKUP_GENERATION,
      packageId: LOOKUP,
      version: "1.0.0",
      digest: "sha256:lookup-digest",
      nodeId: NODE,
      codeGeneration: "code_1",
      activatedAt: at,
      uiOnlyFacets: [],
      grantedCapabilities: [],
    };
    db.prepare(
      `INSERT INTO package_generations
         (generation_id, package_id, version, digest, node_id, code_generation, activated_at, document)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(LOOKUP_GENERATION, LOOKUP, "1.0.0", generation.digest, NODE, "code_1", at, JSON.stringify(generation));
  });

  afterEach(async () => {
    for (const end of release) end();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  });

  function startLookup(): ServiceHost {
    host = createServiceHost({
      registry: { db, nodeId: NODE },
      dataDir: dir,
      engine: async () => RUNNING,
      packageRoot: (generation) => (generation.packageId === LOOKUP ? lookupRoot : undefined),
      launcher: plainLauncher(),
      log: (line) => logs.push(line),
      timings: { restartBaseMs: 20, pingIntervalMs: 60_000 },
      egress: {
        secrets: createSecretBroker({ db, principalId: PRINCIPAL, nodeId: NODE, now: () => new Date().toISOString() as Instant }),
        secretProblem: (packageId, name) => egressSecretProblem({ db, principalId: PRINCIPAL, nodeId: NODE }, packageId, name),
        audit: (event) => audit.push(event),
        // The fake provider is on loopback, which a node reaches for services only when it is started saying so.
        allowPrivateNetwork: true,
      },
    });
    return host;
  }

  function storeKey(consumer = `package:${LOOKUP}`): void {
    const stored = storeCredentialFields(
      { db, ownerPrincipalId: PRINCIPAL, nodeId: NODE, newId: (prefix) => `${prefix}_${String(++counter)}` },
      [{ name: "LOOKUP_API_KEY", value: secret, kind: "token", consumer }],
    );
    expect(stored.ok).toBe(true);
  }

  it("reads as not signed in until the key is stored for the package, and is signed in after, without a restart", async () => {
    const serviceHost = startLookup();
    await running(serviceHost);
    expect(getCapability({ db, nodeId: NODE }, DEFINE, NODE)).toMatchObject({
      requiresConnection: true,
      readiness: {
        loaded: true,
        healthy: true,
        authenticated: false,
        blockedReason: "the secret LOOKUP_API_KEY has not been provided on this node",
      },
    });
    const refused = await invokeCapability(invokeDeps(), { ref: DEFINE, args: { word: "orb" }, source: "widget" });
    expect(refused).toMatchObject({
      kind: "refused",
      status: 409,
      code: "CAPABILITY_NOT_AUTHENTICATED",
      message: "Look a word up with the provider is not signed in: the secret LOOKUP_API_KEY has not been provided on this node",
    });
    expect(seen).toEqual([]);

    // A key any consumer may use is not one the person gave this package.
    storeKey("");
    serviceHost.refreshAuthentication?.();
    expect(readiness(DEFINE)?.blockedReason).toBe("the secret LOOKUP_API_KEY is not stored for this package");

    const pidOf = (): string => readFileSync(findPidFile(join(dir, "services")) ?? join(dir, "missing"), "utf8");
    const pid = pidOf();
    storeKey();
    // The call itself reads the key's state again: no ping or credential route had to run first.
    const done = await invokeCapability(invokeDeps(), { ref: DEFINE, args: { word: "orb" }, source: "widget" });
    expect(done).toMatchObject({ kind: "done" });
    expect(readiness(DEFINE)).toMatchObject({ authenticated: true });
    expect(readiness(DEFINE)?.blockedReason).toBeUndefined();
    expect(pidOf()).toBe(pid);

    // Taking the key back forgets its description with it, so the package reads as never given one, not signed in.
    deleteCredential(db, PRINCIPAL, "LOOKUP_API_KEY");
    serviceHost.refreshAuthentication?.(LOOKUP);
    expect(readiness(DEFINE)).toMatchObject({
      authenticated: false,
      blockedReason: "the secret LOOKUP_API_KEY has not been provided on this node",
    });
  });

  it("sends the provider the key the host added, and gives the service an answer that no longer holds it", async () => {
    storeKey();
    const serviceHost = startLookup();
    await running(serviceHost);
    const result = await serviceHost.call(DEFINE, { word: "orb" });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.authorization).toBe(`Bearer ${secret}`);
    expect(result.content).toBe('Provider answer: {"definition":"a sphere","youSent":"[redacted]"}');
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(audit).toMatchObject([{ packageId: LOOKUP, method: "GET", secret: "LOOKUP_API_KEY", outcome: "done", status: 200 }]);
    expect(JSON.stringify(audit)).not.toContain(secret);
    expect(logs.join("\n")).not.toContain(secret);
  });

  it("refuses a write to the provider during a call decided as a read, and makes it during one decided as external-write", async () => {
    storeKey();
    const serviceHost = startLookup();
    await running(serviceHost);
    expect(getCapability({ db, nodeId: NODE }, DEFINE, NODE)?.effectCategory).toBe("read");

    // Through the capability path, which decides the call as what the capability declares: a read.
    const refused = await invokeCapability(invokeDeps(), { ref: DEFINE, args: { word: "post" }, source: "widget" });
    expect(JSON.stringify(refused)).toContain("a POST egress request changes something at the provider");
    expect(seen).toEqual([]);
    expect(audit).toMatchObject([{ method: "POST", outcome: "refused", secret: "LOOKUP_API_KEY" }]);

    const written = await serviceHost.call(DEFINE, { word: "post" }, { effectCategory: "external-write" });
    expect(written.content).toContain("a sphere");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.authorization).toBe(`Bearer ${secret}`);
  });

  it("stops the provider request when the call that needed it is withdrawn", async () => {
    storeKey();
    const serviceHost = startLookup();
    await running(serviceHost);
    const controller = new AbortController();
    const call = serviceHost.call(DEFINE, { word: "slow" }, { signal: controller.signal });
    const settled = expect(call).rejects.toMatchObject({ code: "SERVICE_CANCELLED" });
    await until(() => seen.length === 1, "the provider request");
    controller.abort();
    await settled;
    await until(() => audit.length === 1, "the egress outcome");
    expect(audit[0]).toMatchObject({ outcome: "stopped", secret: "LOOKUP_API_KEY" });
  });
});
