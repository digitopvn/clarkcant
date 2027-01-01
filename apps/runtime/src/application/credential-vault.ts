import {
  DECISION_CREDENTIAL_NAMES,
  type DecisionProviderId,
  HOST_OWNED_DECISION_CREDENTIALS,
  type ImageEditProviderId,
  MAP_TILE_SECRET_CONSUMER,
  MAP_TILE_SECRET_NAME,
  decisionCredentialConsumer,
  imageEditKeyConsumer,
  imageEditSecretName,
  isImageEditSecret,
  mapTileKeyConsumer,
  mapTileOriginSchema,
  nowInstant,
} from "@clarkcant/contracts";
import { keepReplacedPackageSecrets, recordPackageSecrets, storingConsumers } from "@clarkcant/core";
import {
  credentialNames,
  deleteCredential,
  deleteSecretMetadata,
  putCredential,
  putSecretMetadata,
  secretKindOr,
  transaction,
} from "@clarkcant/storage";
import type { Database } from "@clarkcant/storage";

/**
 * Storing a secret a person typed.
 *
 * A flow rather than parsing: every field is validated, the value goes to the credential store and the metadata
 * row that describes it is written beside it, and the answer names what is now set. The response says what
 * happened and nothing about what was said — names, never values and never a length. A length is a fact about a
 * secret, and a card that printed one would be the first place it leaked from.
 */
export interface CredentialVaultDeps {
  db: Database;
  /** The node's owner, read here rather than from a conversation-scoped binding: a secret is stored against the
   * person who typed it, not against the thread they happened to be in. */
  ownerPrincipalId: string;
  nodeId: string;
  newId: (prefix: string) => string;
  /** When the fields were typed on a form: why they may not be stored for the consumers they name (`secret-forms.ts`). */
  formRefusal?: (consumers: readonly string[]) => { code: string; message: string } | undefined;
}

/** One field as the request body carried it: unknown until it is read, because the body is data. */
export interface CredentialFieldInput {
  name?: unknown;
  value?: unknown;
  kind?: unknown;
  description?: unknown;
  consumer?: unknown;
}

export type CredentialVaultOutcome = { ok: true; names: string[] } | { ok: false; code: string; message: string };

/** How many consumers one secret records. */
export const MAX_SECRET_CONSUMERS = 10;

/** The consumers a form named, comma-separated when one secret serves several: `command:gh,command:git`. */
export function consumersOf(value: unknown): string[] {
  return distinctConsumers(value).slice(0, MAX_SECRET_CONSUMERS);
}

/** Every consumer a form named, each once, before the cap `consumersOf` applies. */
export function distinctConsumers(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return [...new Set(value.split(",").map((entry) => entry.trim()).filter((entry) => entry !== ""))];
}

/**
 * How far the value may travel, decided by who it was asked for.
 *
 * A command can receive a secret in one way only, as a variable in its own environment, so a secret asked for a
 * `command:` consumer is stored as `process-env`: without that, the only thing the person typed it for could never
 * use it. A `package:` consumer is a package's service, which never receives the value at all: the host adds it as
 * the header the package declared to a request it makes on the service's behalf, so it is stored as `http-header`.
 * A secret asked for both a command and a package keeps `process-env`, and the package's service reads as not signed
 * in until it has one of its own. The map tile provider's key (`maps:tiles`) is the same kind of value: the node adds
 * it to a tile request it makes itself, so it is `http-header` too, and so is an image service's key. Every other consumer is served by a callback that
 * runs and returns, which is `tool-only`. Nothing here can produce `agent-context`, the one exposure that puts a value
 * where it cannot be taken back from.
 */
export function injectionPolicyFor(consumers: readonly string[]): "tool-only" | "process-env" | "http-header" {
  if (consumers.some((consumer) => consumer.startsWith("command:"))) return "process-env";
  if (consumers.some((consumer) => consumer.startsWith("package:") || isMapTileConsumer(consumer) || isImageEditSecret(consumer))) return "http-header";
  return "tool-only";
}

