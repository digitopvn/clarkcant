import { createHash } from "node:crypto";

import {
  capabilityRefSchema,
  lockDriftBetween,
  planPredatesFrozenBuildInput,
  type CapabilityRef,
  type DependencyLockBinding,
  type DirectoryEntry,
  type DirectorySourceRef,
  type EffectCategory,
  type FacetKind,
  type InstallPlan,
  type InstallState,
  type Instant,
  type IsolationClass,
  type PackageSource,
  type Platform,
  type RecordedSkippedFacet,
} from "@clarkcant/contracts";

import {
  activateGeneration,
  advanceInstall,
  getPlan,
  joinOrCreatePlan,
  recordConsent,
  rollbackGeneration,
  type InstallDeps,
} from "./install-lifecycle.ts";
import { redactCredentials } from "./package-fetch.ts";
import type { InstalledSourceIdentity } from "./package-source-identity.ts";
import type { InstanceOwnership } from "./package-lifecycle.ts";
import { artifactMatchesPlan, resolvePackageSource, type SourceRefusal } from "./package-sources.ts";
import type { WidgetClaimConflict } from "./widget-claims.ts";

/**
 * Installing from a source.
 *
 * This is the phase's whole claim in one function: a marketplace is a **source resolver**, and everything after
 * resolution is the install supervisor that already existed. There is no second install path, no second digest
 * check, and no way to reach `active` without consent, staging, validation, a healthcheck and a generation.
 *
 * The order matters and is the point:
 *
 * 1. Resolve to an exact artifact. A branch, a range, a missing digest or a foreign host API stops here.
 * 2. Plan, and consent to the plan by digest — so what the user approved is the thing that gets installed.
 * 3. Stage, validate, drain, activate, healthcheck. Every step is a state transition the supervisor already
 *    enforces, and an illegal one is reported rather than skipped.
 * 4. On a failed healthcheck, roll back — and if the failure came too late for an automatic rollback, say so
 *    rather than pretending the previous generation is still there.
 */

export interface InstallFromSourceInput {
  source: PackageSource;
  directory?: readonly DirectoryEntry[];
  hostApi: number;
  platform: Platform;
  /** Required for a local source: the digest the caller computed from the package directory. */
  localDigest?: string;
  ownerPrincipalId: string;
  /** One plan per requirement and node, so two tasks needing the same pack share it. */
  requirementKey: string;
  requestedCapabilityRefs: readonly string[];
  grantedCapabilities: readonly string[];
  isolationPlan: readonly { facetKind: FacetKind; isolation: IsolationClass }[];
  effectCategories?: readonly EffectCategory[];
  dataRecipients?: readonly string[];
  /** Distinguishes one code generation from the next; the caller owns what it means. */
  codeGeneration: string;
  /** Run after activation is staged, and before the generation becomes active. */
  healthcheck: () => boolean;
  expiresAt: Instant;
  /**
   * The frozen dependency closure this install was resolved against, before anything is staged.
   *
   * Absent means no closure was resolved — which is a state this node can honestly be in for a package it has not
   * downloaded, and is not the same as an empty closure. A build refuses a plan without one rather than resolving
   * the closure itself, so "no lock" stays visible instead of becoming "resolved at build time".
   */
  dependencyLock?: DependencyLockBinding;
  /**
   * The widget ids the package's manifest declares, read by the caller from the bytes it is installing.
   *
   * Recorded on the generation so uninstall can find those widgets' instances after the files are gone. Not part of
   * the plan or its consent: it names what the package ships, not anything it is allowed to do.
   */
  widgetIds?: readonly string[];
  /** Which instances of those ids are this package's rather than the host's own; see `InstanceOwnership`. */
  ownsInstance?: InstanceOwnership;
  /**
   * For a package listed by a path on this machine: the digest of the snapshot the caller copied its files into and
   * installs from. Recorded on the generation, so everything that reads the installed package reads that copy.
   */
  snapshotDigest?: string;
  /** The directory source the listing came from, recorded on the generation; see `PackageGeneration.directorySource`. */
  directorySource?: DirectorySourceRef;
  /**
   * The facets of the package being installed that the caller skipped because this node does not know their kind,
   * read from the bytes it is installing. Recorded on the generation, so they stay inert for it on every later host
   * (`PackageGeneration.skippedFacets`).
   */
  skippedFacets?: readonly RecordedSkippedFacet[];
  /** Activate a new generation even though these same bytes are already running; see `joinOrCreatePlan`. */
  replaceFinishedPlan?: boolean;
  /**
   * The source the directory listed, when `source` is this node's fetched copy of it. It names where the package came
   * from (`sourceTier`, `rationale`) and nothing else: the bytes installed and checked are still `source`'s.
   */
  listedSource?: PackageSource;
}

