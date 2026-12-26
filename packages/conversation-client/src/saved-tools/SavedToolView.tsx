import type { SavedToolBlocker, SavedToolDetail, SavedToolEditRequest, SavedToolMissingPart, SavedToolRecipe } from "@clarkcant/contracts";
import { randomUuid, savedToolPartName, savedToolPartsGoneWith } from "@clarkcant/contracts";
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { GatewayError } from "../api.ts";
import { desktopDialogLabels } from "../artifact-messages.ts";
import { saveForPerson } from "../download.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { SavedToolNote, SavedToolsView } from "../widget-library/widget-library-state.ts";
import { blockerText, partName, standInName } from "./saved-tool-text.ts";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import { type OpenTool, SavedToolData } from "./SavedToolData.tsx";
import { ToolAsWords } from "./SavedToolsList.tsx";
import { ToolButton } from "./ToolButton.tsx";
import { ToolEditForm } from "./ToolEditForm.tsx";
import { focusHeadingIfLost, ToolHeading } from "./ToolHeading.tsx";
import { ToolHistory } from "./ToolHistory.tsx";
import { NEED_TEXT, ToolInputs } from "./ToolInputs.tsx";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

/**
 * One saved tool: what it needs, whether this node can draw it, and everything that can be done with it.
 *
 * Nothing here opens by being looked at. Opening is a press, a tool whose parts are gone asks what takes their place,
 * and a tool this node cannot read is shown as its words and offers only what is safe on a tool nobody could read.
 */
