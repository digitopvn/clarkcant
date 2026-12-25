import { type ReactElement, useEffect, useRef, useState } from "react";

import { type PickItem, PICKS_SELECT_EVENT } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { RendererProps } from "../renderers.tsx";
import { CropFrame } from "./crop-frame.tsx";
import { findRow, focusUndo, usePartHost } from "./part-host.tsx";
import { RowFields, StaleNotes } from "./row-fields.tsx";

/**
 * Candidates to choose from, or shots in order, before anything is done with them.
 *
 * Each can be chosen, left out or left undecided. The order, the words and the part of the picture to use are changed on
 * the same card, by pointer or keyboard, and by saying so: every one of them is a field of the row Clark reads.
 */
const isItem = (value: unknown): value is PickItem => typeof value === "object" && value !== null && typeof (value as PickItem).id === "string" && typeof (value as PickItem).label === "string";

/**
 * The row to put this one before so it passes the card shown next to it: null for last, undefined when there is none.
 *
 * What is shown may be fewer rows than there are, and passing one nobody sees would look like a button that does nothing.
 */
export function placeBefore(all: readonly string[], shown: readonly string[], id: string, by: 1 | -1): string | null | undefined {
  const at = shown.indexOf(id);
  const beside = at === -1 ? undefined : shown[at + by];
  if (beside === undefined) return undefined;
  return by === -1 ? beside : all[all.indexOf(beside) + 1] ?? null;
}

