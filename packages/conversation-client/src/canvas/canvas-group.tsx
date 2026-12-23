import type { ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";
import type { CanvasController } from "./canvas-controller.ts";
import { GROUP_HEAD } from "./auto-layout.ts";
import { SignIcon } from "./canvas-icons.tsx";
import { NameField } from "./canvas-item.tsx";
import type { GroupBox } from "./group-boxes.ts";
import { groupTitle } from "./item-names.ts";
import { LIVE_ZOOM } from "./live-budget.ts";

/**
 * A group around its items, or in their place while it is folded.
 *
 * Its name is drawn at one size whatever the zoom, because in an overview the groups are what a person finds their way
 * by; it stands on the strip over the items and grows away from them. It is held by its name, which moves everything in it that is not pinned.
 */
export function CanvasGroup({ box, zoom, renaming, names, controller, onMenu }: {
  box: GroupBox;
  zoom: number;
  renaming: boolean;
  /** What is in it, for a folded one. */
  names: readonly string[];
  controller: CanvasController;
  onMenu: (box: GroupBox, anchor: HTMLElement) => void;
}): ReactElement {
  const t = useT();
  const { group, rect, folded, members } = box;
  const title = groupTitle(group, t);
  const fold = (): void => controller.collapse([group.groupId], !folded);
  const count = t("canvas.group.count").replace("{count}", String(members.length));
  return (
    <div
      className="cc-canvas-group"
      role="group"
      aria-label={`${t("canvas.group.label").replace("{title}", title)}. ${count}. ${folded ? t("canvas.group.folded") : ""}`.trim()}
      data-canvas-group={group.groupId}
      data-group-revision={group.revision}
      data-folded={folded ? "true" : undefined}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    >
      <div className="cc-canvas-group-head" data-canvas-group-grip="true" data-far={zoom < LIVE_ZOOM.leave ? "true" : undefined} style={{ ...(folded ? {} : { bottom: rect.height - GROUP_HEAD }), transform: `scale(${String(1 / zoom)})`, maxWidth: Math.max(120, rect.width * zoom) }}>
        <button
          type="button"
          className="cc-canvas-knob"
          aria-expanded={!folded}
          aria-label={`${t(folded ? "canvas.do.unfold" : "canvas.do.fold")}: ${title}`}
          title={t(folded ? "canvas.do.unfold" : "canvas.do.fold")}
          data-canvas-fold={group.groupId}
          onClick={fold}
        >
          <SignIcon sign={folded ? "folded" : "unfolded"} size={14} />
        </button>
        {renaming ? (
          <NameField
            label={t("canvas.do.renameGroup")}
            value={group.title ?? ""}
            placeholder={t("canvas.group.untitled")}
            onDone={(text, byKey) => controller.rename("group", group.groupId, text, byKey)}
          />
        ) : (
          <span className="cc-canvas-title" title={title}>
            {title}
          </span>
        )}
        <button
          type="button"
          className="cc-canvas-knob"
          aria-haspopup="menu"
          aria-label={`${t("canvas.item.more")}: ${title}`}
          title={t("canvas.item.more")}
          onClick={(event) => onMenu(box, event.currentTarget)}
        >
          <SignIcon sign="more" />
        </button>
      </div>
      {folded && (
        <button type="button" className="cc-canvas-folded" tabIndex={-1} aria-hidden="true" onClick={fold}>
          <strong>{count}</strong>
          <span>{names.join(" · ")}</span>
        </button>
      )}
    </div>
  );
}
