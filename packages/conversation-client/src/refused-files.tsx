import type { ReactElement } from "react";

import type { AttachmentChip } from "./attachments.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";

/**
 * Many files that were refused together: how many, how many for each reason, and their names for whoever opens a reason.
 *
 * Two hundred files dropped at once are one mistake, not two hundred things to read or to take off one by one.
 */
export function RefusedFiles({ files, onDismiss }: { files: readonly AttachmentChip[]; onDismiss: () => void }): ReactElement | null {
  const t = useT();
  if (files.length === 0) return null;
  const reasons = new Map<string, AttachmentChip[]>();
  for (const file of files) {
    const reason = file.reason ?? "";
    reasons.set(reason, [...(reasons.get(reason) ?? []), file]);
  }
  return (
    <div className="cc-refused" data-refused-files={files.length}>
      <div className="cc-refused-bar">
        <p role="alert" data-refused-count>{fillMessage(t("shell.attachment.refusedMany"), { count: files.length })}</p>
        <button type="button" className="cc-action" data-refused-dismiss onClick={onDismiss}>{t("shell.attachment.refusedDismiss")}</button>
      </div>
      {[...reasons].map(([reason, refused]) => (
        <details key={reason}>
          <summary>{fillMessage(t(refused.length === 1 ? "shell.attachment.refusedReasonOne" : "shell.attachment.refusedReason"), { count: refused.length, reason })}</summary>
          {/* In the tab order, because a keyboard scrolls only what it can reach. */}
          <ul tabIndex={0} aria-label={reason}>
            {refused.map((file) => <li key={file.id}><bdi>{file.filename}</bdi></li>)}
          </ul>
        </details>
      ))}
    </div>
  );
}
