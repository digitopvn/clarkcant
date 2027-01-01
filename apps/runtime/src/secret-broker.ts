import type { Instant } from "@clarkcant/contracts";
import { choosePackageSecret, packageConsumer } from "@clarkcant/core";
import { appendAuditEvent } from "@clarkcant/storage";
import { secretEnvVarRefusal } from "./secret-env-var.ts";
import {
  type Database,
  type SecretMetadata,
  getSecretMetadata,
  keptPackageSecretValue,
  markSecretUsed,
  secretBackendFor,
} from "@clarkcant/storage";

/**
 * Just in time: the value exists for the length of one call and nowhere else.
 *
 * The rule this module exists to keep is that a secret is never *held*. Not by the broker, not by a turn, not by
 * the model: it goes from the backend into the thing that needs it, inside one invocation, and the only thing that
 * survives is the metadata — the name, what it was for, and the fact that it was used.
 *
 * That is why every method here takes a callback or returns the narrow shape its consumer needs rather than
 * returning the value. `withSecret` gives the value to a function that runs and returns; `environmentFor` builds a
 * child process's environment; `headersFor` builds request headers. There is no `read(name)` on purpose: a
 * general-purpose read is the function that ends up called from a log line.
 */

/**
 * How a secret is allowed to reach the thing that uses it.
 *
 * The order matters. `tool-only` is the floor and the default: the value goes into the call and is gone.
 * `process-env` and `http-header` are for callers that can only receive a value in one of those two shapes.
 * `agent-context` is the ceiling and the one that must be asked for by name, because it is the only mode that puts
 * a value somewhere it cannot be taken back from.
 */
export type SecretExposure = "tool-only" | "process-env" | "http-header" | "agent-context";

export const SECRET_EXPOSURES: readonly SecretExposure[] = ["tool-only", "process-env", "http-header", "agent-context"];

export interface SecretUseRequest {
  name: string;
  /**
   * Who is asking, in the vocabulary the metadata stores: `command:git`, `capability:github`.
   *
   * Required rather than optional, so every use is attributed. A blank consumer would make the allowlist
   * unenforceable for exactly the callers that forgot to say who they were.
   */
  consumer: string;
  exposure: SecretExposure;
}

export type SecretDenialCode =
  | "SECRET_NOT_FOUND"
  | "CONSUMER_NOT_ALLOWED"
  | "EXPOSURE_NOT_ALLOWED"
  | "BACKEND_UNAVAILABLE"
  | "ENV_VAR_NOT_ALLOWED";

export type SecretDenial = { ok: false; code: SecretDenialCode; message: string };

/**
 * For a command refused a secret: which word decided who was asking. It is taken as written and never reduced to a file
 * name, which would hand `git`'s secret to any program whose path ends in `git`.
 */
export function commandConsumerNote(denial: SecretDenial, executable: string): string {
  return denial.code === "CONSUMER_NOT_ALLOWED"
    ? ` The consumer of a command is its first word exactly as written: here "command:${executable}". A path to a program ` +
        "and its bare name are different consumers."
    : "";
}

export interface SecretBrokerDeps {
  db: Database;
  principalId: string;
  /**
   * This node, whose install history says which source a package's secret belongs to. A broker without it hands a
   * `package:` consumer nothing.
   */
  nodeId?: string;
  now: () => Instant;
  /**
   * Where a use is written down, when this node keeps a trail.
   *
   * Called with the secret's *name* and who used it — never the value, and never anything derived from it. That is
   * the whole reason a use is auditable at all: an operator can see that `github_token` was handed to `command:git`
   * without the record being another copy of the secret.
   */
  audit?: (event: { summary: string; ref: string }) => void;
}

/**
 * Whether this exposure reaches further than the metadata allows.
 *
 * `tool-only` is always permitted: it is what the policy means when it says nothing else. Beyond that the policy
 * has to name the mode — a policy of `process-env` does not authorise `http-header`, because the two are different
 * places for a value to exist and an operator who chose one did not choose the other. `agent-context` authorises
 * everything, since a policy that permits the widest exposure permits the narrower ones.
 */
function exposureAllowed(policy: string, requested: SecretExposure): boolean {
  if (requested === "tool-only") return true;
  if (policy === "agent-context") return true;
  return policy === requested;
}

type Resolved = { ok: true; metadata: SecretMetadata; value: string } | SecretDenial;

/** Write the use down, by name and consumer, and answer with the value. */
function used(deps: SecretBrokerDeps, request: SecretUseRequest, metadata: SecretMetadata, value: string): Resolved {
  deps.audit?.({
    summary: `dùng secret “${request.name}” cho ${request.consumer} qua ${request.exposure}`,
    ref: request.name,
  });
  return { ok: true, metadata, value };
}

