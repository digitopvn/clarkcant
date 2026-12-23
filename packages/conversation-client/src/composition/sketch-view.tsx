import { type PointerEvent, type ReactElement, useId, useRef, useState } from "react";

import { type CompositionSketch, MAX_SKETCH_POINTS, MAX_SKETCH_STROKES } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { RendererProps } from "../renderers.tsx";
import { usePartHost } from "./part-host.tsx";

/**
 * A place to show Clark what is meant: draw it, point at an example, or write it down.
 *
 * All three are optional and any one is enough, so a person who cannot or would rather not draw gives the same input in
 * words. Nothing waits for it and nothing is done with it until the person asks.
 */
const WIDTH = 1000;
const HEIGHT = 625;
/** Points closer than this to the last one add nothing a person can see. */
const LEAST_DISTANCE = 0.004;

const strokesOf = (value: unknown): number[][] =>
  Array.isArray(value) ? value.filter((stroke): stroke is number[] => Array.isArray(stroke) && stroke.length >= 2 && stroke.every((point) => typeof point === "number" && Number.isFinite(point))) : [];
const line = (stroke: readonly number[]) => {
  const points: string[] = [];
  for (let index = 0; index + 1 < stroke.length; index += 2) points.push(`${String(Math.round((stroke[index] ?? 0) * WIDTH))},${String(Math.round((stroke[index + 1] ?? 0) * HEIGHT))}`);
  // A single touch is a dot, which a line of one point would not draw.
  return points.length === 1 ? `${points[0] ?? ""} ${points[0] ?? ""}` : points.join(" ");
};

export function SketchView({ props }: RendererProps): ReactElement {
  const t = useT();
  const host = usePartHost();
  const noteId = useId();
  const strokes = strokesOf(props.strokes);
  const examples = Array.isArray(props.examples) ? props.examples.filter((example): example is string => typeof example === "string" && example !== "") : [];
  const example = typeof props.example === "string" ? props.example : undefined;
  const note = typeof props.note === "string" ? props.note : "";
  const title = typeof props.title === "string" && props.title !== "" ? props.title : t("composition.sketch.title");
  const [drawing, setDrawing] = useState<number[] | undefined>(undefined);
  const [text, setText] = useState(note);
  const [from, setFrom] = useState(note);
  if (from !== note) { setFrom(note); if (text === from) setText(note); }
  const pointer = useRef<number | undefined>(undefined);
  const editable = host?.editable === true;
  const used = strokes.reduce((sum, stroke) => sum + stroke.length / 2, 0);
  const full = strokes.length >= MAX_SKETCH_STROKES || used >= MAX_SKETCH_POINTS;

  const keep = (change: { strokes?: number[][]; example?: string | undefined; note?: string }) => {
    if (host === undefined) return;
    const next = { strokes: change.strokes ?? strokes, example: "example" in change ? change.example : example, note: change.note ?? note };
    const sketch: CompositionSketch = {
      ...(next.strokes.length === 0 ? {} : { strokes: next.strokes }), ...(next.example === undefined ? {} : { example: next.example }), ...(next.note.trim() === "" ? {} : { note: next.note.trim() }),
    };
    host.edit({ kind: "sketch", section: host.sectionId, sketch: Object.keys(sketch).length === 0 ? null : sketch });
  };
  const at = (event: PointerEvent<SVGSVGElement>): [number, number] => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (value: number, size: number) => Math.round(Math.min(1, Math.max(0, size === 0 ? 0 : value / size)) * 1000) / 1000;
    return [fraction(event.clientX - box.left, box.width), fraction(event.clientY - box.top, box.height)];
  };

  return (
    <figure className="cc-card" data-widget-role="sketch" style={{ margin: 0 }}>
      <figcaption className="cc-card-head">
        <span className="cc-card-title">{title}</span>
        <span className="cc-freshness">{t("composition.sketch.optional")}</span>
      </figcaption>
      <div className="cc-card-body cc-sketch">
        {typeof props.prompt === "string" && props.prompt !== "" && <p style={{ margin: 0 }}>{props.prompt}</p>}
        {examples.length > 0 && (
          <div className="cc-sketch-examples" role="group" aria-label={t("composition.sketch.examples")}>
            {examples.map((entry) => (
              <button key={entry} type="button" className="cc-action" data-sketch-example={entry} aria-pressed={entry === example} disabled={!editable}
                onClick={() => keep({ example: entry === example ? undefined : entry })}>
                {entry}
              </button>
            ))}
          </div>
        )}
        <svg
          className="cc-sketch-area" viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`} role="img" data-sketch-strokes={strokes.length} data-editable={editable && !full ? "true" : undefined}
          aria-label={fillMessage(t(strokes.length === 0 ? "composition.sketch.blank" : "composition.sketch.drawn"), { count: strokes.length })}
          onPointerDown={(event) => {
            if (!editable || full || event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            pointer.current = event.pointerId;
            setDrawing(at(event));
          }}
          onPointerMove={(event) => {
            if (pointer.current !== event.pointerId) return;
            const [x, y] = at(event);
            setDrawing((stroke) => {
              if (stroke === undefined || used + stroke.length / 2 >= MAX_SKETCH_POINTS) return stroke;
              return Math.hypot(x - (stroke[stroke.length - 2] ?? 0), y - (stroke[stroke.length - 1] ?? 0)) < LEAST_DISTANCE ? stroke : [...stroke, x, y];
            });
          }}
          onPointerUp={(event) => {
            if (pointer.current !== event.pointerId) return;
            pointer.current = undefined;
            setDrawing(undefined);
            if (drawing !== undefined) keep({ strokes: [...strokes, drawing] });
          }}
          onPointerCancel={() => { pointer.current = undefined; setDrawing(undefined); }}
        >
          {[...strokes, ...(drawing === undefined ? [] : [drawing])].map((stroke, index) => <polyline key={index} points={line(stroke)} />)}
        </svg>
        {editable && (
          <>
            <div className="cc-row-actions">
              <button type="button" className="cc-action" data-sketch-back="true" aria-disabled={strokes.length === 0} onClick={() => { if (strokes.length > 0) keep({ strokes: strokes.slice(0, -1) }); }}>{t("composition.sketch.back")}</button>
              <button type="button" className="cc-action" data-sketch-clear="true" aria-disabled={strokes.length === 0} onClick={() => { if (strokes.length > 0) keep({ strokes: [] }); }}>{t("composition.sketch.clear")}</button>
              {full && <span className="cc-field-help" role="status">{t("composition.sketch.full")}</span>}
            </div>
            <label className="cc-field-label" htmlFor={noteId}>{t("composition.sketch.note")}</label>
            <textarea id={noteId} className="cc-field-input" rows={2} maxLength={1000} data-sketch-note="true" value={text} onChange={(event) => setText(event.currentTarget.value)}
              onKeyDown={(event) => { if (event.key === "Escape" && text !== note) { event.stopPropagation(); setText(note); } }}
              onBlur={() => { if (text.trim() !== note.trim()) keep({ note: text }); }} />
          </>
        )}
        {!editable && (example !== undefined || note !== "") && <p className="cc-freshness" style={{ margin: 0 }}>{[example, note].filter((entry) => entry !== undefined && entry !== "").join(" · ")}</p>}
      </div>
    </figure>
  );
}
