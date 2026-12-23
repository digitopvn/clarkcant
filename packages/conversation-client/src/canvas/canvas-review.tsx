import { useState, type ReactElement } from "react";

import type { SceneConflict, SceneConflictChoice, SceneGroup, SceneItem } from "@clarkcant/contracts";

import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { Modal } from "../Modal.tsx";
import type { RefusedEdit } from "../workspace/index.ts";
import type { CanvasController } from "./canvas-controller.ts";
import type { CanvasState } from "./canvas-state.ts";
import { groupTitle } from "./item-names.ts";

type Translate = (key: MessageKey) => string;

/** The reasons the node gives that a person can do something about; anything else is said in general. */
const REASONS: Readonly<Record<string, MessageKey>> = {
  ITEM_UNKNOWN: "canvas.refused.gone",
  ITEM_REMOVED: "canvas.refused.gone",
  GROUP_UNKNOWN: "canvas.refused.groupGone",
  TARGET_UNKNOWN: "canvas.refused.targetGone",
  TARGET_NODE_UNKNOWN: "canvas.refused.targetGone",
  SCENE_FULL: "canvas.refused.full",
  CONFLICTS_FULL: "canvas.refused.conflictsFull",
  LAYOUT_NOT_UNDOABLE: "canvas.refused.layout",
  BASE_EXPIRED: "canvas.refused.old",
};

/** One side of a disagreement in words. Where something is on the canvas is not a number a person reads. */
function valueText(field: SceneConflict["field"], value: unknown, mine: boolean, groups: readonly SceneGroup[], t: Translate): string {
  switch (field) {
    case "title":
      return typeof value === "string" ? value : t("canvas.value.noTitle");
    case "note":
      return typeof value === "string" ? value : t("canvas.value.noNote");
    case "position":
      return t(mine ? "canvas.value.placeOther" : "canvas.value.placeNow");
    case "size":
      return t(mine ? "canvas.value.sizeOther" : "canvas.value.sizeNow");
    case "order":
      return t(mine ? "canvas.value.orderOther" : "canvas.value.orderNow");
    case "pinned":
      return t(value === true ? "canvas.value.pinned" : "canvas.value.unpinned");
    case "group": {
      const group = value as { groupId: string; title: string | null } | null;
      if (group === null) return t("canvas.value.noGroup");
      return t("canvas.value.inGroup").replace("{title}", group.title ?? groupTitle(groups.find((entry) => entry.groupId === group.groupId), t));
    }
    case "removed":
      return t(value === true ? "canvas.value.removed" : "canvas.value.kept");
  }
}

/**
 * Two edits that met, and edits the node would not take, each with everything that was written.
 *
 * Nothing here was lost and nothing has to be settled now: the canvas goes on showing one of them until the person
 * chooses. It is opened by the person, never by itself.
 */
export function CanvasReview({ state, controller, ownClientId, named, onClose }: {
  state: CanvasState;
  controller: CanvasController;
  ownClientId: string;
  named: (item: SceneItem) => string;
  onClose: () => void;
}): ReactElement {
  const t = useT();
  const conflicts = state.store?.scene?.conflicts ?? [];
  const refused = state.store?.refused ?? [];
  return (
    <Modal open={state.sheet === "review"} onClose={onClose} title={t("canvas.review.title")} description={t("canvas.review.about")} width="560px">
      <div className="cc-canvas-review">
        {conflicts.length === 0 && refused.length === 0 && <p role="status">{t("canvas.review.none")}</p>}
        {conflicts.map((conflict) => (
          <Disagreement key={conflict.conflictId} conflict={conflict} state={state} controller={controller} ownClientId={ownClientId} named={named} />
        ))}
        {refused.map((edit) => (
          <Refused key={edit.commandId} edit={edit} state={state} controller={controller} named={named} />
        ))}
      </div>
    </Modal>
  );
}

