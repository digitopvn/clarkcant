import { type KeyboardEvent, type PointerEvent, type ReactElement, useEffect, useId, useMemo, useRef, useState } from "react";

import { type CompositionEdit, type TrackItem, type TrackLane, TRACK_SELECT_EVENT, formatAmount, rowLabel, tidyNumber } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { RendererProps } from "../renderers.tsx";
import { RowFields, StaleNotes } from "./row-fields.tsx";
import { findRow, focusUndo, usePartHost } from "./part-host.tsx";

/**
 * Rows with a start and a length, on one or more tracks.
 *
 * A stretch is moved by dragging it and resized by its end. The keyboard does the same with the stretch in focus: the
 * side arrows move it, Shift with them changes its length, up and down go to the next one. While a drag or a key is held
 * the whole surface shows what would follow; letting go keeps it, Escape does not. The fields under the track set the same
 * values by typing, for anyone neither suits.
 */

const isLane = (value: unknown): value is TrackLane => typeof value === "object" && value !== null && Array.isArray((value as TrackLane).items) && typeof (value as TrackLane).label === "string";

/** A round step near this size: 1, 2 or 5 times a power of ten. */
export function roundStep(size: number): number {
  if (!(size > 0) || !Number.isFinite(size)) return 1;
  const power = 10 ** Math.floor(Math.log10(size));
  const rest = size / power;
  return tidyNumber(power * (rest <= 1 ? 1 : rest <= 2 ? 2 : rest <= 5 ? 5 : 10)) ?? 1;
}

/** The stretch of time the tracks are drawn over: everything on them with a little room after, ending on a round mark. */
export function trackSpan(lanes: readonly TrackLane[]): { from: number; to: number; tick: number } {
  const starts = lanes.flatMap((lane) => lane.items.map((item) => item.start));
  const ends = lanes.flatMap((lane) => lane.items.map((item) => item.start + item.duration));
  const from = Math.min(0, ...starts);
  const last = Math.max(from + 1, ...ends);
  const tick = roundStep((last - from) / 6);
  return { from: Math.floor(from / tick) * tick, to: Math.ceil((last + (last - from) * 0.05) / tick) * tick, tick };
}

const stepOf = (lane: TrackLane, span: { from: number; to: number }) => lane.step ?? roundStep((span.to - span.from) / 100);
const snap = (value: number, step: number) => tidyNumber(Math.round(value / step) * step) ?? value;
const bound = (lane: TrackLane, duration: number) => Math.min(lane.most ?? Number.POSITIVE_INFINITY, Math.max(lane.least ?? 0, duration));
const inTime = (items: readonly TrackItem[]) => [...items].sort((left, right) => left.start - right.start);

type Move = Extract<CompositionEdit, { kind: "move" }>;
type Place = Extract<CompositionEdit, { kind: "place" }>;

/** What one key press makes of a stretch, from how it is drawn now; undefined when the key means nothing here. */
export function trackKeyEdit(lane: TrackLane, item: TrackItem, key: string, resize: boolean, step: number, drafted: Move | Place | undefined): Move | Place | undefined {
  const direction = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  if (direction === 0) return undefined;
  const base = { table: lane.table, row: item.id };
  // Keys can repeat faster than the page draws, so a held key counts on from the draft and not from what is on screen.
  const kept = drafted?.kind === "move" && drafted.row === item.id ? drafted : undefined;
  if (resize) return { ...kept, kind: "move", ...base, duration: tidyNumber(bound(lane, Math.max(0, (kept?.duration ?? item.duration) + direction * step))) ?? item.duration };
  if (lane.arrange !== "packed") return { ...kept, kind: "move", ...base, start: tidyNumber(Math.max(0, (kept?.start ?? item.start) + direction * step)) ?? item.start };
  // End to end, a stretch has no place of its own to move to: it changes places with its neighbour.
  const others = lane.items.map((entry) => entry.id).filter((id) => id !== item.id);
  const drawn = lane.items.findIndex((entry) => entry.id === item.id);
  const at = drafted?.kind !== "place" || drafted.row !== item.id ? drawn : drafted.before === null ? others.length : others.indexOf(drafted.before);
  const next = at + direction;
  if (next < 0 || next > others.length) return undefined;
  return { kind: "place", ...base, before: others[next] ?? null };
}

