import {
  consentDoesNotCover,
  nowInstant,
  reachConsentSchema,
  redactSecrets,
  type AcquisitionPlan,
  type ReachConsent,
  type ReachExpansionPlan,
} from "@clarkcant/contracts";
import { insertReachConsent, listReachConsents, revokeReachConsent, type Database } from "@clarkcant/storage";

/**
 * The consent store for reach expansion: the yeses that outlast one question, until the person takes them back.
 *
 * What is kept is what was shown: the contract's `ReachConsent`, and the exact listing it was given for (bytes, source
 * and everything the listing says it reaches). A later gap goes on without asking only when all of that is unchanged,
 * so a republished or widened package is a new question. Only a person's decision writes here.
 */
export interface KeptConsent {
  consent: ReachConsent;
  packageId: string;
  version: string;
  digest: string;
  binding: string;
  localDigest?: string;
  sourceId?: string;
}

export interface StandingConsent extends KeptConsent {
  consentId: string;
  grantedAt: string;
}

export function keepReachConsent(
  deps: { db: Database; nodeId: string; newId: (prefix: string) => string },
  kept: KeptConsent,
): string {
  const consentId = deps.newId("rxc");
  insertReachConsent(deps.db, {
    consentId,
    nodeId: deps.nodeId,
    summary: redactSecrets(`${kept.packageId}@${kept.version}`).slice(0, 300),
    document: JSON.stringify(kept),
    grantedAt: nowInstant(),
  });
  return consentId;
}

/** Every consent still standing. A stored one that no longer reads as a consent covers nothing and is left out. */
export function standingReachConsents(db: Database, nodeId: string): StandingConsent[] {
  return listReachConsents(db, nodeId).flatMap((row): StandingConsent[] => {
    try {
      // SAFETY: written by `keepReachConsent`; the consent itself is parsed against the contract.
      const kept = JSON.parse(row.document) as KeptConsent;
      if (!reachConsentSchema.safeParse(kept.consent).success) return [];
      return [{ ...kept, consentId: row.consentId, grantedAt: row.grantedAt }];
    } catch {
      return [];
    }
  });
}

/** The consent that covers this option of this plan, for these exact listed bytes, or undefined when it is a new question. */
export function coveringConsent(
  consents: readonly StandingConsent[],
  ask: {
    planId: ReachExpansionPlan["planId"];
    taskId?: ReachExpansionPlan["taskId"];
    option: AcquisitionPlan;
    digest: string;
    binding: string;
  },
): StandingConsent | undefined {
  return consents.find(
    (kept) =>
      kept.digest === ask.digest &&
      kept.binding === ask.binding &&
      consentDoesNotCover(kept.consent, {
        planId: ask.planId,
        ...(ask.taskId === undefined ? {} : { taskId: ask.taskId }),
        option: ask.option,
      }) === undefined,
  );
}

/**
 * Removing a package takes back every lasting yes given for it, under any id it is recorded as: a person who removed it
 * is asked again before it comes back.
 */
export function takeBackConsentsForPackage(db: Database, nodeId: string, packageIds: readonly string[]): number {
  return standingReachConsents(db, nodeId)
    .filter((kept) => packageIds.includes(kept.packageId))
    .filter((kept) => takeBackReachConsent(db, nodeId, kept.consentId)).length;
}

export function takeBackReachConsent(db: Database, nodeId: string, consentId: string): boolean {
  return revokeReachConsent(db, { nodeId, consentId, at: nowInstant() });
}