const PACKAGE_CONSUMER_PREFIX = packageConsumer("");

/**
 * A package's secret belongs to the source it was given to (`package-ownership.ts`). Answers with the value kept for the
 * installed source, or a refusal; undefined when the value under the name is that source's and the ordinary rules apply.
 */
function packageSecret(deps: SecretBrokerDeps, request: SecretUseRequest, consumer: string): Resolved | undefined {
  if (!consumer.startsWith(PACKAGE_CONSUMER_PREFIX)) return undefined;
  const notAllowed: SecretDenial = {
    ok: false,
    code: "CONSUMER_NOT_ALLOWED",
    message: `“${request.name}” không cho phép ${consumer} dùng nó.`,
  };
  if (deps.nodeId === undefined) return notAllowed;
  const packageId = consumer.slice(PACKAGE_CONSUMER_PREFIX.length);
  const input = { principalId: deps.principalId, packageId, name: request.name };
  const choice = choosePackageSecret({ db: deps.db, nodeId: deps.nodeId }, input);
  if (choice.use === "live") return undefined;
  if (choice.use === "none") {
    // Nothing of this package's under the name at all: the ordinary rules say what is wrong.
    return choice.otherSource ? notAllowed : undefined;
  }
  const metadata = getSecretMetadata(deps.db, deps.principalId, request.name);
  const value = keptPackageSecretValue(deps.db, { ...input, source: choice.source });
  if (metadata === undefined || value === undefined) return notAllowed;
  if (!exposureAllowed(choice.injectionPolicy, request.exposure)) {
    return {
      ok: false,
      code: "EXPOSURE_NOT_ALLOWED",
      message: `“${request.name}” chỉ cho phép ${choice.injectionPolicy}, không cho phép ${request.exposure}.`,
    };
  }
  return used(deps, request, { ...metadata, allowedConsumers: [consumer], injectionPolicy: choice.injectionPolicy as SecretMetadata["injectionPolicy"] }, value);
}

/** What the recorded consumers and injection policy refuse, or undefined when they allow this use. */
function ruleDenial(name: string, metadata: SecretMetadata, consumer: string, exposure: SecretExposure): SecretDenial | undefined {
  // An empty list means nobody recorded a consumer, which is how every secret stored before this existed looks. It
  // is treated as unrestricted rather than as "nobody may use it": a rule that quietly disables existing secrets
  // would be discovered as an outage rather than as a policy.
  if (metadata.allowedConsumers.length > 0 && !metadata.allowedConsumers.includes(consumer)) {
    return {
      ok: false,
      code: "CONSUMER_NOT_ALLOWED",
      message: `“${name}” không cho phép ${consumer === "" ? "consumer không tên" : consumer} dùng nó.`,
    };
  }
  if (!exposureAllowed(metadata.injectionPolicy, exposure)) {
    return {
      ok: false,
      code: "EXPOSURE_NOT_ALLOWED",
      message: `“${name}” chỉ cho phép ${metadata.injectionPolicy}, không cho phép ${exposure}.`,
    };
  }
  return undefined;
}

/**
 * Whether a stored secret would be refused to this consumer, decided from the records alone: no value is read. How the
 * consumer receives it follows from what it is: a command in its environment, a package's service as a request header.
 */
export function refusesConsumer(
  deps: Pick<SecretBrokerDeps, "db" | "principalId" | "nodeId">,
  name: string,
  consumer: string,
): boolean {
  const ofPackage = consumer.startsWith(PACKAGE_CONSUMER_PREFIX);
  const exposure: SecretExposure = consumer.startsWith("command:") ? "process-env" : ofPackage ? "http-header" : "tool-only";
  if (ofPackage && deps.nodeId !== undefined) {
    const packageId = consumer.slice(PACKAGE_CONSUMER_PREFIX.length);
    const choice = choosePackageSecret({ db: deps.db, nodeId: deps.nodeId }, { principalId: deps.principalId, packageId, name });
    if (choice.use === "kept") return !exposureAllowed(choice.injectionPolicy, exposure);
    if (choice.use === "none" && choice.otherSource) return true;
  }
  const metadata = getSecretMetadata(deps.db, deps.principalId, name);
  return metadata === undefined || ruleDenial(name, metadata, consumer, exposure) !== undefined;
}

