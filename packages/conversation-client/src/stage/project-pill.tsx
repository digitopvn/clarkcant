/**
 * The working-context pill of the stage header: the project the next message, or else the newest one, is about, and on
 * press the projects this node knows.
 *
 * Both are read from the node's own records: the list is its project index, and the name comes from the references a
 * message carries. Choosing one puts a reference to it in the composer, the same one typing `@` offers, so nothing is
 * sent or opened until the person sends the message. A node that knows no project shows no pill.
 */
import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactElement } from "react";

import type { ComposerReference, ComposerReferenceSuggestion, ComposerSuggestion } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { ComposerReferencesState } from "../use-composer-references.ts";

type Messages = readonly { readonly blocks: readonly Record<string, unknown>[] }[];

/** The project a reference is in: its own name, or the first part of a file's or folder's. */
function projectOf(reference: ComposerReference): string | undefined {
  if (reference.kind === "project") return reference.label;
  if (reference.kind === "file" || reference.kind === "folder") return reference.label.split("/")[0];
  return undefined;
}

/** The project the draft names, or else the one the newest message that named one was about. */
export function workingProject(draft: readonly { readonly ref: ComposerReference }[], messages: Messages): string | undefined {
  for (let index = draft.length - 1; index >= 0; index -= 1) {
    const name = projectOf(draft[index]!.ref);
    if (name !== undefined) return name;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    for (const block of [...messages[index]!.blocks].reverse()) {
      // A stored reference block carries the reference the node checked when the message was sent.
      const name = block.type === "reference" && typeof block.reference === "object" && block.reference !== null ? projectOf(block.reference as ComposerReference) : undefined;
      if (name !== undefined) return name;
    }
  }
  return undefined;
}

function isProject(row: ComposerSuggestion): row is ComposerReferenceSuggestion {
  return row.kind === "project";
}

export function ProjectPill({
  client,
  references,
  messages,
  onChosen,
}: {
  client: GatewayClient;
  references: ComposerReferencesState;
  messages: Messages;
  /** After a project is put in the composer, so the person can go on writing. */
  onChosen: () => void;
}): ReactElement | null {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<readonly ComposerReferenceSuggestion[]>([]);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = workingProject(references.live, messages);

  // Read again as the conversation grows and when the list opens: the node learns of projects as it works with them.
  useEffect(() => {
    let following = true;
    client
      .composerSuggestions({ trigger: "@", query: "", kind: "project" })
      .then((response) => {
        if (following) setRows(response.suggestions.filter(isProject));
      })
      .catch(() => {
        // A list that cannot be read keeps what it last showed; typing `@` in the composer says why.
      });
    return () => {
      following = false;
    };
  }, [client, messages.length, open]);

  useEffect(() => {
    if (!open) return undefined;
    setProblem(undefined);
    holder.current?.querySelector<HTMLButtonElement>("[data-project]:not(:disabled)")?.focus();
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && holder.current?.contains(event.target) !== true) setOpen(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
    // Focus goes in once, when the list opens with its rows.
  }, [open, rows.length > 0]);

  if (rows.length === 0) return null;

  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...(holder.current?.querySelectorAll<HTMLButtonElement>("[data-project]:not(:disabled)") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  /*
   * Tab past either end leaves the list, which closes behind the focus; Escape could no longer reach it. Only focus that
   * landed elsewhere counts: some browsers do not focus a pressed button, and a press outside is handled above.
   */
  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  };
  const choose = (row: ComposerReferenceSuggestion): void => {
    if (references.insert(row.key, row.ref) === "full") {
      setProblem(t("stage.project.full"));
      return;
    }
    setOpen(false);
    onChosen();
  };
  const label = current === undefined ? t("stage.project") : t("stage.project.current").replace("{name}", current);

  return (
    <div className="cc-onstage-project" ref={holder} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className="cc-onstage-project-pill"
        data-stage-project="true"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={label}
        title={label}
        onClick={() => setOpen((shown) => !shown)}
      >
        <svg className="cc-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
        </svg>
        <span>{current ?? t("stage.project")}</span>
        <svg className="cc-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 10l5 5 5-5" />
        </svg>
      </button>
      {open && (
        <div className="cc-onstage-popover" id={listId} role="group" aria-label={t("stage.project.list")} data-stage-projects="true">
          <p className="cc-onstage-popover-title">{t("stage.project.list")}</p>
          <ul>
            {rows.map((row) => (
              <li key={row.key}>
                <button
                  type="button"
                  data-project={row.label}
                  aria-current={row.label === current ? "true" : undefined}
                  disabled={row.disabledReason !== undefined}
                  onClick={() => choose(row)}
                >
                  <span>{row.label}</span>
                  {(row.disabledReason ?? row.note) !== undefined && <span className="cc-freshness">{row.disabledReason ?? row.note}</span>}
                </button>
              </li>
            ))}
          </ul>
          {problem !== undefined && <p className="cc-freshness" role="status">{problem}</p>}
        </div>
      )}
    </div>
  );
}
