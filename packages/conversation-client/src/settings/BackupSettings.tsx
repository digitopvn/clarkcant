import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { DataBackup, DataBackups } from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { formatFileSize } from "../attachments.ts";
import { readableInstant } from "../blocks.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";

type Outcome = { kind: "made"; backup: DataBackup } | { kind: "failed" | "running" };

/** Copying what the node keeps. Going back is a command: the node has to be stopped for it, and this page with it. */
export function BackupSettings({ client }: { client: Pick<GatewayClient, "dataBackups" | "backUpData"> }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const [found, setFound] = useState<DataBackups | "loading" | "failed">("loading");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);

  const read = useCallback(async (still: () => boolean): Promise<DataBackups | "failed"> => {
    const answer = await client.dataBackups().catch(() => "failed" as const);
    if (still()) setFound(answer);
    return answer;
  }, [client]);
  useEffect(() => {
    let live = true;
    void read(() => live);
    return () => { live = false; };
  }, [read]);

  const make = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setOutcome(undefined);
    const came = await client.backUpData().then(
      (backup): Outcome => ({ kind: "made", backup }),
      (cause: unknown): Outcome => ({ kind: cause instanceof GatewayError && cause.code === "BACKUP_RUNNING" ? "running" : "failed" }),
    );
    const now = await read(() => true);
    // A large copy can outlast the connection it was asked for on. The node goes on with it, so that is no failure.
    setOutcome(came.kind === "failed" && now !== "failed" && now.making ? { kind: "running" } : came);
    setBusy(false);
  };

  const listed = typeof found === "string" ? undefined : found;
  const newest = listed?.backups[0];
  const older = (listed?.backups.length ?? 0) - 1;
  const said = (): string => {
    if (outcome === undefined) return "";
    if (outcome.kind !== "made") return t(`settings.backup.${outcome.kind}`);
    const { bytes, unread } = outcome.backup;
    return [
      fillMessage(t("settings.backup.made"), { size: formatFileSize(bytes) }),
      ...(unread > 0 ? [fillMessage(t("settings.backup.unread"), { count: unread })] : []),
    ].join(" ");
  };

  return (
    // A path has no spaces to wrap at, so it breaks anywhere instead of pushing the panel sideways.
    <section className="cc-panel-section" style={{ overflowWrap: "anywhere" }} data-backup-settings="true" aria-busy={busy || found === "loading"}>
      <h3>{t("settings.backup.heading")}</h3>
      <p className="cc-panel-note">{t("settings.backup.intro")}</p>
      <div className="cc-panel-row">
        <button type="button" className="cc-action" data-back-up="true" aria-disabled={busy} onClick={() => void make()}>
          {t(busy ? "settings.backup.making" : "settings.backup.make")}
        </button>
      </div>
      <p className="cc-panel-note" role="status" data-backup-outcome={outcome?.kind ?? "none"}>{said()}</p>
      {newest === undefined ? (
        <p className="cc-panel-note">
          {t(found === "loading" ? "settings.backup.loading" : found === "failed" ? "settings.backup.unlisted" : "settings.backup.none")}
        </p>
      ) : (
        <>
          <p className="cc-panel-note" data-backup-newest={newest.name}>
            {fillMessage(t("settings.backup.newest"), { when: readableInstant(newest.createdAt, locale), size: formatFileSize(newest.bytes) })}
            {older > 0 ? ` ${fillMessage(t("settings.backup.older"), { count: older })}` : ""}
          </p>
          <details className="cc-text-alt">
            <summary>{t("settings.backup.back")}</summary>
            <p className="cc-panel-note">{t("settings.backup.backHow")}</p>
            <p><code data-backup-restore="true">{newest.restore}</code></p>
          </details>
        </>
      )}
    </section>
  );
}