function resolve(deps: SecretBrokerDeps, request: SecretUseRequest): Resolved {
  const ofPackage = packageSecret(deps, request, request.consumer.trim());
  if (ofPackage !== undefined) return ofPackage;
  const metadata = getSecretMetadata(deps.db, deps.principalId, request.name);
  if (metadata === undefined) {
    return { ok: false, code: "SECRET_NOT_FOUND", message: `Clark chưa có khóa “${request.name}”.` };
  }

  const denied = ruleDenial(request.name, metadata, request.consumer.trim(), request.exposure);
  if (denied !== undefined) return denied;

  // No silent downgrade: a row that names a backend this build does not have is reported, not read from the node
  // store instead.
  const backend = secretBackendFor(deps.db, deps.principalId, metadata.backend);
  if (backend === undefined) {
    return { ok: false, code: "BACKEND_UNAVAILABLE", message: `Bản Clark này không đọc được nơi lưu khoá “${metadata.backend}”.` };
  }
  const value = backend.read(metadata.backendRef);
  if (value === undefined) {
    return { ok: false, code: "SECRET_NOT_FOUND", message: `“${request.name}” vẫn còn tên nhưng giá trị đã mất.` };
  }

  markSecretUsed(deps.db, deps.principalId, request.name, deps.now());
  return used(deps, request, metadata, value);
}

export interface SecretBroker {
  /**
   * Run something with the value, and nothing else.
   *
   * The value lives on the stack of `use` and in whatever `use` builds. Note what is *not* returned: the value.
   * The result is whatever the caller produced, so a caller that wants the value in a payload has to write that
   * explicitly — and a reviewer can see it.
   */
  withSecret<T>(
    request: Omit<SecretUseRequest, "exposure"> & { exposure?: SecretExposure },
    use: (value: string, metadata: SecretMetadata) => T,
  ): { ok: true; result: T } | SecretDenial;

  /** The environment for one child process. The caller must not print it. */
  environmentFor(
    request: Omit<SecretUseRequest, "exposure">,
    variable: string,
  ): { ok: true; env: Record<string, string> } | SecretDenial;

  /** The header for one request. The caller must not print it. */
  headersFor(
    request: Omit<SecretUseRequest, "exposure">,
    header: string,
  ): { ok: true; headers: Record<string, string> } | SecretDenial;
}

export function createSecretBroker(deps: SecretBrokerDeps): SecretBroker {
  return {
    withSecret: (request, use) => {
      const exposure = request.exposure ?? "tool-only";
      const found = resolve(deps, { ...request, exposure });
      if (!found.ok) return found;
      return { ok: true, result: use(found.value, found.metadata) };
    },
    environmentFor: (request, variable) => {
      // Checked here, where every path that injects a secret comes through, before the value is read.
      const refused = secretEnvVarRefusal(variable);
      if (refused !== undefined) return { ok: false, code: "ENV_VAR_NOT_ALLOWED", message: refused };
      const found = resolve(deps, { ...request, exposure: "process-env" });
      if (!found.ok) return found;
      return { ok: true, env: { [variable]: found.value } };
    },
    headersFor: (request, header) => {
      const found = resolve(deps, { ...request, exposure: "http-header" });
      if (!found.ok) return found;
      return { ok: true, headers: { [header]: found.value } };
    },
  };
}

/** The node owner's broker, with every use written to the node's trail by name and consumer. */
export function nodeSecretBroker(input: {
  db: SecretBrokerDeps["db"];
  principalId: string;
  nodeId: string;
  newId: (prefix: string) => string;
  now?: () => Instant;
}): SecretBroker {
  const now = input.now ?? ((): Instant => new Date().toISOString() as Instant);
  return createSecretBroker({
    db: input.db,
    principalId: input.principalId,
    now,
    audit: (event) =>
      appendAuditEvent(input.db, {
        auditId: input.newId("audit"),
        principalId: input.principalId,
        nodeId: input.nodeId,
        kind: "secret-use",
        summary: event.summary,
        outcome: "done",
        ref: event.ref,
        at: now(),
      }),
  });
}

/**
 * The one place a value is allowed into a model's context.
 *
 * Written as a separate function rather than an option on `withSecret` so that the call site says what it is: this
 * is the exception, it is named, and it is the only function in the codebase whose return value contains a secret.
 * A caller that uses it has to have asked for `agent-context` in the metadata as well, which is the operator's
 * consent rather than the caller's.
 */
export function agentContextSecret(
  deps: SecretBrokerDeps,
  request: Omit<SecretUseRequest, "exposure">,
): { ok: true; value: string } | SecretDenial {
  const found = resolve(deps, { ...request, exposure: "agent-context" });
  return found.ok ? { ok: true, value: found.value } : found;
}
