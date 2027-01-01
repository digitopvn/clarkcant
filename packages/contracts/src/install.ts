import { z } from "zod";

import { effectCategorySchema, instantSchema, platformSchema, principalIdSchema, semverSchema } from "./primitives.ts";
import { capabilityRefSchema } from "./grants.ts";
import { resourceRequestSchema } from "./resource-profiles.ts";
import { networkOriginSchema } from "./network-origin.ts";
import { ingressModeSchema } from "./ingress-mode.ts";
import { SIGNAL_SOURCE_SEGMENT } from "./signal-source.ts";
import { browserTokensProblems, browserTokensSchema } from "./browser-token.ts";
import { serviceEgressProblems, serviceEgressSchema } from "./service-egress.ts";
import { connectionScopeSchema, serviceConnectionProblems, serviceConnectionSchema } from "./service-connection.ts";
import { inputArtifactsDeclarationSchema } from "./service-artifacts.ts";

export { networkOriginProblem, networkOriginSchema } from "./network-origin.ts";

/**
 * Capability packages and their install lifecycle.
 *
 * The central rule: a package README is untrusted input. Everything a package
 * asks for is a *request* that the install supervisor validates against policy
 * and the user approves by digest. Nothing in a manifest can create authority.
 */

/** Facets let an update touch one part of the app without restarting everything. */
export const facetKindSchema = z.enum([
  "tools",
  "ui",
  "skills",
  "prompts",
  "themes",
  "setup",
  "driver",
  "voice",
  "instructions",
  "artifact-kinds",
  "saved-tools",
  "signal-source",
]);
export type FacetKind = z.infer<typeof facetKindSchema>;

/**
 * How a facet's code will be executed. This is the classification that decides
 * whether untrusted code may run at all, so it is never inferred from the
 * package's own claims — it is declared, validated, and shown at consent time.
 */
export const isolationClassSchema = z.enum([
  /** Declarative resource: data only, no executable payload. */
  "declarative",
  /** Runs in a separate service process with brokered data and connection refs. */
  "service",
  /** Isolated origin; no Node, no filesystem, no host cookies. */
  "isolated-ui",
  /** Arbitrary code with full worker privileges. Requires explicit trusted mode. */
  "trusted-native",
]);
export type IsolationClass = z.infer<typeof isolationClassSchema>;

/* ------------------------------------------------------------------ *
 * Facets
 * ------------------------------------------------------------------ */

/**
 * A facet's id. It names a widget definition (`com.example.notes.board@1`) or a service, and a service's id also names
 * the folder its private data lives in and the container it runs in, so it is a single path segment that no platform
 * reads as anything else: no separator, no `.` or `..`, no trailing dot, nothing a command line would split on.
 */
export const facetIdSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9._@-]*[A-Za-z0-9])?$/, {
    error: "must be letters, digits, '.', '_', '@' or '-', starting and ending with a letter or digit",
  });
/** A path inside the package. Escapes and remote URLs are refused by `manifestProblems`, not by the shape. */
const packagePathSchema = z.string().min(1).max(300);

/**
 * A widget the package draws in its own isolated frame.
 *
 * `id` is the widget definition's id, and `definition` is the file that holds it: two places saying the same thing,
 * which the reader checks agree, because an instance names the id and the frame is served from the entry.
 */
export const uiFacetSchema = z.strictObject({
  kind: z.literal("ui"),
  id: facetIdSchema,
  entry: packagePathSchema,
  definition: packagePathSchema,
  isolation: z.literal("isolated-ui"),
  /**
   * Providers this UI needs a short-lived, scoped browser token from. Absent means the frame is given none: the
   * exception to "a widget never holds a provider credential" exists only where a package declares it.
   */
  browserTokens: browserTokensSchema.optional(),
});

/**
 * One capability a service facet says it provides.
 *
 * Declared in the manifest rather than discovered from the running service, because consent has to show what a
 * package will be able to do *before* any of its code runs. The service is held to this list when it starts: a tool
 * it advertises that is not declared here is not registered, and a declared one it does not advertise is not ready.
 */
export const serviceCapabilityDeclarationSchema = z.strictObject({
  /** The name the service answers to on its own protocol. */
  tool: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, { error: "must be a tool name of letters, digits, _ . or -" }),
  /** The capability it becomes. Must live under the package's own id, which `manifestProblems` checks. */
  ref: capabilityRefSchema,
  summary: z.string().min(1).max(400),
  effectCategory: effectCategorySchema,
  /** Absent means the capability remains an ordinary request/response call. */
  execution: z.strictObject({ kind: z.literal("job"), version: z.literal(1) }).optional(),
  /**
   * The connection scopes this capability needs (`service-connection.ts`). Only meaningful when the facet declares a
   * `connection`; a capability whose scopes the account did not grant is not ready, and says which scope is missing.
   */
  requiredScopes: z.array(connectionScopeSchema).min(1).max(16).optional(),
  /**
   * The arguments that carry ids of files a widget holds, which the host checks and then lets the service read for
   * that call only (`service-artifacts.ts`). Absent, the service is never offered a byte of any artifact.
   */
  inputArtifacts: inputArtifactsDeclarationSchema.optional(),
});
export type ServiceCapabilityDeclaration = z.infer<typeof serviceCapabilityDeclarationSchema>;

/**
 * Code the package runs as a separate process, reached only through the host.
 *
 * The protocol is named rather than assumed so a later transport is a new literal, not a reinterpretation of an old
 * manifest. Today there is one: the Model Context Protocol over the process's standard streams, which opens no port,
 * so nothing on the machine — a widget frame included — can reach the service except through its host.
 */
export const toolsFacetSchema = z.strictObject({
  kind: z.literal("tools"),
  id: facetIdSchema,
  entry: packagePathSchema,
  isolation: z.literal("service"),
  protocol: z.literal("mcp-stdio"),
  capabilities: z.array(serviceCapabilityDeclarationSchema).min(1).max(64),
  /**
   * The origins the service may reach through the host, and the secrets the host adds on its behalf. Absent means
   * the service reaches nothing, as before: its container has no network either way (`service-egress.ts`).
   */
  egress: serviceEgressSchema.optional(),
  /**
   * The account the service works on, connected by the host (`service-connection.ts`). The host adds its credential
   * to egress requests for the declared endpoints; the service and its widget never hold it.
   */
  connection: serviceConnectionSchema.optional(),
});
export type ToolsFacet = z.infer<typeof toolsFacetSchema>;

/**
 * A data-only facet: text or configuration a host reads, never runs.
 *
 * Skills and prompts reach the agent as resources, a theme reaches the renderer as tokens, setup is a declarative flow
 * description, an artifact kind says how the library names, recognises and opens one sort of item
 * (`artifact-library.ts`), and a saved tool is one exported tool file (`saved-tool-file.ts`) the person may add to their
 * own tools. None of them has an executable payload, which is what `declarative` means.
 */
