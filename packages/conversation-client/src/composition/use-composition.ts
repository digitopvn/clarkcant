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
import { type UnkeptEdit, afterLater, readUnkept, rememberUnkept, reviseUnkept, stillUnkept, withUnkept, withoutGesture } from "./unkept-edits.ts";

/**
 * The tables of one composed surface while a person works on them.
 *
 * Every change is one typed edit, whatever made it: a drag, an arrow key, a number typed into a cell. It is applied here
 * at once by the rules the node applies it with, then sent. The node's own document replaces this one with every read, so
 * a refused change is gone from the page as soon as the node says so, and what the person wrote is kept beside it
 * (`unkept-edits.ts`).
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
  /** What the person changed and the node did not keep, once the page shows what the node holds instead. */
  unkept: readonly UnkeptEdit[];
  /** Some of those could not reach the node, so what it holds is not known yet and the change is still on screen. */
  unreached: boolean;
  /** Make those changes again on the rows as they are now, or let them go. */
  settleUnkept: (again: boolean) => void;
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

let sent = 0;
/** A name for one edit, so it can be recognized in what the node holds when its answer never came. */
const newGesture = () => `edit-${Date.now().toString(36)}-${String((sent += 1))}-${Math.random().toString(36).slice(2, 8)}`;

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
  // A live surface only: history is what was, and nothing typed there is waiting to be saved. What this tab had not
  // managed to save comes back with the surface, so a reload does not lose it.
  const keptAs = view.capturedAt === undefined ? view.instanceId : undefined;
  const [unsettled, setUnsettled] = useState<readonly UnkeptEdit[]>(() => (keptAs === undefined ? [] : readUnkept(keptAs)));
  /** Sent and not answered yet. A later edit can write over one of these before its answer comes. */
  const sending = useRef(new Set<{ words: Omit<UnkeptEdit, "answer" | "base"> | undefined }>());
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
  // One that never reached the node is said at once; the others wait until the node has been read again.
  const unsent = useMemo(() => unsettled.filter((entry) => entry.base === base && entry.answer === "unreachable"), [unsettled, base]);
  const unkept = useMemo(
    () => (unsettled.length === 0 || base === undefined || held === undefined || data === undefined ? [] : [...stillUnkept(unsettled.filter((entry) => entry.base !== base), held, context()), ...unsent]),
    [unsettled, unsent, base, held, data?.spec, graph, values],
  );
  // Once a read shows the node holds a change, it is finished with: a later Undo must not bring it back as unsaved.
  useEffect(() => {
    if (base === undefined || data === undefined) return;
    const read = unsettled.filter((entry) => entry.base !== base);
    const missing = stillUnkept(read, base, context());
    const finished = read.filter((entry) => !missing.includes(entry));
    if (finished.length === 0) return;
    if (keptAs !== undefined) for (const entry of finished) rememberUnkept(keptAs, entry.gesture);
    setUnsettled((entries) => entries.filter((entry) => !finished.includes(entry)));
  }, [base, unsettled]);
  if (data === undefined || base === undefined || held === undefined || sections === undefined) return undefined;

  const bindings = new Map(view.actions.map((action) => [action.operation, action]));
  const editable = view.readOnly !== true && onIntent !== undefined && bindings.has("data.edit");

  /** Takes what the person has since written over, or taken back, out of every change not yet kept. */
  const revise = (change: <T extends Omit<UnkeptEdit, "answer" | "base">>(entry: T) => T | undefined): void => {
    for (const flight of sending.current) if (flight.words !== undefined) flight.words = change(flight.words);
    if (keptAs !== undefined) reviseUnkept(keptAs, change);
    setUnsettled((entries) => {
      const next = entries.flatMap((entry) => change(entry) ?? []);
      return next.length === entries.length && next.every((entry, index) => entry === entries[index]) ? entries : next;
    });
  };

  const send = (operation: CompositionOperation, payload: Record<string, unknown>, gesture?: string): EditOutcome => {
    const current = latest.current ?? held;
    const outcome = applyCompositionOperation(current, operation, payload, context(gesture));
    const node = !outcome.ok && outcome.node === true;
    if (!outcome.ok && !node) {
      setRefusal(outcome.problem);
      return outcome;
    }
    // The person's last value wins, also when it is what the node holds already and nothing has to be sent.
    if (operation === "data.edit" && gesture !== undefined) revise((entry) => afterLater(entry, payload.edit as CompositionEdit, gesture, data.spec));
    const back = operation === "data.undo" ? current.past.at(-1)?.gesture : undefined;
    if (back !== undefined) revise((entry) => (entry.gesture === back ? undefined : entry));
    if (outcome.ok && !outcome.changed) return outcome;
    setRefusal(undefined);
    setLast({ operation, ...(outcome.ok && outcome.summary !== undefined ? { summary: outcome.summary } : {}) });
    if (outcome.ok) {
      latest.current = outcome.document;
      setOverlay({ base, read: readThrough, document: outcome.document });
    } else setWaiting(true);
    const binding = bindings.get(operation);
    // The person's words are written to the tab before they are sent: the page can be reloaded while they are on their way.
    const words = (operation === "data.edit" || operation === "data.propose") && gesture !== undefined && onIntent !== undefined
      ? { operation, edit: payload.edit as CompositionEdit, gesture, ...(outcome.ok && outcome.summary !== undefined ? { summary: outcome.summary } : {}) }
      : undefined;
    if (words !== undefined && keptAs !== undefined) rememberUnkept(keptAs, words.gesture, { ...words, answer: "unknown" });
    const flight = { words };
    if (words !== undefined) sending.current.add(flight);
    onIntent?.({ sectionId: binding?.sectionId ?? "", action: operation, input: payload }, (answer = "refused") => {
      sending.current.delete(flight);
      if (answer !== "accepted") {
        setWaiting(false);
        // "Done" was said when it was sent.
        setLast(undefined);
      }
      if (words === undefined) return;
      // What is left of it: all of it may have been written over while it was on its way.
      const left = flight.words;
      if (left === undefined && answer !== "accepted") return;
      if (keptAs !== undefined) rememberUnkept(keptAs, words.gesture, answer === "accepted" || left === undefined ? undefined : { ...left, answer });
      setUnsettled((entries) => answer === "accepted" || left === undefined
        ? withoutGesture(entries, words.gesture)
        : withUnkept(entries, { ...left, answer, base }));
    });
    return outcome;
  };
  const sendEdit = (operation: "data.edit" | "data.propose", edit: CompositionEdit, gesture = newGesture()) => send(operation, { edit, gesture }, gesture);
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
    unkept,
    unreached: unsent.length > 0,
    settleUnkept: (again) => {
      // One that no longer fits stays: its row may be gone, and the words are still the person's.
      const left = again && editable ? unkept.filter((entry) => { const outcome = sendEdit(entry.operation, entry.edit); return !outcome.ok && outcome.node !== true; }) : [];
      const gone = unsettled.filter((entry) => entry.base !== base && !left.includes(entry));
      if (keptAs !== undefined) for (const entry of gone) rememberUnkept(keptAs, entry.gesture);
      setUnsettled((entries) => entries.filter((entry) => !gone.some((left) => left.gesture === entry.gesture)));
    },
    edit: (edit, gesture) => {
      dropDraft();
      if (!editable) return false;
      const outcome = sendEdit("data.edit", edit, gesture);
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
      const outcome = sendEdit("data.propose", edit);
      return outcome.ok || outcome.node === true ? { ok: true } : { ok: false, problem: outcome.problem };
    },
    step: (operation) => { if (editable) send(operation, {}); },
    tryEdit: (edit) => previewCompositionEdit(latest.current ?? held, edit, context()),
  };
}
