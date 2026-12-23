import { type ReactElement, useId, useState } from "react";

import {
  type CompositionColumn,
  type CompositionExpression,
  type CompositionTable,
  type CompositionTransform,
  type PartLocale,
  type PartRows,
  type TableRank,
  ROW_PARTS,
  currentPart,
  describeExpression,
  isEditable,
  partRowsProblems,
  readableColumns,
  rowLabel,
} from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import type { CompositionDataView } from "./composition-view.ts";
import { type PartHost, followedTable, placeColumns, typedValue } from "./part-host.tsx";
import { ORIGIN_KEYS } from "./row-fields.tsx";
import type { CompositionHandle } from "./use-composition.ts";

/**
 * The rules behind a composed surface, closed until somebody wants them: changes to many rows at once, the order each
 * table is shown in, how each part is drawn and where the values came from.
 *
 * Everything here can be said to Clark as well, and becomes the same typed edit.
 */

const PART_KEYS: Readonly<Record<string, MessageKey>> = {
  "canvas.table@1": "composition.show.table",
  "canvas.list@1": "composition.show.list",
  "canvas.bar@1": "composition.show.bar",
  "canvas.line@1": "composition.show.line",
  "canvas.donut@1": "composition.show.donut",
  "canvas.gallery@1": "composition.show.gallery",
  "canvas.carousel@1": "composition.show.carousel",
  "canvas.map@1": "composition.show.map",
  "canvas.details@1": "composition.show.details",
  "canvas.track@1": "composition.show.track",
  "canvas.picks@1": "composition.show.picks",
};

type Change = "scale" | "add" | "set";
type Test = "all" | "equals" | "at-least" | "at-most";

/** The transformation a filled-in form describes, or undefined while a value it needs is missing. */
export function builtTransform(form: { table: string; field: CompositionColumn; change: Change; amount: string; test: Test; by: CompositionColumn | undefined; against: string; name: string; locale: PartLocale }): CompositionTransform | undefined {
  const amount = typedValue(form.change === "set" ? form.field : { type: "number" }, form.amount, form.locale);
  if (amount === undefined || amount === null) return undefined;
  const now: CompositionExpression = { field: form.field.key };
  const to: CompositionExpression = form.change === "set"
    ? (form.field.type === "boolean" ? amount === "true" : amount)
    : { op: form.change === "scale" ? "multiply" : "add", args: [now, form.change === "scale" ? Number(amount) / 100 : amount] };
  let where: CompositionExpression | undefined;
  if (form.test !== "all" && form.by !== undefined) {
    const against = typedValue(form.by, form.against, form.locale);
    if (against === undefined || against === null) return undefined;
    where = { op: form.test, args: [{ field: form.by.key }, form.by.type === "boolean" ? against === "true" : against] };
  }
  return { name: form.name, table: form.table, ...(where === undefined ? {} : { where }), set: [{ field: form.field.key, to }] };
}

