import type { SavedToolPreviewWord } from "@clarkcant/contracts";
import { useId, type ReactElement } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";

/** What the person typed over a word, by the word's place on the tool. */
export type WordEdits = Readonly<Record<string, string>>;

export interface ToolWordsProps {
  words: readonly SavedToolPreviewWord[];
  edits: WordEdits;
  onEdit: (path: string, text: string) => void;
  /** Called when a box is left, for a panel that reads the words again on the node. */
  onSettled?: () => void;
  /** Words the person decided to keep although they repeat the data. Only while a tool is being saved. */
  kept?: ReadonlySet<string>;
  onKeep?: (path: string, keep: boolean) => void;
}

/**
 * The words a tool shows, with the ones that need a decision first: words that repeat a row of the data it was made from,
 * and words that name a unit the new data is not in. Every other word sits behind one disclosure.
 */
export function ToolWords({ words, edits, onEdit, onSettled, kept, onKeep }: ToolWordsProps): ReactElement | null {
  const t = useT();
  const repeats = words.filter((word) => word.trace !== undefined);
  const stale = words.filter((word) => word.trace === undefined && word.staleUnit !== undefined);
  const rest = words.filter((word) => word.trace === undefined && word.staleUnit === undefined);
  const box = (word: SavedToolPreviewWord): ReactElement => (
    <WordBox
      key={word.path}
      word={word}
      text={edits[word.path] ?? word.text}
      onEdit={onEdit}
      {...(onSettled === undefined ? {} : { onSettled })}
      {...(word.trace === undefined || onKeep === undefined ? {} : { kept: kept?.has(word.path) === true, onKeep })}
    />
  );
  if (words.length === 0) return null;
  return (
    <>
      {repeats.length > 0 && (
        <section className="cc-saved-tool-part" data-saved-tool-repeats="true">
          <h4>{t("savedTools.words.repeatHeading")}</h4>
          <p className="cc-panel-note">{t("savedTools.words.repeatNote")}</p>
          {repeats.map(box)}
        </section>
      )}
      {stale.length > 0 && (
        <section className="cc-saved-tool-part" data-saved-tool-stale-words="true">
          <h4>{t("savedTools.words.staleHeading")}</h4>
          <p className="cc-panel-note">
            {fillMessage(t("savedTools.words.staleNote"), { unit: [...new Set(stale.map((word) => word.staleUnit ?? ""))].join(", ") })}
          </p>
          {stale.map(box)}
        </section>
      )}
      {rest.length > 0 && (
        <details className="cc-saved-tool-more" data-saved-tool-words="true">
          <summary>{fillMessage(t("savedTools.words.all"), { count: rest.length })}</summary>
          {rest.map(box)}
        </details>
      )}
    </>
  );
}

function WordBox({ word, text, onEdit, onSettled, kept, onKeep }: {
  word: SavedToolPreviewWord;
  text: string;
  onEdit: ToolWordsProps["onEdit"];
  onSettled?: () => void;
  kept?: boolean;
  onKeep?: (path: string, keep: boolean) => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  return (
    <div className="cc-field" data-saved-tool-word={word.path}>
      <label className="cc-field-label" htmlFor={id}>{t(`savedTools.words.role.${word.role}`)}</label>
      <input
        id={id}
        className="cc-field-input"
        value={text}
        maxLength={500}
        onChange={(event) => onEdit(word.path, event.target.value)}
        onBlur={onSettled}
      />
      {onKeep !== undefined && (
        <label className="cc-field-check">
          <input type="checkbox" checked={kept === true} onChange={(event) => onKeep(word.path, event.target.checked)} />
          {fillMessage(t("savedTools.words.keep"), { text })}
        </label>
      )}
    </div>
  );
}