export function SavedToolView({ api, view, hasConversation, onView, onOpen }: {
  api: SavedToolsApi;
  view: Extract<SavedToolsView, { view: "tool" }>;
  hasConversation: boolean;
  onView: (view: SavedToolsView) => void;
  onOpen: (toolId: string, request: Parameters<OpenTool>[0]) => Promise<void>;
}): ReactElement {
  const t = useT();
  const { toolId, task } = view;
  const reading = useSavedToolWork(t);
  const acting = useSavedToolWork(t);
  const [detail, setDetail] = useState<SavedToolDetail>();
  /** What was just done here. Null once something else has been asked for, so what the view arrived with is not said again. */
  const [said, setSaid] = useState<string | null>();
  const [blockers, setBlockers] = useState<readonly SavedToolBlocker[]>();
  const opening = useRef<string>(undefined);

  const read = reading.run;
  const load = useCallback(async (version?: number): Promise<SavedToolDetail | undefined> => {
    const answer = await read(() => api.detail(toolId, version));
    if (answer !== undefined) setDetail(answer);
    return answer;
  }, [api, read, toolId]);
  useEffect(() => { void load(); }, [load]);

  if (detail === undefined) {
    return reading.error === undefined
      ? <p className="cc-panel-note" role="status">{t("savedTools.loading")}</p>
      : (
        <div className="cc-saved-tool-actions" role="alert">
          <p className="cc-field-error" data-saved-tool-error="true">{reading.error}</p>
          <ToolButton name="retry" onPress={() => void load()}>{t("savedTools.retry")}</ToolButton>
        </div>
      );
  }

  const { summary, recipe, compatibility, version } = detail;
  const older = version !== summary.version;
  const busy = reading.busy || acting.busy;
  const note = said === undefined && view.note !== undefined ? noteText(t, view.note) : said ?? undefined;

  const show = async (wanted?: number): Promise<void> => {
    await load(wanted);
    focusHeadingIfLost();
  };
  /** Does one thing to the tool, then shows it as the node now has it. A tool changed elsewhere is read again and said. */
  const act = async <T,>(work: () => Promise<T>, onRefused?: (cause: unknown) => boolean): Promise<T | undefined> => {
    if (busy) return undefined;
    setSaid(null);
    setBlockers(undefined);
    return acting.run(work, (cause) => {
      if (cause instanceof GatewayError && cause.code === "SAVED_TOOL_CHANGED") void load();
      return onRefused?.(cause) === true;
    });
  };
  const changed = async (work: () => Promise<{ version: number }>, sentence: (version: number) => string): Promise<void> => {
    const done = await act(work);
    if (done === undefined) return;
    await load();
    setSaid(sentence(done.version));
    focusHeadingIfLost();
  };

  const exportFile = async (withoutSample: boolean): Promise<void> => {
    const saved = await act(async () => {
      const { file, filename } = await api.exportFile(toolId, { ...(older ? { version } : {}), withoutSample });
      const blob = new Blob([JSON.stringify(file)], { type: "application/json" });
      return saveForPerson(blob, filename, { mimeType: "application/json", labels: desktopDialogLabels(t) });
    }, (cause) => {
      if (!(cause instanceof GatewayError) || cause.code !== "SAVED_TOOL_NOT_PORTABLE" || !Array.isArray(cause.details.blockers)) return false;
      setBlockers(cause.details.blockers as SavedToolBlocker[]);
      return true;
    });
    if (saved !== undefined && saved.outcome !== "cancelled") setSaid(fillMessage(t("savedTools.tool.exported"), { file: saved.name }));
    focusHeadingIfLost();
  };
  const clone = async (): Promise<void> => {
    const copy = await act(() => api.clone(toolId, fillMessage(t("savedTools.tool.cloneName"), { name: summary.name }).slice(0, 120)));
    if (copy !== undefined) onView({ view: "tool", toolId: copy.toolId, note: { kind: "cloned", name: copy.name } });
  };
  const remove = async (): Promise<void> => {
    const gone = await act(async () => { await api.remove(toolId); return true; });
    if (gone === true) onView({ view: "list", deleted: { toolId, name: summary.name } });
  };
  const openSample = async (): Promise<void> => {
    opening.current ??= `open-${randomUuid()}`;
    const requestId = opening.current;
    await act(() => onOpen(toolId, { version, sources: [], sample: true, requestId }));
  };

  if (task === "data" && recipe !== undefined && compatibility.status === "ready") {
    return (
      <>
        <ToolHeading key="data">{fillMessage(t("savedTools.data.title"), { name: summary.name })}</ToolHeading>
        <SavedToolData
          key={version}
          api={api}
          detail={detail}
          hasConversation={hasConversation}
          onOpen={(request) => onOpen(toolId, request)}
          onVariant={(variant) => onView({ view: "tool", toolId: variant.toolId, note: { kind: "variantSaved", name: variant.name } })}
        />
      </>
    );
  }
  if (task === "edit" && recipe !== undefined && !older) {
    return (
      <>
        <ToolHeading key="edit">{t("savedTools.edit.title")}</ToolHeading>
        <ToolEditForm
          api={api}
          detail={detail}
          recipe={recipe}
          onChanged={() => void load()}
          onDone={(saved) => {
            setSaid(saved === undefined ? null
              : saved === version ? t("savedTools.tool.unchanged") : fillMessage(t("savedTools.tool.edited"), { version: saved }));
            void load();
            onView({ view: "tool", toolId });
          }}
        />
      </>
    );
  }

  const usable = recipe !== undefined && compatibility.status === "ready";
  const notMadeAgain = recipe?.actions.filter((action) => !action.returns) ?? [];
  return (
    <div className="cc-saved-tool" data-saved-tool={toolId} data-saved-tool-version={version} data-saved-tool-status={compatibility.status}>
      <ToolHeading key={`about:${toolId}`}>{summary.name}</ToolHeading>
      {summary.variantOf !== undefined && <p className="cc-panel-note">{fillMessage(t("savedTools.variantOf"), { name: summary.variantOf.name })}</p>}
      {recipe?.description !== undefined && recipe.description !== "" && <p>{recipe.description}</p>}
      {note !== undefined && <p role="status" data-saved-tool-note="true">{note}</p>}
      {acting.error !== undefined && <p className="cc-field-error" role="alert" data-saved-tool-error="true">{acting.error}</p>}
      {reading.error !== undefined && <p className="cc-field-error" role="alert" data-saved-tool-error="true">{reading.error}</p>}
      {older && (
        <div className="cc-saved-tool-inline" data-saved-tool-older={version}>
          <p>{fillMessage(t("savedTools.tool.older"), { version, current: summary.version })}</p>
          <ToolButton name="current" blocked={busy} onPress={() => void show()}>{t("savedTools.tool.backToCurrent")}</ToolButton>
        </div>
      )}

      {compatibility.status === "read-only" && <p role="note" data-saved-tool-read-only={compatibility.reason}>{t(`savedTools.readOnly.${compatibility.reason}`)}</p>}
      {compatibility.status === "needs-replacement" && recipe !== undefined && (
        <MissingParts
          key={version}
          recipe={recipe}
          parts={compatibility.parts}
          editable={!older}
          busy={busy}
          onSettle={(change) => void changed(() => api.edit(toolId, { expectedVersion: version, ...change }), (next) => fillMessage(t("savedTools.tool.edited"), { version: next }))}
        />
      )}

      {blockers !== undefined && (
        <div role="alert" className="cc-saved-tool-found" data-saved-tool-blocked="true">
          <p>{t("savedTools.blockers.export")}</p>
          <ul>{blockers.map((blocker) => <li key={`${blocker.kind}:${blocker.where}`} data-saved-tool-blocker={blocker.kind}>{blockerText(t, blocker)}</li>)}</ul>
          {blockers.some((blocker) => blocker.kind !== "sample")
            ? <p>{t("savedTools.blockers.editNote")}</p>
            : <ToolButton primary name="export-without-sample" blocked={busy} onPress={() => void exportFile(true)}>{t("savedTools.blockers.withoutSample")}</ToolButton>}
        </div>
      )}

      <div className="cc-saved-tool-actions">
        {usable && (
          <ToolButton primary={blockers === undefined} name="use" blocked={busy} onPress={() => onView({ view: "tool", toolId, task: "data" })}>
            {t(recipe.inputs.length > 0 ? "savedTools.tool.use" : "savedTools.tool.openAgain")}
          </ToolButton>
        )}
        {usable && recipe.sample !== undefined && <ToolButton name="open-sample" blocked={busy} onPress={() => void openSample()}>{t("savedTools.tool.openSample")}</ToolButton>}
        {recipe !== undefined && !older && <ToolButton name="edit" blocked={busy} onPress={() => onView({ view: "tool", toolId, task: "edit" })}>{t("savedTools.tool.edit")}</ToolButton>}
        {recipe !== undefined && !older && <ToolButton name="clone" blocked={busy} onPress={() => void clone()}>{t("savedTools.tool.clone")}</ToolButton>}
        {recipe !== undefined && (
          <ToolButton name="export" blocked={busy} onPress={() => void exportFile(false)}>
            {older ? fillMessage(t("savedTools.tool.exportVersion"), { version }) : t("savedTools.tool.export")}
          </ToolButton>
        )}
        {!older && <ToolButton name="delete" blocked={busy} onPress={() => void remove()}>{t("savedTools.tool.delete")}</ToolButton>}
      </div>
      {recipe?.sample !== undefined && <p className="cc-panel-note">{t("savedTools.tool.sampleNote")}</p>}
      {recipe?.kept !== undefined && <p className="cc-panel-note" data-saved-tool-kept-content="true">{t("savedTools.tool.contentNote")}</p>}

      {recipe !== undefined && recipe.inputs.length > 0 && (
        <section className="cc-saved-tool-part">
          <h4>{t("savedTools.tool.inputs")}</h4>
          <ToolInputs inputs={recipe.inputs} />
        </section>
      )}
      {recipe !== undefined && (
        <section className="cc-saved-tool-part" data-saved-tool-needs="true">
          <h4>{t("savedTools.needs.heading")}</h4>
          {recipe.needs.length === 0 ? <p className="cc-panel-note">{t("savedTools.needs.none")}</p> : (
            <>
              <ul>{recipe.needs.map((need) => <li key={need.needId}>{t(NEED_TEXT[need.kind])}</li>)}</ul>
              <p className="cc-panel-note">{t("savedTools.needs.starts")}</p>
            </>
          )}
        </section>
      )}
      {notMadeAgain.length > 0 && (
        <section className="cc-saved-tool-part">
          <h4>{t("savedTools.actions.heading")}</h4>
          <p className="cc-panel-note">{fillMessage(t("savedTools.actions.note"), { actions: notMadeAgain.map((action) => action.label).join(", ") })}</p>
        </section>
      )}
      <ToolAsWords key={`words:${String(recipe === undefined)}`} text={detail.textFallback} open={recipe === undefined} />
      <ToolHistory
        api={api}
        detail={detail}
        busy={busy}
        onShow={(wanted) => void show(wanted)}
        onRestore={(wanted) => void changed(
          () => api.restore(toolId, wanted, summary.version),
          (next) => fillMessage(t("savedTools.history.restored"), { from: wanted, version: next }),
        )}
        onUndo={() => void changed(() => api.undo(toolId, summary.version), (next) => fillMessage(t("savedTools.history.undone"), { version: next }))}
      />
    </div>
  );
}

