import type { SavedToolDetail } from "@clarkcant/contracts";
import { useEffect, useState, type ReactElement } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { changeText, originText } from "./saved-tool-text.ts";
import type { SavedToolComparison, SavedToolsApi } from "./saved-tools-api.ts";
import { ToolButton } from "./ToolButton.tsx";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

/**
 * Every version of a tool, newest first: look at one, read what differs, or bring its content back.
 *
 * Restore and undo write a new version of the tool and touch nothing else, so what an opened tool once did is neither
 * taken back nor done again.
 */
export function ToolHistory({ api, detail, busy, onShow, onRestore, onUndo }: {
  api: SavedToolsApi;
  detail: SavedToolDetail;
  busy: boolean;
  onShow: (version: number) => void;
  onRestore: (version: number) => void;
  onUndo: () => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const comparing = useSavedToolWork(t);
  const [comparison, setComparison] = useState<SavedToolComparison>();
  const { toolId, version: current } = detail.summary;
  // A comparison was made with the version that was current then.
  useEffect(() => setComparison(undefined), [toolId, current]);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const working = busy || comparing.busy;

  const compare = async (version: number): Promise<void> => {
    if (working) return;
    setComparison(undefined);
    const answer = await comparing.run(() => api.compare(toolId, version, current));
    if (answer !== undefined) setComparison(answer);
  };

  return (
    <details className="cc-saved-tool-more" data-saved-tool-history="true">
      <summary>{t("savedTools.history.heading")} ({detail.versions.length})</summary>
      <p className="cc-panel-note">{t("savedTools.history.note")}</p>
      {current > 1 && <ToolButton name="undo" blocked={working} onPress={onUndo}>{t("savedTools.history.undo")}</ToolButton>}
      <ol reversed start={detail.versions.length} className="cc-saved-tool-versions">
        {[...detail.versions].sort((a, b) => b.version - a.version).map((version) => (
          <li key={version.version} value={version.version} data-saved-tool-history-version={version.version}>
            <p>
              <strong>{fillMessage(t("savedTools.tool.version"), { version: version.version })}</strong>
              {version.version === current ? ` (${t("savedTools.history.current")})` : ""}
              {" · "}{originText(t, version)}{" · "}
              <time dateTime={version.createdAt}>{when.format(new Date(version.createdAt))}</time>
            </p>
            {version.version !== current && (
              <div className="cc-saved-tool-actions">
                <ToolButton name="show" blocked={working || detail.version === version.version} label={fillMessage(t("savedTools.history.view"), { version: version.version })} onPress={() => onShow(version.version)}>
                  {t("savedTools.history.viewShort")}
                </ToolButton>
                <ToolButton name="compare" blocked={working} label={fillMessage(t("savedTools.history.compare"), { version: version.version })} onPress={() => void compare(version.version)}>
                  {t("savedTools.history.compareShort")}
                </ToolButton>
                <ToolButton name="restore" blocked={working} label={fillMessage(t("savedTools.history.restore"), { version: version.version })} onPress={() => onRestore(version.version)}>
                  {t("savedTools.history.restoreShort")}
                </ToolButton>
              </div>
            )}
            {comparison?.from === version.version && (
              <div role="status" data-saved-tool-diff={version.version}>
                <p>{comparison.changes.length === 0 ? t("savedTools.diff.same") : fillMessage(t("savedTools.diff.heading"), { from: comparison.from, to: comparison.to })}</p>
                {comparison.changes.length > 0 && <ul>{comparison.changes.map((change, index) => <li key={index} data-saved-tool-change={change.kind}>{changeText(t, change)}</li>)}</ul>}
              </div>
            )}
          </li>
        ))}
      </ol>
      {comparing.error !== undefined && <p className="cc-field-error" role="alert">{comparing.error}</p>}
    </details>
  );
}
