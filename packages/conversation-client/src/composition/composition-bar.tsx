import { type ReactElement, useId, useState } from "react";

import {
  type CompositionDataSpec,
  type CompositionGap,
  type EditPreview,
  type GapState,
  type PartLocale,
  type PreviewRow,
  formatAmount,
  formatCell,
  rowLabel,
  unnamedRowName,
  writeDay,
} from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { type PartHost, focusUndo } from "./part-host.tsx";
import { RowFields, StaleNotes } from "./row-fields.tsx";
import type { CompositionHandle } from "./use-composition.ts";
import { describeSummary } from "./composition-view.ts";
import { unkeptValues } from "./unkept-edits.ts";

/**
 * What a composed surface says about its own rows, above its parts: taking a change back, a change waiting for a yes,
 * what is still needed, what no longer matches and what cannot be done here.
 */

const SHOWN_ROWS = 8;

/** The rows a change touches and every value before and after it, the ones that only follow from it marked as such. */
export function PreviewTable({ preview, spec, locale }: { preview: EditPreview; spec: CompositionDataSpec; locale: PartLocale }): ReactElement {
  const t = useT();
  const line = (row: PreviewRow) => {
    const table = spec.tables.find((entry) => entry.key === row.table);
    const say = (field: string, value: PreviewRow["cells"][number]["before"]) => {
      const column = table?.columns.find((entry) => entry.key === field);
      return (column === undefined ? String(value ?? "") : formatCell(value, column, locale)) || t("composition.value.none");
    };
    return (
      <li key={`${row.table}.${row.row}`} data-preview-row={row.row} data-preview-change={row.change}>
        <strong>{row.name === row.row ? unnamedRowName(row.row, locale) : writeDay(row.name, locale)}</strong> <small>{table?.label}</small>
        {row.change !== "changed" && <span className="cc-badge">{t(row.change === "added" ? "composition.preview.added" : "composition.preview.removed")}</span>}
        <ul>
          {row.cells.map((cell) => (
            <li key={cell.field} data-preview-cell={cell.field} data-follows={cell.follows ? "true" : undefined}>
              {table?.columns.find((entry) => entry.key === cell.field)?.label ?? cell.field}: {say(cell.field, cell.before)} → {say(cell.field, cell.after)}
              {cell.follows && <small> {t("composition.preview.follows")}</small>}
            </li>
          ))}
          {row.stale.map((label) => <li key={label} data-preview-stale="true">⚠ {label}</li>)}
        </ul>
      </li>
    );
  };
  return (
    <div className="cc-preview">
      {preview.rows.length === 0 && <p>{t("composition.preview.noRows")}</p>}
      <ul className="cc-preview-rows">{preview.rows.slice(0, SHOWN_ROWS).map(line)}</ul>
      {preview.rows.length > SHOWN_ROWS && (
        <details>
          <summary>{fillMessage(t("composition.preview.more"), { count: preview.rows.length - SHOWN_ROWS })}</summary>
          <ul className="cc-preview-rows">{preview.rows.slice(SHOWN_ROWS).map(line)}</ul>
        </details>
      )}
      {preview.totals.length > 0 && (
        <ul className="cc-preview-totals">
          {preview.totals.map((total) => {
            const say = (value: number | null) => (value === null ? t("composition.value.none") : formatAmount(value, total.unit, locale));
            return <li key={`${total.table}.${total.label}`} data-preview-total={total.label}><strong>{total.label}</strong>: {say(total.before)} → {say(total.after)}</li>;
          })}
        </ul>
      )}
    </div>
  );
}

