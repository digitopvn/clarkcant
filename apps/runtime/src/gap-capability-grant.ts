import type { Principal } from "@clarkcant/contracts";
import { oneRow } from "@clarkcant/storage";

import { decideInstallCapabilityApproval, type PackageInstallDeps } from "./application/package-install.ts";

/**
 * The enable step of a gap plan: grant the capabilities the person's yes named, through the same decision a press on
 * each capability makes. A capability the yes did not name stays its own question.
 */
export function grantConsentedCapabilities(
  deps: PackageInstallDeps,
  input: {
    pending: readonly { ref: string; approvalId: string }[];
    consented: readonly string[];
    decidingPrincipal: Principal;
  },
): { ref: string; approvalId: string }[] {
  return input.pending.filter(({ ref, approvalId }) => {
    if (!input.consented.includes(ref)) return true;
    const row = oneRow<{ operation_digest: string }>(
      deps.runtime.db,
      "SELECT operation_digest FROM approvals WHERE approval_id = ?",
      approvalId,
    );
    if (row === undefined) return true;
    const decided = decideInstallCapabilityApproval(deps, {
      approvalId,
      decision: "granted",
      decidingPrincipal: input.decidingPrincipal,
      seenOperationDigest: row.operation_digest,
    });
    return !decided.ok;
  });
}