/** Presses that do the same to the same stretch close together are one change to take back, not one for every press. */
const GESTURE_MS = 1200;

export function TrackView({ props, state, onAction, onStateChange, noMatch }: RendererProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  const host = usePartHost();
  const helpId = useId();
  const lanes = useMemo(() => (Array.isArray(props.lanes) ? props.lanes.filter(isLane) : []), [props.lanes]);
  const title = typeof props.title === "string" && props.title !== "" ? props.title : t("composition.track.title");
  const adopted = typeof state?.selectedId === "string" ? state.selectedId : "";
  const [selected, setSelected] = useState(adopted);
  const [from, setFrom] = useState(adopted);
  if (from !== adopted) { setFrom(adopted); setSelected(adopted); }

  const [drag, setDrag] = useState<{ table: string; id: string; resize: boolean; pointerId: number; x: number; start: number; duration: number; width: number; span: ReturnType<typeof trackSpan>; moved: boolean } | undefined>(undefined);
  const draft = useRef<Move | Place | undefined>(undefined);
  const gesture = useRef({ id: "", doing: "", at: 0 });
  // While a track is being worked on its stretches keep their places in the page, so the one in hand keeps the pointer
  // and the focus when it passes another. Left alone, the page order is the order they play in.
  const [frozen, setFrozen] = useState<{ table: string; ids: string[] } | undefined>(undefined);
  const strip = useRef<HTMLDivElement>(null);

  const natural = trackSpan(lanes);
  const span = drag === undefined ? natural : { ...drag.span, to: Math.max(drag.span.to, natural.to) };
  const width = span.to - span.from;
  const editable = (lane: TrackLane) => host?.editable === true && lane.editable;
  const amount = (lane: TrackLane, value: number) => formatAmount(value, lane.unit, locale === "vi" ? "vi" : "en");
  const count = lanes.reduce((sum, lane) => sum + lane.items.length, 0);

  const select = (id: string) => {
    if (id === selected) return;
    setSelected(id);
    onStateChange?.({ selectedId: id });
    onAction?.(TRACK_SELECT_EVENT, { selectedId: id });
  };
  const show = (edit: Move | Place | undefined) => {
    draft.current = edit;
    host?.draft(edit);
  };
  const keep = () => {
    const edit = draft.current;
    draft.current = undefined;
    if (edit === undefined) return;
    const now = Date.now();
    // Moving a stretch and changing its length are two things to take back, however quickly one follows the other.
    const doing = `${edit.table}.${edit.row}.${edit.kind === "place" || edit.duration === undefined ? "place" : "length"}`;
    const same = gesture.current.doing === doing && now - gesture.current.at < GESTURE_MS;
    gesture.current = { id: same ? gesture.current.id : `track-${edit.row.slice(0, 40)}-${now.toString(36)}`, doing, at: now };
    host?.edit(edit, gesture.current.id);
  };
  // A track that goes away in the middle of a drag leaves no draft on the surface.
  const drop = useRef(host?.draft);
  drop.current = host?.draft;
  useEffect(() => () => drop.current?.(undefined), []);

  const onPointerDown = (event: PointerEvent<HTMLElement>, lane: TrackLane, item: TrackItem) => {
    if (event.button !== 0 || !event.isPrimary) return;
    select(item.id);
    // A press focuses a button in some browsers and not in others; the keys below need it everywhere.
    event.currentTarget.focus();
    if (!editable(lane)) return;
    const track = event.currentTarget.parentElement?.getBoundingClientRect();
    if (track === undefined || track.width === 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const resize = (event.target as HTMLElement).closest("[data-track-end]") !== null;
    setDrag({ table: lane.table, id: item.id, resize, pointerId: event.pointerId, x: event.clientX, start: item.start, duration: item.duration, width: track.width, span: natural, moved: false });
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>, lane: TrackLane, item: TrackItem) => {
    if (drag === undefined || drag.pointerId !== event.pointerId || drag.id !== item.id) return;
    const pixels = event.clientX - drag.x;
    if (!drag.moved && Math.abs(pixels) < 3) return;
    if (!drag.moved) setDrag({ ...drag, moved: true });
    const by = (pixels / drag.width) * (drag.span.to - drag.span.from);
    const step = stepOf(lane, drag.span);
    const base = { kind: "move" as const, table: lane.table, row: item.id };
    show(drag.resize ? { ...base, duration: bound(lane, Math.max(0, snap(drag.duration + by, step))) } : { ...base, start: Math.max(0, snap(drag.start + by, step)) });
  };
  const onPointerEnd = (event: PointerEvent<HTMLElement>, made: boolean) => {
    if (drag === undefined || drag.pointerId !== event.pointerId) return;
    setDrag(undefined);
    if (made) keep();
    else show(undefined);
  };
  const focusItem = (lane: TrackLane, id: string | undefined) => {
    if (id === undefined) return;
    select(id);
    const items = strip.current?.querySelectorAll<HTMLElement>("[data-track-item]") ?? [];
    for (const element of items) if (element.dataset.trackItem === id && element.dataset.trackTable === lane.table) element.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, lane: TrackLane, item: TrackItem) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const played = inTime(lane.items).map((entry) => entry.id);
    const at = played.indexOf(item.id);
    const other = event.key === "ArrowDown" ? played[at + 1] : event.key === "ArrowUp" ? played[at - 1] : event.key === "Home" ? played[0] : event.key === "End" ? played[played.length - 1] : undefined;
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      keep();
      return focusItem(lane, other);
    }
    if (event.key === "Escape") {
      if (draft.current === undefined && drag === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      setDrag(undefined);
      return show(undefined);
    }
    if (!editable(lane) || drag !== undefined) return;
    const edit = trackKeyEdit(lane, item, event.key, event.shiftKey, stepOf(lane, natural), draft.current);
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") event.preventDefault();
    if (edit !== undefined) { select(item.id); show(edit); }
  };

  const groups = [...new Set(lanes.flatMap((lane) => lane.items.flatMap((item) => item.group ?? [])))];
  const chosen = lanes.flatMap((lane) => { const item = lane.items.find((entry) => entry.id === selected); return item === undefined ? [] : [{ lane, item }]; })[0];
  const held = chosen === undefined || host === undefined ? undefined : findRow(host, chosen.lane.table, chosen.item.id);
  const ticks = Array.from({ length: Math.min(60, Math.round(width / span.tick) + 1) }, (_, index) => tidyNumber(span.from + index * span.tick) ?? 0);

  return (
    <figure className="cc-card" data-widget-role="track" style={{ margin: 0 }}>
      <figcaption className="cc-card-head"><span className="cc-card-title">{title}</span></figcaption>
      <div className="cc-card-body cc-track">
        {count === 0 && <p className="cc-freshness" data-track-state="empty" style={{ margin: 0 }}>{t(noMatch === true ? "composition.noMatch" : "composition.track.empty")}</p>}
        <div className="cc-track-scroll" ref={strip}>
          <div className="cc-track-lanes">
            <div className="cc-track-axis" aria-hidden="true">
              {ticks.map((tick, index) => <span key={index} style={{ insetInlineStart: `${String(((tick - span.from) / width) * 100)}%` }}>{formatAmount(tick, index === 0 ? undefined : lanes[0]?.unit, locale === "vi" ? "vi" : "en")}</span>)}
            </div>
            {lanes.map((lane) => {
              const order = frozen?.table === lane.table ? frozen.ids : undefined;
              const items = order === undefined ? inTime(lane.items) : [...lane.items].sort((left, right) => (order.indexOf(left.id) + 1 || Number.MAX_SAFE_INTEGER) - (order.indexOf(right.id) + 1 || Number.MAX_SAFE_INTEGER));
              const stop = lane.items.some((item) => item.id === selected) ? selected : items[0]?.id;
              return (
                <div key={lane.table} className="cc-track-lane" data-track-lane={lane.table} role="group" aria-label={lane.label} aria-describedby={editable(lane) ? helpId : undefined}
                  onFocusCapture={() => { if (frozen?.table !== lane.table) setFrozen({ table: lane.table, ids: items.map((item) => item.id) }); }}
                  onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) { keep(); setFrozen(undefined); } }}>
                  <span className="cc-track-name">{lane.label}</span>
                  <div className="cc-track-strip">
                    {items.map((item) => {
                      const group = item.group === undefined ? -1 : groups.indexOf(item.group);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="cc-track-item"
                          data-track-item={item.id}
                          data-track-table={lane.table}
                          data-start={item.start}
                          data-duration={item.duration}
                          data-stale={item.stale === undefined ? undefined : "true"}
                          data-editable={editable(lane) ? "true" : undefined}
                          data-dragging={drag?.id === item.id && drag.table === lane.table ? "true" : undefined}
                          data-slice-tone={group === -1 ? undefined : String(group % 6)}
                          aria-pressed={item.id === selected}
                          aria-label={fillMessage(t(item.stale === undefined ? "composition.track.item" : "composition.track.itemStale"), {
                            name: item.label, start: amount(lane, item.start), duration: amount(lane, item.duration), stale: item.stale ?? "",
                          })}
                          tabIndex={item.id === stop ? 0 : -1}
                          style={{ insetInlineStart: `${String(((item.start - span.from) / width) * 100)}%`, inlineSize: `${String((item.duration / width) * 100)}%` }}
                          onClick={() => select(item.id)}
                          onPointerDown={(event) => onPointerDown(event, lane, item)}
                          onPointerMove={(event) => onPointerMove(event, lane, item)}
                          onPointerUp={(event) => onPointerEnd(event, true)}
                          onPointerCancel={(event) => onPointerEnd(event, false)}
                          onKeyDown={(event) => onKeyDown(event, lane, item)}
                          onKeyUp={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") keep(); }}
                        >
                          <span className="cc-track-label">{item.stale === undefined ? "" : "⚠ "}{item.label}</span>
                          {editable(lane) && <span className="cc-track-end" data-track-end="true" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                  {editable(lane) && host !== undefined && (
                    <button type="button" className="cc-action cc-track-add" data-track-add={lane.table}
                      onClick={() => {
                        const table = host.tables.find((entry) => entry.key === lane.table)?.spec;
                        const interval = table?.roles?.interval;
                        if (interval === undefined) return;
                        const end = Math.max(0, ...lane.items.map((item) => item.start + item.duration));
                        const length = bound(lane, lane.items[lane.items.length - 1]?.duration ?? stepOf(lane, natural));
                        host.edit({
                          kind: "add", table: lane.table,
                          cells: { ...(table?.roles?.label === undefined ? {} : { [table.roles.label]: fillMessage(t("composition.row.new"), { number: lane.items.length + 1 }) }), [interval.duration]: length, ...(lane.arrange === "packed" ? {} : { [interval.start]: tidyNumber(end) ?? 0 }) },
                        });
                      }}>
                      {fillMessage(t("composition.row.addTo"), { table: lane.label })}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {lanes.some(editable) && count > 0 && <p id={helpId} className="cc-field-help">{t(lanes.some((lane) => editable(lane) && lane.arrange === "packed") ? "composition.track.helpPacked" : "composition.track.help")} <span className="cc-keys-help">{t("composition.track.helpKeys")}</span></p>}
        {held !== undefined && host !== undefined && chosen !== undefined && (
          <section className="cc-row-panel" data-track-selected={held.row.id} aria-label={rowLabel(held.table.spec, held.row, undefined, host.locale)}>
            <StaleNotes host={host} table={held.table} row={held.row} />
            <RowFields host={host} table={held.table} row={held.row} />
            {editable(chosen.lane) && (
              <div className="cc-row-actions">
                {chosen.lane.arrange === "packed" && (["earlier", "later"] as const).map((way) => {
                  const played = inTime(chosen.lane.items).map((entry) => entry.id);
                  const at = played.indexOf(chosen.item.id);
                  const before = way === "earlier" ? played[at - 1] : at === played.length - 1 ? undefined : played[at + 2] ?? null;
                  return (
                    <button key={way} type="button" className="cc-action" data-track-place={way} aria-disabled={before === undefined}
                      onClick={() => { if (before !== undefined) host.edit({ kind: "place", table: held.table.key, row: held.row.id, before }); }}>
                      {t(way === "earlier" ? "composition.row.earlier" : "composition.row.later")}
                    </button>
                  );
                })}
                <button type="button" className="cc-action" data-track-remove={held.row.id} onClick={(event) => { if (host.edit({ kind: "remove", table: held.table.key, row: held.row.id })) focusUndo(event.currentTarget); }}>
                  {fillMessage(t("composition.row.remove"), { name: rowLabel(held.table.spec, held.row, undefined, host.locale) })}
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </figure>
  );
}