/**
 * Why a generic store (a form, `request_secret`, a machine surface) may not write this name or name these consumers:
 * the host's own keys are entered on their own cards, which record the one consumer allowed to use them.
 */
export function hostOwnedRefusal(name: string, consumers: readonly string[]): { code: string; message: string } | undefined {
  // The map tile key is bound to the origin a person entered it for, and only Settings binds it (`storeMapTileKey`). A
  // generic store could otherwise replace it, or bind a value to an origin nobody chose.
  if (name === MAP_TILE_SECRET_NAME || consumers.some(isMapTileConsumer)) {
    return { code: "MAP_TILE_KEY_IN_SETTINGS", message: MAP_TILE_KEY_IN_SETTINGS };
  }
  // A decision provider's key under a host-owned name is entered on the decision provider's own card
  // (`storeDecisionCredential`). A generic store could otherwise replace it, or plant a value there for the node to send
  // as a bearer.
  if (HOST_OWNED_DECISION_CREDENTIALS.includes(name)) {
    return { code: "DECISION_KEY_IN_SETTINGS", message: DECISION_KEY_IN_SETTINGS };
  }
  // An image service's key decides whose account pays for a photo edit, so only its own card stores it (`storeImageEditKey`).
  if (isImageEditSecret(name) || consumers.some(isImageEditSecret)) {
    return { code: "IMAGE_EDIT_KEY_IN_SETTINGS", message: IMAGE_EDIT_KEY_IN_SETTINGS };
  }
  return undefined;
}

/**
 * Validate the fields, store each value and its description together, and answer with the names now set.
 *
 * The value and the metadata are written together because the two halves are useless apart: a value nobody can
 * describe is a secret the agent can never be told about, and a description with no value behind it is a promise
 * this node cannot keep — which is the state `request_secret` reports as not available rather than as ready.
 */
export function storeCredentialFields(
  deps: CredentialVaultDeps,
  fields: unknown,
): CredentialVaultOutcome {
  if (!Array.isArray(fields) || fields.length === 0) {
    return { ok: false, code: "INVALID_SCHEMA", message: "a credential request must carry at least one field" };
  }
  // Every field is checked before any is stored, so a refused request leaves no half of itself behind.
  for (const field of fields as CredentialFieldInput[]) {
    const name = typeof field.name === "string" ? field.name.trim() : "";
    const value = typeof field.value === "string" ? field.value : "";
    if (name === "" || value.trim() === "") {
      return { ok: false, code: "INVALID_SCHEMA", message: "every credential field needs a name and a value" };
    }
    const consumers = consumersOf(field.consumer);
    const refusal = hostOwnedRefusal(name, consumers) ?? deps.formRefusal?.(consumers);
    if (refusal !== undefined) return { ok: false, ...refusal };
  }
  const at = nowInstant();
  const packages = { db: deps.db, nodeId: deps.nodeId };
  for (const field of fields as CredentialFieldInput[]) {
    const name = typeof field.name === "string" ? field.name.trim() : "";
    const value = typeof field.value === "string" ? field.value : "";
    transaction(deps.db, () => {
      /*
       * The consumer is recorded as the form said it. It is what the broker checks before handing the value to
       * anything, so it is the honest answer to "what will this be used for" rather than a label. A form that names
       * nobody, such as a key entered again in Settings, keeps the packages that use the name.
       */
      const consumers = storingConsumers(packages, { principalId: deps.ownerPrincipalId, name, consumers: consumersOf(field.consumer) });
      // A package's key belongs to the source it was given to: one another source's package replaces is kept for it.
      keepReplacedPackageSecrets(packages, { principalId: deps.ownerPrincipalId, name, consumers, at });
      putCredential(deps.db, { principalId: deps.ownerPrincipalId, name, value, at });
      putSecretMetadata(deps.db, {
        secretId: deps.newId("secret"),
        principalId: deps.ownerPrincipalId,
        name,
        description: typeof field.description === "string" ? field.description.slice(0, 1_000) : "",
        kind: secretKindOr(field.kind),
        backend: "node-store",
        backendRef: name,
        allowedConsumers: consumers,
        injectionPolicy: injectionPolicyFor(consumers),
        nodeId: deps.nodeId,
        at,
      });
      recordPackageSecrets(packages, { principalId: deps.ownerPrincipalId, name });
    });
  }
  return { ok: true, names: credentialNames(deps.db, deps.ownerPrincipalId) };
}