export const declarativeFacetSchema = z.strictObject({
  kind: z.enum(["skills", "prompts", "themes", "setup", "artifact-kinds", "saved-tools"]),
  id: facetIdSchema,
  entry: packagePathSchema,
  isolation: z.literal("declarative"),
});

/**
 * Drivers and voice engines.
 *
 * Part of the vocabulary so a manifest can describe them and a listing can show their lane, but no host runs one from
 * a package yet: the reader reports such a facet as declared-but-not-run rather than dropping it or pretending.
 */
export const nativeFacetSchema = z.strictObject({
  kind: z.enum(["driver", "voice"]),
  id: facetIdSchema,
  entry: packagePathSchema,
  isolation: z.enum(["service", "trusted-native"]),
});

/**
 * Conditional instruction rules a package contributes, written in the same open contract a project's
 * `.clarkcant/instructions.json` is (`project-instructions.ts`): `entry` is the rules file in the package, and each
 * snippet a rule includes is `instructions/<name>.md` in the folder that holds it.
 *
 * Data the host reads and never runs, in the declarative lane with themes. A rule grants nothing, and it applies only in
 * a project where the person enabled this package's instructions (`package-instructions.ts`); installing the package
 * does not enable it. Needs `schemaVersion` 3.
 */
export const instructionsFacetSchema = z.strictObject({
  kind: z.literal("instructions"),
  id: facetIdSchema,
  entry: packagePathSchema,
  isolation: z.literal("declarative"),
});
export type InstructionsFacet = z.infer<typeof instructionsFacetSchema>;

/**
 * A source of signals the package describes (`signal-source.ts`): how a delivery arrives, and in `entry` how the host
 * verifies and reads it. Declarative: the host does the receiving or asking and nothing of the package runs, so the
 * source can only yield Signals. `webhook` and `poll` are hosted; a source declaring another mode is accepted and
 * reported as not hosted by this node.
 */
export const signalSourceFacetSchema = z.strictObject({
  kind: z.literal("signal-source"),
  id: facetIdSchema,
  entry: packagePathSchema,
  isolation: z.literal("declarative"),
  ingress: ingressModeSchema,
  /** The origins a `poll` source is asked at: what this facet reaches. A `webhook` source reaches nothing. */
  origins: z.array(z.strictObject({ origin: networkOriginSchema, purpose: z.string().min(1).max(300) })).min(1).max(4).optional(),
});
export type SignalSourceFacet = z.infer<typeof signalSourceFacetSchema>;

export const facetDeclarationSchema = z.discriminatedUnion("kind", [
  uiFacetSchema,
  toolsFacetSchema,
  declarativeFacetSchema,
  nativeFacetSchema,
  instructionsFacetSchema,
  signalSourceFacetSchema,
]);
export type FacetDeclaration = z.infer<typeof facetDeclarationSchema>;

/**
 * The version of the manifest format this file describes.
 *
 * `1` was the widget-only manifest `clark widget` scaffolded before a package could carry anything but widgets. It is
 * still read — a package installed under it keeps working — but only by `normalizeWidgetManifestV1` in core, which
 * presents it in this shape. Nothing writes `1` any more.
 *
 * `3` is `2` plus the `instructions` facet, and is the newest. A host that reads only `2` refuses a `3` manifest as a
 * whole rather than misreading a facet it does not know, so a package declares `3` only when it carries instructions
 * (`packageManifestSchemaVersionFor`), and every other package stays installable on those hosts.
 */
export const PACKAGE_MANIFEST_SCHEMA_VERSION = 3;

/** The canonical manifest versions this build reads; `1` is read only through core's upgrade. */
export const PACKAGE_MANIFEST_SCHEMA_VERSIONS = [2, 3] as const;
export type PackageManifestSchemaVersion = (typeof PACKAGE_MANIFEST_SCHEMA_VERSIONS)[number];

/** The facet kinds that need a newer manifest version than `2`, with the version each needs. */
const FACET_SCHEMA_VERSIONS: Partial<Record<FacetKind, PackageManifestSchemaVersion>> = { instructions: 3 };

/** The lowest manifest version that can carry these facets: what a writer puts in `schemaVersion`. */
export function packageManifestSchemaVersionFor(facets: readonly { kind: FacetKind }[]): PackageManifestSchemaVersion {
  return facets.some((facet) => FACET_SCHEMA_VERSIONS[facet.kind] === 3) ? 3 : 2;
}

/** The most facets one package manifest may declare, counting the ones a reader skips. */
export const MAX_PACKAGE_FACETS = 64;

/**
 * A package id as an author writes it: a plain reverse-DNS name of at least two segments of letters, digits, `-` and `_`,
 * each starting and ending with a letter or digit. Ids are shown to people and put into the sentences they give their
 * agent, so nothing that reads as words of its own (a space, a line break, punctuation) is one.
 *
 * Writers and new installs are held to this. A node still reads, lists and updates a package installed before the rule
 * under its old id (`readPackageManifest`, the directory schema and the generation records accept any).
 */
const PACKAGE_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?)+$/;

export const plainPackageIdSchema = z
  .string()
  .max(160)
  .regex(PACKAGE_ID_PATTERN, {
    error: "must be a reverse-DNS name such as com.example.notes: letters, digits, - and _ in segments joined by dots",
  });

export function isPlainPackageId(id: string): boolean {
  return plainPackageIdSchema.safeParse(id).success;
}

/**
 * The one manifest a ClarkCant package has, at its root as `clarkcant.json`.
 *
 * One identity, one version, one digest for the whole package, while each facet keeps its own execution lane and
 * lifecycle: a UI facet updates without touching a service, a skill reloads without restarting a worker.
 */
export const packageManifestSchema = z.strictObject({
  schemaVersion: z.union([z.literal(2), z.literal(3)]),
  id: plainPackageIdSchema,
  version: semverSchema,
  displayName: z.string().min(1).max(200),
  description: z.string().min(1).max(600),
  /** Host API range the package was built against. */
  hostApi: z
    .strictObject({ min: z.int().nonnegative(), max: z.int().nonnegative() })
    .refine((range) => range.min <= range.max, { error: "hostApi.min must not exceed hostApi.max" }),
  facets: z.array(facetDeclarationSchema).min(1).max(MAX_PACKAGE_FACETS),
  /**
   * What the package would like to be allowed to do. These are requests.
   * The install record stores what was actually granted, which may be narrower.
   */
  requestedCapabilities: z.array(capabilityRefSchema).max(128),
  permissions: z.strictObject({
    /** Exact origins the package may reach. Empty means no network egress. */
    networkOrigins: z.array(networkOriginSchema).max(64),
    filesystem: z
      .array(
        z.strictObject({
          /** Manifest paths are relative and are resolved under a package-private root. */
          path: z.string().min(1).max(300),
          access: z.enum(["read", "write"]),
        }),
      )
      .max(64),
    microphone: z.boolean(),
    camera: z.boolean(),
    /** Declares that load-time code runs. Never auto-approved. */
    lifecycleScripts: z.array(z.string().min(1).max(300)).max(32),
  }),
  platforms: z.array(platformSchema).min(1),
  /**
   * The resource profile the package asks for, by name (`resource-profiles.ts`). A request: the host decides what it
   * grants, and a package that asks for nothing runs as `interactive-light`.
   */
  resources: resourceRequestSchema.optional(),
  /** Declared by the publisher; verified against the actual artifact, never trusted alone. */
  publisher: z
    .strictObject({
      id: z.string().min(1).max(200),
      sourceUrl: z.string().min(1).max(500),
      license: z.string().min(1).max(120),
      signature: z.string().min(1).max(400).optional(),
    })
    .optional(),
  dependencies: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(160),
        /** Exact version. A range would make the install unreproducible. */
        version: semverSchema,
      }),
    )
    .max(256)
    .default([]),
});
export type PackageManifest = z.infer<typeof packageManifestSchema>;

