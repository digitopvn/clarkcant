import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ConsentScope, WaitingItem } from "@clarkcant/contracts";

import type { GatewayClient, StandingPermission } from "../api.ts";
import type { useT } from "../i18n/locale-context.tsx";

/**
 * A capability gap's question on the person's own surface: what a yes does, the other real choices, and how long the
 * yes lasts. Nothing here decides; the Approve button beside it sends what is selected.
 */
export interface GapChoice {
  candidateId?: string;
  scope?: ConsentScope;
}

type InstallItem = Extract<WaitingItem, { kind: "install-approval" }>;
type GapRequest = NonNullable<InstallItem["gapRequest"]>;
export type InstallFacts = Pick<
  InstallItem,
  "displayName" | "version" | "permissions" | "reach" | "riskTier" | "directorySource" | "reachChange" | "unreadFields" | "notLoaded" | "eventSources" | "eventSourcesUnnamed"
>;

/** The card's title, naming what a yes would install. */
export function installTitle(t: ReturnType<typeof useT>, shown: InstallFacts): string {
  return t("inbox.install.title").replace("{name}", shown.displayName).replace("{version}", shown.version);
}

/** What the card says about the package a yes would install: the choice selected for a gap question, or the item itself. */
export function shownFacts(item: InstallItem, choice: GapChoice | undefined): InstallFacts {
  const options = item.gapRequest?.options;
  return options?.find((option) => option.candidateId === choice?.candidateId) ?? options?.[0] ?? item;
}

export function GapChoices({
  approvalId,
  gap,
  choice,
  disabled,
  onChoose,
  t,
}: {
  approvalId: string;
  gap: GapRequest;
  choice: GapChoice;
  disabled: boolean;
  onChoose: (choice: GapChoice) => void;
  t: ReturnType<typeof useT>;
}): ReactElement {
  const chosen = gap.options.find((option) => option.candidateId === choice.candidateId) ?? gap.options[0];
  const scopes = chosen?.scopes ?? ["once"];
  const scope = choice.scope !== undefined && scopes.includes(choice.scope) ? choice.scope : "once";
  return (
    <>
      {gap.options.length < 2 ? null : (
        <fieldset disabled={disabled} data-inbox-gap-options="true" style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className="cc-freshness">{t("inbox.gap.choose")}</legend>
          {gap.options.map((option, index) => (
            <label key={option.candidateId} style={{ display: "block", overflowWrap: "anywhere" }}>
              <input
                type="radio"
                name={`gap-option-${approvalId}`}
                value={option.packageId}
                checked={option.candidateId === chosen?.candidateId}
                // A lasting answer picked for another choice is not carried to one that does not offer it.
                onChange={() =>
                  onChoose({
                    candidateId: option.candidateId,
                    ...(choice.scope !== undefined && option.scopes.includes(choice.scope) ? { scope: choice.scope } : {}),
                  })
                }
              />{" "}
              {t(index === 0 ? "inbox.gap.option.recommended" : "inbox.gap.option.other")
                .replace("{name}", option.displayName)
                .replace("{version}", option.version)}
              {option.permissions.length === 0 ? "" : ` · ${t("inbox.install.asks").replace("{permissions}", option.permissions.join(", "))}`}
              {option.reach === undefined
                ? ""
                : ` · ${[...option.reach.origins.map((item) => item.origin), ...option.reach.secrets.map((item) => item.name)].join(", ")}`}
            </label>
          ))}
        </fieldset>
      )}
      {chosen === undefined ? null : (
        <ul data-inbox-gap-steps="true" style={{ margin: 0, paddingInlineStart: "1.2em", overflowWrap: "anywhere" }}>
          {chosen.steps.map((step) => (
            <li key={step.kind} data-inbox-gap-step={step.kind}>
              {t(`inbox.gap.step.${step.kind}`).replace("{items}", step.items.join(", "))}
            </li>
          ))}
        </ul>
      )}
      {scopes.length < 2 ? null : (
        <label style={{ display: "block" }}>
          <span className="cc-freshness">{t("inbox.gap.scope")}</span>{" "}
          <select
            data-inbox-gap-scope="true"
            disabled={disabled}
            value={scope}
            onChange={(event) => onChoose({ ...choice, scope: event.target.value as ConsentScope })}
          >
            {scopes.map((option) => (
              <option key={option} value={option}>
                {t(`inbox.gap.scope.${option}`)}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

/** The yeses that outlast one question, each with its way back. Nothing is drawn when there is none. */
export function StandingPermissions({
  client,
  refreshKey,
  t,
}: {
  client: GatewayClient;
  refreshKey: unknown;
  t: ReturnType<typeof useT>;
}): ReactElement | null {
  const [items, setItems] = useState<readonly StandingPermission[]>([]);
  const [failed, setFailed] = useState(false);
  const read = useCallback(() => {
    // Optional: a client built without this answers with nothing to show.
    void Promise.resolve(client.standingPermissions?.() ?? { consents: [] })
      .then(({ consents }) => setItems(consents))
      .catch(() => setItems([]));
  }, [client]);
  useEffect(read, [read, refreshKey]);
  if (items.length === 0 && !failed) return null;
  return (
    <section className="cc-inbox-section" aria-labelledby="cc-inbox-permissions" data-inbox-permissions="true">
      <h3 id="cc-inbox-permissions" className="cc-inbox-heading">
        {t("inbox.gap.permissions")}
      </h3>
      {failed ? <p role="alert">{t("inbox.gap.revokeFailed")}</p> : null}
      <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
        {items.map((item) => (
          <li key={item.consentId} className="cc-card-actions" style={{ overflowWrap: "anywhere" }}>
            <span>
              {item.packageId} {item.version} · {t(`inbox.gap.scope.${item.scope}`)}
            </span>
            <button
              type="button"
              className="cc-action"
              data-inbox-permission-revoke={item.consentId}
              onClick={() => {
                setFailed(false);
                void client
                  .revokeStandingPermission(item.consentId)
                  .catch(() => setFailed(true))
                  .finally(read);
              }}
            >
              {t("inbox.gap.revoke")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