export function PicksView({ props, state, imageUrl, onAction, onStateChange, noMatch }: RendererProps): ReactElement {
  const t = useT();
  const host = usePartHost();
  const items = Array.isArray(props.items) ? props.items.filter(isItem) : [];
  const title = typeof props.title === "string" && props.title !== "" ? props.title : t("composition.picks.title");
  const one = props.mode === "one";
  const selected = typeof state?.selectedId === "string" ? state.selectedId : "";
  const [table] = host?.shown ?? [];
  const editable = host?.editable === true && table !== undefined;
  const cropField = table?.spec.roles?.crop;
  const chosen = items.filter((item) => item.chosen === true).length;
  const left = items.filter((item) => item.chosen === false).length;

  // A card moved to another place takes the focus with it when the browser drops it on the way.
  const list = useRef<HTMLOListElement>(null);
  const [moved, setMoved] = useState<{ id: string; control: string } | undefined>(undefined);
  useEffect(() => {
    if (moved === undefined) return;
    setMoved(undefined);
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    for (const card of list.current?.querySelectorAll<HTMLElement>("[data-pick]") ?? []) if (card.dataset.pick === moved.id) card.querySelector<HTMLElement>(`[data-pick-move="${moved.control}"]`)?.focus();
  }, [moved, items]);

  const choose = (item: PickItem, value: boolean) => {
    if (table === undefined || host === undefined) return;
    host.edit({ kind: "choose", table: table.key, row: item.id, chosen: item.chosen === value ? null : value });
  };
  const place = (item: PickItem, by: 1 | -1) => {
    if (table === undefined || host === undefined) return;
    const before = placeBefore(table.rows.map((row) => row.id), items.map((entry) => entry.id), item.id, by);
    if (before === undefined) return;
    if (host.edit({ kind: "place", table: table.key, row: item.id, before })) setMoved({ id: item.id, control: by === -1 ? "earlier" : "later" });
  };

  return (
    <figure className="cc-card" data-widget-role="picks" style={{ margin: 0 }}>
      <figcaption className="cc-card-head">
        <span className="cc-card-title">{title}</span>
        <span className="cc-freshness" role="status" data-picks-count={chosen}>{fillMessage(t("composition.picks.count"), { chosen, left, total: items.length })}</span>
      </figcaption>
      <div className="cc-card-body">
        {items.length === 0 && <p className="cc-freshness" data-picks-state="empty" style={{ margin: 0 }}>{t(noMatch === true ? "composition.noMatch" : "composition.picks.empty")}</p>}
        <ol className="cc-picks" ref={list}>
          {items.map((item, index) => {
            const url = item.picture === undefined ? undefined : imageUrl?.(item.picture);
            const found = table === undefined || host === undefined ? undefined : findRow(host, table.key, item.id);
            const setCrop = (crop: string | null) => host?.edit({ kind: "set", table: table?.key ?? "", row: item.id, cells: { [cropField ?? ""]: crop } });
            const canCrop = editable && cropField !== undefined && url !== undefined;
            return (
              <li key={item.id} className="cc-pick" data-pick={item.id} data-chosen={item.chosen === null ? "none" : String(item.chosen)} data-selected={item.id === selected ? "true" : undefined}>
                {props.pictures === true && (
                  <div className="cc-pick-picture">
                    {url === undefined
                      ? <span className="cc-freshness" data-pick-picture="missing">{t(item.picture === undefined ? "composition.picks.noPicture" : "composition.picks.pictureGone")}</span>
                      : <CropFrame url={url} alt={item.label} crop={item.crop} name={item.label}
                          {...(canCrop && item.crop !== undefined ? {
                            onDraft: (crop) => host?.draft(crop === undefined ? undefined : { kind: "set", table: table?.key ?? "", row: item.id, cells: { [cropField]: crop } }),
                            onKeep: (crop) => setCrop(crop),
                          } : {})} />}
                  </div>
                )}
                <button type="button" className="cc-pick-name" aria-current={item.id === selected ? "true" : undefined} data-pick-select={item.id}
                  onClick={() => { const id = item.id === selected ? "" : item.id; onStateChange?.({ selectedId: id }); onAction?.(PICKS_SELECT_EVENT, { selectedId: id }); }}>
                  <span aria-hidden="true">{String(index + 1)}. </span>{item.label}
                </button>
                {item.note !== undefined && <p className="cc-pick-note">{item.note}</p>}
                {!editable && item.chosen !== null && <span className="cc-badge" data-tone={item.chosen ? "ok" : undefined}>{t(item.chosen ? "composition.picks.chosen" : "composition.picks.leftOut")}</span>}
                {editable && (
                  <div className="cc-pick-choice" role="group" aria-label={item.label}>
                    <button type="button" className="cc-action" data-pick-choose={item.id} aria-pressed={item.chosen === true} onClick={() => choose(item, true)}>{t(one ? "composition.picks.useOne" : "composition.picks.choose")}</button>
                    <button type="button" className="cc-action" data-pick-leave={item.id} aria-pressed={item.chosen === false} onClick={() => choose(item, false)}>{t("composition.picks.leave")}</button>
                  </div>
                )}
                {editable && host !== undefined && found !== undefined && (
                  <details className="cc-pick-more">
                    <summary>{fillMessage(t("composition.picks.edit"), { name: item.label })}</summary>
                    <StaleNotes host={host} table={found.table} row={found.row} />
                    {/* A rule decides the order until it is taken away, so a move could not be seen. */}
                    {found.table.spec.rank !== undefined && <p className="cc-field-help">{fillMessage(t("composition.row.ruled"), { rule: found.table.spec.rank.label })}</p>}
                    <div className="cc-row-actions" role="group" aria-label={item.label}>
                      {found.table.spec.rank === undefined && (
                        <>
                          <button type="button" className="cc-action" data-pick-move="earlier" aria-disabled={index === 0} onClick={() => place(item, -1)}>{t("composition.row.earlier")}</button>
                          <button type="button" className="cc-action" data-pick-move="later" aria-disabled={index === items.length - 1} onClick={() => place(item, 1)}>{t("composition.row.later")}</button>
                        </>
                      )}
                      {canCrop && (item.crop === undefined
                        ? <button type="button" className="cc-action" data-crop-start={item.id} onClick={() => setCrop("0.1,0.1,0.8,0.8")}>{t("composition.crop.start")}</button>
                        : <button type="button" className="cc-action" data-crop-clear={item.id} onClick={() => setCrop(null)}>{t("composition.crop.clear")}</button>)}
                      <button type="button" className="cc-action" data-pick-remove={item.id} onClick={(event) => { if (host.edit({ kind: "remove", table: found.table.key, row: item.id })) focusUndo(event.currentTarget); }}>{fillMessage(t("composition.row.remove"), { name: item.label })}</button>
                    </div>
                    <RowFields host={host} table={found.table} row={found.row} />
                  </details>
                )}
              </li>
            );
          })}
        </ol>
        {editable && items.some((item) => item.crop !== undefined && item.picture !== undefined) && <p className="cc-field-help">{t("composition.crop.help")}</p>}
      </div>
    </figure>
  );
}
