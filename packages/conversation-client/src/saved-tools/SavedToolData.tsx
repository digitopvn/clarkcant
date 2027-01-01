import type { SavedToolDetail, SavedToolOpenRequest, SavedToolPreview, SavedToolSource, SavedToolSummary } from "@clarkcant/contracts";
import { randomUuid, MAX_SAVED_TOOL_SOURCES, MAX_SAVED_TOOL_SOURCE_CHARS } from "@clarkcant/contracts";
import { useId, useRef, useState, type ReactElement } from "react";

import { GatewayError } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import {
  NO_CHOICES,
  fitOf,
  dataBlockers,
  openQuestions,
  reasonTexts,
  readDataFile,
  type DataBlocker,
  type ToolDataChoices,
  toolDataRequest,
  choiceFor,
  choicesForSources,
  withField,
  withInput,
  withShownTable,
  withoutLostColumns,
} from "./tool-data-request.ts";
import { FileButton, ToolButton } from "./ToolButton.tsx";
import { fieldRowId, ToolFieldRow } from "./ToolFieldRow.tsx";
import { NEED_TEXT } from "./ToolInputs.tsx";
import { ToolWords } from "./ToolWords.tsx";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

/** Asked once for each press, and again with the same id when that press is tried again, so one view is opened. */
export type OpenTool = (request: Omit<SavedToolOpenRequest, "conversationId">) => Promise<void>;

interface Table {
  sourceId: string;
  /** Absent for text the person typed or pasted. */
  fileName?: string;
  text: string;
  pending?: File;
  problem?: string;
}

const MAX_KB = Math.round(MAX_SAVED_TOOL_SOURCE_CHARS / 1024);

/**
 * Giving a saved tool other data.
 *
 * The node proposes which column fills which place and this shows the proposal with the values it would give, one line for
 * each thing the tool needs. Everything on it can be changed, what cannot be settled is asked, and nothing opens or is
 * saved while a question is open. The data stays on this page until the person asks the node to read it, and the node keeps
 * it only as the view it opens.
 */