export type InstallOutcome =
  | {
      ok: true;
      planId: string;
      state: InstallState;
      generationId: string;
      /** True when the plan already existed and this call joined it rather than installing again. */
      joinedExisting: boolean;
    }
  | {
      ok: false;
      code:
        | SourceRefusal
        | "ILLEGAL_TRANSITION"
        | "CONSENT_STALE"
        | "CONSENT_MISSING"
        | "HEALTHCHECK_FAILED"
        | "LOCK_DRIFT"
        | "ROLLBACK_REFUSED"
        | "PACKAGE_SOURCE_CHANGED"
        | "WIDGET_ID_TAKEN";
      message: string;
      /** Set when a healthcheck failure was followed by a rollback attempt. */
      rolledBack?: boolean;
      /** For `WIDGET_ID_TAKEN`: the id and the installed package that holds it. */
      heldBy?: WidgetClaimConflict;
      /** For `PACKAGE_SOURCE_CHANGED`: where the installed package's files came from. */
      installedFrom?: InstalledSourceIdentity;
    };

/** The digest consent is bound to. Canonical JSON over the plan body, so any change invalidates the approval. */
function digestOf(body: Record<string, unknown>): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(body)).digest("hex")}`;
}

export function installFromSource(deps: InstallDeps, input: InstallFromSourceInput): InstallOutcome {
  const resolved = resolvePackageSource({
    source: input.source,
    ...(input.directory === undefined ? {} : { directory: input.directory }),
    hostApi: input.hostApi,
    platform: input.platform,
    ...(input.localDigest === undefined ? {} : { localDigest: input.localDigest }),
  });
  if (!resolved.ok) return { ok: false, code: resolved.code, message: resolved.message };

  const listed = input.listedSource;
  const provenance =
    listed?.kind === "npm"
      ? { sourceTier: "curated-registry" as const, rationale: `npm ${listed.name}@${listed.version}` }
      : listed?.kind === "git"
        ? { sourceTier: "curated-registry" as const, rationale: `git ${redactCredentials(listed.url)}@${listed.ref}`.slice(0, 1000) }
        : { sourceTier: resolved.resolved.sourceTier, rationale: resolved.resolved.rationale };

  const at = deps.now();
  const requested = input.requestedCapabilityRefs.map((ref) => capabilityRefSchema.parse(ref) as CapabilityRef);
  const granted = input.grantedCapabilities.map((ref) => capabilityRefSchema.parse(ref) as CapabilityRef);

  /*
   * The plan carries the frozen pins as well as the lock reference. Both, rather than just the reference: a plan shown
   * for consent has to name the closure it would install, and a refusal has to be able to say which dependency moved
   * without reading a file on the node's disk from inside a database transaction.
   */
  const resolvedDependencies = (input.dependencyLock?.dependencies ?? []).map((pin) => ({
    id: pin.name,
    version: pin.version,
    digest: pin.integrity,
    resolvedFrom: pin.resolvedFrom,
  }));
  const lock =
    input.dependencyLock === undefined
      ? {}
      : {
          lockRef: input.dependencyLock.lockRef,
          lockDigest: input.dependencyLock.lockDigest,
          lockCoverage: input.dependencyLock.coverage,
        };

  const body = {
    requirementKey: input.requirementKey,
    ownerPrincipalId: input.ownerPrincipalId,
    targetNodeId: deps.nodeId,
    candidate: {
      id: resolved.resolved.packageId,
      version: resolved.resolved.version,
      artifactUrl: resolved.resolved.artifactUrl,
      digest: resolved.resolved.digest,
      rationale: provenance.rationale,
      sourceTier: provenance.sourceTier,
    },
    requestedCapabilityRefs: requested,
    grantedCapabilities: granted,
    isolationPlan: input.isolationPlan,
    resolvedDependencies,
    ...lock,
    effectCategories: input.effectCategories ?? [],
    dataRecipients: [...(input.dataRecipients ?? [])],
  };

  const plan: InstallPlan = {
    planId: deps.newId("plan"),
    ownerPrincipalId: input.ownerPrincipalId as InstallPlan["ownerPrincipalId"],
    requirementKey: input.requirementKey,
    requestedCapabilityRefs: requested,
    candidate: body.candidate as InstallPlan["candidate"],
    resolvedDependencies,
    ...lock,
    targetNodeId: deps.nodeId as InstallPlan["targetNodeId"],
    grantedCapabilities: granted,
    effectCategories: (input.effectCategories ?? []) as InstallPlan["effectCategories"],
    dataRecipients: [...(input.dataRecipients ?? [])],
    planDigest: digestOf(body),
    isolationPlan: input.isolationPlan as InstallPlan["isolationPlan"],
    createdAt: at,
    expiresAt: input.expiresAt,
  };

  const joined = joinOrCreatePlan(deps, plan, { replaceFinished: input.replaceFinishedPlan === true });
  if (joined.status === "joined-existing") {
    /*
     * Somebody is already installing this, and joining is what the unique index is for. But joining a plan whose
     * frozen build input is not the one resolved here would hand somebody a consent that covers a closure they did
     * not approve — so the closure is compared first, and a difference is reported rather than joined (T21).
     */
    const existing = getPlan(deps, joined.planId);
    const drift = existing === undefined ? [] : lockDriftBetween(existing.plan, plan);
    if (drift.length > 0) {
      /*
       * A plan recorded before this node froze a build input has no closure on its side, so the same refusal would
       * otherwise read as "the lock covered nothing and now covers ..." — as though a closure had moved. Nothing
       * moved: that plan predates the frozen input, so the comparison has one side missing. The refusal is the same
       * either way, but the sentence a person reads has to name the cause they can act on, and "review it again" is
       * not an action for a plan that is already installing (T21).
       */
      const legacy = existing !== undefined && planPredatesFrozenBuildInput(existing.plan);
      return {
        ok: false,
        code: "LOCK_DRIFT",
        message: legacy
          ? `a plan for this requirement is already on this node (${joined.planId}, state ${joined.state}) and predates the frozen build input: it was recorded before this node froze a dependency closure, so there is no consented lock on that side to compare against — a legacy plan, not drift in a closure that moved. That plan already covers this requirement, so wait for it rather than installing a second time; if it has to be replaced, roll that generation back first and resolve the closure again`
          : `a plan for this requirement is already on this node with a different frozen build input: ${drift.join("; ")}; review it again rather than joining it`,
      };
    }
    /*
     * Two tasks that need the same pack produce one prompt and one install, not two.
     */
    return {
      ok: true,
      planId: joined.planId,
      state: joined.state,
      generationId: "",
      joinedExisting: true,
    };
  }

  const consent = recordConsent(deps, { planId: plan.planId, currentPlan: plan });
  if (!consent.ok) return { ok: false, code: consent.code, message: consent.message };

  // Each step is a transition the supervisor checks. Reporting an illegal one rather than skipping it is what
  // keeps this function from being a way around the state machine.
  for (const state of ["staging", "validating", "ready_to_activate", "draining", "activating", "healthchecking"] as const) {
    const advanced = advanceInstall(deps, plan.planId, state);
    if (!advanced.ok) return { ok: false, code: "ILLEGAL_TRANSITION", message: advanced.message };
  }

  if (!input.healthcheck()) {
    const rollback = rollbackGeneration(deps, {
      packageId: resolved.resolved.packageId,
      nodeId: deps.nodeId,
      failedAt: "healthchecking",
    });
    if (!rollback.ok) {
      /*
       * Refused, and named as a refusal. A failure this late may already have replaced the active generation, and
       * claiming a rollback that did not happen is worse than asking for a person to look.
       */
      return {
        ok: false,
        code: "ROLLBACK_REFUSED",
        message: `${rollback.message}; the install is at healthchecking and needs review`,
        rolledBack: false,
      };
    }
    return {
      ok: false,
      code: "HEALTHCHECK_FAILED",
      message: `healthcheck failed; rolled back to ${rollback.generation.generationId}`,
      rolledBack: true,
    };
  }

  const source = input.listedSource ?? input.source;
  const activated = activateGeneration(deps, {
    planId: plan.planId,
    currentPlan: plan,
    codeGeneration: input.codeGeneration,
    // Facets whose change does not require restarting a Pi worker. Derived from the isolation plan rather than
    // asserted, because "ui only" is a claim about what will be reloaded.
    uiOnlyFacets: input.isolationPlan
      .filter((facet) => facet.isolation === "isolated-ui" || facet.isolation === "declarative")
      .map((facet) => facet.facetKind),
    ...(input.widgetIds === undefined ? {} : { widgetIds: input.widgetIds }),
    ...(input.ownsInstance === undefined ? {} : { ownsInstance: input.ownsInstance }),
    ...(input.snapshotDigest === undefined ? {} : { snapshotDigest: input.snapshotDigest }),
    ...(input.directorySource === undefined ? {} : { directorySource: input.directorySource }),
    source,
    ...(source.kind === "local" ? { aliases: [source.path] } : {}),
    ...(input.skippedFacets === undefined || input.skippedFacets.length === 0 ? {} : { skippedFacets: input.skippedFacets }),
    nativeExtensionChanged: input.isolationPlan.some((facet) => facet.isolation === "trusted-native"),
    skillOrPromptChanged: input.isolationPlan.some((facet) => facet.facetKind === "skills" || facet.facetKind === "prompts"),
  });
  if (!activated.ok) {
    return {
      ok: false,
      code: activated.code,
      message: activated.message,
      ...(activated.code === "WIDGET_ID_TAKEN" ? { heldBy: activated.heldBy } : {}),
      ...(activated.code === "PACKAGE_SOURCE_CHANGED" ? { installedFrom: activated.installedFrom } : {}),
    };
  }

  return {
    ok: true,
    planId: plan.planId,
    state: "active",
    generationId: activated.generation.generationId,
    joinedExisting: false,
  };
}

export { artifactMatchesPlan };