function TransformBuilder({ handle }: { handle: CompositionHandle }): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const base = useId();
  const changeable = (table: CompositionTable) => table.columns.filter((column) => isEditable(table, column) && column.key !== table.rowId && column.type !== "picture" && column.type !== "crop" && followedTable(table, column) === undefined);
  const tables = handle.spec.tables.filter((table) => changeable(table).length > 0);
  const [tableKey, setTableKey] = useState("");
  const [fieldKey, setFieldKey] = useState("");
  const [change, setChange] = useState<Change>("scale");
  const [amount, setAmount] = useState("");
  const [test, setTest] = useState<Test>("all");
  const [byKey, setByKey] = useState("");
  const [against, setAgainst] = useState("");
  const [name, setName] = useState("");
  const [save, setSave] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const table = tables.find((entry) => entry.key === tableKey) ?? tables[0];
  if (table === undefined) return null;
  const fields = changeable(table);
  // A share of a longitude means nothing, so a place on the map is never what the form starts from.
  const field = fields.find((entry) => entry.key === fieldKey) ?? fields.find((entry) => entry.type === "number" && !placeColumns(table).includes(entry.key)) ?? fields[0];
  if (field === undefined) return null;
  const how: Change = field.type === "number" ? change : "set";
  const tested = readableColumns(table);
  const by = tested.find((entry) => entry.key === byKey) ?? tested[0];
  const tests: Test[] = by?.type === "number" || by?.type === "date" ? ["all", "equals", "at-least", "at-most"] : ["all", "equals"];
  const against_ = tests.includes(test) ? test : "all";
  const suggested = fillMessage(t(how === "scale" ? "composition.build.nameScale" : how === "add" ? "composition.build.nameAdd" : "composition.build.nameSet"), { field: field.label, amount: amount.trim() || "…" });
  const preview = () => {
    const transform = builtTransform({ table: table.key, field, change: how, amount, test: against_, by, against, name: name.trim() || suggested.slice(0, 120), locale });
    if (transform === undefined) return setProblem(t("composition.build.incomplete"));
    const asked = handle.propose({ kind: "transform", transform, ...(save ? { save: true } : {}) });
    setProblem(asked.ok ? undefined : t("composition.build.refused"));
  };
  const select = (label: MessageKey, id: string, value: string, options: { value: string; label: string }[], onChange: (value: string) => void) => (
    <label className="cc-build-field" htmlFor={`${base}-${id}`}>
      <span className="cc-field-label">{t(label)}</span>
      <select id={`${base}-${id}`} className="cc-field-input" data-build={id} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
  const typed = (label: MessageKey, id: string, value: string, column: CompositionColumn | undefined, onChange: (value: string) => void) => {
    const options = column?.type === "choice" ? (column.options ?? []).map((option) => ({ value: option, label: option }))
      : column?.type === "boolean" ? [{ value: "true", label: t("widgets.table.yes") }, { value: "false", label: t("widgets.table.no") }] : undefined;
    if (options !== undefined) return select(label, id, value, [{ value: "", label: t("composition.value.none") }, ...options], onChange);
    return (
      <label className="cc-build-field" htmlFor={`${base}-${id}`}>
        <span className="cc-field-label">{t(label)}</span>
        <input id={`${base}-${id}`} className="cc-field-input" data-build={id} inputMode={column === undefined || column.type === "number" ? "decimal" : undefined} maxLength={200} placeholder={column?.type === "date" ? t("composition.value.dateExample") : undefined} value={value} onChange={(event) => onChange(event.currentTarget.value)} />
      </label>
    );
  };
  return (
    <form className="cc-build" data-transform-builder="true" onSubmit={(event) => { event.preventDefault(); preview(); }}>
      {tables.length > 1 && select("composition.build.table", "table", table.key, tables.map((entry) => ({ value: entry.key, label: entry.label })), (value) => { setTableKey(value); setFieldKey(""); setByKey(""); })}
      {select("composition.build.field", "field", field.key, fields.map((entry) => ({ value: entry.key, label: entry.label })), setFieldKey)}
      {field.type === "number" && select("composition.build.change", "change", how, (["scale", "add", "set"] as const).map((value) => ({ value, label: t(`composition.build.${value}`) })), (value) => setChange(value as Change))}
      {typed(how === "scale" ? "composition.build.percent" : "composition.build.amount", "amount", amount, how === "set" ? field : undefined, setAmount)}
      {select("composition.build.where", "by", against_ === "all" ? "" : by?.key ?? "", [{ value: "", label: t("composition.build.every") }, ...tested.map((entry) => ({ value: entry.key, label: entry.label }))], (value) => { setByKey(value); setTest(value === "" ? "all" : "equals"); setAgainst(""); })}
      {against_ !== "all" && (
        <>
          {select("composition.build.test", "test", against_, tests.filter((value) => value !== "all").map((value) => ({ value, label: t(by?.type === "date" && value !== "equals" ? (value === "at-least" ? "composition.build.test.from" : "composition.build.test.until") : `composition.build.test.${value as Exclude<Test, "all">}`) })), (value) => setTest(value as Test))}
          {typed("composition.build.against", "against", against, by, setAgainst)}
        </>
      )}
      <label className="cc-build-field" htmlFor={`${base}-name`}>
        <span className="cc-field-label">{t("composition.build.name")}</span>
        <input id={`${base}-name`} className="cc-field-input" data-build="name" maxLength={120} placeholder={suggested} value={name} onChange={(event) => setName(event.currentTarget.value)} />
      </label>
      <label className="cc-check"><input type="checkbox" data-build="save" checked={save} onChange={(event) => setSave(event.currentTarget.checked)} /> {t("composition.build.save")}</label>
      <button type="submit" className="cc-action" data-build-preview="true">{t("composition.build.preview")}</button>
      {problem !== undefined && <p className="cc-field-error" role="alert" data-build-problem="true">{problem}</p>}
    </form>
  );
}

