import type { SavedToolDraft, SavedToolSummary, SavedToolWord } from "@clarkcant/contracts";
import { useEffect, useId, useState, type ReactElement } from "react";

import { GatewayError } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { SavedToolsApi } from "./saved-tools-api.ts";
import { ToolButton } from "./ToolButton.tsx";
import { ToolInputs } from "./ToolInputs.tsx";
import { ToolWords, type WordEdits } from "./ToolWords.tsx";
import { useSavedToolWork } from "./use-saved-tool-work.ts";

/**
 * Saving what is in the conversation as a tool.
 *
 * The node takes the data out first and this shows what is left, what stays behind, and every word that still repeats a
 * row. No example row is kept unless the person ticks it, beside the very rows that would be kept. Nothing is written
 * until Save, and a word that repeats the data is refused there again whatever this page sent.
 */
export function SaveToolForm({ api, instanceId, onSaved, onCancel }: {
  api: SavedToolsApi;
  instanceId: string;
  onSaved: (tool: SavedToolSummary) => void;
  onCancel: () => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const reading = useSavedToolWork(t);
  const saving = useSavedToolWork(t);
  const [draft, setDraft] = useState<SavedToolDraft>();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [edits, setEdits] = useState<WordEdits>({});
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [samples, setSamples] = useState<ReadonlySet<string>>(new Set());
  const [content, setContent] = useState<ReadonlySet<string>>(new Set());
  /** Words the node said still repeat the data, which may be ones the person has just typed. */
  const [repeats, setRepeats] = useState<readonly SavedToolWord[]>([]);

  const read = reading.run;
  useEffect(() => {
    void read(() => api.draft(instanceId)).then((answer) => {
      if (answer === undefined) return;
      setDraft(answer);
      setName(answer.recipe.name);
      setDescription(answer.recipe.description ?? "");
    });
  }, [api, instanceId, read]);

  if (draft === undefined) {
    return reading.error === undefined
      ? <p className="cc-panel-note" role="status">{t("savedTools.loading")}</p>
      : <p className="cc-field-error" role="alert" data-saved-tool-error="true">{reading.error}</p>;
  }

  const flagged = new Map(repeats.map((word) => [word.path, word]));
  const named = (path: "name" | "description"): SavedToolWord | undefined => flagged.get(path);
  const words = draft.words.map((word) => flagged.get(word.path) ?? word);
  const toggle = (set: ReadonlySet<string>, item: string, on: boolean): ReadonlySet<string> => {
    const next = new Set(set);
    if (on) next.add(item);
    else next.delete(item);
    return next;
  };
  const keep = (path: string, on: boolean) => setKept((current) => toggle(current, path, on));
  // A mini-app made only of parts that show their own content has nothing to keep until one of them is chosen.
  const nothingChosen = content.size === 0
    && draft.recipe.composition.sections.every((section) => draft.contents.some((part) => part.sectionId === section.sectionId));

  const save = async (): Promise<void> => {
    if (saving.busy || name.trim() === "" || nothingChosen) return;
    const saved = await saving.run(
      () => api.create({
        instanceId,
        name: name.trim(),
        ...(description.trim() === "" ? {} : { description: description.trim() }),
        words: Object.entries(edits).map(([path, text]) => ({ path, text })),
        keepWords: [...kept],
        sampleInputs: [...samples],
        keepContent: [...content],
      }),
      (cause) => {
        if (cause instanceof GatewayError && Array.isArray(cause.details.words)) setRepeats(cause.details.words as SavedToolWord[]);
        return false;
      },
    );
    if (saved !== undefined) onSaved(saved);
  };

  return (
    <form className="cc-form cc-saved-tool" data-saved-tool-save="true" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <p className="cc-panel-note">{t("savedTools.save.intro")}</p>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={`${id}-name`}>{t("savedTools.save.name")}</label>
        <input id={`${id}-name`} className="cc-field-input" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} data-saved-tool-name="true" />
        <KeepAnyway word={named("name")} text={name} kept={kept} onKeep={keep} />
      </div>
      <div className="cc-field">
        <label className="cc-field-label" htmlFor={`${id}-description`}>{t("savedTools.save.description")}</label>
        <input id={`${id}-description`} className="cc-field-input" maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
        <KeepAnyway word={named("description")} text={description} kept={kept} onKeep={keep} />
      </div>

      <ToolWords words={words} edits={edits} onEdit={(path, text) => setEdits((current) => ({ ...current, [path]: text }))} kept={kept} onKeep={keep} />

      <section className="cc-saved-tool-part">
        <h4>{t("savedTools.save.asksFor")}</h4>
        <ToolInputs inputs={draft.recipe.inputs} />
      </section>

      {draft.leftOut.length > 0 && (
        <section className="cc-saved-tool-part" data-saved-tool-left-out="true">
          <h4>{t("savedTools.save.leftOut")}</h4>
          <ul>{draft.leftOut.map((item) => <li key={`${item.what}:${item.reason}`}>{item.what}: {t(`savedTools.leftOut.${item.reason}`)}</li>)}</ul>
        </section>
      )}

      {draft.contents.length > 0 && (
        <section className="cc-saved-tool-part" data-saved-tool-contents="true">
          <h4>{t("savedTools.save.contentHeading")}</h4>
          <p className="cc-panel-note">{t("savedTools.save.contentNote")}</p>
          {draft.contents.map((part) => (
            <div key={part.sectionId} data-saved-tool-content={part.sectionId}>
              <label className="cc-field-check">
                <input
                  type="checkbox"
                  checked={content.has(part.sectionId)}
                  onChange={(event) => setContent((current) => toggle(current, part.sectionId, event.target.checked))}
                />
                {fillMessage(t("savedTools.save.contentKeep"), { label: part.label })}
              </label>
              {content.has(part.sectionId) && <p className="cc-panel-note cc-saved-tool-text">{part.preview}</p>}
            </div>
          ))}
          {nothingChosen && <p className="cc-panel-note" role="status">{t("savedTools.save.contentNeeded")}</p>}
        </section>
      )}

      {draft.samples.length > 0 && (
        <section className="cc-saved-tool-part">
          <h4>{t("savedTools.save.sampleHeading")}</h4>
          <p className="cc-panel-note">{t("savedTools.save.sampleNote")}</p>
          {draft.samples.map((sample) => (
            <div key={sample.inputId} data-saved-tool-sample={sample.inputId}>
              <label className="cc-field-check">
                <input
                  type="checkbox"
                  checked={samples.has(sample.inputId)}
                  onChange={(event) => setSamples((current) => toggle(current, sample.inputId, event.target.checked))}
                />
                {fillMessage(t("savedTools.save.sampleKeep"), { count: sample.rows.length, label: sample.label })}
              </label>
              {samples.has(sample.inputId) && (
                <div className="cc-saved-tool-scroll" tabIndex={0} role="region" aria-label={t("savedTools.save.sampleHeading")}>
                  <p className="cc-panel-note">{t("savedTools.save.sampleShown")}</p>
                  <table className="cc-saved-tool-table">
                    <thead><tr>{sample.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
                    <tbody>{sample.rows.map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at}>{cell}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      {saving.error !== undefined && <p className="cc-field-error" role="alert" data-saved-tool-error="true">{saving.error}</p>}
      <div className="cc-saved-tool-actions">
        <ToolButton submit primary name="save" blocked={saving.busy || name.trim() === "" || nothingChosen}>{t(saving.busy ? "savedTools.working" : "savedTools.save.submit")}</ToolButton>
        <ToolButton name="cancel" onPress={onCancel}>{t("savedTools.cancel")}</ToolButton>
      </div>
    </form>
  );
}

/** The choice to keep a name or a description the node found in the data. */
function KeepAnyway({ word, text, kept, onKeep }: {
  word: SavedToolWord | undefined;
  text: string;
  kept: ReadonlySet<string>;
  onKeep: (path: string, keep: boolean) => void;
}): ReactElement | null {
  const t = useT();
  if (word === undefined) return null;
  return (
    <label className="cc-field-check" data-saved-tool-keep={word.path}>
      <input type="checkbox" checked={kept.has(word.path)} onChange={(event) => onKeep(word.path, event.target.checked)} />
      {fillMessage(t("savedTools.words.keep"), { text })}
    </label>
  );
}
