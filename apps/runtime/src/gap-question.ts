import {
  entryFitsHost,
  nowInstant,
  platformForHost,
  redactSecrets,
  type DirectoryEntry,
  type ReachExpansionPlan,
  type TurnOrigin,
} from "@clarkcant/contracts";
import { HOST_API_VERSION, listInstalledPackages, originOf, readDirectory } from "@clarkcant/core";
import { allRows, latestMessages } from "@clarkcant/storage";

import { stopHolding } from "./application/emergency-stop.ts";
import { listPendingInstallApprovals } from "./application/install-approval.ts";
import {
  INSTALL_APPROVAL_STREAM,
  approvalSourceRefusal,
  findInstallApprovalRequest,
  installPackage,
  localContentDigest,
  localFilesUnchanged,
  type GapAlternative,
  type PackageInstallDeps,
} from "./application/package-install.ts";
import {
  acquisitionOptionFor,
  gapReachPlan,
  leastReachFirst,
  listedCapabilities,
  listingBinding,
  type GapOption,
} from "./capability-gap-plan.ts";
import { needWords } from "./capability-graph.ts";
import { listingOffer } from "./directory-candidates.ts";
import { grantConsentedCapabilities } from "./gap-capability-grant.ts";
import { coveringConsent, standingReachConsents } from "./reach-consents.ts";
import { isNewerVersion } from "./update-checks.ts";

/**
 * One way of closing a capability gap with a package, for whoever found the gap: the model's tool, or a task that
 * parked on a capability. A yes the person already gave for exactly this goes on without asking; otherwise they are
 * asked once, on their own surface, with the other real choices beside the recommended one.
 */
export interface GapQuestionInput {
  conversationId: string;
  /** What Clark is trying to do. Untrusted text, already redacted and bounded. */
  goal: string;
  need?: string;
  /** An exact listing the caller means. */
  packageId?: string;
  /** Set for a parked task: only a package that provides this capability answers it, and the yes may be for the task. */
  task?: { taskId: string; capabilityRef: string };
  origin?: TurnOrigin;
}

export type GapQuestionOutcome =
  | { kind: "none" }
  | { kind: "waiting"; packageId: string; version: string }
  | { kind: "turned-down"; packageId: string }
  | { kind: "asked"; approvalId: string; best: GapOption }
  | { kind: "installed"; best: GapOption; consented: boolean; version: string; pending: readonly { ref: string; approvalId: string }[] }
  | { kind: "failed"; best: GapOption; code: string; message: string };

/** The listings that could close this gap, least reach first. */
function gapOptions(deps: PackageInstallDeps, input: Pick<GapQuestionInput, "need" | "packageId" | "task">, excluded: ReadonlySet<string>): GapOption[] {
  const state = readDirectory({ env: process.env, dataDir: deps.runtime.dataDir });
  const platform = platformForHost(process.platform, process.arch);
  if (state.kind !== "configured" || platform === undefined) return [];
  const wanted = [...new Set(needWords(input.need ?? ""))];
  const newest = new Map<string, DirectoryEntry>();
  for (const entry of state.entries) {
    if (excluded.has(entry.packageId) || entry.digest.trim() === "") continue;
    if (input.packageId !== undefined && entry.packageId !== input.packageId) continue;
    // A package's capabilities are named under its own id, so a ref says which listing could provide it.
    if (input.task !== undefined && !input.task.capabilityRef.startsWith(`${entry.packageId}.`)) continue;
    const origin = originOf(state, entry);
    if (origin !== undefined && listingOffer(entry, origin).offer === "refused") continue;
    if (!entryFitsHost({ entry, hostApi: HOST_API_VERSION, platform }).ok) continue;
    const held = newest.get(entry.packageId);
    if (held === undefined || isNewerVersion(entry.version, held.version)) newest.set(entry.packageId, entry);
  }
  return [...newest.values()]
    .flatMap((entry): GapOption[] => {
      const named = new Set(needWords(`${entry.packageId} ${entry.displayName} ${entry.description} ${entry.permissionsSummary.join(" ")}`));
      const matched = wanted.filter((word) => named.has(word)).length;
      if (input.packageId === undefined && input.task === undefined && matched === 0) return [];
      const option = acquisitionOptionFor(entry, deps.runtime.identity.nodeId, listedCapabilities(entry));
      return option === undefined ? [] : [{ entry, option, matched }];
    })
    .sort(leastReachFirst);
}

