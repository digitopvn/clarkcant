import { useEffect, useMemo, useRef, useState } from "react";

import {
  type CompositionDocument,
  type CompositionEdit,
  type CompositionGraph,
  type CompositionOperation,
  type EditOutcome,
  type EditPreview,
  type EditSummary,
  type GraphValues,
  type PartLocale,
  applyCompositionOperation,
  previewCompositionEdit,
} from "@clarkcant/contracts";

import type { CompositeSurfaceView, MiniAppSurfaceProps } from "../mini-app-surface.tsx";
import { type DrawnComposition, drawComposition, openedDocument, pageEditContext } from "./composition-view.ts";

/**
 * The tables of one composed surface while a person works on them.
 *
 * Every change is one typed edit, whatever made it: a drag, an arrow key, a number typed into a cell. It is applied here
 * at once by the rules the node applies it with, then sent. The node's own document replaces this one with every read, so
 * a refused change is gone from the page as soon as the node says so.
 *
 * A change still being made is a draft: the whole surface is worked out as it would be, nothing is sent and nothing has
 * to be undone.
 */
export interface CompositionHandle extends DrawnComposition {
  /** What is on screen, a draft included. */
  document: CompositionDocument;
  /** What is kept. */
  kept: CompositionDocument;
  /** False for history, for a surface held elsewhere and for a node that cannot take edits. */
  editable: boolean;
  /** A change only the node can make is on its way. */
  waiting: boolean;
  /** Why the last change was not made, in the rules' own words. */
  refusal?: string;
  /** The last thing done here, for the line that says so. */
  last?: { operation: CompositionOperation; summary?: EditSummary };
  /** What the proposed change would do, or why it no longer fits. */
  preview?: { ok: true; preview: EditPreview } | { ok: false; problem: string };
  edit: (edit: CompositionEdit, gesture?: string) => boolean;
  /** Show an edit without making it; nothing takes the draft away. */
  draft: (edit: CompositionEdit | undefined) => void;
  propose: (edit: CompositionEdit) => { ok: true } | { ok: false; problem: string };
  step: (operation: "data.apply" | "data.discard" | "data.undo" | "data.redo") => void;
  /** Whether an edit would be accepted, and what it would do, without making it. */
  tryEdit: (edit: CompositionEdit) => { ok: true; preview: EditPreview } | { ok: false; problem: string };
}

interface Overlay {
  /** The document this one was built on. A new read brings a new one, and the overlay is over. */
  base: CompositionDocument;
  read: number | undefined;
  document: CompositionDocument;
}

const nothing = () => undefined;

export function useComposition(input: {
  view: CompositeSurfaceView;
  graph: CompositionGraph | undefined;
  values: GraphValues;
  locale: PartLocale;
  readThrough: number | undefined;
  onIntent: MiniAppSurfaceProps["onIntent"];
}): CompositionHandle | undefined {
  const { view, graph, locale, readThrough, onIntent } = input;
  const data = view.data;
  const valuesKey = JSON.stringify(input.values);
  // The graph hands out a new object with every draw; what is worked out from it only changes when a value does.
  const values = useMemo(() => input.values, [valuesKey]);
  const base = useMemo(() => (data === undefined ? undefined : openedDocument(data, values)), [data?.document, data?.source, data?.spec, values]);
  const [overlay, setOverlay] = useState<Overlay | undefined>(undefined);
  const [draft, setDraft] = useState<CompositionEdit | undefined>(undefined);
  const [waiting, setWaiting] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [last, setLast] = useState<CompositionHandle["last"]>(undefined);
  const held = overlay !== undefined && overlay.base === base && overlay.read === readThrough ? overlay.document : base;

  // Two presses can land before the page is drawn again, so the next edit is built on the last one, not on the last draw.
  const latest = useRef(held);
  latest.current = held;
  const frame = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current); }, []);
  useEffect(() => { setWaiting(false); }, [base]);

  const sections = useMemo(
    () => (data === undefined || held === undefined ? undefined : drawComposition({ sections: view.sections, data, availability: view.availability }, held, graph, values, locale)),
    [data?.spec, data?.parts, held, view.sections, view.availability, graph, values, locale],
  );
  const context = (gesture?: string) => pageEditContext({ spec: data!.spec, graph, values, sections: sections?.sections ?? view.sections, gesture });
  const drafted = useMemo(() => {
    if (draft === undefined || held === undefined || data === undefined) return undefined;
    const outcome = applyCompositionOperation(held, "data.edit", { edit: draft }, context());
    if (!outcome.ok || !outcome.changed) return undefined;
    return { document: outcome.document, drawn: drawComposition({ sections: view.sections, data, availability: view.availability }, outcome.document, graph, values, locale) };
  }, [draft, held, data?.spec, view.sections, view.availability, graph, values, locale]);
  const pending = held?.pending;
  const preview = useMemo(
    // A changed part is drawn by the node alone, so what it will look like is described and not previewed here.
    () => (pending === undefined || held === undefined || pending.edit.kind === "part" ? undefined : previewCompositionEdit(held, pending.edit, context())),
    [pending, held, data?.spec, graph, values],
  );
  if (data === undefined || base === undefined || held === undefined || sections === undefined) return undefined;

  const bindings = new Map(view.actions.map((action) => [action.operation, action]));
  const editable = view.readOnly !== true && onIntent !== undefined && bindings.has("data.edit");

  const send = (operation: CompositionOperation, payload: Record<string, unknown>, gesture?: string): EditOutcome => {
    const current = latest.current ?? held;
    const outcome = applyCompositionOperation(current, operation, payload, context(gesture));
    const node = !outcome.ok && outcome.node === true;
    if (!outcome.ok && !node) {
      setRefusal(outcome.problem);
      return outcome;
    }
    if (outcome.ok && !outcome.changed) return outcome;
    setRefusal(undefined);
    setLast({ operation, ...(outcome.ok && outcome.summary !== undefined ? { summary: outcome.summary } : {}) });
    if (outcome.ok) {
      latest.current = outcome.document;
      setOverlay({ base, read: readThrough, document: outcome.document });
    } else setWaiting(true);
    const binding = bindings.get(operation);
    onIntent?.({ sectionId: binding?.sectionId ?? "", action: operation, input: payload }, (answer) => {
      if (answer !== "accepted") setWaiting(false);
    });
    return outcome;
  };
  const dropDraft = () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setDraft(undefined);
  };
  const shown = editable ? drafted : undefined;

  return {
    ...(shown?.drawn ?? sections),
    document: shown?.document ?? held,
    kept: held,
    editable,
    waiting,
    ...(refusal === undefined ? {} : { refusal }),
    ...(last === undefined ? {} : { last }),
    ...(preview === undefined ? {} : { preview }),
    edit: (edit, gesture) => {
      dropDraft();
      if (!editable) return false;
      const outcome = send("data.edit", { edit, ...(gesture === undefined ? {} : { gesture }) }, gesture);
      return outcome.ok || outcome.node === true;
    },
    draft: !editable ? nothing : (edit) => {
      if (edit === undefined) return dropDraft();
      // A pointer reports faster than a screen draws; one recalculation for each frame is all anybody can see.
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        setDraft(edit);
      });
    },
    propose: (edit) => {
      if (!editable) return { ok: false, problem: "" };
      const outcome = send("data.propose", { edit });
      return outcome.ok || outcome.node === true ? { ok: true } : { ok: false, problem: outcome.problem };
    },
    step: (operation) => { if (editable) send(operation, {}); },
    tryEdit: (edit) => previewCompositionEdit(latest.current ?? held, edit, context()),
  };
}