/** Something nothing here can do, and the two ways on. Neither runs by itself and neither installs anything. */
function Gap({ gap, state, editable, onEdit }: { gap: CompositionGap; state: GapState | undefined; editable: boolean; onEdit: CompositionHandle["edit"] }): ReactElement {
  const t = useT();
  const stepId = useId();
  const kept = state?.step ?? gap.manual.step;
  const [step, setStep] = useState(kept);
  const [from, setFrom] = useState(kept);
  if (from !== kept) { setFrom(kept); if (step === from) setStep(kept); }
  const choose = (choice: GapState["choice"]) => onEdit({ kind: "gap", gap: gap.id, choice: state?.choice === choice ? null : choice });
  const manual = state?.choice === "manual" || state?.choice === "done";
  return (
    <section className="cc-gap" data-gap={gap.id} data-gap-choice={state?.choice ?? "none"}>
      <p><strong>{fillMessage(t("composition.gap.cannot"), { need: gap.need })}</strong> {t("composition.gap.rest")}</p>
      {editable && (
        <div className="cc-row-actions" role="group" aria-label={gap.need}>
          <button type="button" className="cc-action" data-gap-pick="extension" aria-pressed={state?.choice === "extension"} onClick={() => choose("extension")}>{t("composition.gap.extension")}</button>
          <button type="button" className="cc-action" data-gap-pick="manual" aria-pressed={manual} onClick={() => choose("manual")}>{t("composition.gap.manual")}</button>
        </div>
      )}
      {state?.choice === "extension" && (
        <div data-gap-proposal={gap.id}>
          <p><strong>{gap.extension.name}</strong>: {gap.extension.does}</p>
          <p>{gap.extension.reach.length === 0 ? t("composition.gap.noReach") : fillMessage(t("composition.gap.reach"), { reach: gap.extension.reach.join("; ") })}</p>
          <p className="cc-field-help">{t("composition.gap.nothingInstalled")}</p>
        </div>
      )}
      {manual && (
        <div data-gap-manual={gap.id}>
          <label className="cc-field-label" htmlFor={stepId}>{t("composition.gap.step")}</label>
          <textarea id={stepId} className="cc-field-input" rows={2} maxLength={500} disabled={!editable} value={step} onChange={(event) => setStep(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && step !== kept) { event.stopPropagation(); setStep(kept); } }}
            onBlur={() => { if (step.trim() === "") setStep(kept); else if (step.trim() !== kept) onEdit({ kind: "gap", gap: gap.id, choice: state?.choice ?? "manual", step: step.trim() }); }} />
          <label className="cc-check"><input type="checkbox" data-gap-done={gap.id} disabled={!editable} checked={state?.choice === "done"} onChange={(event) => onEdit({ kind: "gap", gap: gap.id, choice: event.currentTarget.checked ? "done" : "manual" })} /> {t("composition.gap.done")}</label>
        </div>
      )}
    </section>
  );
}

/** What the person changed and the node did not keep: their words, what is there now, and one press to change it again. */
function Unkept({ handle, locale }: { handle: CompositionHandle; locale: PartLocale }): ReactElement | null {
  const t = useT();
  const { unkept, spec, editable, unreached } = handle;
  // While the node has not been reached the rows here still show the change, so there is nothing to compare it with.
  const derived = unreached ? [] : handle.derived;
  if (unkept.length === 0) return null;
  const words = { none: t("composition.value.none"), note: t("composition.sketch.note"), example: t("composition.sketch.examples"), step: t("composition.gap.step") };
  return (
    <section className="cc-proposal" role="alert" data-composition-unkept={unkept.length} aria-label={t("composition.unkept.title")}>
      <h4>{t("composition.unkept.title")}</h4>
      <p>{t(unreached ? "composition.unkept.unreachable" : unkept.some((entry) => entry.answer === "outdated") ? "composition.unkept.outdated" : "composition.unkept.refused")}</p>
      <ul>
        {unkept.map((entry) => (
          <li key={entry.gesture} data-unkept-edit={entry.edit.kind}>
            <strong>{entry.summary === undefined ? t("composition.unkept.change") : describeSummary(t, entry.summary, spec, locale)}</strong>
            {unkeptValues(entry.edit, spec, derived, locale, words).map((value) => (
              <span key={value.label} data-unkept-value={value.label}>{fillMessage(t(value.now === undefined ? "composition.unkept.mine" : "composition.unkept.both"), { field: value.label, now: value.now ?? "", mine: value.mine })}</span>
            ))}
          </li>
        ))}
      </ul>
      {editable && !unreached && (
        <div className="cc-row-actions">
          <button type="button" className="cc-action" data-emphasis="primary" data-unkept-again="true" onClick={(event) => { focusUndo(event.currentTarget); handle.settleUnkept(true); }}>{t("composition.unkept.again")}</button>
          <button type="button" className="cc-action" data-unkept-drop="true" onClick={(event) => { focusUndo(event.currentTarget); handle.settleUnkept(false); }}>{t("composition.unkept.drop")}</button>
        </div>
      )}
    </section>
  );
}

const SHOWN_NEEDS = 5;