/**
 * The packages this conversation's gap questions were turned down for: every denied one, and every one that ran out of
 * time while the person has said nothing since, so an unanswered question cannot raise itself again in a loop. A no to
 * a question is a no to every choice it offered.
 */
function turnedDownPackages(deps: PackageInstallDeps, conversationId: string): Set<string> {
  const { db, identity } = deps.runtime;
  const rows = allRows<{ package_id: string; alternatives: string | null; result: string; occurred_at: string }>(
    db,
    `SELECT json_extract(asked.document, '$.packageId') AS package_id,
            json_extract(asked.document, '$.gap.alternatives') AS alternatives,
            json_extract(outcome.document, '$.result') AS result,
            outcome.occurred_at AS occurred_at
       FROM events AS asked
       JOIN events AS outcome
         ON outcome.stream = asked.stream AND outcome.source_node_id = asked.source_node_id
        AND json_extract(outcome.document, '$.approvalId') = json_extract(asked.document, '$.approvalId')
      WHERE asked.source_node_id = ? AND asked.stream = ?
        AND json_extract(asked.document, '$.result') = 'asked'
        AND json_extract(asked.document, '$.gap.conversationId') = ?
        AND json_extract(outcome.document, '$.result') IN ('denied', 'expired')`,
    identity.nodeId,
    INSTALL_APPROVAL_STREAM,
    conversationId,
  );
  // SAFETY: stored messages and events are the node's own writes.
  const messages = latestMessages(db, conversationId, 200) as unknown as { role: string; hostWritten?: unknown; createdAt: string }[];
  const spokeAt = messages
    .filter((message) => message.role === "user" && message.hostWritten === undefined)
    .reduce((latest, message) => (message.createdAt > latest ? message.createdAt : latest), "");
  return new Set(
    rows
      .filter((row) => row.result === "denied" || spokeAt <= row.occurred_at)
      .flatMap((row) => [
        row.package_id,
        ...(row.alternatives === null ? [] : (JSON.parse(row.alternatives) as GapAlternative[]).map((other) => other.packageId)),
      ]),
  );
}

/** What a yes to this choice is later checked against, or undefined when its files cannot be pinned. */
function pinnedChoice(deps: PackageInstallDeps, choice: GapOption): GapAlternative | undefined {
  const local = localContentDigest(choice.entry);
  if (local !== undefined && !local.ok) return undefined;
  const state = readDirectory({ env: process.env, dataDir: deps.runtime.dataDir });
  const origin = state.kind === "configured" ? originOf(state, choice.entry) : undefined;
  return {
    candidateId: choice.option.candidateId,
    packageId: choice.entry.packageId,
    version: choice.entry.version,
    digest: choice.entry.digest,
    binding: listingBinding(choice.entry),
    ...(local === undefined ? {} : { localDigest: local.digest }),
    ...(origin === undefined ? {} : { sourceId: origin.id }),
  };
}

/**
 * Install under a yes the person already gave, when one covers a choice exactly: the same bytes from the same source,
 * reaching no further. Undefined when none does, and the person is asked.
 */
async function installWithConsent(
  deps: PackageInstallDeps,
  input: GapQuestionInput,
  plan: ReachExpansionPlan,
  choices: readonly GapOption[],
): Promise<GapQuestionOutcome | undefined> {
  const { runtime } = deps;
  const consents = standingReachConsents(runtime.db, runtime.identity.nodeId);
  if (consents.length === 0 || stopHolding(runtime.db, runtime.identity.nodeId) !== undefined) return undefined;
  const state = readDirectory({ env: process.env, dataDir: runtime.dataDir });
  for (const choice of choices) {
    const kept = coveringConsent(consents, {
      planId: plan.planId,
      ...(plan.taskId === undefined ? {} : { taskId: plan.taskId }),
      option: choice.option,
      digest: choice.entry.digest,
      binding: listingBinding(choice.entry),
    });
    if (kept === undefined) continue;
    const origin = state.kind === "configured" ? originOf(state, choice.entry) : undefined;
    const { packageId, version } = choice.entry;
    if (approvalSourceRefusal({ packageId, version, origin, askedSourceId: kept.sourceId }) !== undefined) continue;
    if (!localFilesUnchanged(choice.entry, kept.localDigest)) continue;
    const outcome = await installPackage(
      deps,
      { packageId, version, ...(kept.localDigest === undefined ? {} : { contentDigest: kept.localDigest }) },
      {
        intent: input.origin === undefined ? { kind: "proposed" } : { kind: "proposed", origin: input.origin },
        consented: true,
        gap: gapAsk(input, plan, choice, []),
      },
    );
    if (outcome.kind === "installed") {
      const pending = grantConsentedCapabilities(deps, {
        pending: outcome.pendingCapabilities,
        consented: kept.consent.provides,
        decidingPrincipal: { principalId: runtime.identity.ownerPrincipalId, kind: "user", nodeId: runtime.identity.nodeId },
      });
      return { kind: "installed", best: choice, consented: true, version: outcome.version, pending };
    }
    if (outcome.kind === "approval-required") return { kind: "asked", approvalId: outcome.approvalId, best: choice };
    return { kind: "failed", best: choice, code: outcome.code, message: outcome.message };
  }
  return undefined;
}