/** The manifest as a node reads one: the id of a package made before ids were restricted is kept. */
const readableManifestSchema = packageManifestSchema.extend({ id: z.string().min(1).max(160) });

/**
 * A facet kind a reader may skip: a lowercase name, as every kind so far is. A kind that is not one (empty, spaced,
 * very long, or in another case, such as `UI` or `Tools`) is not a newer kind but a broken facet, so it stays in the
 * list and the schema refuses it, rather than a mistyped facet being installed without as if it were a version gap.
 */
const SKIPPABLE_FACET_KIND = /^[a-z][a-z0-9-]{0,63}$/;
const KNOWN_FACET_KINDS: readonly string[] = facetKindSchema.options;
/**
 * Kinds that are not newer kinds but older names: `widget` is what a `schemaVersion: 1` manifest calls a `ui` facet.
 * One inside a later manifest is a mistake an update would never fix, so it is refused with what to write instead.
 */
const RETIRED_FACET_KINDS: Readonly<Record<string, string>> = {
  widget: 'kind "widget" is the schemaVersion 1 name of a ui facet; a schemaVersion 2 or 3 manifest names it "ui"',
};

/** Whether `kind` names a facet kind this build does not know, which a reader skips rather than refuses. */
export function isUnknownFacetKind(kind: unknown): kind is string {
  return (
    typeof kind === "string" &&
    SKIPPABLE_FACET_KIND.test(kind) &&
    !KNOWN_FACET_KINDS.includes(kind) &&
    !Object.hasOwn(RETIRED_FACET_KINDS, kind)
  );
}

/**
 * A facet an install left out because the installing host did not know its kind, as the generation records it: the
 * kind, and the id and lane when the facet stated valid ones. Kept so a later host that does understand the kind can
 * tell that nobody consented to that facet, and keeps it inert for this generation (`withoutFacetsSkippedAtInstall`).
 */
export const recordedSkippedFacetSchema = z.strictObject({
  kind: z.string().regex(SKIPPABLE_FACET_KIND),
  id: facetIdSchema.optional(),
  isolation: isolationClassSchema.optional(),
});
export type RecordedSkippedFacet = z.infer<typeof recordedSkippedFacetSchema>;

/** What a generation records of the facets a reader skipped: everything but their position in the file. */
export function recordSkippedFacets(skipped: readonly SkippedFacet[]): RecordedSkippedFacet[] {
  return skipped.map((facet) => ({
    kind: facet.kind,
    ...(facet.id === undefined ? {} : { id: facet.id }),
    ...(facet.isolation === undefined ? {} : { isolation: facet.isolation }),
  }));
}

/**
 * The lane a skipped facet counts in: the one it declares, or the strongest when it declares none this build knows.
 * A facet nobody here can read is never assumed to be weaker than it might be.
 */
export function skippedFacetLane(facet: { isolation?: IsolationClass | undefined }): IsolationClass {
  return facet.isolation ?? "trusted-native";
}

/**
 * Whether a facet was skipped when its generation was installed, so it stays inert for that generation: matched by
 * kind (every facet of a kind the installing host did not know was skipped) or by id (the same facet, should a later
 * reading give it another kind).
 */
export function wasSkippedAtInstall(
  facet: { kind: string; id: string },
  recorded: readonly RecordedSkippedFacet[] | undefined,
): boolean {
  return recorded?.some((skipped) => skipped.kind === facet.kind || (skipped.id !== undefined && skipped.id === facet.id)) === true;
}

/**
 * A manifest without the facets its generation's install skipped (`PackageGeneration.skippedFacets`).
 *
 * The person consented to what the installing host could read. A facet it skipped was never shown, counted in the
 * reach the person saw, or bound into that consent, so a host that understands its kind later still does not run,
 * show or grant it for this generation: only an install or upgrade on a host that understands it, under a fresh
 * consent, does. Every reader of an installed package goes through this, so no consumer can act on such a facet. The one
 * exception is uninstall's connection revoke, which only takes access away.
 */
export function withoutFacetsSkippedAtInstall<M extends { facets: readonly { kind: string; id: string }[] }>(
  manifest: M,
  recorded: readonly RecordedSkippedFacet[] | undefined,
): M {
  if (recorded === undefined || recorded.length === 0) return manifest;
  return { ...manifest, facets: manifest.facets.filter((facet) => !wasSkippedAtInstall(facet, recorded)) };
}

/**
 * The facets of a manifest that a generation's install skipped and this build both knows and loads, so turning them on
 * would do something. A kind still unknown, or one no host loads yet (`UNLOADED_FACET_KINDS`), is not offered.
 */
export function facetsNowUnderstood<F extends { kind: string; id: string }>(
  facets: readonly F[],
  recorded: readonly RecordedSkippedFacet[],
): F[] {
  const unloaded: readonly string[] = UNLOADED_FACET_KINDS;
  return facets.filter(
    (facet) => KNOWN_FACET_KINDS.includes(facet.kind) && !unloaded.includes(facet.kind) && wasSkippedAtInstall(facet, recorded),
  );
}

/**
 * A generation's record of skipped facets that is there but cannot be read. Nobody can tell which facets it held back,
 * so a reader holds back the whole package rather than run a facet the person never consented to.
 */
export const UNREADABLE_SKIPPED_FACETS = "unreadable";
export type SkippedFacetsRecord = readonly RecordedSkippedFacet[] | typeof UNREADABLE_SKIPPED_FACETS;

/** A generation's `skippedFacets` as stored: absent is nothing skipped, anything that does not parse is unreadable. */
export function readSkippedFacetsRecord(value: unknown): RecordedSkippedFacet[] | typeof UNREADABLE_SKIPPED_FACETS {
  if (value === undefined) return [];
  const read = z.array(recordedSkippedFacetSchema).max(MAX_PACKAGE_FACETS).safeParse(value);
  return read.success ? read.data : UNREADABLE_SKIPPED_FACETS;
}

/** The lanes a record counts in; an unreadable one counts as the strongest, since it may hold anything. */
export function skippedFacetsRecordLanes(record: SkippedFacetsRecord): IsolationClass[] {
  return record === UNREADABLE_SKIPPED_FACETS ? ["trusted-native"] : record.map(skippedFacetLane);
}

