import { type SavedToolColumnView, type SavedToolFieldChoice, type SavedToolFieldPreview, type SavedToolIssue, writeAmount } from "@clarkcant/contracts";
import { useId, useState, type ReactElement } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { fieldKind, issueText, parseUnit, typeText, unitText } from "./saved-tool-text.ts";
import { readRate, sameUnit } from "./tool-data-request.ts";
import { ToolButton } from "./ToolButton.tsx";

/** No column can be called this: a heading is trimmed before it is one. */
const UNDECIDED = " ";

export const fieldRowId = (inputId: string, key: string): string => `saved-tool-field:${inputId}:${key}`;

/**
 * One thing the tool needs, the column that fills it, and what those values will look like.
 *
 * What cannot be settled by itself is asked here, beside the values it is about. A number in another unit has two answers,
 * both the person's: keep it under its own unit, or multiply it by a rate they write. Neither is chosen for them.
 */
export function ToolFieldRow({ inputId, field, own, columns, changedRows, onChange }: {
  inputId: string;
  field: SavedToolFieldPreview;
  /** What the person chose, shown at once while the node reads the data again. */
  own: SavedToolFieldChoice | undefined;
  columns: readonly SavedToolColumnView[];
  /** New rows can need a different unit, rate or date order even under the same heading. */
  changedRows: boolean;
  onChange: (choice: SavedToolFieldChoice) => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const choice = own ?? field.choice;
  const converts = field.unit !== undefined && field.columnUnit !== undefined && !sameUnit(field.unit, field.columnUnit);
  /** Two columns fit equally well. Until one is picked, "none of them" must not look like the answer already given. */
  const undecided = own === undefined && field.why === "several";
  const asked = (code: SavedToolIssue["code"]): boolean => field.issues.some((issue) => issue.code === code);
  return (
    <tr id={fieldRowId(inputId, field.key)} data-saved-tool-field={field.key} data-saved-tool-column={field.column ?? ""} data-has-issue={field.issues.length > 0 ? "true" : undefined}>
      <th scope="row">
        <span>{field.label}</span>
        <small>{fieldKind(t, field)} · {t(field.required ? "savedTools.tool.required" : "savedTools.tool.optional")}</small>
        {field.description !== undefined && field.description !== "" && <small>{field.description}</small>}
      </th>
      <td>
        <select
          className="cc-field-input"
          aria-label={fillMessage(t("savedTools.map.columnFor"), { field: field.label })}
          aria-describedby={`${id}-why${field.issues.length > 0 ? ` ${id}-issues` : ""}`}
          aria-invalid={field.issues.length > 0}
          value={undecided ? UNDECIDED : choice.column ?? ""}
          onChange={(event) => { if (event.target.value !== UNDECIDED) onChange({ column: event.target.value === "" ? null : event.target.value }); }}
        >
          {undecided && <option value={UNDECIDED}>{t("savedTools.map.pick")}</option>}
          <option value="">{t("savedTools.map.none")}</option>
          {columns.map((column) => (
            <option key={column.name} value={column.name}>
              {column.name} ({[typeText(t, column.type), ...column.units.map(unitText)].join(", ")})
            </option>
          ))}
        </select>
        <small id={`${id}-why`}>{t(`savedTools.why.${field.why}`)}</small>
      </td>
      <td>
        {field.examples.length > 0 && (
          <ul className="cc-saved-tool-examples">
            {field.examples.map((example, index) => (
              <li key={index}>{example.from === example.to ? example.to : fillMessage(t("savedTools.map.exampleShown"), example)}</li>
            ))}
          </ul>
        )}
        {field.issues.length > 0 && (
          <ul id={`${id}-issues`} className="cc-saved-tool-issues">
            {field.issues.map((issue) => <li key={issue.code} data-saved-tool-issue={issue.code}>{issueText(t, issue)}</li>)}
          </ul>
        )}
        {!changedRows && converts && <UnitConflict key={`rate:${field.column ?? ""}`} field={field} choice={choice} onChange={onChange} />}
        {!changedRows && (asked("unit-unknown") || (choice.unit !== undefined && !converts)) && <UnitOf key={`unit:${field.column ?? ""}`} choice={choice} name={field.key} onChange={onChange} />}
        {!changedRows && (asked("decimal") || choice.decimal !== undefined) && (
          <Choice
            label={fillMessage(t("savedTools.fix.decimal"), { field: field.label })}
            value={choice.decimal ?? ""}
            options={[["dot", t("savedTools.fix.decimalDot")], ["comma", t("savedTools.fix.decimalComma")]]}
            onChoose={(decimal) => onChange({ ...choice, decimal: decimal === "comma" ? "comma" : "dot" })}
          />
        )}
        {!changedRows && (asked("date-order") || choice.dateOrder !== undefined) && (
          <Choice
            label={fillMessage(t("savedTools.fix.dateOrder"), { field: field.label })}
            value={choice.dateOrder ?? ""}
            options={[["day-first", t("savedTools.fix.dayFirst")], ["month-first", t("savedTools.fix.monthFirst")]]}
            onChoose={(order) => onChange({ ...choice, dateOrder: order === "month-first" ? "month-first" : "day-first" })}
          />
        )}
      </td>
    </tr>
  );
}

function Choice({ label, value, options, onChoose }: {
  label: string;
  value: string;
  options: readonly (readonly [value: string, label: string])[];
  onChoose: (value: string) => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  return (
    <div className="cc-field">
      <label className="cc-field-label" htmlFor={id}>{label}</label>
      <select id={id} className="cc-field-input" value={value} onChange={(event) => { if (event.target.value !== "") onChoose(event.target.value); }}>
        {value === "" && <option value="">{t("savedTools.fix.choose")}</option>}
        {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
      </select>
    </div>
  );
}

function UnitConflict({ field, choice, onChange }: {
  field: SavedToolFieldPreview;
  choice: SavedToolFieldChoice;
  onChange: (choice: SavedToolFieldChoice) => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const suggested = field.issues.find((issue) => issue.code === "unit-conflict")?.detail.suggestedRate;
  const [byRate, setByRate] = useState(choice.convert?.how === "rate");
  const [rate, setRate] = useState(() => {
    const known = choice.convert?.how === "rate" ? choice.convert.rate : suggested;
    return known === undefined ? "" : writeAmount(known, locale);
  });
  const units = { expected: field.unit === undefined ? "" : unitText(field.unit), found: field.columnUnit === undefined ? "" : unitText(field.columnUnit) };
  const value = readRate(rate, locale);
  const { convert: _convert, ...rest } = choice;
  return (
    <div className="cc-saved-tool-fix" data-saved-tool-unit-choice={field.key}>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={id}>{fillMessage(t("savedTools.fix.unit"), { field: field.label })}</label>
        <select
          id={id}
          className="cc-field-input"
          value={byRate ? "rate" : choice.convert?.how ?? ""}
          onChange={(event) => {
            setByRate(event.target.value === "rate");
            if (event.target.value === "keep") onChange({ ...rest, convert: { how: "keep" } });
            // Choosing a rate asks for one first, and takes back what was chosen before it: nothing is kept by default.
            else if (choice.convert !== undefined) onChange(rest);
          }}
        >
          <option value="">{t("savedTools.fix.unitChoose")}</option>
          <option value="keep">{fillMessage(t("savedTools.fix.keep"), { unit: units.found })}</option>
          <option value="rate">{fillMessage(t("savedTools.fix.rate"), { unit: units.expected })}</option>
        </select>
      </div>
      {byRate && (
        <div className="cc-field">
          <label className="cc-field-label" htmlFor={`${id}-rate`}>{fillMessage(t("savedTools.fix.rateValue"), units)}</label>
          <div className="cc-saved-tool-inline">
            <input id={`${id}-rate`} className="cc-field-input" inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} />
            <ToolButton name="rate" blocked={value === undefined} onPress={() => { if (value !== undefined) onChange({ ...rest, convert: { how: "rate", rate: value } }); }}>{t("savedTools.fix.rateApply")}</ToolButton>
          </div>
        </div>
      )}
    </div>
  );
}

function UnitOf({ choice, name, onChange }: {
  choice: SavedToolFieldChoice;
  name: string;
  onChange: (choice: SavedToolFieldChoice) => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const [text, setText] = useState(choice.unit === undefined ? "" : unitText(choice.unit));
  const unit = parseUnit(text);
  const { convert: _convert, ...rest } = choice;
  return (
    <div className="cc-field" data-saved-tool-unit-of={name}>
      <label className="cc-field-label" htmlFor={id}>{t("savedTools.fix.unitIs")}</label>
      <div className="cc-saved-tool-inline">
        <input id={id} className="cc-field-input" value={text} maxLength={16} placeholder={t("savedTools.fix.unitIsPlaceholder")} onChange={(event) => setText(event.target.value)} />
        <ToolButton name="unit" blocked={unit === undefined} onPress={() => { if (unit !== undefined) onChange({ ...rest, unit }); }}>{t("savedTools.fix.unitApply")}</ToolButton>
      </div>
      {text.trim() !== "" && unit === undefined && <p className="cc-field-error">{t("savedTools.fix.unitBad")}</p>}
    </div>
  );
}
