import type { SavedToolDetail, SavedToolEditRequest, SavedToolRecipe } from "@clarkcant/contracts";
import { savedToolPartName, savedToolPartsGoneWith } from "@clarkcant/contracts";
import { useId, useState, type FormEvent, type ReactElement } from "react";

import { GatewayError } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import { moveWordEdits } from "./move-word-edits.ts";
import { ToolButton } from "./ToolButton.tsx";
import { ToolWords, type WordEdits } from "./ToolWords.tsx";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

type FieldEdit = { required?: boolean; description?: string };

/**
 * Changing what a tool says, asks for and shows. Saved as a new version, so what it was stays in its history.
 *
 * Only what the person touched is held and sent. When the tool was changed somewhere else meanwhile, the form shows the
 * newest version with their own changes still over it, and a second Save does not put back what somebody else renamed.
 */
export function ToolEditForm({ api, detail, recipe, onDone, onChanged }: {
  api: SavedToolsApi;
  detail: SavedToolDetail;
  recipe: SavedToolRecipe;
  /** Called with the version it is now, or with nothing when the person leaves it as it was. */
  onDone: (version: number | undefined) => void;
  /** The tool was changed somewhere else, so this form is about a version that is no longer the newest. */
  onChanged: () => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const saving = useSavedToolWork(t);
  const [ownName, setName] = useState<string>();
  const [ownDescription, setDescription] = useState<string>();
  const name = ownName ?? recipe.name;
  const description = ownDescription ?? recipe.description ?? "";
  const [words, setWords] = useState<WordEdits>({});
  const [shown, setShown] = useState(recipe);
  if (shown !== recipe) {
    setShown(recipe);
    setWords(moveWordEdits(words, shown, recipe));
  }
  const [fields, setFields] = useState<Readonly<Record<string, FieldEdit>>>({});
  const [dropSample, setDropSample] = useState(false);
  const [without, setWithout] = useState<readonly string[]>([]);
  const { sections } = recipe.composition;
  // Read from the newest version, so a part somebody else already took out is not asked for again.
  const leaveOut = sections.map((section) => section.sectionId).filter((sectionId) => without.includes(sectionId));
  const goes = savedToolPartsGoneWith(recipe.composition, new Set(leaveOut));
  const alongWith = sections.filter((section) => goes.has(section.sectionId) && !leaveOut.includes(section.sectionId));
  const nothingLeft = goes.size === sections.length;

  const edit = (key: string, change: FieldEdit) => setFields((current) => ({ ...current, [key]: { ...current[key], ...change } }));
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (saving.busy || name.trim() === "" || nothingLeft) return;
    const changedFields = recipe.inputs.flatMap((input) => input.fields.flatMap((field) => {
      const change = fields[`${input.inputId}/${field.key}`];
      return change === undefined ? [] : [{ inputId: input.inputId, key: field.key, ...change }];
    }));
    const request: SavedToolEditRequest = {
      expectedVersion: detail.version,
      ...(name.trim() === recipe.name ? {} : { name: name.trim() }),
      ...(description.trim() === (recipe.description ?? "") ? {} : { description: description.trim() }),
      ...(Object.keys(words).length === 0 ? {} : { words: Object.entries(words).map(([path, text]) => ({ path, text })) }),
      ...(changedFields.length === 0 ? {} : { fields: changedFields }),
      ...(dropSample ? { dropSample: true } : {}),
      ...(leaveOut.length === 0 ? {} : { leaveOut }),
    };
    const saved = await saving.run(() => api.edit(detail.summary.toolId, request), (cause) => {
      if (cause instanceof GatewayError && cause.code === "SAVED_TOOL_CHANGED") onChanged();
      return false;
    });
    if (saved !== undefined) onDone(saved.version);
  };

  return (
    <form className="cc-form cc-saved-tool" data-saved-tool-edit="true" onSubmit={(event) => void save(event)}>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={`${id}-name`}>{t("savedTools.save.name")}</label>
        <input id={`${id}-name`} className="cc-field-input" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={`${id}-description`}>{t("savedTools.save.description")}</label>
        <input id={`${id}-description`} className="cc-field-input" maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
      </div>
      {sections.length > 1 && (
        <fieldset className="cc-field cc-saved-tool-input cc-saved-tool-parts" data-saved-tool-edit-parts="true">
          <legend className="cc-field-label">{t("savedTools.edit.parts")}</legend>
          {sections.map((section) => (
            <label key={section.sectionId} className="cc-field-check">
              <input
                type="checkbox"
                checked={!goes.has(section.sectionId)}
                disabled={alongWith.includes(section)}
                onChange={(event) => setWithout((current) => event.target.checked ? current.filter((sectionId) => sectionId !== section.sectionId) : [...current, section.sectionId])}
              />
              {savedToolPartName(section)}
            </label>
          ))}
          {alongWith.length > 0 && !nothingLeft && <p className="cc-field-help" role="status">{fillMessage(t("savedTools.parts.alongWith"), { parts: alongWith.map(savedToolPartName).join(", ") })}</p>}
          {nothingLeft ? <p className="cc-field-error" role="alert">{t("savedTools.error.SAVED_TOOL_NO_PART_LEFT")}</p> : <p className="cc-field-help">{t("savedTools.edit.partsNote")}</p>}
        </fieldset>
      )}
      <ToolWords words={detail.words} edits={words} onEdit={(path, text) => setWords((current) => ({ ...current, [path]: text }))} />
      {recipe.inputs.map((input) => (
        <fieldset key={input.inputId} className="cc-field cc-saved-tool-input">
          <legend className="cc-field-label">{input.label}</legend>
          {input.fields.map((field) => {
            const key = `${input.inputId}/${field.key}`;
            return (
              <div key={field.key} className="cc-field" data-saved-tool-edit-field={field.key}>
                <label className="cc-field-check">
                  <input type="checkbox" checked={fields[key]?.required ?? field.required} onChange={(event) => edit(key, { required: event.target.checked })} />
                  {fillMessage(t("savedTools.edit.fieldRequired"), { field: field.label })}
                </label>
                <input
                  className="cc-field-input"
                  aria-label={fillMessage(t("savedTools.edit.fieldNote"), { field: field.label })}
                  placeholder={fillMessage(t("savedTools.edit.fieldNote"), { field: field.label })}
                  maxLength={300}
                  value={fields[key]?.description ?? field.description ?? ""}
                  onChange={(event) => edit(key, { description: event.target.value })}
                />
              </div>
            );
          })}
        </fieldset>
      ))}
      {recipe.sample !== undefined && (
        <label className="cc-field-check">
          <input type="checkbox" checked={dropSample} onChange={(event) => setDropSample(event.target.checked)} />
          {t("savedTools.tool.dropSample")}
        </label>
      )}
      {saving.error !== undefined && <p className="cc-field-error" role="alert" data-saved-tool-error="true">{saving.error}</p>}
      <div className="cc-saved-tool-actions">
        <ToolButton submit primary name="save-edit" blocked={saving.busy || name.trim() === "" || nothingLeft}>{t(saving.busy ? "savedTools.working" : "savedTools.edit.submit")}</ToolButton>
        <ToolButton name="cancel" onPress={() => onDone(undefined)}>{t("savedTools.cancel")}</ToolButton>
      </div>
    </form>
  );
}