const fieldRank = (column: CompositionColumn, order: "asc" | "desc", t: (key: MessageKey) => string): TableRank => ({
  by: { field: column.key }, order,
  label: fillMessage(t(column.type === "date" ? (order === "asc" ? "composition.rank.earliest" : "composition.rank.latest") : column.type === "number" ? (order === "asc" ? "composition.rank.lowest" : "composition.rank.highest") : order === "asc" ? "composition.rank.az" : "composition.rank.za"), { field: column.label }),
});

function RankSelect({ handle, table }: { handle: CompositionHandle; table: CompositionTable }): ReactElement {
  const t = useT();
  const id = useId();
  const choices = readableColumns(table).flatMap((column) => (["asc", "desc"] as const).map((order) => ({ key: `${column.key} ${order}`, rank: fieldRank(column, order, t) })));
  const same = choices.find((choice) => table.rank !== undefined && table.rank.order === choice.rank.order && JSON.stringify(table.rank.by) === JSON.stringify(choice.rank.by));
  const value = table.rank === undefined ? "" : same?.key ?? "said";
  return (
    <label className="cc-build-field" htmlFor={id}>
      <span className="cc-field-label">{table.label}</span>
      <select id={id} className="cc-field-input" data-rank={table.key} value={value} disabled={!handle.editable}
        onChange={(event) => {
          const picked = choices.find((choice) => choice.key === event.currentTarget.value);
          if (event.currentTarget.value === "said") return;
          handle.edit({ kind: "rank", table: table.key, rank: picked?.rank ?? null });
        }}>
        <option value="">{t("composition.rank.none")}</option>
        {value === "said" && <option value="said">{table.rank?.label}</option>}
        {choices.map((choice) => <option key={choice.key} value={choice.key}>{choice.rank.label}</option>)}
      </select>
    </label>
  );
}

/** Another way to draw the same rows, offered only where this part's rows can be drawn that way. */
function PartSelect({ handle, sectionId, title, widget, rows, props }: { handle: CompositionHandle; sectionId: string; title: string; widget: string; rows: PartRows; props: Record<string, unknown> }): ReactElement | null {
  const t = useT();
  const id = useId();
  const plain: PartRows = { tables: rows.tables };
  const others = Object.keys(ROW_PARTS).filter((entry) => PART_KEYS[entry] !== undefined && (entry === widget || partRowsProblems(handle.spec, entry, plain, {}).length === 0));
  if (others.length < 2) return null;
  return (
    <label className="cc-build-field" htmlFor={id}>
      <span className="cc-field-label">{title}</span>
      <select id={id} className="cc-field-input" data-part-widget={sectionId} value={widget} disabled={!handle.editable || handle.waiting}
        onChange={(event) => { const next = event.currentTarget.value; if (next !== widget) handle.edit({ kind: "part", section: sectionId, widget: next, props: typeof props.title === "string" ? { title: props.title } : {}, rows: plain }); }}>
        {others.map((entry) => <option key={entry} value={entry}>{t(PART_KEYS[entry] ?? "composition.show.table")}</option>)}
      </select>
    </label>
  );
}

const SHOWN_ASSUMED = 12;