function gapAsk(input: GapQuestionInput, plan: ReachExpansionPlan, best: GapOption, alternatives: GapAlternative[]) {
  return {
    conversationId: input.conversationId,
    goal: input.goal,
    plan,
    binding: listingBinding(best.entry),
    ...(alternatives.length === 0 ? {} : { alternatives }),
    ...(input.origin === undefined ? {} : { origin: input.origin }),
  };
}

export async function askAboutGap(deps: PackageInstallDeps, input: GapQuestionInput): Promise<GapQuestionOutcome> {
  const { runtime, conductor } = deps;
  // One question at a time for a conversation: a second gap waits for the first answer.
  const waiting = listPendingInstallApprovals(deps).find(
    (item) => findInstallApprovalRequest(runtime.db, runtime.identity.nodeId, item.approvalId)?.gap?.conversationId === input.conversationId,
  );
  if (waiting !== undefined) return { kind: "waiting", packageId: waiting.packageId, version: waiting.version };

  const installed = new Set(
    listInstalledPackages({ db: runtime.db, nodeId: runtime.identity.nodeId, now: nowInstant, newId: conductor.newId }).map(
      (entry) => entry.packageId,
    ),
  );
  // A package the person said no to, or left unanswered, is not put to them again by Clark's own choice.
  const turnedDown = turnedDownPackages(deps, input.conversationId);
  if (input.packageId !== undefined && turnedDown.has(input.packageId)) return { kind: "turned-down", packageId: input.packageId };
  const excluded = new Set([...installed, ...turnedDown]);
  const [best] = gapOptions(deps, input, excluded);
  if (best === undefined) return { kind: "none" };
  const others = gapOptions(deps, { ...(input.need === undefined ? {} : { need: input.need }), ...(input.task === undefined ? {} : { task: input.task }) }, excluded)
    .filter((other) => other.entry.packageId !== best.entry.packageId)
    .slice(0, 3);
  const pinned = others.flatMap((other) => {
    const alternative = pinnedChoice(deps, other);
    return alternative === undefined ? [] : [{ other, alternative }];
  });
  const plan = gapReachPlan({
    planId: conductor.newId("rxp"),
    goal: redactSecrets(input.goal),
    option: best.option,
    alternatives: pinned.map(({ other }) => other.option),
    ...(input.task === undefined ? {} : { taskId: input.task.taskId }),
    at: nowInstant(),
  });

  const covered = await installWithConsent(deps, input, plan, [best, ...pinned.map(({ other }) => other)]);
  if (covered !== undefined) return covered;

  const outcome = await installPackage(
    deps,
    { packageId: best.entry.packageId, version: best.entry.version },
    {
      intent: input.origin === undefined ? { kind: "proposed" } : { kind: "proposed", origin: input.origin },
      gap: gapAsk(input, plan, best, pinned.map(({ alternative }) => alternative)),
    },
  );
  if (outcome.kind === "approval-required") return { kind: "asked", approvalId: outcome.approvalId, best };
  if (outcome.kind === "installed") {
    return { kind: "installed", best, consented: false, version: outcome.version, pending: outcome.pendingCapabilities };
  }
  return { kind: "failed", best, code: outcome.code, message: outcome.message };
}
