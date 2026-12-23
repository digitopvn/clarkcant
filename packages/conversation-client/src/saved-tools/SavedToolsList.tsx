import type { SavedToolChoice, SavedToolImportAnswer, SavedToolSummary } from "@clarkcant/contracts";
import { MAX_SAVED_TOOL_FILE_BYTES } from "@clarkcant/contracts";
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { SavedToolNote } from "../widget-library/widget-library-state.ts";
import { blockerText, importRefusal } from "./saved-tool-text.ts";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import { FileButton, ToolButton } from "./ToolButton.tsx";
import { ToolHeading } from "./ToolHeading.tsx";
import { NEED_TEXT } from "./ToolInputs.tsx";
import { toolsToShow } from "./tools-to-show.ts";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

/**
 * The tools a person saved, and bringing one in from a file.
 *
 * A picked file is checked by the node and described here before anything is stored. Nothing in it is opened, fetched or
 * run by looking at it, and only the person's own press imports it.
 */
export function SavedToolsList({ api, query, choice, deleted, cameFrom, onOpen, onShowAll }: {
  api: SavedToolsApi;
  query: string;
  /** Several tools fit what was asked for: only those are shown, under the question which one is meant. */
  choice: SavedToolChoice | undefined;
  /** The tool just deleted, offered back until the person does something else. */
  deleted: { toolId: string; name: string } | undefined;
  /** The tool the person was looking at, whose row takes the focus back. */
  cameFrom: string | undefined;
  onOpen: (toolId: string, note?: SavedToolNote) => void;
  onShowAll: () => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const reading = useSavedToolWork(t);
  const restoring = useSavedToolWork(t);
  const [tools, setTools] = useState<readonly SavedToolSummary[]>();
  const [back, setBack] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
  const undo = useRef<HTMLParagraphElement>(null);

  const read = reading.run;
  const load = useCallback(async (): Promise<void> => {
    const answer = await read(() => api.list());
    if (answer !== undefined) setTools(answer);
  }, [api, read]);
  useEffect(() => { void load(); }, [load]);

  const loaded = tools !== undefined;
  useEffect(() => {
    if (!loaded) return;
    if (deleted !== undefined) undo.current?.querySelector("button")?.focus();
    else if (cameFrom !== undefined) list.current?.querySelector<HTMLElement>(`[data-saved-tool-open="${CSS.escape(cameFrom)}"]`)?.focus();
  }, [loaded, deleted, cameFrom]);

  const undelete = async (): Promise<void> => {
    if (deleted === undefined || restoring.busy) return;
    const done = await restoring.run(async () => { await api.bringBack(deleted.toolId); return true; });
    if (done !== true) return;
    setBack(deleted.name);
    await load();
  };

  const shown = tools === undefined ? [] : toolsToShow(tools, query, choice);
  const asking = choice !== undefined && query.trim() === "";
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  return (
    <div className="cc-saved-tool" data-saved-tools-list={asking ? "choice" : "all"}>
      {asking ? (
        <>
          <ToolHeading key={choice.asked}>{fillMessage(t("savedTools.choice.title"), { asked: choice.asked })}</ToolHeading>
          <p className="cc-panel-note">{t("savedTools.choice.note")}</p>
        </>
      ) : <p className="cc-panel-note">{t("savedTools.intro")}</p>}
      {back !== undefined
        ? <p role="status">{fillMessage(t("savedTools.tool.restoredDeleted"), { name: back })}</p>
        : deleted !== undefined && (
          <p ref={undo} className="cc-saved-tool-inline" role="status" data-saved-tool-deleted={deleted.toolId}>
            <span>{fillMessage(t("savedTools.tool.deleted"), { name: deleted.name })}</span>
            <ToolButton name="undelete" blocked={restoring.busy} onPress={() => void undelete()}>{t("savedTools.tool.undoDelete")}</ToolButton>
          </p>
        )}
      {restoring.error !== undefined && <p className="cc-field-error" role="alert">{restoring.error}</p>}

      {tools === undefined && reading.error === undefined && <p className="cc-panel-note" role="status">{t("savedTools.loading")}</p>}
      {reading.error !== undefined && (
        <div className="cc-saved-tool-actions" role="alert">
          <p className="cc-field-error">{t("savedTools.unread")}</p>
          <ToolButton name="retry" onPress={() => void load()}>{t("savedTools.retry")}</ToolButton>
        </div>
      )}
      {tools?.length === 0 && <p data-saved-tools-empty="true">{t("savedTools.empty")}</p>}
      {tools !== undefined && tools.length > 0 && shown.length === 0 && (
        <p role="status" data-saved-tools-no-match="true">{t(asking ? "savedTools.choice.gone" : "savedTools.noMatch")}</p>
      )}
      {shown.length > 0 && (
        <ul className="cc-saved-tool-list" ref={list}>
          {shown.map((tool) => (
            <li key={tool.toolId}>
              <button type="button" onClick={() => onOpen(tool.toolId)} data-saved-tool-open={tool.toolId} data-saved-tool-state={tool.state}>
                <strong>{tool.name}</strong>
                {tool.variantOf !== undefined && <span>{fillMessage(t("savedTools.variantOf"), { name: tool.variantOf.name })}</span>}
                {tool.description !== undefined && tool.description !== "" && <span>{tool.description}</span>}
                <span>{fillMessage(t("savedTools.changedOn"), { date: day.format(new Date(tool.updatedAt)) })}</span>
                {tool.state !== "ready" && <span className="cc-saved-tool-state">{t(`savedTools.state.${tool.state}`)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {asking && <div className="cc-saved-tool-actions"><ToolButton name="show-all" onPress={onShowAll}>{t("savedTools.choice.showAll")}</ToolButton></div>}
      {!asking && <ImportTool api={api} onImported={(tool) => onOpen(tool.toolId, { kind: "imported", name: tool.name })} />}
    </div>
  );
}

function ImportTool({ api, onImported }: { api: SavedToolsApi; onImported: (tool: SavedToolSummary) => void }): ReactElement {
  const t = useT();
  const checking = useSavedToolWork(t);
  const importing = useSavedToolWork(t);
  const [picked, setPicked] = useState<{ text: string; answer: SavedToolImportAnswer }>();
  const result = useRef<HTMLDivElement>(null);
  const busy = checking.busy || importing.busy;

  const pick = async (file: File): Promise<void> => {
    if (busy) return;
    setPicked(undefined);
    importing.clearError();
    const answer = await checking.run(async (): Promise<{ text: string; answer: SavedToolImportAnswer }> => {
      // Too large to be a tool whatever is in it, so it is neither read nor sent.
      if (file.size > MAX_SAVED_TOOL_FILE_BYTES) return { text: "", answer: { status: "refused", code: "too-large" } };
      const text = await readText(file);
      if (text === undefined || text === "") return { text: "", answer: { status: "refused", code: "not-json" } };
      return { text, answer: await api.checkFile(text) };
    });
    if (answer === undefined) return;
    setPicked(answer);
    requestAnimationFrame(() => result.current?.focus());
  };
  const bringIn = async (): Promise<void> => {
    if (picked === undefined || busy) return;
    const tool = await importing.run(() => api.importFile(picked.text));
    if (tool !== undefined) onImported(tool);
  };

  const answer = picked?.answer;
  return (
    <section className="cc-saved-tool-part" data-saved-tool-import={answer?.status ?? "none"}>
      <FileButton name="import" accept=".json,application/json" blocked={busy} onPick={(file) => void pick(file)}>
        {t(checking.busy ? "savedTools.import.checking" : "savedTools.import.pick")}
      </FileButton>
      {checking.error !== undefined && <p className="cc-field-error" role="alert">{checking.error}</p>}
      {answer !== undefined && (
        <div ref={result} tabIndex={-1} className="cc-saved-tool-found" role="group" aria-label={t("savedTools.import.pick")}>
          {answer.status === "refused" && <p className="cc-field-error" role="alert" data-saved-tool-refused={answer.code}>{importRefusal(t, answer)}</p>}
          {answer.status === "unsafe" && (
            <div role="alert">
              <p className="cc-field-error">{t("savedTools.import.unsafe")}</p>
              <ul>{answer.blockers.map((blocker) => <li key={`${blocker.kind}:${blocker.where}`} data-saved-tool-blocker={blocker.kind}>{blockerText(t, blocker)}</li>)}</ul>
            </div>
          )}
          {answer.status === "newer-version" && (
            <>
              {answer.name !== undefined && <h4>{fillMessage(t("savedTools.import.okHeading"), { name: answer.name })}</h4>}
              <p role="status">{fillMessage(t("savedTools.import.newer"), { version: answer.schemaVersion })}</p>
              {answer.textFallback !== undefined && <ToolAsWords text={answer.textFallback} open />}
            </>
          )}
          {answer.status === "ok" && (
            <>
              <h4>{fillMessage(t("savedTools.import.okHeading"), { name: answer.name })}</h4>
              <p className="cc-panel-note">{t("savedTools.import.okNote")}</p>
              {answer.inputs.length > 0 && (
                <>
                  <h5>{t("savedTools.tool.inputs")}</h5>
                  <ul>{answer.inputs.map((input, index) => <li key={index}><strong>{input.label}</strong>: {input.fields.join(", ")}</li>)}</ul>
                </>
              )}
              <p className="cc-panel-note">
                {answer.needs.length === 0 ? t("savedTools.needs.none")
                  : fillMessage(t("savedTools.import.needs"), { needs: answer.needs.map((need) => t(NEED_TEXT[need])).join(", ") })}
              </p>
              {answer.compatibility.status === "needs-replacement" && <p role="note">{t("savedTools.state.needs-replacement")}</p>}
              <ToolAsWords text={answer.textFallback} />
              {importing.error !== undefined && <p className="cc-field-error" role="alert">{importing.error}</p>}
              <ToolButton primary name="import-confirm" blocked={busy} onPress={() => void bringIn()}>
                {t(importing.busy ? "savedTools.working" : "savedTools.import.submit")}
              </ToolButton>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** A tool as plain words, for a reader who wants them and for a node that cannot draw it. */
export function ToolAsWords({ text, open = false }: { text: string; open?: boolean }): ReactElement {
  const t = useT();
  return (
    <details className="cc-saved-tool-more" open={open} data-saved-tool-words="true">
      <summary>{t("savedTools.tool.asWords")}</summary>
      <p className="cc-saved-tool-text">{text}</p>
    </details>
  );
}

async function readText(file: Blob): Promise<string | undefined> {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return undefined;
  }
}
