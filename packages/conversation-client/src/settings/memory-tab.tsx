import { type ReactElement, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { LearnedName, MemoryLearningView, MemoryRecord } from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import { memoryRefusalText } from "../memory/memory-text.ts";
import { nodeViewRefusalText, refusalReason } from "../node-view-refusal.ts";

/** What the Memory tab has read from the node, and what its sections share. */

export type Notes =
  | { state: "loading" }
  | { state: "ready"; records: MemoryRecord[]; nodeNewer?: true }
  | { state: "failed"; reason: string };

/** `absent` is a node from before this existed: it has notes to show and delete, and nothing else on this tab. */
export type Learning =
  | { state: "loading" }
  | { state: "absent" }
  | { state: "ready"; view: MemoryLearningView }
  | { state: "failed"; cause: unknown };

export type Names = { state: "loading" } | { state: "ready"; names: LearnedName[] } | { state: "failed"; cause: unknown };

/** How often the tab looks again: often enough to see a reading end, and seldom enough while nothing is going on. */
const LOOK_WHILE_READING_MS = 1_000;
const LOOK_WHILE_ON_MS = 15_000;

export interface MemoryTab {
  notes: Notes;
  learning: Learning;
  names: Names;
  loadNotes: () => Promise<void>;
  /** After a change: read all of it again, leaving what is on screen until the answer is here. */
  refresh: () => Promise<void>;
}

/** Only the answer to the latest question counts, so a slow one cannot put back what has just been removed. */
function useLatest(): () => () => boolean {
  const asked = useRef(0);
  return useCallback(() => {
    asked.current += 1;
    const mine = asked.current;
    return () => mine === asked.current;
  }, []);
}

export function useMemoryTab(client: GatewayClient): MemoryTab {
  const t = useT();
  const [notes, setNotes] = useState<Notes>({ state: "loading" });
  const [learning, setLearning] = useState<Learning>({ state: "loading" });
  const [names, setNames] = useState<Names>({ state: "loading" });
  const askNotes = useLatest();
  const askLearning = useLatest();
  const askNames = useLatest();
  // Read when a load fails, without reloading the list each time the language changes.
  const words = useRef(t);
  words.current = t;

  const loadNotes = useCallback(async (): Promise<void> => {
    const current = askNotes();
    const answer = await client.listMemories();
    if (!current()) return;
    setNotes(answer.ok
      ? { state: "ready", records: answer.items, ...(answer.unreadFields === undefined ? {} : { nodeNewer: true as const }) }
      : { state: "failed", reason: nodeViewRefusalText(answer.cause, words.current, "shell.nodeView.read") ?? (answer.thrown === undefined ? answer.reason : refusalReason(answer.thrown)) });
  }, [client, askNotes]);

  const loadLearning = useCallback(async (): Promise<void> => {
    const current = askLearning();
    const answer = await client.memory.learning().then(
      (view): Learning => ({ state: "ready", view }),
      (cause: unknown): Learning => (cause instanceof GatewayError && cause.status === 404 ? { state: "absent" } : { state: "failed", cause }),
    );
    if (current()) setLearning(answer);
  }, [client, askLearning]);

  const loadNames = useCallback(async (): Promise<void> => {
    const current = askNames();
    const answer = await client.memory.names().then(
      (read): Names => ({ state: "ready", names: read }),
      (cause: unknown): Names => ({ state: "failed", cause }),
    );
    if (current()) setNames(answer);
  }, [client, askNames]);

  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([loadNotes(), loadLearning(), loadNames()]);
  }, [loadNotes, loadLearning, loadNames]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Look again while a check can begin or end on its own, and read the notes again once one has changed them.
  useEffect(() => {
    if (learning.state !== "ready") return;
    const reading = learning.view.now === "running";
    if (!reading && learning.view.mode !== "on") return;
    const timer = setTimeout(() => void loadLearning(), reading ? LOOK_WHILE_READING_MS : LOOK_WHILE_ON_MS);
    return () => { clearTimeout(timer); };
  }, [learning, loadLearning]);
  const newest = learning.state === "ready" ? learning.view.versions[0]?.version : undefined;
  const shown = useRef(newest);
  useEffect(() => {
    if (shown.current !== newest) void loadNotes();
    shown.current = newest;
  }, [newest, loadNotes]);

  return { notes, learning, names, loadNotes, refresh };
}