export function CompositionRules({ handle, host, data }: { handle: CompositionHandle; host: PartHost; data: CompositionDataView }): ReactElement {
  const t = useT();
  const names = {
    field: (key: string, table?: string) => handle.spec.tables.flatMap((entry) => (table === undefined || entry.key === table ? entry.columns : [])).find((column) => column.key === key)?.label ?? key,
    table: (key: string) => handle.spec.tables.find((entry) => entry.key === key)?.label ?? key,
    input: (key: string) => key,
  };
  const parts = data.parts.map((part) => currentPart(part, handle.kept)).flatMap((part) => (part.rowsFrom === undefined ? [] : [{ part, rows: part.rowsFrom }]));
  const assumed = handle.derived.flatMap((table) => table.rows.flatMap((row) => table.spec.columns.filter((column) => row.origins[column.key] === "assumed" && row.cells[column.key] !== null).map((column) => `${rowLabel(table.spec, row, undefined, host.locale)}: ${column.label}`)));
  const calculated = handle.spec.tables.flatMap((table) => table.columns.filter((column) => column.calculate !== undefined).map((column) => ({ key: `${table.key}.${column.key}`, label: column.label, how: describeExpression(column.calculate ?? null, { ...names, field: (key, from) => names.field(key, from ?? table.key) }, host.locale) })));
  const transforms = handle.spec.transforms ?? [];

  return (
    <details className="cc-rules" data-composition-rules="true">
      <summary>{t("composition.rules.title")}</summary>
      <div className="cc-rules-body">
        {(handle.editable || transforms.length > 0) && (
          <section aria-label={t("composition.transforms.title")}>
            <h4>{t("composition.transforms.title")}</h4>
            {transforms.length > 0 && (
              <ul className="cc-transforms">
                {transforms.map((transform) => (
                  <li key={transform.name} data-transform={transform.name}>
                    <span><strong>{transform.name}</strong> <small>{transform.set.map((set) => `${names.field(set.field, transform.table)} = ${describeExpression(set.to, { ...names, field: (key, from) => names.field(key, from ?? transform.table) }, host.locale)}`).join("; ")}{transform.where === undefined ? "" : ` · ${describeExpression(transform.where, { ...names, field: (key, from) => names.field(key, from ?? transform.table) }, host.locale)}`}</small></span>
                    {handle.editable && (
                      <span className="cc-row-actions">
                        <button type="button" className="cc-action" data-transform-run={transform.name} onClick={() => handle.propose({ kind: "transform", name: transform.name })}>{t("composition.build.preview")}</button>
                        <button type="button" className="cc-action" data-transform-drop={transform.name} aria-label={fillMessage(t("composition.transforms.drop"), { name: transform.name })} onClick={() => handle.edit({ kind: "drop-transform", name: transform.name })}><span aria-hidden="true">×</span></button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {handle.editable && <TransformBuilder handle={handle} />}
          </section>
        )}
        <section aria-label={t("composition.rank.title")}>
          <h4>{t("composition.rank.title")}</h4>
          <div className="cc-build">{handle.spec.tables.map((table) => <RankSelect key={table.key} handle={handle} table={table} />)}</div>
        </section>
        {handle.editable && parts.length > 0 && (
          <section aria-label={t("composition.show.title")}>
            <h4>{t("composition.show.title")}</h4>
            <div className="cc-build">
              {parts.map(({ part, rows }, index) => (
                <PartSelect key={part.sectionId} handle={handle} sectionId={part.sectionId} widget={part.definitionRef.id} rows={rows} props={part.props}
                  title={typeof part.props.title === "string" && part.props.title !== "" ? part.props.title : fillMessage(t("composition.show.part"), { number: index + 1, table: names.table(rows.tables[0] ?? "") })} />
              ))}
            </div>
          </section>
        )}
        <section aria-label={t("composition.sources.title")} data-composition-sources="true">
          <h4>{t("composition.sources.title")}</h4>
          <ul>
            {handle.spec.tables.map((table) => <li key={table.key} data-source-table={table.key} data-origin={table.origin}><strong>{table.label}</strong>: {t(ORIGIN_KEYS[table.origin])}{table.source === undefined ? "" : ` · ${table.source}`}</li>)}
            {calculated.map((entry) => <li key={entry.key} data-source-calculated={entry.key} data-origin="calculated"><strong>{entry.label}</strong>: {t(ORIGIN_KEYS.calculated)} · {entry.how}</li>)}
            {assumed.length > 0 && <li data-origin="assumed" data-source-assumed={assumed.length}><strong>{fillMessage(t("composition.sources.assumed"), { count: assumed.length })}</strong> {assumed.slice(0, SHOWN_ASSUMED).join("; ")}{assumed.length > SHOWN_ASSUMED ? ` ${fillMessage(t("composition.more"), { count: assumed.length - SHOWN_ASSUMED })}` : ""}</li>}
          </ul>
        </section>
      </div>
    </details>
  );
}