/**
 * A facet a reader left out because this build does not know its kind: declared, but not understood here. Only what
 * can be shown as written is carried (the kind, an id that is a valid facet id, a known isolation class); the rest of
 * the facet is never read, so nothing in it reaches a consumer.
 */
export interface SkippedFacet {
  /** Its position in the manifest's `facets` list. */
  index: number;
  kind: string;
  id?: string;
  isolation?: IsolationClass;
}

/** One line for a skipped facet, as a reader's report says it. */
export function describeSkippedFacet(facet: SkippedFacet): string {
  return `facet ${facet.id ?? `#${String(facet.index)}`}: kind "${facet.kind}" is declared but not understood by this version of ClarkCant, so it is skipped`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read a package manifest the way a host reads one: tolerant of facet kinds it does not know, strict about everything
 * it does.
 *
 * A new facet kind is a new part a package can carry, and a host that does not know it can still run the parts it
 * does. So a facet whose `kind` is a plain name outside `facetKindSchema` is left out of the manifest and reported in
 * `skippedFacets`. It is never passed on, so no consumer (installer, directory, service host, consent) sees a value
 * nobody validated, and it grants nothing: what a host runs, shows and grants comes only from the facets it read.
 *
 * Everything else is held to `packageManifestSchema`, apart from the id: a known kind with a bad body, an unknown
 * top-level field, an unknown field inside a known facet, and a `schemaVersion` this build does not read all refuse the
 * manifest. A manifest whose facets are all skipped is refused too, since this host would have nothing of it to run.
 *
 * Writers stay strict: `packageManifestSchema` itself still refuses an unknown kind and an id that is not a plain name
 * (`plainPackageIdSchema`), and the author's tools fail on either.
 */
export function readPackageManifest(
  candidate: unknown,
): { success: true; data: PackageManifest; skippedFacets: SkippedFacet[] } | { success: false; error: z.ZodError } {
  const facets = isPlainRecord(candidate) ? candidate["facets"] : undefined;
  // Bounded before anything is skipped, so the limit counts every facet the file declares.
  if (!isPlainRecord(candidate) || !Array.isArray(facets) || facets.length > MAX_PACKAGE_FACETS) {
    const result = readableManifestSchema.safeParse(candidate);
    return result.success ? { success: true, data: result.data, skippedFacets: [] } : { success: false, error: result.error };
  }
  const known: unknown[] = [];
  /** Each kept facet's position in the file, so a problem names the facet the author wrote. */
  const positions: number[] = [];
  const skippedFacets: SkippedFacet[] = [];
  for (const [index, facet] of facets.entries()) {
    const kind = isPlainRecord(facet) ? facet["kind"] : undefined;
    const retired = typeof kind === "string" && Object.hasOwn(RETIRED_FACET_KINDS, kind) ? RETIRED_FACET_KINDS[kind] : undefined;
    if (retired !== undefined) {
      return {
        success: false,
        error: new z.ZodError([{ code: "custom", path: ["facets", index, "kind"], message: retired, input: kind }]),
      };
    }
    if (!isPlainRecord(facet) || !isUnknownFacetKind(kind)) {
      known.push(facet);
      positions.push(index);
      continue;
    }
    const id = facetIdSchema.safeParse(facet["id"]);
    const isolation = isolationClassSchema.safeParse(facet["isolation"]);
    skippedFacets.push({
      index,
      kind,
      ...(id.success ? { id: id.data } : {}),
      ...(isolation.success ? { isolation: isolation.data } : {}),
    });
  }
  if (skippedFacets.length > 0 && known.length === 0) {
    const kinds = [...new Set(skippedFacets.map((facet) => facet.kind))].join(", ");
    return {
      success: false,
      error: new z.ZodError([
        {
          code: "custom",
          path: ["facets"],
          message: `declares no facet kind this version of ClarkCant understands (${kinds}); update ClarkCant`,
          input: facets,
        },
      ]),
    };
  }
  /*
   * A skipped facet's id is still an id in this package: one that repeats another facet's would make the manifest
   * unreadable to a host that understands both, which would then drop the whole package. Refused here instead.
   */
  const knownIds = new Set(known.map((facet) => (isPlainRecord(facet) ? facet["id"] : undefined)).filter((id) => typeof id === "string"));
  const seenSkippedIds = new Set<string>();
  for (const skipped of skippedFacets) {
    if (skipped.id === undefined) continue;
    if (knownIds.has(skipped.id) || seenSkippedIds.has(skipped.id)) {
      return {
        success: false,
        error: new z.ZodError([
          {
            code: "custom",
            path: ["facets", skipped.index, "id"],
            message: `facet id "${skipped.id}" is declared more than once; every facet needs its own id`,
            input: skipped.id,
          },
        ]),
      };
    }
    seenSkippedIds.add(skipped.id);
  }
  const result = readableManifestSchema.safeParse({ ...candidate, facets: known });
  if (result.success) return { success: true, data: result.data, skippedFacets };
  if (skippedFacets.length === 0) return { success: false, error: result.error };
  const issues = result.error.issues.map((issue) => {
    const [field, at, ...rest] = issue.path;
    return field === "facets" && typeof at === "number" ? { ...issue, path: ["facets", positions[at] ?? at, ...rest] } : issue;
  });
  return { success: false, error: new z.ZodError(issues) };
}

/**
 * What the shape cannot say about a manifest: rules that relate one field to another.
 *
 * Kept apart from the schema so a reader can report every problem at once, with the field named, rather than stop at
 * the first refinement that failed. Empty means the manifest is coherent; it still grants nothing.
 */
/** The first segments of the capability refs the node registers itself; a package's capabilities never start with one. */
export const RESERVED_CAPABILITY_NAMESPACES: readonly string[] = ["canvas", "clarkcant", "dev", "mcp", "project"];

/** The shape of a package id its capability refs can be named under: the ref pattern without the `name@n` tail. */
const CAPABILITY_NAMESPACE_PATTERN = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*)+$/;