function Disagreement({ conflict, state, controller, ownClientId, named }: {
  conflict: SceneConflict;
  state: CanvasState;
  controller: CanvasController;
  ownClientId: string;
  named: (item: SceneItem) => string;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const { subject, field } = conflict;
  const groups = state.store?.scene?.groups ?? [];
  const item = subject.kind === "item" ? state.store?.scene?.items.find((entry) => entry.itemId === subject.id) : undefined;
  const name = item !== undefined ? named(item) : (subject.title ?? t(subject.kind === "group" ? "canvas.group.untitled" : "canvas.look.card"));
  const texts = field === "note" ? [conflict.current, ...conflict.drafts.map((draft) => draft.value)].filter((value) => typeof value === "string") : [];
  const [merged, setMerged] = useState<string | undefined>(undefined);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const choose = (choice: SceneConflictChoice): void => {
    setAsking(true);
    setProblem(undefined);
    void controller.resolve(conflict, choice).then((result) => {
      setAsking(false);
      if (!result.ok) setProblem(t(result.code === "OFFLINE" ? "canvas.review.away" : "canvas.review.changed"));
    });
  };
  const at = (instant: string): string => new Date(instant).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return (
    <section className="cc-canvas-dispute" aria-label={name} data-canvas-conflict={conflict.conflictId} data-conflict-field={field}>
      <h3>{t(`canvas.conflict.${field}`).replace("{title}", name)}</h3>
      <div className="cc-canvas-side">
        <span className="cc-canvas-side-by">{t("canvas.review.shown")}</span>
        <p>{valueText(field, conflict.current, false, groups, t)}</p>
        {field === "removed" && item !== undefined && <Kept item={item} title={name} />}
        <button type="button" className="cc-action" disabled={asking} data-conflict-choice="current" onClick={() => choose({ use: "current" })}>
          {t("canvas.review.keepShown")}
        </button>
      </div>
      {conflict.drafts.map((draft) => (
        <div key={draft.commandId} className="cc-canvas-side">
          <span className="cc-canvas-side-by">{t(draft.clientId.startsWith(`${ownClientId}-`) ? "canvas.review.mine" : "canvas.review.theirs").replace("{time}", at(draft.at))}</span>
          <p>{valueText(field, draft.value, true, groups, t)}</p>
          <button type="button" className="cc-action" disabled={asking} data-conflict-choice="draft" onClick={() => choose({ use: "draft", commandId: draft.commandId })}>
            {t("canvas.review.useThis")}
          </button>
        </div>
      ))}
      {field === "note" && texts.length > 1 && (
        <div className="cc-canvas-side">
          {merged === undefined ? (
            <button type="button" className="cc-action" disabled={asking} data-conflict-choice="merge" onClick={() => setMerged(texts.join("\n\n"))}>
              {t("canvas.review.merge")}
            </button>
          ) : (
            <>
              <textarea className="cc-canvas-merge" aria-label={t("canvas.review.merge")} rows={6} value={merged} onChange={(event) => setMerged(event.target.value)} />
              <button type="button" className="cc-action" data-emphasis="primary" disabled={asking || merged.trim() === ""} data-conflict-choice="text" onClick={() => choose({ use: "text", text: merged })}>
                {t("canvas.review.keepMerged")}
              </button>
            </>
          )}
        </div>
      )}
      {problem !== undefined && (
        <p role="alert" className="cc-canvas-said" data-tone="warning">
          {problem}
        </p>
      )}
    </section>
  );
}

/** What goes with an item that is removed: its name and, for a note, everything it says. The disagreement itself names neither. */
function Kept({ item, title }: { item: SceneItem; title: string }): ReactElement {
  return <blockquote data-conflict-keeps="true">{item.note ?? title}</blockquote>;
}

function Refused({ edit, state, controller, named }: { edit: RefusedEdit; state: CanvasState; controller: CanvasController; named: (item: SceneItem) => string }): ReactElement {
  const t = useT();
  const change = edit.edit;
  const item = "itemId" in change ? state.store?.scene?.items.find((entry) => entry.itemId === change.itemId) : undefined;
  const words = change.type === "note.edit" ? change.note : "title" in change ? change.title : undefined;
  return (
    <section className="cc-canvas-dispute" data-canvas-refused={edit.commandId}>
      <h3>{item === undefined ? t("canvas.refused.title") : t("canvas.refused.titleOf").replace("{title}", named(item))}</h3>
      <p>{t(REASONS[edit.code] ?? "canvas.refused.other")}</p>
      {typeof words === "string" && words !== "" && <blockquote>{words}</blockquote>}
      <div className="cc-canvas-side-actions">
        <button type="button" className="cc-action" onClick={() => controller.retry(edit.commandId)}>
          {t("canvas.refused.retry")}
        </button>
        <button type="button" className="cc-action" onClick={() => controller.dismiss(edit.commandId)}>
          {t("canvas.refused.dismiss")}
        </button>
      </div>
    </section>
  );
}