export function CompositionBar({ handle, host, history }: { handle: CompositionHandle; host: PartHost; history: boolean }): ReactElement {
  const t = useT();
  const { kept, spec, editable } = handle;
  const locale = host.locale;
  const undo = kept.past[kept.past.length - 1];
  const redo = kept.future[0];
  const name = (summary: Parameters<typeof describeSummary>[1]) => describeSummary(t, summary, spec, locale);
  const missing = handle.derived.flatMap((table) => table.rows.filter((row) => row.missing.length > 0).map((row) => ({ table, row })));
  const stale = handle.derived.flatMap((table) => table.rows.filter((row) => row.stale.length > 0).map((row) => ({ table, row })));
  const last = handle.last;
  const done =
    last === undefined ? ""
    : last.operation === "data.discard" ? t("composition.said.discarded")
    : last.summary === undefined ? (handle.waiting ? "" : t("composition.said.changed"))
    : fillMessage(t(last.operation === "data.undo" ? "composition.said.undone" : last.operation === "data.redo" ? "composition.said.redone" : last.operation === "data.propose" ? "composition.said.proposed" : "composition.said.done"), { what: name(last.summary) });
  const pending = kept.pending;
  const gaps = spec.gaps ?? [];

  return (
    <div className="cc-composition" data-composition-bar="true" data-editable={editable ? "true" : "false"} data-stale-rows={stale.length} data-missing-rows={missing.length}
      // What Undo and Redo would do here, and when: an Undo asked for in words picks the newest (`views-on-screen.ts`).
      data-changed-at={undo?.at} data-changed-what={undo && name(undo.summary)} data-redo-what={redo && name(redo.summary)}>
      {editable ? (
        <div className="cc-composition-tools">
          <button type="button" className="cc-action" data-composition-undo="true" aria-disabled={undo === undefined} onClick={() => { if (undo !== undefined) handle.step("data.undo"); }}
            aria-label={undo === undefined ? undefined : fillMessage(t("composition.undoWhat"), { what: name(undo.summary) })}>{t("composition.undo")}</button>
          <button type="button" className="cc-action" data-composition-redo="true" aria-disabled={redo === undefined} onClick={() => { if (redo !== undefined) handle.step("data.redo"); }}
            aria-label={redo === undefined ? undefined : fillMessage(t("composition.redoWhat"), { what: name(redo.summary) })}>{t("composition.redo")}</button>
          <span className="cc-composition-said" role="status" data-composition-said="true">
            {handle.waiting ? t("composition.said.waiting") : done}{stale.length > 0 && last !== undefined && !handle.waiting ? ` ${fillMessage(t("composition.said.stale"), { count: stale.length })}` : ""}
          </span>
        </div>
      ) : history ? <p className="cc-field-help" data-composition-history="true">{t("composition.history")}</p> : null}
      {handle.refusal !== undefined && (
        <div className="cc-composition-refusal" role="alert" data-composition-refusal="true">
          <p>{t("composition.refused")}</p>
          {handle.refusal !== "" && <details><summary>{t("composition.refusedWhy")}</summary><p lang="en">{handle.refusal}</p></details>}
        </div>
      )}
      <Unkept handle={handle} locale={locale} />
      {pending !== undefined && (
        <section className="cc-proposal" data-composition-proposal="true" aria-label={t("composition.preview.title")}>
          <h4>{t(pending.by === "agent" ? "composition.preview.byClark" : "composition.preview.title")}</h4>
          {handle.preview === undefined ? <p>{t("composition.preview.part")}</p>
            : handle.preview.ok ? (
              <>
                <p>{fillMessage(t("composition.preview.what"), { what: name(handle.preview.preview.summary) })}</p>
                <PreviewTable preview={handle.preview.preview} spec={spec} locale={locale} />
              </>
            ) : <p role="alert" data-preview-refused="true">{t("composition.preview.gone")}</p>}
          {editable && (
            <div className="cc-row-actions">
              <button type="button" className="cc-action" data-emphasis="primary" data-proposal-apply="true" aria-disabled={handle.preview?.ok === false} onClick={() => { if (handle.preview?.ok !== false) handle.step("data.apply"); }}>{t("composition.preview.apply")}</button>
              <button type="button" className="cc-action" data-proposal-discard="true" onClick={() => handle.step("data.discard")}>{t("composition.preview.discard")}</button>
            </div>
          )}
        </section>
      )}
      {missing.length > 0 && (
        <section className="cc-needs" data-composition-missing={missing.length} aria-label={t("composition.missing.title")}>
          <h4>{t("composition.missing.title")}</h4>
          {missing.slice(0, SHOWN_NEEDS).map(({ table, row }) => (
            <div key={`${table.key}.${row.id}`} className="cc-need">
              <strong>{rowLabel(table.spec, row, undefined, host.locale)}</strong>
              {editable ? <RowFields host={host} table={table} row={row} only={row.missing} /> : <span>{row.missing.map((field) => table.spec.columns.find((column) => column.key === field)?.label ?? field).join(", ")}</span>}
            </div>
          ))}
          {missing.length > SHOWN_NEEDS && <p className="cc-field-help">{fillMessage(t("composition.more"), { count: missing.length - SHOWN_NEEDS })}</p>}
        </section>
      )}
      {stale.length > 0 && (
        <details className="cc-needs" data-composition-stale={stale.length}>
          <summary>{fillMessage(t("composition.stale.title"), { count: stale.length })}</summary>
          {stale.slice(0, 20).map(({ table, row }) => (
            <div key={`${table.key}.${row.id}`} className="cc-need"><strong>{rowLabel(table.spec, row, undefined, host.locale)}</strong><StaleNotes host={host} table={table} row={row} /></div>
          ))}
          {stale.length > 20 && <p className="cc-field-help">{fillMessage(t("composition.more"), { count: stale.length - 20 })}</p>}
        </details>
      )}
      {gaps.map((gap) => <Gap key={gap.id} gap={gap} state={kept.gaps[gap.id]} editable={editable} onEdit={handle.edit} />)}
    </div>
  );
}
