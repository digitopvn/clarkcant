import type { SpeechLocale } from "./application/action-speech.ts";
import { listPendingInstallApprovals } from "./application/install-approval.ts";
import { findInstallApprovalRequest, type PackageInstallDeps } from "./application/package-install.ts";

/**
 * A capability gap's question, said aloud.
 *
 * Only the question a spoken turn itself raised is read out and answered by voice, so a "yes" is never taken for a
 * question the person did not just hear. A spoken yes is for the recommended choice and this once; choosing another, or
 * letting the yes last, stays on the inbox card.
 */
export interface SpokenGapQuestion {
  kind: "approval";
  approvalId: string;
  digest: string;
  description: string;
  question: string;
}

/** The install approvals this conversation's gap questions are waiting on. */
export function gapApprovalIds(deps: Pick<PackageInstallDeps, "runtime">, conversationId: string): Set<string> {
  const { db, identity } = deps.runtime;
  return new Set(
    listPendingInstallApprovals(deps)
      .filter((item) => findInstallApprovalRequest(db, identity.nodeId, item.approvalId)?.gap?.conversationId === conversationId)
      .map((item) => item.approvalId),
  );
}

export function spokenGapQuestion(
  deps: Pick<PackageInstallDeps, "runtime">,
  conversationId: string,
  before: ReadonlySet<string>,
  locale: SpeechLocale,
): SpokenGapQuestion | undefined {
  const { db, identity } = deps.runtime;
  for (const item of listPendingInstallApprovals(deps)) {
    if (before.has(item.approvalId)) continue;
    const asked = findInstallApprovalRequest(db, identity.nodeId, item.approvalId);
    if (asked?.gap?.conversationId !== conversationId) continue;
    const row = db.prepare("SELECT operation_digest AS digest FROM approvals WHERE approval_id = ?").get(item.approvalId) as
      | { digest: string }
      | undefined;
    if (row === undefined) continue;
    const option = asked.gap.plan.recommended;
    const origins = option.reach.networkOrigins.map((entry) => entry.origin).join(", ");
    const keys = option.reach.credentials.map((entry) => entry.name).join(", ");
    const uses = option.provides.join(", ");
    const others = (item.gapRequest?.options.length ?? 1) - 1;
    const english = locale === "en";
    const said = [
      english
        ? `To do this I would need to install ${item.displayName} ${item.version}`
        : `Để làm việc này tui cần cài ${item.displayName} ${item.version}`,
      origins === "" ? "" : english ? `It connects to ${origins}` : `Gói này kết nối tới ${origins}`,
      keys === "" ? "" : english ? `It asks for ${keys}` : `Gói này cần ${keys}`,
      uses === "" ? "" : english ? `It would use ${uses}` : `Gói này được dùng ${uses}`,
      others <= 0 ? "" : english ? "There are other choices in your inbox" : "Trong hộp thư còn lựa chọn khác",
    ]
      .filter((sentence) => sentence !== "")
      .join(". ");
    return {
      kind: "approval",
      approvalId: item.approvalId,
      digest: row.digest,
      description: said,
      question: english ? `${said}. Install it this once, yes or no?` : `${said}. Bạn đồng ý cài lần này hay không?`,
    };
  }
  return undefined;
}