const MAP_TILE_KEY_IN_SETTINGS =
  "the map tile provider's key is entered in Settings → Extensions → Map tiles, which binds it to the provider's origin; it is not stored here";

function isMapTileConsumer(consumer: string): boolean {
  return consumer === MAP_TILE_SECRET_CONSUMER || consumer.startsWith(`${MAP_TILE_SECRET_CONSUMER}@`);
}

/**
 * Store the map tile provider's key a person typed in Settings, bound to the origin they typed it for.
 *
 * Always the host's own secret `maps:tiles`, so no other secret is ever overwritten, and always exactly one consumer,
 * `maps:tiles@<origin>`, so the node sends the key to that origin and nowhere else. Entering it again for another origin
 * moves the binding; nothing else does. The answer names the origin, never the value.
 */
export function storeMapTileKey(
  deps: CredentialVaultDeps,
  input: { origin: unknown; value: unknown },
): { ok: true; origin: string } | { ok: false; code: string; message: string } {
  const origin = mapTileOriginSchema.safeParse(input.origin);
  if (!origin.success) {
    return { ok: false, code: "INVALID_SCHEMA", message: `origin: ${origin.error.issues[0]?.message ?? "is not a tile provider origin"}` };
  }
  const value = typeof input.value === "string" ? input.value : "";
  if (value === "" || value.length > 4_096) {
    return { ok: false, code: "INVALID_SCHEMA", message: "the key must be between 1 and 4096 characters" };
  }
  const at = nowInstant();
  transaction(deps.db, () => {
    putCredential(deps.db, { principalId: deps.ownerPrincipalId, name: MAP_TILE_SECRET_NAME, value, at });
    putSecretMetadata(deps.db, {
      secretId: deps.newId("secret"),
      principalId: deps.ownerPrincipalId,
      name: MAP_TILE_SECRET_NAME,
      description: `Map tile provider key, sent only to ${origin.data}`,
      kind: "api-key",
      backend: "node-store",
      backendRef: MAP_TILE_SECRET_NAME,
      allowedConsumers: [mapTileKeyConsumer(origin.data)],
      injectionPolicy: "http-header",
      nodeId: deps.nodeId,
      at,
    });
  });
  return { ok: true, origin: origin.data };
}

/** Remove the map tile key, value and binding together. Whether there was one to remove is the answer. */
export function removeMapTileKey(deps: Pick<CredentialVaultDeps, "db" | "ownerPrincipalId">): { removed: boolean } {
  return transaction(deps.db, () => {
    const value = deleteCredential(deps.db, deps.ownerPrincipalId, MAP_TILE_SECRET_NAME);
    const metadata = deleteSecretMetadata(deps.db, deps.ownerPrincipalId, MAP_TILE_SECRET_NAME);
    return { removed: value || metadata };
  });
}

const IMAGE_EDIT_KEY_IN_SETTINGS =
  "an image service's key is entered in Settings → AI & Routing → Photo edits, which binds it to that service; it is not stored here";

/**
 * Store the key of an image service a person typed in Settings, for that service's adapter and nothing else on the node.
 * The caller has checked the service is one this node offers. The answer names the service, never the value.
 */