/**
 * When `shown` changes and takes the focused control with it, put the focus on what stands in its place.
 *
 * It runs as part of the same drawing: a moment later is too early on a busy machine and too late for the notice, which
 * takes the focus when nothing else has.
 */
export function useFocusAfter(target: RefObject<HTMLElement | null>, shown: unknown): void {
  const before = useRef(shown);
  useLayoutEffect(() => {
    if (before.current !== shown && document.activeElement === document.body) target.current?.focus();
    before.current = shown;
  }, [target, shown]);
}

export interface MemoryNotice {
  tone: "ok" | "error";
  text: string;
  undo?: () => void;
}

export interface MemoryAct {
  /** Which change is on its way, by the name it was started with. */
  busy: string | undefined;
  notice: MemoryNotice | undefined;
  act: (name: string, work: () => Promise<MemoryNotice | undefined>) => Promise<boolean>;
}

/** One change at a time, with what came of it kept beside the control that was used. */
export function useMemoryAct(): MemoryAct {
  const t = useT();
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<MemoryNotice | undefined>(undefined);
  const running = useRef(false);
  const act = async (name: string, work: () => Promise<MemoryNotice | undefined>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(name);
    setNotice(undefined);
    try {
      setNotice(await work());
      return true;
    } catch (cause) {
      setNotice({ tone: "error", text: memoryRefusalText(cause, t) });
      return false;
    } finally {
      running.current = false;
      setBusy(undefined);
    }
  };
  return { act, busy, notice };
}

/**
 * What came of the last change, said aloud and shown.
 *
 * When the control that was pressed is gone, as a deleted row's is, focus comes here rather than falling back to the top
 * of the page: on Undo when there is one.
 */
export function MemoryNoticeLine({ of, name }: { of: MemoryAct; name: string }): ReactElement {
  const t = useT();
  const line = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const { notice, busy } = of;
  useEffect(() => {
    if (notice !== undefined && document.activeElement === document.body) (undo.current ?? line.current)?.focus();
  }, [notice]);
  return (
    <div ref={line} tabIndex={-1} className="cc-memory-notice" role="status" data-memory-notice={name} data-tone={notice?.tone ?? "none"}>
      {notice !== undefined && <span>{notice.text}</span>}
      {notice?.undo !== undefined && (
        <button ref={undo} type="button" className="cc-action" data-memory-undo={name} aria-disabled={busy !== undefined} onClick={notice.undo}>
          {t("settings.memory.undo")}
        </button>
      )}
    </div>
  );
}

/** A form inside Settings: Escape gives up the form, not the whole dialog, and focus goes back to what opened it. */
export function MemoryForm({ name, busy, onSave, onCancel, children }: {
  name: string;
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
  children: ReactElement | (ReactElement | false)[];
}): ReactElement {
  const t = useT();
  return (
    <form
      className="cc-memory-form"
      data-memory-form={name}
      onSubmit={(event) => { event.preventDefault(); onSave(); }}
      onKeyDown={(event) => {
        // While an input method is composing, Escape belongs to it.
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      {children}
      <div className="cc-panel-row">
        <button type="submit" className="cc-action" data-emphasis="primary" data-memory-save="true" aria-disabled={busy}>{t("settings.memory.save")}</button>
        <button type="button" className="cc-action" onClick={onCancel}>{t("settings.memory.cancel")}</button>
      </div>
    </form>
  );
}