export function manifestProblems(manifest: PackageManifest): string[] {
  const problems: string[] = [];

  for (const facet of manifest.facets) {
    const needs = FACET_SCHEMA_VERSIONS[facet.kind];
    if (needs !== undefined && manifest.schemaVersion < needs) {
      problems.push(`facet ${facet.id}: an ${facet.kind} facet needs "schemaVersion": ${String(needs)}`);
    }
  }
  // One rules file per package: every instructions facet is matched against every touched path on every ask, so more
  // than one would multiply that work without adding anything one file cannot say.
  const instructionFacets = manifest.facets.filter((facet) => facet.kind === "instructions");
  if (instructionFacets.length > 1) {
    problems.push(`facets: a package may declare at most one instructions facet; this one declares ${String(instructionFacets.length)} (${instructionFacets.map((facet) => facet.id).join(", ")})`);
  }

  // A source's topics are `package.<package id>.<facet id>.<event>`, so both parts have to fit in a topic. The last two
  // segments are one word each, which is what keeps one package's topics from reading as another's.
  for (const facet of manifest.facets) {
    if (facet.kind !== "signal-source") continue;
    if (!CAPABILITY_NAMESPACE_PATTERN.test(manifest.id)) {
      problems.push(`id: ${manifest.id} must be a lowercase reverse-DNS name to carry a signal source`);
    }
    if (!SIGNAL_SOURCE_SEGMENT.test(facet.id)) {
      problems.push(`facet ${facet.id}: a signal source's id is one lower-case word of at most 32 letters, digits, - and _`);
    }
    if (`package.${manifest.id}.${facet.id}.`.length > 88) {
      problems.push(`facet ${facet.id}: the package id and the facet id together are too long to name a topic`);
    }
  }

  const ids = manifest.facets.map((facet) => facet.id);
  for (const id of new Set(ids)) {
    if (ids.filter((candidate) => candidate === id).length > 1) problems.push(`facets: id "${id}" is declared twice`);
  }

  for (const facet of manifest.facets) {
    const paths = facet.kind === "ui" ? [facet.entry, facet.definition] : [facet.entry];
    for (const path of paths) {
      // A drive letter is checked before the URL shape, which `C:` also matches.
      if (/^[a-z]:/i.test(path) || path.startsWith("/") || path.startsWith("\\") || path.split(/[\\/]/).includes("..")) {
        problems.push(`facet ${facet.id}: ${path} escapes the package root`);
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
        problems.push(`facet ${facet.id}: ${path} is a URL; a facet's files must be inside the package`);
      }
    }
  }

  /*
   * A package that provides capabilities names them under its own id, so the id has to be one that cannot collide with
   * a name the node already gives out: a reverse-DNS id of at least two segments, outside the namespaces the node's own
   * capabilities use. Without that, a package with the id `project` could declare `project.code.change@1`.
   */
  if (manifest.facets.some((facet) => facet.kind === "tools")) {
    if (!CAPABILITY_NAMESPACE_PATTERN.test(manifest.id)) {
      problems.push(
        `id: ${manifest.id} must be a reverse-DNS name of at least two lowercase segments, such as com.example.notes, to provide capabilities`,
      );
    } else if (RESERVED_CAPABILITY_NAMESPACES.includes(manifest.id.split(".")[0] ?? "")) {
      problems.push(`id: ${manifest.id} is under ${manifest.id.split(".")[0] ?? ""}, which the node's own capabilities use`);
    }
  }

  for (const facet of manifest.facets) {
    if (facet.kind !== "ui" || facet.browserTokens === undefined) continue;
    for (const problem of browserTokensProblems(facet.browserTokens)) problems.push(`facet ${facet.id}: browserTokens ${problem}`);
  }

  // One account per package: two facets each connecting would be two accounts a person could not tell apart in Settings.
  if (manifest.facets.filter((facet) => facet.kind === "tools" && facet.connection !== undefined).length > 1) {
    problems.push("facets: a package declares at most one connection");
  }

  const refs = new Set<string>();
  for (const facet of manifest.facets) {
    if (facet.kind !== "tools") continue;
    const tools = new Set<string>();
    for (const capability of facet.capabilities) {
      /*
       * A package names capabilities in its own namespace only. Without this, a package could declare
       * `google.calendar.events.delete@1` and sit in the registry under a name users and policies already trust.
       */
      if (!capability.ref.startsWith(`${manifest.id}.`)) {
        problems.push(`facet ${facet.id}: capability ${capability.ref} must be named under the package id, as ${manifest.id}.<name>@<n>`);
      }
      if (refs.has(capability.ref)) problems.push(`facet ${facet.id}: capability ${capability.ref} is declared twice`);
      refs.add(capability.ref);
      if (tools.has(capability.tool)) problems.push(`facet ${facet.id}: tool ${capability.tool} is declared twice`);
      tools.add(capability.tool);
    }
    if (facet.egress !== undefined) {
      for (const problem of serviceEgressProblems(facet.egress)) problems.push(`facet ${facet.id}: egress ${problem}`);
    }
    const connection = facet.connection;
    if (connection !== undefined) {
      for (const problem of serviceConnectionProblems(connection)) problems.push(`facet ${facet.id}: connection ${problem}`);
      // One origin, one credential: an endpoint the connection's token goes to cannot also carry an egress secret.
      for (const entry of facet.egress?.origins ?? []) {
        if (connection.endpoints.includes(entry.origin)) {
          problems.push(`facet ${facet.id}: ${entry.origin} is both an egress origin and a connection endpoint`);
        }
      }
    }
    const declared = new Set(connection?.scopes.map((entry) => entry.scope) ?? []);
    for (const capability of facet.capabilities) {
      for (const scope of capability.requiredScopes ?? []) {
        if (connection === undefined) {
          problems.push(`facet ${facet.id}: capability ${capability.ref} requires scope ${scope}, but the facet declares no connection`);
        } else if (!declared.has(scope)) {
          problems.push(`facet ${facet.id}: capability ${capability.ref} requires scope ${scope}, which the connection does not request`);
        }
      }
    }
  }

  return problems;
}

/* ------------------------------------------------------------------ *
 * Install plan
 * ------------------------------------------------------------------ */

export const installCandidateSchema = z.strictObject({
  id: z.string().min(1).max(160),
  version: semverSchema,
  /** Where the artifact will come from, resolved to an exact URL. */
  artifactUrl: z.string().min(1).max(1000),
  digest: z.string().min(1).max(120),
  /** Why this candidate was chosen over the others, including the source. */
  rationale: z.string().min(1).max(1000),
  /**
   * Trust tier the resolver assigned. Ordered strongest first, and the UI shows
   * which one applied so "found on the internet" is never dressed up as
   * "first-party".
   */
  sourceTier: z.enum([
    "already-installed",
    "first-party-recipe",
    "curated-registry",
    "public-research",
    "built-in-workspace",
  ]),
});

/* ------------------------------------------------------------------ *
 * Frozen build input
 * ------------------------------------------------------------------ */

/**
 * Which kind of source a pin came from.
 *
 * The three do not resolve the same way and are not interchangeable: an npm version is a registry entry, a git ref
 * is a commit in somebody else's repository, and a local path is bytes on this machine that no registry ever saw.
 */
export const dependencyProvenanceSchema = z.enum(["npm", "git", "local"]);
export type DependencyProvenance = z.infer<typeof dependencyProvenanceSchema>;

/**
 * One artifact, pinned to an exact version and an integrity.
 *
 * `resolvedFrom` is where the bytes come from, in the vocabulary of the source that resolved them:
 * `npm:<name>@<version>`, `git:<url>#<ref>`, `local:<path>`. Recorded rather than derived from the version, because
 * a closure that flattened the three into one version number would make a registry tarball and a checkout on this
 * machine look like the same claim.
 */
export const pinnedArtifactSchema = z.strictObject({
  name: z.string().min(1).max(160),
  version: semverSchema,
  integrity: z.string().min(1).max(120),
  resolvedFrom: z.string().min(1).max(400),
});
export type PinnedArtifact = z.infer<typeof pinnedArtifactSchema>;

