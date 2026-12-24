/**
 * What can be done with a dashboard's live view as a whole: show it on the full screen, take its figures away as CSV,
 * and ask Clark to bring them up to date. A composed surface with no chart or figure gets none of this, and neither does
 * the saved copy in the transcript, whose own parts say it cannot export.
 */
import { toCsv } from "@clarkcant/contracts";
import { useEffect, useRef, useState, type ReactElement } from "react";

import { downloadBlob } from "../download.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { CompositeSurfaceView } from "../mini-app-surface.tsx";
import { createSheet } from "../stage/stage-sheets.ts";
import { dashboardTable, isDashboard } from "./dashboard-data.ts";
import { requestDraft } from "./draft-request.ts";

const DASHBOARD_CSS = `
[data-dashboard-host]:fullscreen { overflow: auto; padding: var(--cc-space-lg); background: var(--cc-canvas); }
[data-dashboard-host]:fullscreen > .cc-live-head { display: none; }
`;

let styled = false;

export function DashboardTools({ view, title }: { view: CompositeSurfaceView; title: string | undefined }): ReactElement | null {
  const t = useT();
  const bar = useRef<HTMLDivElement>(null);
  const [presenting, setPresenting] = useState(false);
  const dashboard = isDashboard(view);

  useEffect(() => {
    const host = bar.current?.parentElement;
    if (host === null || host === undefined) return;
    if (!styled) {
      styled = true;
      createSheet()(DASHBOARD_CSS);
    }
    host.dataset.dashboardHost = "true";
    const sync = (): void => setPresenting(document.fullscreenElement === host);
    document.addEventListener("fullscreenchange", sync);
    return () => {
      // A surface whose last chart was taken out is no longer a dashboard.
      delete host.dataset.dashboardHost;
      document.removeEventListener("fullscreenchange", sync);
    };
  }, [dashboard]);

  if (!dashboard) return null;
  const table = dashboardTable(view, t("dashboard.part"));
  const name = title?.trim() ?? "";

  const present = (): void => {
    if (presenting) void document.exitFullscreen();
    // A refusal (an embedding page that does not allow it) leaves the dashboard where it is.
    else void bar.current?.parentElement?.requestFullscreen().catch(() => undefined);
  };
  const exportCsv = (): void => {
    if (table === undefined) return;
    const csv = `${String.fromCharCode(0xfeff)}${toCsv(table.columns, table.rows)}`;
    const file = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim().slice(0, 80) || "dashboard";
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${file}.csv`);
  };

  return (
    <div ref={bar} role="group" aria-label={t("dashboard.tools")} data-dashboard-tools="true" style={{ display: "flex", flexWrap: "wrap", gap: "var(--cc-space-xs)", marginBottom: "var(--cc-space-xs)" }}>
      {document.fullscreenEnabled && (
        <button type="button" className="cc-action" data-dashboard-present="true" aria-pressed={presenting} onClick={present}>
          {t(presenting ? "dashboard.presentStop" : "dashboard.present")}
        </button>
      )}
      {table !== undefined && (
        <button type="button" className="cc-action" data-dashboard-export="true" onClick={exportCsv}>
          {t("dashboard.exportCsv")}
        </button>
      )}
      <button
        type="button"
        className="cc-action"
        data-dashboard-update="true"
        onClick={() => requestDraft(name === "" ? t("dashboard.updatePromptUntitled") : fillMessage(t("dashboard.updatePrompt"), { title: name }))}
      >
        {t("dashboard.update")}
      </button>
    </div>
  );
}