export function SavedToolData({ api, detail, hasConversation, onOpen, onVariant }: {
  api: SavedToolsApi;
  detail: SavedToolDetail;
  hasConversation: boolean;
  onOpen: OpenTool;
  onVariant: (variant: SavedToolSummary) => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const reading = useSavedToolWork(t);
  const acting = useSavedToolWork(t);
  const [tables, setTables] = useState<readonly Table[]>([{ sourceId: "data-1", text: "" }]);
  const nextTable = useRef(2);
  /** The data the shown mapping was read from. Text typed since then is not in it, and the page says so. */
  const [matched, setMatched] = useState<readonly SavedToolSource[]>([]);
  const [choices, setChoices] = useState<ToolDataChoices>(NO_CHOICES);
  // Switching back before a reply still needs a fresh mapping, even if the old table id matches again.
  const [switching, setSwitching] = useState<ReadonlySet<string>>(() => new Set());
  const [preview, setPreview] = useState<SavedToolPreview>();
  const [variantName, setVariantName] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  /** The data of the newest reading asked for, which may still be on its way. A choice made meanwhile is about it. */
  const wantedSources = useRef<readonly SavedToolSource[]>([]);
  const opening = useRef<{ request: string; id: string }>(undefined);
  const { toolId, name } = detail.summary;

  const tableName = (table: Table): string =>
    table.fileName ?? (tables.length === 1 ? t("savedTools.data.pasted") : fillMessage(t("savedTools.data.sourceName"), { number: tables.indexOf(table) + 1 }));
  const given = tables.filter((table) => table.text.trim() !== "").map((table): SavedToolSource => ({
    sourceId: table.sourceId, name: tableName(table).slice(0, 120), text: table.text,
  }));
  /** A box over the limit is kept whole and nothing is read from it: cut data would give a view that looks complete. */
  const tooLong = tables.some((table) => table.text.length > MAX_SAVED_TOOL_SOURCE_CHARS);
  const count = (value: number): string => new Intl.NumberFormat(locale).format(value);
  const changedSince = preview !== undefined && JSON.stringify(given) !== JSON.stringify(matched);
  const busy = reading.busy || acting.busy || tables.some((table) => table.pending !== undefined);
  const ready = preview?.ready === true && !changedSince && switching.size === 0;
  const needsData = detail.recipe === undefined || detail.recipe.inputs.length > 0;

  const read = async (sources: readonly SavedToolSource[], wanted: ToolDataChoices): Promise<boolean> => {
    let asked = choicesForSources(wanted, wantedSources.current, sources);
    if (asked !== wanted) setChoices(asked);
    wantedSources.current = sources;
    const answer = await reading.run(async () => {
      const first = await api.preview(toolId, toolDataRequest(detail.version, sources, asked));
      const kept = withoutLostColumns(asked, first);
      if (kept === asked) return first;
      asked = kept;
      return api.preview(toolId, toolDataRequest(detail.version, sources, asked));
    });
    if (answer === undefined) return false;
    // Not `asked` itself: the person may have typed a word since, and that is theirs to keep.
    setChoices((current) => withoutLostColumns(current, answer));
    setPreview(answer);
    setMatched(sources);
    setSwitching(new Set());
    return true;
  };
  const match = async (): Promise<void> => {
    if (busy || tooLong || (needsData && given.length === 0) || !(await read(given, choices))) return;
    // The page grew below the button that was pressed, so focus goes to the start of what is new.
    requestAnimationFrame(() => heading.current?.focus());
  };
  const change = (next: ToolDataChoices): void => {
    setChoices(next);
    void read(wantedSources.current, next);
  };

  const setTable = (sourceId: string, edit: (table: Table) => Table): void => {
    setTables((current) => current.map((table) => table.sourceId === sourceId ? edit(table) : table));
  };
  const pick = async (sourceId: string, file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    setTable(sourceId, ({ problem: _problem, ...table }) => ({ ...table, pending: file }));
    const answer = await readDataFile(file);
    setTable(sourceId, (table) => {
      // A later edit or another file in this box supersedes this read, including any error.
      if (table.pending !== file) return table;
      if (answer.ok) return { sourceId, text: answer.text, fileName: file.name };
      const { pending: _pending, ...kept } = table;
      return { ...kept, problem: fillMessage(t(answer.why === "tooLarge" ? "savedTools.data.tooLarge" : "savedTools.data.notText"), { limit: MAX_KB }) };
    });
  };

  const refusedPreview = (cause: unknown): boolean => {
    if (cause instanceof GatewayError && cause.code === "SAVED_TOOL_NOT_READY" && typeof cause.details.preview === "object" && cause.details.preview !== null) {
      setPreview(cause.details.preview as SavedToolPreview);
    }
    return false;
  };
  const open = async (): Promise<void> => {
    if (busy || !ready) return;
    const request = toolDataRequest(detail.version, matched, choices);
    const asText = JSON.stringify(request);
    if (opening.current?.request !== asText) opening.current = { request: asText, id: `open-${randomUuid()}` };
    const requestId = opening.current.id;
    await acting.run(() => onOpen({ ...request, requestId }), refusedPreview);
  };
  const variantDefault = fillMessage(t("savedTools.variant.nameDefault"), { name, source: matched[0]?.name ?? "2" }).slice(0, 120);
  const chosenName = variantName ?? variantDefault;
  const saveVariant = async (): Promise<void> => {
    if (busy || !ready || chosenName.trim() === "") return;
    const saved = await acting.run(() => api.variant(toolId, { ...toolDataRequest(detail.version, matched, choices), name: chosenName.trim() }), refusedPreview);
    if (saved !== undefined) onVariant(saved);
  };

  const questions = preview === undefined ? 0 : openQuestions(preview);
  const blockers = preview === undefined ? [] : dataBlockers(preview);
  // Data that could not be read is already explained beside its source.
  const blockerText = (blocker: DataBlocker): string | undefined => blocker.kind === "over-limit"
    ? fillMessage(t("savedTools.map.overLimit"), { label: blocker.label, max: blocker.max, count: blocker.extra })
    : blocker.kind === "no-rows" ? fillMessage(t("savedTools.map.noRows"), { label: blocker.label }) : undefined;

  return (
    <div className="cc-saved-tool" data-saved-tool-data="true">
      {needsData && (
        <form className="cc-form" onSubmit={(event) => { event.preventDefault(); void match(); }}>
          {tables.map((table, index) => (
            <div key={table.sourceId} className="cc-field" data-saved-tool-source={table.sourceId}>
              <label className="cc-field-label" htmlFor={`${id}-${table.sourceId}`}>
                {tables.length === 1 ? t("savedTools.data.paste") : fillMessage(t("savedTools.data.sourceName"), { number: index + 1 })}
                {table.fileName === undefined ? "" : ` (${table.fileName})`}
              </label>
              {index === 0 && <p className="cc-field-help" id={`${id}-help`}>{t("savedTools.data.pasteNote")}</p>}
              <textarea
                id={`${id}-${table.sourceId}`}
                className="cc-field-input"
                aria-describedby={table.text.length > MAX_SAVED_TOOL_SOURCE_CHARS ? `${id}-help ${id}-${table.sourceId}-too-long` : `${id}-help`}
                aria-invalid={table.text.length > MAX_SAVED_TOOL_SOURCE_CHARS || undefined}
                rows={6}
                spellCheck={false}
                value={table.text}
                onChange={(event) => {
                  const text = event.target.value;
                  setTable(table.sourceId, () => ({ sourceId: table.sourceId, text }));
                }}
              />
              {table.text.length > MAX_SAVED_TOOL_SOURCE_CHARS && (
                <p className="cc-field-error" id={`${id}-${table.sourceId}-too-long`} role="status" data-saved-tool-too-long="true">
                  {fillMessage(t("savedTools.data.textTooLong"), { limit: count(MAX_SAVED_TOOL_SOURCE_CHARS), length: count(table.text.length) })}
                </p>
              )}
              <div className="cc-saved-tool-inline">
                <FileButton name="data" accept=".csv,.tsv,.txt,.md,.json,text/*,application/json" onPick={(file) => void pick(table.sourceId, file)}>{t("savedTools.data.file")}</FileButton>
                {tables.length > 1 && (
                  <ToolButton name="remove-table" onPress={() => setTables((current) => current.filter((other) => other.sourceId !== table.sourceId))}>
                    {fillMessage(t("savedTools.data.removeSource"), { name: tableName(table) })}
                  </ToolButton>
                )}
              </div>
              {table.problem !== undefined && <p className="cc-field-error" role="alert">{table.problem}</p>}
            </div>
          ))}
          <div className="cc-saved-tool-actions">
            <ToolButton submit primary={preview === undefined || changedSince} name="match" blocked={busy || tooLong || given.length === 0}>
              {t(reading.busy ? "savedTools.working" : "savedTools.data.match")}
            </ToolButton>
            {tables.length < MAX_SAVED_TOOL_SOURCES && (
              <ToolButton name="add-table" onPress={() => { const sourceId = `data-${String(nextTable.current++)}`; setTables((current) => [...current, { sourceId, text: "" }]); }}>
                {t("savedTools.data.addSource")}
              </ToolButton>
            )}
          </div>
        </form>
      )}
      {!needsData && preview === undefined && (
        <ToolButton primary name="match" blocked={busy} onPress={() => void match()}>{t("savedTools.data.match")}</ToolButton>
      )}
      {reading.error !== undefined && <p className="cc-field-error" role="alert" data-saved-tool-error="true">{reading.error}</p>}

      {preview !== undefined && (
        <>
          <section className="cc-saved-tool-part" data-saved-tool-mapping="true">
            <h4 ref={heading} tabIndex={-1}>{t("savedTools.map.heading")}</h4>
            {changedSince
              ? <p className="cc-field-error" role="status">{t("savedTools.data.changed")}</p>
              : <p className="cc-panel-note">{t("savedTools.map.note")}</p>}
            {!changedSince && switching.size === 0 && <Fit preview={preview} />}
            <ul className="cc-saved-tool-sources">
              {preview.sources.map((source) => (
                <li key={source.sourceId} data-saved-tool-source-problem={source.problem}>
                  {source.problem === undefined
                    ? fillMessage(t("savedTools.data.rows"), { name: source.name, count: source.rowCount })
                    : fillMessage(t(`savedTools.data.problem.${source.problem}`), { name: source.name, limit: source.limit ?? "" })}
                </li>
              ))}
            </ul>
            {preview.inputs.map((input) => {
              const selected = choiceFor(choices, input.inputId);
              const waiting = switching.has(input.inputId);
              const editing = waiting ? undefined : withShownTable(choices, input);
              const source = preview.sources.find((candidate) => candidate.sourceId === input.sourceId);
              const changedRows = matched.find((table) => table.sourceId === input.sourceId)?.text !== given.find((table) => table.sourceId === input.sourceId)?.text;
              return (
                <div key={input.inputId} className="cc-saved-tool-input" data-saved-tool-input={input.inputId} data-saved-tool-ready={!waiting && input.ready}>
                  <h5 id={`${id}-${input.inputId}`}>{input.label}</h5>
                  <p className="cc-panel-note">{fillMessage(t("savedTools.map.usedBy"), { parts: input.parts.join(", ") })}</p>
                  <div className="cc-field cc-saved-tool-source-choice">
                    <label className="cc-field-label" htmlFor={`${id}-${input.inputId}-source`}>{fillMessage(t("savedTools.map.source"), { label: input.label })}</label>
                    <select
                      id={`${id}-${input.inputId}-source`}
                      className="cc-field-input"
                      value={selected.sourceId === undefined ? (input.leftOut ? "-" : input.sourceId ?? "") : selected.sourceId ?? "-"}
                      onChange={(event) => {
                        if (event.target.value === "") return;
                        setSwitching((current) => new Set(current).add(input.inputId));
                        change(withInput(choices, input.inputId, { sourceId: event.target.value === "-" ? null : event.target.value, fields: {}, skipBlank: false }));
                      }}
                    >
                      {input.sourceId === null && !input.leftOut && <option value="">{t("savedTools.map.chooseSource")}</option>}
                      {preview.sources.map((candidate) => <option key={candidate.sourceId} value={candidate.sourceId}>{candidate.name}</option>)}
                      <option value="-">{t("savedTools.map.leaveOut")}</option>
                    </select>
                  </div>
                  {editing !== undefined && source !== undefined && source.problem === undefined && (
                    <table className="cc-saved-tool-map" aria-labelledby={`${id}-${input.inputId}`}>
                      <thead>
                        <tr><th scope="col">{t("savedTools.map.field")}</th><th scope="col">{t("savedTools.map.column")}</th><th scope="col">{t("savedTools.map.examples")}</th></tr>
                      </thead>
                      <tbody>
                        {input.fields.map((field) => (
                          <ToolFieldRow
                            key={`${source.sourceId}:${field.key}`}
                            inputId={input.inputId}
                            changedRows={changedRows}
                            field={field}
                            own={selected.fields[field.key]}
                            columns={source.columns}
                            onChange={(choice) => change(withField(editing, input.inputId, field.key, choice))}
                          />
                        ))}
                      </tbody>
                    </table>
                  )}
                  {editing !== undefined && !changedRows && input.blankRows > 0 && (
                    <label className="cc-field-check">
                      <input type="checkbox" checked={selected.skipBlank} onChange={(event) => change(withInput(editing, input.inputId, { skipBlank: event.target.checked }))} />
                      {fillMessage(t("savedTools.fix.skipBlank"), { count: input.blankRows, label: input.label })}
                    </label>
                  )}
                  {!waiting && blockers.filter((blocker) => blocker.inputId === input.inputId).map((blocker) => blockerText(blocker) !== undefined && <p key={blocker.kind} className="cc-panel-note" role="note">{blockerText(blocker)}</p>)}
                </div>
              );
            })}
          </section>

          <ToolWords
            words={preview.words}
            edits={choices.words}
            onEdit={(path, text) => setChoices((current) => ({ ...current, words: { ...current.words, [path]: text } }))}
            onSettled={() => {
              const shown = new Map(preview.words.map((word) => [word.path, word.text]));
              if (Object.entries(choices.words).some(([path, text]) => shown.get(path) !== text)) change(choices);
            }}
          />

          <section className="cc-saved-tool-part" data-saved-tool-needs="true">
            <h4>{t("savedTools.needs.heading")}</h4>
            {preview.needs.length === 0 ? <p className="cc-panel-note">{t("savedTools.needs.none")}</p> : (
              <>
                <p className="cc-panel-note">{t("savedTools.needs.starts")} {t("savedTools.needs.offNote")}</p>
                {preview.needs.map((need) => (
                  <div key={need.needId} data-saved-tool-need={need.needId}>
                    <label className="cc-field-check">
                      <input
                        type="checkbox"
                        checked={choices.allow.includes(need.needId)}
                        onChange={(event) => change({ ...choices, allow: event.target.checked ? [...choices.allow, need.needId] : choices.allow.filter((allowed) => allowed !== need.needId) })}
                      />
                      {fillMessage(t("savedTools.needs.allow"), { need: t(NEED_TEXT[need.kind]) })}
                    </label>
                    <p className="cc-panel-note">{fillMessage(t("savedTools.needs.usedBy"), { parts: need.parts.join(", ") })}</p>
                  </div>
                ))}
              </>
            )}
            {preview.actionsNotCarried.length > 0 && (
              <p className="cc-panel-note" data-saved-tool-actions-left="true">
                {fillMessage(t("savedTools.actions.note"), { actions: preview.actionsNotCarried.map((action) => action.label).join(", ") })}
              </p>
            )}
          </section>

          <section className="cc-saved-tool-part cc-saved-tool-finish">
            <p role="status" data-saved-tool-readiness={ready ? "ready" : "open"}>
              {ready ? t("savedTools.open.ready") : switching.size > 0 && reading.busy ? t("savedTools.working") : changedSince || switching.size > 0 ? t("savedTools.data.changed")
                : preview.problems.length > 0 ? t("savedTools.open.problems")
                : questions > 0 ? fillMessage(t("savedTools.open.notReady"), { count: questions })
                : blockers.map((blocker) => blockerText(blocker) ?? t("savedTools.open.fixData")).join(" ")}
            </p>
            {reasonTexts(preview, t).length > 0 && (
              <ul data-saved-tool-reasons="true">{reasonTexts(preview, t).map((reason) => <li key={reason}>{reason}</li>)}</ul>
            )}
            {preview.problems.length > 0 && (
              <details className="cc-saved-tool-more">
                <summary>{t("savedTools.open.details")}</summary>
                <ul>{preview.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
              </details>
            )}
            {acting.error !== undefined && <p className="cc-field-error" role="alert" data-saved-tool-error="true">{acting.error}</p>}
            <div className="cc-saved-tool-actions">
              <ToolButton primary={ready} name="open" blocked={!ready || busy} onPress={() => void open()}>{t(hasConversation ? "savedTools.open.submit" : "savedTools.open.submitNew")}</ToolButton>
            </div>
            <form className="cc-saved-tool-variant" onSubmit={(event) => { event.preventDefault(); void saveVariant(); }}>
              <div className="cc-field">
                <label className="cc-field-label" htmlFor={`${id}-variant`}>{t("savedTools.variant.name")}</label>
                <input id={`${id}-variant`} className="cc-field-input" required maxLength={120} value={chosenName} onChange={(event) => setVariantName(event.target.value)} />
                <p className="cc-field-help">{t("savedTools.variant.note")}</p>
              </div>
              <ToolButton submit name="variant" blocked={!ready || busy || chosenName.trim() === ""}>{t("savedTools.variant.submit")}</ToolButton>
            </form>
          </section>
        </>
      )}
    </div>
  );
}

/** What fits and what does not, before the long list of it, with a way straight to each place that waits for an answer. */
function Fit({ preview }: { preview: SavedToolPreview }): ReactElement | null {
  const t = useT();
  const { fits, total, open } = fitOf(preview);
  if (total === 0) return null;
  return (
    <div className="cc-saved-tool-fit" data-saved-tool-fit={`${String(fits)}/${String(total)}`}>
      <p role="status">{fillMessage(t(open.length === 0 ? "savedTools.map.fitAll" : "savedTools.map.fit"), { fits, total })}</p>
      {open.length > 0 && (
        <div className="cc-saved-tool-actions">
          {open.map(({ inputId, key, label }) => (
            <ToolButton key={`${inputId}/${key}`} name="go-to-field" label={fillMessage(t("savedTools.map.goTo"), { field: label })} onPress={() => {
              const row = document.getElementById(fieldRowId(inputId, key));
              row?.scrollIntoView({ block: "center" });
              row?.querySelector<HTMLElement>("select, input")?.focus({ preventScroll: true });
            }}
            >
              {label}
            </ToolButton>
          ))}
        </div>
      )}
    </div>
  );
}