/**
 * How much of the build input a lock covers.
 *
 * `artifact-only` exists so that a partial resolution is representable without being mistakable for a frozen tree:
 * a build has to refuse it rather than read it as "the dependencies are pinned".
 */
export const dependencyLockCoverageSchema = z.enum(["artifact-only", "artifact-and-dependencies"]);
export type DependencyLockCoverage = z.infer<typeof dependencyLockCoverageSchema>;

/**
 * The frozen build input a plan and its generation carry.
 *
 * Bound to consent alongside the plan digest, and separate from it: the plan digest answers "is this the plan that
 * was approved", this answers "is this the closure that was approved". A build reads the artifact the reference
 * names and never the package manager's own metadata.
 */
export const dependencyLockBindingSchema = z.strictObject({
  lockRef: z.string().min(1).max(300),
  lockDigest: z.string().min(1).max(120),
  coverage: dependencyLockCoverageSchema,
  dependencies: z.array(pinnedArtifactSchema).max(256),
});
export type DependencyLockBinding = z.infer<typeof dependencyLockBindingSchema>;

/**
 * What moved between two pinned sets, in lines that name the artifact rather than the field.
 *
 * Grouped by name and compared version by version inside the name, because one pin per name is not what the
 * comparison is about: keyed by name alone, a consent that covered `[left-pad@1.2.5, left-pad@1.3.0]` and a
 * closure holding only `[left-pad@1.3.0]` collapsed to one entry each and compared equal.
 *
 * "the lock changed" is not actionable; "left-pad resolved to 1.3.0 (sha256:…) but consent covered 1.2.0
 * (sha256:…)" is, and it is the sentence somebody has to act on when a build refuses to start.
 */
export function dependencyDrift(
  consented: readonly PinnedArtifact[],
  current: readonly PinnedArtifact[],
): string[] {
  const differences: string[] = [];
  const names = [...new Set([...consented, ...current].map((pin) => pin.name))].sort();

  for (const name of names) {
    const before = uniquePins(consented.filter((pin) => pin.name === name));
    const after = uniquePins(current.filter((pin) => pin.name === name));

    if (before.length === 0) {
      for (const pin of after) {
        differences.push(`dependency "${name}" resolved to ${pin.version} and was not in the consented closure`);
      }
      continue;
    }
    if (after.length === 0) {
      for (const pin of before) {
        differences.push(`dependency "${name}" was pinned at ${pin.version} and is no longer in the closure`);
      }
      continue;
    }

    const beforeVersions = [...new Set(before.map((pin) => pin.version))].sort();
    const afterVersions = [...new Set(after.map((pin) => pin.version))].sort();
    if (beforeVersions.join(",") !== afterVersions.join(",")) {
      differences.push(
        `dependency "${name}" resolved to ${versionsNamed(after, afterVersions)} but consent covered ${versionsNamed(before, beforeVersions)}`,
      );
    }

    for (const pinned of before) {
      // A version the closure no longer holds is already named by the line above; only one that is still there can
      // be compared further.
      const now = after.find((candidate) => candidate.version === pinned.version);
      if (now === undefined) continue;
      if (now.integrity !== pinned.integrity) {
        differences.push(
          `dependency "${name}" resolved to ${now.version} (${now.integrity}) but consent covered ${pinned.version} (${pinned.integrity})`,
        );
        continue;
      }
      if (now.resolvedFrom !== pinned.resolvedFrom) {
        differences.push(`dependency "${name}" now comes from ${now.resolvedFrom}, not ${pinned.resolvedFrom}`);
      }
    }
  }

  return differences;
}

/** The distinct pins in one name's rows, so a duplicated row is compared once rather than reported twice. */
function uniquePins(pins: readonly PinnedArtifact[]): PinnedArtifact[] {
  const seen = new Map<string, PinnedArtifact>();
  for (const pin of pins) seen.set(`${pin.version}\u0000${pin.integrity}\u0000${pin.resolvedFrom}`, pin);
  return [...seen.values()];
}

/** One version prints with its integrity, because that is what a decision needs; several are listed by version. */
function versionsNamed(pins: readonly PinnedArtifact[], versions: readonly string[]): string {
  if (versions.length === 1) {
    const only = pins.find((pin) => pin.version === versions[0]);
    if (only !== undefined) return `${only.version} (${only.integrity})`;
  }
  return versions.join(", ");
}

/** The plan's dependency rows as pins, so the comparison above is one implementation rather than two. */
export function pinnedFromPlan(plan: InstallPlan): PinnedArtifact[] {
  return plan.resolvedDependencies.map((dependency) => ({
    name: dependency.id,
    version: dependency.version,
    integrity: dependency.digest,
    resolvedFrom: dependency.resolvedFrom,
  }));
}

/**
 * Whether a plan already on this node froze the same build input as the one in front of it.
 *
 * Named lines rather than booleans, because the caller has to tell a person which dependency moved. A lock that was
 * present on one side and absent on the other is a difference too: a plan consented with a frozen closure must not
 * be joined by a resolution that froze nothing.
 */
export function lockDriftBetween(consented: InstallPlan, current: InstallPlan): string[] {
  const differences: string[] = [];
  if (consented.lockRef !== current.lockRef) {
    differences.push(
      `the frozen build input was ${consented.lockRef ?? "not resolved"} and is now ${current.lockRef ?? "not resolved"}`,
    );
  }
  if (consented.lockCoverage !== current.lockCoverage) {
    differences.push(
      `the lock covered ${consented.lockCoverage ?? "nothing"} and now covers ${current.lockCoverage ?? "nothing"}`,
    );
  }
  if (consented.lockDigest !== current.lockDigest && consented.lockRef === current.lockRef) {
    differences.push(
      `the lock digest changed from ${consented.lockDigest ?? "none"} to ${current.lockDigest ?? "none"}`,
    );
  }
  differences.push(...dependencyDrift(pinnedFromPlan(consented), pinnedFromPlan(current)));
  return differences;
}

/**
 * Whether a plan was recorded before this node froze a build input.
 *
 * A plan written before that existed carries no reference, no digest and no coverage, because there was nothing to
 * record. Compared with a plan that does carry one it looks like drift — `lockCoverage` moved from "nothing" to a
 * coverage — but nothing moved: the comparison has one side missing. The refusal is the same either way, and this
 * exists so the sentence a person reads can name the real cause instead of sending them to review a closure that
 * was never recorded.
 */
export function planPredatesFrozenBuildInput(plan: InstallPlan): boolean {
  return plan.lockRef === undefined && plan.lockDigest === undefined && plan.lockCoverage === undefined;
}