type Translate = ReturnType<typeof useT>;

function noteText(t: Translate, note: SavedToolNote): string {
  if (note.kind === "imported") return fillMessage(t("savedTools.import.imported"), { name: note.name });
  return fillMessage(t(`savedTools.tool.${note.kind}`), { name: note.name });
}

/** The answer that a part is left out of the tool, beside the parts that could stand in for it. */
const LEAVE_OUT = "-";

/**
 * Parts this node cannot draw as the tool was made with them, and the person's answer for each: another part in its place,
 * or the tool without it. What still works is named first, because that is what a person needs to know to decide.
 */
function MissingParts({ recipe, parts, editable, busy, onSettle }: {
  recipe: SavedToolRecipe;
  parts: readonly SavedToolMissingPart[];
  editable: boolean;
  busy: boolean;
  onSettle: (change: Pick<SavedToolEditRequest, "replace" | "leaveOut">) => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const { sections } = recipe.composition;
  const gone = new Set(parts.map((part) => part.sectionId));
  const works = sections.filter((section) => !gone.has(section.sectionId));
  const leaveOut = parts.filter((part) => chosen[part.sectionId] === LEAVE_OUT).map((part) => part.sectionId);
  const replace = parts.flatMap((part) => {
    const candidate = part.candidates.find((option) => `${option.id}@${option.version}` === chosen[part.sectionId]);
    return candidate === undefined ? [] : [{ sectionId: part.sectionId, id: candidate.id, version: candidate.version }];
  });
  // A control that only steers a part being left out goes with it, and is named so nothing disappears unannounced.
  const alongWith = [...savedToolPartsGoneWith(recipe.composition, new Set(leaveOut))].filter((sectionId) => !leaveOut.includes(sectionId));
  const nameOf = (sectionId: string): string => savedToolPartName(sections.find((section) => section.sectionId === sectionId) ?? { sectionId, props: {} });
  const nothingLeft = leaveOut.length + alongWith.length === sections.length;
  const settled = replace.length + leaveOut.length === parts.length && !nothingLeft;
  return (
    <section className="cc-saved-tool-part" data-saved-tool-missing="true">
      <h4>{t("savedTools.missing.heading")}</h4>
      {works.length > 0 && (
        <p data-saved-tool-still-works="true">{fillMessage(t("savedTools.missing.works"), { parts: works.map(savedToolPartName).join(", ") })}</p>
      )}
      {parts.map((part) => (
        <div key={part.sectionId} className="cc-saved-tool-input" data-saved-tool-missing-part={part.sectionId}>
          <p>{fillMessage(t(`savedTools.missing.${part.reason}`), { title: part.title })}</p>
          <p className="cc-panel-note">{fillMessage(t("savedTools.missing.part"), { part: `${partName(part.id, locale)} ${part.version}` })}</p>
          {part.candidates.length === 0 && <p className="cc-panel-note">{t("savedTools.missing.none")}</p>}
          {editable && (part.candidates.length > 0 || works.length > 0) && (
            <div className="cc-field">
              <label className="cc-field-label" htmlFor={`${id}-${part.sectionId}`}>{fillMessage(t("savedTools.missing.choose"), { title: part.title })}</label>
              <select
                id={`${id}-${part.sectionId}`}
                className="cc-field-input"
                value={chosen[part.sectionId] ?? ""}
                onChange={(event) => setChosen((current) => ({ ...current, [part.sectionId]: event.target.value }))}
              >
                <option value="">{t("savedTools.missing.keep")}</option>
                <option value={LEAVE_OUT}>{t("savedTools.missing.leaveOut")}</option>
                {part.candidates.map((option) => {
                  const ref = `${option.id}@${option.version}`;
                  return <option key={ref} value={ref}>{fillMessage(t("savedTools.missing.standIn"), { part: standInName(option, part.candidates, locale) })}</option>;
                })}
              </select>
            </div>
          )}
        </div>
      ))}
      {editable && (
        <>
          {alongWith.length > 0 && !nothingLeft && (
            <p role="status">{fillMessage(t("savedTools.parts.alongWith"), { parts: alongWith.map(nameOf).join(", ") })}</p>
          )}
          {nothingLeft && <p className="cc-field-error" role="alert">{t("savedTools.error.SAVED_TOOL_NO_PART_LEFT")}</p>}
          <p className="cc-panel-note">{t("savedTools.missing.note")}</p>
          <div className="cc-saved-tool-actions">
            <ToolButton
              primary
              name="replace"
              blocked={busy || !settled}
              onPress={() => onSettle({ ...(replace.length === 0 ? {} : { replace }), ...(leaveOut.length === 0 ? {} : { leaveOut }) })}
            >
              {t("savedTools.missing.apply")}
            </ToolButton>
          </div>
        </>
      )}
    </section>
  );
}
