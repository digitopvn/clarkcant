import { type ReactElement, useEffect, useId, useRef, useState } from "react";

import { type CompositionColumn, type DerivedRow, type DerivedTable, type ValueOrigin, columnValue, formatAmount, formatCell, isEditable, rowLabel, unnamedRowName, writeDay } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { type PartHost, daysItCouldBe, findRow, focusRow, focusUndo, followedTable, placeColumns, typedText, typedValue, usePartHost, wantedText } from "./part-host.tsx";

export const ORIGIN_KEYS: Readonly<Record<ValueOrigin, MessageKey>> = {
  user: "composition.origin.user",
  file: "composition.origin.file",
  stated: "composition.origin.stated",
  calculated: "composition.origin.calculated",
  assumed: "composition.origin.assumed",
};

/** Where a value came from, said only where it is not what the rest of its column is. */
export function OriginMark({ table, row, column }: { table: DerivedTable; row: DerivedRow; column: CompositionColumn }): ReactElement | null {
  const t = useT();
  const origin = row.origins[column.key];
  const usual = column.origin ?? table.spec.origin;
  if (origin === undefined || row.cells[column.key] === null || column.calculate !== undefined || (origin === usual && origin !== "assumed")) return null;
  return <small className="cc-origin" data-origin={origin}>{t(ORIGIN_KEYS[origin])}</small>;
}

/** Rows of another table by name, for a value that says which of them this one follows. */
function optionsFor(host: PartHost, table: DerivedTable, column: CompositionColumn): { value: string; label: string }[] | undefined {
  const followed = followedTable(table.spec, column);
  if (followed !== undefined) return host.tables.find((entry) => entry.key === followed)?.rows.map((row) => ({ value: row.id, label: rowLabel(entrySpec(host, followed) ?? table.spec, row, undefined, host.locale) }));
  if (column.type === "choice") return (column.options ?? []).map((option) => ({ value: option, label: option }));
  return undefined;
}
const entrySpec = (host: PartHost, key: string) => host.tables.find((entry) => entry.key === key)?.spec;

interface FieldProps {
  host: PartHost;
  table: DerivedTable;
  row: DerivedRow;
  column: CompositionColumn;
  id?: string;
  describedBy?: string;
  /** Close an editor that opened in place of a value. */
  onDone?: (kept: boolean) => void;
  autoFocus?: boolean;
  label: string;
}

/**
 * One value of one row, being typed.
 *
 * Enter and leaving the field keep it, Escape puts back what was there. A value the column cannot hold is said next to
 * the field and stays typed, so nobody has to type it again to correct it. Enter on a value Clark assumed says it is
 * right; only leaving the field says nothing about it.
 */
