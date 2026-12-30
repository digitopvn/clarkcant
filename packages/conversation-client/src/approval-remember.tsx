import { type GrantScope, type GrantSubject, grantOfferSchema } from "@clarkcant/contracts";
import type { ReactElement } from "react";

import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";

/**
 * "Remember this" beside the yes of an approval that offers it, and what exactly would be remembered.
 *
 * Drawn by the host from the offer the node wrote on the card. An approval that offers nothing draws nothing.
 */
export function describeGrantSubject(subject: GrantSubject, t: (key: MessageKey) => string): string {
  if (subject.kind === "capability") return fillMessage(t("permission.subject.capability"), { capability: subject.capabilityRef });
  const command = subject.executablePrefix.join(" ");
  return fillMessage(t(subject.exact ? "permission.subject.exact" : "permission.subject.prefix"), { command, folder: subject.root });
}

export function RememberAnswerButtons({
  offer,
  disabled,
  onAnswer,
}: {
  offer: unknown;
  disabled: boolean;
  onAnswer: (remember: GrantScope) => void;
}): ReactElement | null {
  const t = useT();
  const parsed = grantOfferSchema.safeParse(offer);
  if (!parsed.success) return null;
  return (
    <>
      {parsed.data.scopes.map((scope) => (
        <button key={scope} type="button" className="cc-action" data-approve-remember={scope} disabled={disabled} onClick={() => onAnswer(scope)}>
          {t(scope === "session" ? "blocks.approval.remember.session" : "blocks.approval.remember.standing")}
        </button>
      ))}
    </>
  );
}

export function RememberAnswerNote({ offer }: { offer: unknown }): ReactElement | null {
  const t = useT();
  const parsed = grantOfferSchema.safeParse(offer);
  if (!parsed.success) return null;
  return (
    <p className="cc-freshness" style={{ margin: 0, overflowWrap: "anywhere" }} data-approval-remember-note="true">
      {fillMessage(t("blocks.approval.remember.note"), { what: describeGrantSubject(parsed.data.subject, t) })}
    </p>
  );
}
