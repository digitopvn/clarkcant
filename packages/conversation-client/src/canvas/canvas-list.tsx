import type { ReactElement } from "react";

import type { SceneItem, SceneItemContents } from "@clarkcant/contracts";

import { useT } from "../i18n/locale-context.tsx";
import type { CanvasController } from "./canvas-controller.ts";
import { LookIcon, SignIcon } from "./canvas-icons.tsx";
import { NameField } from "./canvas-item.tsx";
import type { CanvasState } from "./canvas-state.ts";
import type { GroupBox } from "./group-boxes.ts";
import { activityOf, groupTitle, lookName, lookOf, stateSentence } from "./item-names.ts";
import { readingRuns } from "./reading-runs.ts";
import { toggleSelected } from "./selection.ts";

export interface CanvasListProps {
  /** Everything on the canvas, folded groups' members among them. */
  items: readonly SceneItem[];
  boxes: readonly GroupBox[];
  contents: ReadonlyMap<string, SceneItemContents>;
  state: CanvasState;
  controller: CanvasController;
  named: (item: SceneItem) => string;
  onMenu: (item: SceneItem, anchor: HTMLElement) => void;
  onGroupMenu: (box: GroupBox, anchor: HTMLElement) => void;
}

/**
 * The canvas without the space: the same items, the same actions and the same selection, one under another.
 *
 * It is for a person who cannot see where things are, cannot drag, or would simply rather read a list. A row is one stop
 * for Tab; the arrow keys go between rows and everything else is in the row's own buttons.
 */
export function CanvasList({ items, boxes, contents, state, controller, named, onMenu, onGroupMenu }: CanvasListProps): ReactElement {
  const t = useT();
  const selection = state.store?.view.selection ?? [];
  const place = new Map(controller.order().map((itemId, index) => [itemId, index + 1]));
  const boxOf = new Map(boxes.map((box) => [box.group.groupId as string, box]));

  const row = (item: SceneItem): ReactElement => {
    const { itemId } = item;
    const entry = contents.get(itemId);
    const title = named(item);
    const chosen = selection.includes(itemId);
    const cursor = state.cursor === itemId;
    const tab = cursor ? 0 : -1;
    const wrong = entry === undefined ? undefined : stateSentence(entry, t);
    const looks = lookName(lookOf(item, entry), t);
    const going = activityOf(entry, t)?.words;
    return (
      <li
        key={itemId}
        className="cc-canvas-row"
        data-canvas-row={itemId}
        data-item-revision={item.revision}
        data-semantic-label={title}
        data-chosen={chosen ? "true" : undefined}
        tabIndex={tab}
        aria-label={[title, looks, going, wrong, item.pinned ? t("canvas.item.pinned") : undefined, chosen ? t("canvas.item.chosen") : undefined].filter(Boolean).join(", ")}
        onFocus={(event) => {
          if (event.target === event.currentTarget) controller.setCursor(itemId);
        }}
      >
        <input
          type="checkbox"
          tabIndex={tab}
          checked={chosen}
          aria-label={`${t("canvas.item.choose")}: ${title}`}
          onChange={() => controller.select(toggleSelected(selection, itemId))}
        />
        <span className="cc-canvas-row-number" data-canvas-chrome="number" aria-hidden="true">
          {place.get(itemId)}
        </span>
        <span className="cc-canvas-look">
          <LookIcon look={lookOf(item, entry)} size={18} />
        </span>
        <span className="cc-canvas-row-text">
          {state.renaming?.kind === "item" && state.renaming.id === itemId ? (
            <NameField label={t("canvas.do.rename")} value={item.title ?? ""} placeholder={title} onDone={(text, byKey) => controller.rename("item", itemId, text, byKey)} />
          ) : (
            <span className="cc-canvas-row-title">{title}</span>
          )}
          <span className="cc-canvas-row-about" data-tone={wrong === undefined ? undefined : "warning"}>
            {wrong ?? [looks, going, entry?.conversationTitle ?? undefined].filter(Boolean).join(" · ")}
          </span>
        </span>
        {item.pinned && (
          <span className="cc-canvas-pin" title={t("canvas.item.pinned")}>
            <SignIcon sign="pin" size={14} />
          </span>
        )}
        <button type="button" className="cc-action" tabIndex={tab} aria-label={`${t("canvas.do.open")}: ${title}`} data-canvas-focus={itemId} onClick={() => controller.focus(itemId)}>
          {t("canvas.do.open")}
        </button>
        <button
          type="button"
          className="cc-canvas-knob"
          tabIndex={tab}
          aria-haspopup="menu"
          aria-label={`${t("canvas.item.more")}: ${title}`}
          title={t("canvas.item.more")}
          data-canvas-more={itemId}
          onClick={(event) => onMenu(item, event.currentTarget)}
        >
          <SignIcon sign="more" />
        </button>
      </li>
    );
  };

  return (
    <div className="cc-canvas-list" data-canvas-list="true">
      {readingRuns(items, state.store?.scene?.groups ?? []).map((run) => {
        const { group } = run;
        if (group === undefined) {
          return (
            <ul key={`run-${run.items[0]?.itemId ?? ""}`} className="cc-canvas-rows">
              {run.items.map(row)}
            </ul>
          );
        }
        const box = boxOf.get(group.groupId);
        const title = groupTitle(group, t);
        const folded = box?.folded === true;
        const heading = `cc-canvas-group-${group.groupId}`;
        return (
          <section key={group.groupId} className="cc-canvas-run" aria-labelledby={heading} data-canvas-run={group.groupId}>
            <header>
              <button type="button" className="cc-canvas-knob" aria-expanded={!folded} aria-label={`${t(folded ? "canvas.do.unfold" : "canvas.do.fold")}: ${title}`} onClick={() => controller.collapse([group.groupId], !folded)}>
                <SignIcon sign={folded ? "folded" : "unfolded"} size={14} />
              </button>
              {state.renaming?.kind === "group" && state.renaming.id === group.groupId ? (
                <NameField
                  label={t("canvas.do.renameGroup")}
                  value={group.title ?? ""}
                  placeholder={t("canvas.group.untitled")}
                  onDone={(text, byKey) => controller.rename("group", group.groupId, text, byKey)}
                />
              ) : (
                <h3 id={heading}>{title}</h3>
              )}
              <span className="cc-canvas-row-about">{t("canvas.group.count").replace("{count}", String(run.items.length))}</span>
              {box !== undefined && (
                <button type="button" className="cc-canvas-knob" aria-haspopup="menu" aria-label={`${t("canvas.item.more")}: ${title}`} title={t("canvas.item.more")} onClick={(event) => onGroupMenu(box, event.currentTarget)}>
                  <SignIcon sign="more" />
                </button>
              )}
            </header>
            <ul className="cc-canvas-rows">{run.items.filter((item) => !folded || item.pinned).map(row)}</ul>
          </section>
        );
      })}
    </div>
  );
}