export function storeImageEditKey(
  deps: CredentialVaultDeps,
  input: { provider: ImageEditProviderId; company: string; host: string; value: string },
): void {
  const at = nowInstant();
  const name = imageEditSecretName(input.provider);
  transaction(deps.db, () => {
    putCredential(deps.db, { principalId: deps.ownerPrincipalId, name, value: input.value, at });
    putSecretMetadata(deps.db, {
      secretId: deps.newId("secret"),
      principalId: deps.ownerPrincipalId,
      name,
      description: `${input.company} key for photo edits, sent only to ${input.host}`,
      kind: "api-key",
      backend: "node-store",
      backendRef: name,
      allowedConsumers: [imageEditKeyConsumer(input.provider)],
      injectionPolicy: "http-header",
      nodeId: deps.nodeId,
      at,
    });
  });
}

/** Remove an image service's key, value and binding together. Whether there was one to remove is the answer. */
export function removeImageEditKey(
  deps: Pick<CredentialVaultDeps, "db" | "ownerPrincipalId">,
  provider: ImageEditProviderId,
): { removed: boolean } {
  const name = imageEditSecretName(provider);
  return transaction(deps.db, () => {
    const value = deleteCredential(deps.db, deps.ownerPrincipalId, name);
    const metadata = deleteSecretMetadata(deps.db, deps.ownerPrincipalId, name);
    return { removed: value || metadata };
  });
}

const DECISION_KEY_IN_SETTINGS =
  "a decision provider's key is saved in its own card under Settings → AI & Routing → Decision provider (the node route PUT /decision-provider/credential), which records the one consumer allowed to use it; it is not stored here";

/** The longest key a decision provider card accepts; every real provider key is far shorter. */
const MAX_DECISION_KEY_LENGTH = 4_096;

/**
 * Store a decision provider's key a person typed, under that provider's own vault name.
 *
 * The name comes from the provider id, never from the request, so this can only ever write one of the three names the
 * decision layer reads. The value is never echoed, counted or logged; the answer names the credential.
 */
export function storeDecisionCredential(
  deps: CredentialVaultDeps,
  input: { provider: DecisionProviderId; value: unknown },
): { ok: true; name: string } | { ok: false; code: string; message: string } {
  const value = typeof input.value === "string" ? input.value.trim() : "";
  if (value === "" || value.length > MAX_DECISION_KEY_LENGTH) {
    return { ok: false, code: "INVALID_SCHEMA", message: `the key must be between 1 and ${MAX_DECISION_KEY_LENGTH} characters` };
  }
  const name = DECISION_CREDENTIAL_NAMES[input.provider];
  const at = nowInstant();
  transaction(deps.db, () => {
    putCredential(deps.db, { principalId: deps.ownerPrincipalId, name, value, at });
    putSecretMetadata(deps.db, {
      secretId: deps.newId("secret"),
      principalId: deps.ownerPrincipalId,
      name,
      description: `Decision provider key (${input.provider}), sent only to that provider's fixed endpoint`,
      kind: "api-key",
      backend: "node-store",
      backendRef: name,
      allowedConsumers: [decisionCredentialConsumer(input.provider)],
      injectionPolicy: "tool-only",
      nodeId: deps.nodeId,
      at,
    });
  });
  return { ok: true, name };
}

/** Remove a decision provider's stored key, value and description together. Whether there was one is the answer. */
export function removeDecisionCredential(
  deps: Pick<CredentialVaultDeps, "db" | "ownerPrincipalId">,
  provider: DecisionProviderId,
): { removed: boolean; name: string } {
  const name = DECISION_CREDENTIAL_NAMES[provider];
  return transaction(deps.db, () => {
    const value = deleteCredential(deps.db, deps.ownerPrincipalId, name);
    const metadata = deleteSecretMetadata(deps.db, deps.ownerPrincipalId, name);
    return { removed: value || metadata, name };
  });
}