export const installPlanSchema = z
  .strictObject({
    planId: z.string().min(1).max(128),
  ownerPrincipalId: principalIdSchema,
  /** One plan per (capability, node): two tasks needing the same pack share it. */
  requirementKey: z.string().min(1).max(300),
  requestedCapabilityRefs: z.array(capabilityRefSchema).min(1).max(64),
  candidate: installCandidateSchema,
  resolvedDependencies: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(160),
        version: semverSchema,
        digest: z.string().min(1).max(120),
        /** Where these bytes come from; see `pinnedArtifactSchema` for why the three kinds are kept apart. */
        resolvedFrom: z.string().min(1).max(400),
      }),
    )
    .max(256),
  targetNodeId: z.string().min(1).max(128),
  /** Grants the package will receive if activated. Narrower than requested. */
  grantedCapabilities: z.array(capabilityRefSchema).max(128),
  /** Effects the package may perform, derived from its granted capabilities. */
  effectCategories: z.array(effectCategorySchema).max(16),
  /** Data recipients, so the user can see where data would go. */
  dataRecipients: z.array(z.string().min(1).max(300)).max(64),
  estimatedResources: z
    .strictObject({
      downloadBytes: z.int().nonnegative().optional(),
      diskBytes: z.int().nonnegative().optional(),
      memoryBytes: z.int().nonnegative().optional(),
    })
    .optional(),
  /**
   * SHA-256 over the canonical JSON of the plan body. Consent is bound to this
   * digest, so changing source, version, node, or grants invalidates the
   * approval rather than silently reusing it (acceptance tests T21).
   */
  planDigest: z.string().min(1).max(120),
  /** Isolation the supervisor will actually apply per facet. */
  isolationPlan: z.array(
    z.strictObject({ facetKind: facetKindSchema, isolation: isolationClassSchema }),
  ),
  /**
   * The frozen build input this plan was consented to, when one was resolved.
   *
   * Absent means "no closure was frozen", which is a state a plan may honestly be in and is not the same as an
   * empty closure: a build refuses a plan without the three fields below rather than resolving one itself.
   */
  lockRef: z.string().min(1).max(300).optional(),
  lockDigest: z.string().min(1).max(120).optional(),
  lockCoverage: dependencyLockCoverageSchema.optional(),
  createdAt: instantSchema,
  expiresAt: instantSchema,
})
  /*
   * A lock reference without a digest, or a digest without what it covers, describes nothing a build could check.
   * The three travel together or not at all.
   */
  .refine(
    (plan) =>
      (plan.lockRef === undefined) === (plan.lockDigest === undefined) &&
      (plan.lockRef === undefined) === (plan.lockCoverage === undefined),
    { error: "a plan's lockRef, lockDigest and lockCoverage are present together or absent together" },
  );
export type InstallPlan = z.infer<typeof installPlanSchema>;

/**
 * Facts that, when changed, invalidate a prior consent.
 *
 * Consent to "install version 1.2.0 from this URL on this node with these
 * grants" is meaningless if any one of those moved. Comparing the tuple is
 * cheaper and more auditable than re-deriving it.
 */
export function consentStillValid(
  consented: InstallPlan,
  current: InstallPlan,
): { valid: true } | { valid: false; changed: string[]; detail: string[] } {
  const changed: string[] = [];
  if (consented.candidate.artifactUrl !== current.candidate.artifactUrl) changed.push("artifactUrl");
  if (consented.candidate.digest !== current.candidate.digest) changed.push("digest");
  if (consented.candidate.version !== current.candidate.version) changed.push("version");
  if (consented.targetNodeId !== current.targetNodeId) changed.push("targetNodeId");
  if (consented.planDigest !== current.planDigest) changed.push("planDigest");
  if (consented.lockRef !== current.lockRef) changed.push("lockRef");
  if (consented.lockDigest !== current.lockDigest) changed.push("lockDigest");
  if (consented.lockCoverage !== current.lockCoverage) changed.push("lockCoverage");
  if (
    consented.grantedCapabilities.slice().sort().join(",") !==
    current.grantedCapabilities.slice().sort().join(",")
  ) {
    changed.push("grantedCapabilities");
  }
  /*
   * The dependency lines are computed from the pins rather than from a joined string, so the refusal can name the
   * dependency that moved. "resolvedDependencies changed" is a field; "left-pad resolved to 1.3.0 but consent
   * covered 1.2.0" is the sentence somebody can act on.
   */
  const lockLines = lockDriftBetween(consented, current);
  if (lockLines.some((line) => line.startsWith("dependency "))) changed.push("resolvedDependencies");
  return changed.length === 0 ? { valid: true } : { valid: false, changed, detail: lockLines };
}

/* ------------------------------------------------------------------ *
 * Lifecycle
 * ------------------------------------------------------------------ */

export const installStateSchema = z.enum([
  "discovered",
  "proposed",
  "consented",
  "declined",
  "staging",
  "validating",
  "waiting_auth",
  "ready_to_activate",
  "draining",
  "activating",
  "healthchecking",
  "active",
  "continuation_ready",
  "rolling_back",
  "failed",
  "cancelled",
  /**
   * The plan finished and the generation it activated is no longer the one running: it was uninstalled, or another
   * version replaced it. Kept as the record of that install, and no longer what a new install of the same version joins.
   */
  "retired",
]);
export type InstallState = z.infer<typeof installStateSchema>;

const INSTALL_TRANSITIONS: Record<InstallState, readonly InstallState[]> = {
  discovered: ["proposed", "cancelled"],
  proposed: ["consented", "declined", "cancelled"],
  consented: ["staging", "cancelled"],
  staging: ["validating", "failed", "cancelled"],
  validating: ["waiting_auth", "ready_to_activate", "failed", "cancelled"],
  waiting_auth: ["validating", "failed", "cancelled"],
  ready_to_activate: ["draining", "cancelled"],
  draining: ["activating", "failed", "cancelled"],
  activating: ["healthchecking", "rolling_back", "failed"],
  healthchecking: ["active", "rolling_back", "failed"],
  active: ["continuation_ready", "rolling_back", "retired"],
  continuation_ready: ["rolling_back", "retired"],
  rolling_back: ["failed"],
  declined: ["proposed"],
  failed: ["staging"],
  cancelled: [],
  retired: [],
};

export function canTransitionInstall(from: InstallState, to: InstallState): boolean {
  return INSTALL_TRANSITIONS[from].includes(to);
}

export function legalInstallTargets(from: InstallState): InstallState[] {
  return [...INSTALL_TRANSITIONS[from]];
}

/**
 * Whether a package that failed at this stage left the previous generation
 * usable. Failure during `staging`/`validating`/`waiting_auth` never touched the
 * active generation, and even `activating`/`healthchecking` must roll back to
 * the generation that was serving before (acceptance test T26).
 */
export function previousGenerationSurvives(failedAt: InstallState): boolean {
  return (
    failedAt === "staging" ||
    failedAt === "validating" ||
    failedAt === "waiting_auth" ||
    failedAt === "draining" ||
    failedAt === "activating" ||
    failedAt === "healthchecking" ||
    failedAt === "rolling_back"
  );
}

/* ------------------------------------------------------------------ *
 * Generations
 * ------------------------------------------------------------------ */

/**
 * The kinds of source a node's directory is composed from: the person's own index file (`CC_DIRECTORY_INDEX`), a
 * marketplace or catalog feed they configured, the packages that ship with the app, and the official ClarkCant
 * Marketplace — plus the node's own widget dev sessions, which list the builds of the folders being developed on it.
 * Every one of them is discovery data, never authority; the kind says where a listing came from, not how far it is
 * trusted.
 */
