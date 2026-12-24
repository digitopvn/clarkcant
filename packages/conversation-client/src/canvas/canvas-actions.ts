import type { SceneItem } from "@clarkcant/contracts";

import type { MessageKey } from "../i18n/messages.ts";
import type { CanvasController } from "./canvas-controller.ts";
import type { CanvasMenuEntry } from "./canvas-menu.tsx";
import type { GroupBox } from "./group-boxes.ts";

export interface CanvasActionDeps {
  controller: CanvasController;
  t: (key: MessageKey) => string;
  /** Show an item where it came from, or `undefined` when it did not come from a conversation this app can open. */
  openInChat: (item: SceneItem) => (() => void) | undefined;
}

/** Everything that can be done to one item, the same on the canvas and in the list, so nothing needs a drag. */
export function itemEntries(item: SceneItem, space: "map" | "list", { controller, t, openInChat }: CanvasActionDeps): CanvasMenuEntry[] {
  const { itemId } = item;
  const chat = openInChat(item);
  return [
    { id: "open", label: t("canvas.do.open"), run: () => controller.focus(itemId) },
    ...(chat === undefined ? [] : [{ id: "chat", label: t(item.target.kind === "conversation" ? "canvas.do.openConversation" : "canvas.do.openInChat"), run: chat }]),
    { id: "note", label: t("canvas.do.noteBeside"), run: () => controller.addNote(itemId) },
    { id: "rename", label: t("canvas.do.rename"), run: () => controller.startRenaming({ kind: "item", id: itemId }) },
    ...(space === "list" && controller.neighbour(itemId, -1) !== undefined ? [{ id: "earlier", label: t("canvas.do.earlier"), run: () => void controller.swap(itemId, -1) }] : []),
    ...(space === "list" && controller.neighbour(itemId, 1) !== undefined ? [{ id: "later", label: t("canvas.do.later"), run: () => void controller.swap(itemId, 1) }] : []),
    { id: "pin", label: t(item.pinned ? "canvas.do.unpin" : "canvas.do.pin"), run: () => controller.pin([itemId], !item.pinned) },
    ...(item.groupId === null
      ? [{ id: "group", label: t("canvas.do.group"), run: () => void controller.group([itemId]) }]
      : [{ id: "ungroup", label: t("canvas.do.leaveGroup"), run: () => void controller.ungroup([itemId]) }]),
    ...(space === "map" ? [{ id: "back", label: t("canvas.do.toBack"), run: () => controller.raise(itemId, "back") }] : []),
    { id: "remove", label: t("canvas.do.remove"), danger: true, run: () => void controller.remove([itemId]) },
  ];
}

export function groupEntries({ group, members, folded }: GroupBox, { controller, t }: CanvasActionDeps): CanvasMenuEntry[] {
  const itemIds = members.map((item) => item.itemId);
  return [
    { id: "fold", label: t(folded ? "canvas.do.unfold" : "canvas.do.fold"), run: () => controller.collapse([group.groupId], !folded) },
    { id: "rename", label: t("canvas.do.renameGroup"), run: () => controller.startRenaming({ kind: "group", id: group.groupId }) },
    ...(folded ? [] : [{ id: "select", label: t("canvas.do.selectGroup"), run: () => controller.select(itemIds, { bulk: true }) }]),
    { id: "ungroup", label: t("canvas.do.ungroup"), run: () => void controller.ungroup(itemIds) },
  ];
}
