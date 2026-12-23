import { type ApprovalStanding, standingOffer } from "@clarkcant/contracts";
import type { ReactElement } from "react";

import { useT } from "./i18n/locale-context.tsx";

/**
 * The answer that settles a question for good, beside the yes and the no of an approval that offers one.
 *
 * Drawn by the host from the approval's own digest and never from anything the model wrote, on the card and in the
 * inbox alike. An approval that offers nothing draws nothing.
 */
export function StandingAnswerButton({
  digest,
  disabled,
  onAnswer,
}: {
  digest: string;
  disabled: boolean;
  onAnswer: (standing: ApprovalStanding) => void;
}): ReactElement | null {
  const t = useT();
  const standing = standingOffer(digest);
  if (standing === undefined) return null;
  return (
    <button type="button" className="cc-action" data-approve-standing={standing} disabled={disabled} onClick={() => onAnswer(standing)}>
      {t("blocks.approval.standing.unisolated")}
    </button>
  );
}

/** What that answer changes, and where it is taken back: it reaches past the one thing the approval shows. */
export function StandingAnswerNote({ digest }: { digest: string }): ReactElement | null {
  const t = useT();
  if (standingOffer(digest) === undefined) return null;
  return (
    <p className="cc-freshness" style={{ margin: 0 }} data-approval-standing-note="true">
      {t("blocks.approval.standing.unisolatedNote")}
    </p>
  );
}