export const directorySourceKindSchema = z.enum(["local-file", "official-marketplace", "custom-marketplace", "bundled", "widget-dev"]);
export type DirectorySourceKind = z.infer<typeof directorySourceKindSchema>;

/**
 * Which directory source a listing came from: its id on the node (`local`, `official`, `bundled`, `widget-dev`, or `custom-<hash of
 * the feed address>`, so two feeds never share one), its kind, and the name a person recognises (the index file's path,
 * or the feed's host and path without its query).
 */
export const directorySourceRefSchema = z.strictObject({
  id: z.string().min(1).max(120),
  kind: directorySourceKindSchema,
  label: z.string().min(1).max(300),
});
export type DirectorySourceRef = z.infer<typeof directorySourceRefSchema>;

/**
 * Where the files a generation runs were taken from, as its listing named it: a folder on this machine, an npm package
 * by name, or a git repository by its address with any password removed.
 *
 * Installing over a generation, and offering it an update, require the same npm name or git repository: another one is
 * another author's code under this package id. The version and ref may differ, since that is what an update is.
 */
export const packageFetchedFromSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("local") }),
  z.strictObject({ kind: z.literal("npm"), name: z.string().min(1).max(300) }),
  z.strictObject({ kind: z.literal("git"), url: z.string().min(1).max(1000) }),
]);
export type PackageFetchedFrom = z.infer<typeof packageFetchedFromSchema>;

export const packageGenerationSchema = z.strictObject({
  generationId: z.string().min(1).max(200),
  packageId: z.string().min(1).max(160),
  version: semverSchema,
  digest: z.string().min(1).max(120),
  nodeId: z.string().min(1).max(128),
  /**
   * Code generation of the package itself. Bumped whenever facet code changes,
   * which is what forces a worker handoff rather than a resource refresh.
   */
  codeGeneration: z.string().min(1).max(200),
  /**
   * The frozen build input this generation was activated against.
   *
   * Carried on the generation rather than looked up from the plan, because what is running and what was consented to
   * are two different rows: a superseded plan must not be able to change the answer for a live generation.
   */
  lockRef: z.string().min(1).max(300).optional(),
  lockDigest: z.string().min(1).max(120).optional(),
  lockCoverage: dependencyLockCoverageSchema.optional(),
  activatedAt: instantSchema,
  /** A generation stays addressable after replacement so rollback is possible. */
  supersededAt: instantSchema.optional(),
  /** Facets whose refresh scope is limited to the UI — no Pi restart needed. */
  uiOnlyFacets: z.array(z.string().min(1).max(160)).max(64),
  /**
   * The capabilities actually granted to this generation, carried from the consented plan.
   *
   * Requested and granted are recorded as two different facts everywhere else in this file, and a
   * generation is where a widget frame's own broker reads its answer — so the generation carries the
   * narrower one rather than making a caller re-fetch the plan (which may since have been superseded by
   * a different requirement) to find out what was actually approved.
   */
  grantedCapabilities: z.array(capabilityRefSchema).max(128),
  /**
   * The ids of the widgets (`ui` facets) the package declared when this generation was installed.
   *
   * Uninstall and restore find a package's widget instances by these ids, and the package's files are not always on
   * this node by then: a fetched copy can leave the cache, a local folder can move. Recording them here means the
   * answer does not depend on reading those files again. Absent on a generation installed before this was kept.
   *
   * Up to two ids per facet: the facet's own id and, when its definition names a different one (which the reader
   * reports but does not refuse), the definition's, since that is the id an instance records.
   */
  widgetIds: z.array(z.string().min(1).max(160)).max(MAX_PACKAGE_FACETS * 2).optional(),
  /**
   * For a package listed by a path on this machine: the content digest of the copy of its files this generation runs
   * from, kept in the node's package cache under that digest. Everything that reads the installed package reads that
   * copy, so what runs is what was digested at install. Absent for a git or npm install, whose fetched copy is found
   * from its source, and for a local install made before snapshots, which reads its path until it is installed again.
   */
  snapshotDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
  /**
   * The directory source the installed listing came from. An update is offered, and an install over this generation is
   * made without asking which source, only from this same source: another source listing the same package id is a
   * different publisher until the person chooses it. Absent on a generation installed before this was kept.
   */
  directorySource: directorySourceRefSchema.optional(),
  /**
   * The npm name, git repository or folder the installed files were taken from (`packageFetchedFromSchema`). Absent on
   * a generation installed before this was kept; `installedSourceIdentity` then works it out from the install's plan.
   */
  fetchedFrom: packageFetchedFromSchema.optional(),
  /**
   * The facets the install left out because this host did not know their kind. They were not shown, counted in the
   * reach the person saw, or covered by the consent this generation runs under, so they stay inert for this
   * generation on every host, including one that understands their kind later (`withoutFacetsSkippedAtInstall`).
   * Absent when nothing was skipped.
   */
  skippedFacets: z.array(recordedSkippedFacetSchema).max(MAX_PACKAGE_FACETS).optional(),
});
export type PackageGeneration = z.infer<typeof packageGenerationSchema>;

/**
 * Facet kinds a package may declare and install that no host loads yet, so installing them does nothing and every place
 * that shows a package says so. Loading a package's skills or prompts into the agent changes what the agent is told, so
 * it waits for consent rules of its own rather than following the install.
 */
export const UNLOADED_FACET_KINDS = ["skills", "prompts", "setup", "driver", "voice"] as const;
export type UnloadedFacetKind = (typeof UNLOADED_FACET_KINDS)[number];

/** Which of the given facet kinds will not be loaded, each once, in the order above. */
export function unloadedFacetKinds(kinds: readonly unknown[]): UnloadedFacetKind[] {
  return UNLOADED_FACET_KINDS.filter((kind) => kinds.includes(kind));
}

/**
 * What must be refreshed for a given change, derived from the facet classification
 * rather than from whichever reload path is most convenient.
 *
 * Restarting Pi for a CSS change is the failure this function exists to prevent
 * (acceptance test T24).
 */
export function requiredRefreshScope(change: {
  facetKinds: readonly FacetKind[];
  nativeExtensionChanged: boolean;
  skillOrPromptChanged: boolean;
}): "none" | "ui" | "tool-service" | "pi-resources" | "pi-worker" {
  if (change.nativeExtensionChanged) return "pi-worker";
  if (change.skillOrPromptChanged) return "pi-resources";
  const kinds = new Set(change.facetKinds);
  if (kinds.size === 0) return "none";
  if (kinds.has("driver")) return "tool-service";
  if (kinds.has("tools")) return "tool-service";
  if (kinds.has("voice")) return "tool-service";
  if (kinds.has("ui") || kinds.has("themes")) return "ui";
  if (kinds.has("skills") || kinds.has("prompts") || kinds.has("setup")) return "pi-resources";
  return "none";
}