export function RowValueField({ host, table, row, column, id, onDone, autoFocus, label }: FieldProps): ReactElement {
  const t = useT();
  const stored = typedText(row.cells[column.key], host.locale, column.type);
  const [text, setText] = useState(stored);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  /** The days a typed date could be, offered as presses until the person says which. */
  const [days, setDays] = useState<readonly string[]>([]);
  const problemId = useId();
  const [from, setFrom] = useState(stored);
  if (from !== stored) {
    // The row changed under the field: a drag, an undo, or this field's own change. What is half typed stays.
    setFrom(stored);
    if (text === from) setText(stored);
  }
  const settled = useRef(false);
  const options = optionsFor(host, table, column);
  const write = (value: string, meant = false): boolean => {
    const typed = typedValue(column, value, host.locale, placeColumns(table.spec).includes(column.key));
    const read = typed === undefined ? undefined : columnValue(column, typed);
    const either = daysItCouldBe(column, value, host.locale);
    setDays(either);
    if (either.length > 0) {
      setProblem(fillMessage(t("composition.value.whichDay"), { written: value.trim() }));
      return false;
    }
    if (read?.ok !== true) {
      setProblem(wantedText(t, column, (number) => formatAmount(number, column.unit, host.locale), typed));
      return false;
    }
    setProblem(undefined);
    if (read.value === (row.cells[column.key] ?? null) && !(meant && row.origins[column.key] === "assumed" && read.value !== null)) return true;
    return host.edit({ kind: "set", table: table.key, row: row.id, cells: { [column.key]: read.value } });
  };
  /** Keeps what was typed. A row given its name is a new element under that name, so focus is brought to it there. */
  const keep = (from: Element, value: string, meant?: boolean): boolean => {
    const surface = from.closest(".cc-surface");
    if (!write(value, meant)) return false;
    if (column.key === table.spec.rowId && value.trim() !== "") focusRow(surface, `${value.trim()}.${column.key}`);
    return true;
  };
  const common = {
    id, "aria-label": id === undefined ? label : undefined, "data-row-field": `${table.key}.${column.key}`, className: "cc-field-input",
    "aria-invalid": problem === undefined ? undefined : true, "aria-describedby": problem === undefined ? undefined : problemId,
    "aria-required": column.required === true ? true : undefined,
  } as const;

  if (options !== undefined) {
    return (
      <select {...common} autoFocus={autoFocus} value={stored} onChange={(event) => { write(event.currentTarget.value); onDone?.(true); }} onBlur={() => onDone?.(true)}
        onKeyDown={(event) => { if (event.key === "Escape" && onDone !== undefined) { event.stopPropagation(); onDone(false); } }}>
        {(stored === "" || column.required !== true) && <option value="">{t("composition.value.none")}</option>}
        {stored !== "" && !options.some((option) => option.value === stored) && <option value={stored}>{stored}</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    );
  }
  return (
    <>
      <input
        {...common}
        type="text"
        inputMode={column.type === "number" ? "decimal" : undefined}
        autoFocus={autoFocus}
        maxLength={500}
        value={text}
        placeholder={column.type === "number" && column.unit !== undefined ? column.unit : column.type === "date" ? t("composition.value.dateExample") : undefined}
        onFocus={(event) => { if (onDone !== undefined) event.currentTarget.select(); }}
        onChange={(event) => { setText(event.currentTarget.value); setProblem(undefined); setDays([]); }}
        onBlur={(event) => {
          if (settled.current) return;
          if (keep(event.currentTarget, event.currentTarget.value)) onDone?.(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (keep(event.currentTarget, event.currentTarget.value, true)) { settled.current = onDone !== undefined; onDone?.(true); }
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            settled.current = onDone !== undefined;
            setText(stored);
            setProblem(undefined);
            setDays([]);
            onDone?.(false);
          }
        }}
      />
      {problem !== undefined && <span id={problemId} className="cc-field-error" role="alert">{problem}</span>}
      {days.length > 0 && (
        <span className="cc-row-actions" role="group" aria-label={problem}>
          {days.map((day) => (
            <button key={day} type="button" className="cc-action" data-which-day={day}
              onClick={() => { if (write(day, true)) { setText(typedText(day, host.locale, column.type)); settled.current = onDone !== undefined; onDone?.(true); } }}>
              {writeDay(day, host.locale)}
            </button>
          ))}
        </span>
      )}
    </>
  );
}

const placed = (column: CompositionColumn) => column.type !== "picture" && column.type !== "crop";

/** Every value of one row: the ones a person may change as fields, the ones worked out as text. */
export function RowFields({ host, table, row, only }: { host: PartHost; table: DerivedTable; row: DerivedRow; only?: readonly string[] }): ReactElement {
  const t = useT();
  const base = useId();
  const columns = table.spec.columns.filter((column) => (only === undefined ? placed(column) && column.key !== table.spec.rowId : only.includes(column.key)));
  return (
    <div className="cc-row-fields" data-row-fields={row.id}>
      {columns.map((column) => {
        const id = `${base}-${column.key}`;
        const name = `${column.label}${column.unit === undefined ? "" : ` (${column.unit})`}`;
        const editable = host.editable && isEditable(table.spec, column);
        return (
          <div key={column.key} className="cc-row-field" data-missing={row.missing.includes(column.key) ? "true" : undefined}>
            {editable ? (
              <>
                <label className="cc-field-label" htmlFor={id}>{name}</label>
                {column.type === "boolean" ? (
                  <input id={id} type="checkbox" data-row-field={`${table.key}.${column.key}`} checked={row.cells[column.key] === true}
                    onChange={(event) => host.edit({ kind: "set", table: table.key, row: row.id, cells: { [column.key]: event.currentTarget.checked } })} />
                ) : (
                  <RowValueField host={host} table={table} row={row} column={column} id={id} label={name} />
                )}
              </>
            ) : (
              <>
                <span className="cc-field-label">{name}</span>
                <output data-row-value={`${table.key}.${column.key}`}>{formatCell(row.cells[column.key], { type: column.type }, host.locale) || t("composition.value.none")}</output>
              </>
            )}
            <OriginMark table={table} row={row} column={column} />
            {editable && row.origins[column.key] === "assumed" && (row.cells[column.key] ?? null) !== null && (
              <button type="button" className="cc-action" data-origin-confirm={`${table.key}.${column.key}`}
                aria-label={fillMessage(t("composition.origin.confirmWhat"), { column: column.label, row: rowLabel(table.spec, row, undefined, host.locale), value: formatCell(row.cells[column.key], column, host.locale) })}
                onClick={(event) => { if (host.edit({ kind: "set", table: table.key, row: row.id, cells: { [column.key]: row.cells[column.key] ?? null } })) focusUndo(event.currentTarget); }}>
                {t("composition.origin.confirm")}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Why a row no longer matches what it follows, what changed, and the press that says it matches again. */
export function StaleNotes({ host, table, row }: { host: PartHost; table: DerivedTable; row: DerivedRow }): ReactElement | null {
  const t = useT();
  if (row.stale.length === 0) return null;
  return (
    <div className="cc-stale" data-stale-row={row.id}>
      {row.stale.map((mark) => {
        const followed = findRow(host, mark.table, mark.row);
        const columnOf = (field: string) => followed?.table.spec.columns.find((column) => column.key === field);
        const changes = mark.changes.map((change) => {
          const column = columnOf(change.field) ?? { type: "text" as const, label: change.field };
          return `${column.label}: ${formatCell(change.was, column, host.locale) || t("composition.value.none")} → ${formatCell(change.now, column, host.locale) || t("composition.value.none")}`;
        });
        return (
          <p key={mark.relation}>
            <strong>{mark.label}</strong>{" "}
            {mark.gone
              ? fillMessage(t("composition.stale.gone"), { name: unnamedRowName(mark.row, host.locale) })
              : fillMessage(t("composition.stale.changed"), { name: followed === undefined ? unnamedRowName(mark.row, host.locale) : rowLabel(followed.table.spec, followed.row, undefined, host.locale), changes: changes.join("; ") })}
          </p>
        );
      })}
      {host.editable && (
        <button type="button" className="cc-action" data-stale-sync={row.id} onClick={(event) => { if (host.edit({ kind: "sync", table: table.key, row: row.id })) focusUndo(event.currentTarget); }}>
          {fillMessage(t("composition.stale.sync"), { name: rowLabel(table.spec, row, undefined, host.locale) })}
        </button>
      )}
    </div>
  );
}

/**
 * A value in a table of the surface's own rows.
 *
 * The value is a button: pressing it, or Enter on it, turns it into a field, and the focus comes back to it afterwards.
 * Outside such a surface there is no host and the table shows the text it always did.
 */
export function TableCell({ rowId, field, text, first }: { rowId: string; field: string; text: string; first: boolean }): ReactElement {
  const host = usePartHost();
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (open || !back.current) return;
    back.current = false;
    if (document.activeElement === null || document.activeElement === document.body) button.current?.focus();
  }, [open]);
  const [table] = host?.shown ?? [];
  const row = table?.rows.find((entry) => entry.id === rowId);
  const column = table?.spec.columns.find((entry) => entry.key === field);
  if (host === undefined || table === undefined || row === undefined || column === undefined) return <>{text}</>;

  const name = rowLabel(table.spec, row, undefined, host.locale);
  const origin = row.origins[field];
  const missing = row.missing.includes(field);
  // The column that names rows takes a value only while the row has none, as for a row added here.
  const editable = host.editable && isEditable(table.spec, column) && (field !== table.spec.rowId || (row.cells[field] ?? null) === null) && placed(column);
  const followed = followedTable(table.spec, column);
  const target = followed === undefined || row.cells[field] === null ? undefined : findRow(host, followed, String(row.cells[field]));
  const shown = target === undefined ? text : rowLabel(target.table.spec, target.row, undefined, host.locale);
  const said = fillMessage(t("composition.cell.change"), {
    column: column.label, row: name, value: shown === "" ? t("composition.value.none") : shown,
    // An empty cell holds nothing anybody could have given or assumed.
    origin: origin === undefined || (row.cells[field] ?? null) === null ? "" : t(ORIGIN_KEYS[origin]),
  });
  return (
    <span className="cc-cell" data-cell={`${rowId}.${field}`} data-origin={origin} onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }} onClick={editable ? (event) => event.stopPropagation() : undefined}>
      {!editable ? (
        <span>{shown || (missing ? <em className="cc-missing">{t("composition.value.needed")}</em> : "")}</span>
      ) : column.type === "boolean" ? (
        <input type="checkbox" aria-label={said} checked={row.cells[field] === true} onChange={(event) => host.edit({ kind: "set", table: table.key, row: rowId, cells: { [field]: event.currentTarget.checked } })} />
      ) : open ? (
        <RowValueField host={host} table={table} row={row} column={column} label={said} autoFocus onDone={() => { back.current = true; setOpen(false); }} />
      ) : (
        <button ref={button} type="button" className="cc-cell-value" aria-label={said} onClick={() => setOpen(true)}>
          {shown || <em className="cc-missing">{missing ? t("composition.value.needed") : t("composition.value.none")}</em>}
        </button>
      )}
      {!open && <OriginMark table={table} row={row} column={column} />}
      {first && row.stale.map((mark) => <span key={mark.relation} className="cc-badge" data-tone="warn" data-stale-mark={rowId}>{mark.label}</span>)}
      {first && host.editable && (
        <button type="button" className="cc-row-remove" data-row-remove={rowId} aria-label={fillMessage(t("composition.row.remove"), { name })}
          onClick={(event) => { if (host.edit({ kind: "remove", table: table.key, row: rowId })) focusUndo(event.currentTarget); }}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </span>
  );
}
