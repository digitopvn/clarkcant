import { type PermissionGrant } from "@clarkcant/contracts";
import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { GatewayClient } from "../api.ts";
import { describeGrantSubject } from "../approval-remember.tsx";
import { effectCategoryLabels } from "../inbox/inbox-model.ts";
import { useT } from "../i18n/locale-context.tsx";
import { SettingsRow } from "./controls/primitives.tsx";

/**
 * The permissions the person asked to have remembered, each revoked with one press.
 *
 * Read from the node when the tab is drawn. A read that failed says so rather than showing an empty list, which would
 * claim nothing is allowed.
 */
export function SavedPermissionsSettings({ client }: { client: GatewayClient }): ReactElement {
  const t = useT();
  const [grants, setGrants] = useState<readonly PermissionGrant[] | undefined>(undefined);
  const [problem, setProblem] = useState<"read" | "revoke" | undefined>(undefined);
  const [revoking, setRevoking] = useState<string | undefined>(undefined);

  const load = useCallback(() => {
    client.permissionGrants().then(
      (read) => {
        setGrants(read.grants);
        setProblem((current) => (current === "read" ? undefined : current));
      },
      () => setProblem("read"),
    );
  }, [client]);
  useEffect(load, [load]);

  const revoke = (grantId: string): void => {
    setRevoking(grantId);
    setProblem(undefined);
    client.revokePermissionGrant(grantId).then(
      () => {
        setRevoking(undefined);
        load();
      },
      () => {
        setRevoking(undefined);
        setProblem("revoke");
      },
    );
  };

  return (
    <section className="cc-panel-section" data-saved-permissions="true">
      <h3>{t("settings.permissions.title")}</h3>
      <p className="cc-panel-note">{t("settings.permissions.description")}</p>
      {problem === undefined ? null : (
        <p className="cc-panel-note" role="alert">
          {t(problem === "read" ? "settings.permissions.readFailed" : "settings.permissions.revokeFailed")}
        </p>
      )}
      {grants === undefined ? null : grants.length === 0 ? (
        <p className="cc-panel-note" data-saved-permissions-empty="true">
          {t("settings.permissions.none")}
        </p>
      ) : (
        grants.map((grant) => (
          <SettingsRow
            key={grant.grantId}
            label={describeGrantSubject(grant.subject, t)}
            description={`${(effectCategoryLabels(t) as Record<string, string>)[grant.effectCategory] ?? grant.effectCategory} · ${t(
              grant.scope === "session" ? "permission.scope.session" : "permission.scope.standing",
            )}`}
          >
            <button type="button" className="cc-action" data-revoke-permission={grant.grantId} disabled={revoking === grant.grantId} onClick={() => revoke(grant.grantId)}>
              {t("permission.revoke")}
            </button>
          </SettingsRow>
        ))
      )}
    </section>
  );
}
