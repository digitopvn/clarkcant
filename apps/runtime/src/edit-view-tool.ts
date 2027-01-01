import { type CompositionOperation, type TurnOrigin, EXPRESSION_OPS, EXPRESSION_TOTALS, previewCompositionEdit } from "@clarkcant/contracts";
import type { ModelTurnInput } from "@clarkcant/core";
import { getActionBinding } from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";

import { inertLine } from "./application/action-context.ts";
import type { WidgetActionServices } from "./application/widget-actions.ts";
import {
  type ComposedView,
  composedViewText,
  conversationComposedViews,
  describeStep,
  describeTransform,
  editContextOf,
  editPreviewText,
  readComposedView,
} from "./composition-view.ts";
import { readEditDates } from "./edit-dates.ts";
import { givenIn, withGivenEdit } from "./given-values.ts";
import { isRounded } from "./stated-data.ts";
import { pressWidgetBinding } from "./widget-perform-tool.ts";
import { refused } from "./tool-outcome.ts";

/**
 * Changing a composed view in words.
 *
 * What a sentence becomes is the same typed edit a drag or an arrow key makes, sent through the same binding: the same
 * revision, the same record and the same undo. A model writes down which rows and what they become; the host works out
 * the values, so there is nothing here a model could run.
 */

export interface EditViewToolDeps {
  services: () => WidgetActionServices;
  conversationId: string;
  widgetTarget?: () => ModelTurnInput["widgetTarget"];
  /** The view the person was working in when they typed their message (`ModelTurnInput.viewInFront`). */
  viewInFront?: (() => string | undefined) | undefined;
  origin?: () => TurnOrigin | undefined;
}

export const EDIT_VIEW_ACTIONS = ["read", "preview", "propose", "edit", "apply", "discard", "undo", "redo"] as const;
type EditViewAction = (typeof EDIT_VIEW_ACTIONS)[number];

const OPERATION: Partial<Record<EditViewAction, CompositionOperation>> = {
  propose: "data.propose", edit: "data.edit", apply: "data.apply", discard: "data.discard", undo: "data.undo", redo: "data.redo",
};

/** What an edit may say, with one example of each form that a model could not guess. */
export const EDIT_FORMS: readonly Record<string, unknown>[] = [
  { kind: "set", table: "scenes", row: "s2", cells: { rate: 90 }, origin: "user" },
  { kind: "move", table: "scenes", row: "s2", duration: 6 },
  { kind: "place", table: "scenes", row: "s3", before: "s1" },
  { kind: "add", table: "scenes", cells: { name: "Cửa hàng", duration: 5 }, before: null },
  { kind: "remove", table: "scenes", row: "s3" },
  { kind: "choose", table: "scenes", row: "s1", chosen: true },
  { kind: "transform", transform: { name: "Rút ngắn mỗi cảnh 10%", table: "scenes", where: { op: "greater", args: [{ field: "duration" }, 1] }, set: [{ field: "duration", to: { op: "multiply", args: [{ field: "duration" }, 0.9] } }] }, save: true },
  { kind: "transform", name: "Rút ngắn mỗi cảnh 10%" },
  { kind: "rank", table: "scenes", rank: { by: { op: "divide", args: [{ field: "cost" }, { field: "duration" }] }, order: "asc", label: "Rẻ nhất mỗi giây" } },
  { kind: "part", section: "table-1", widget: "canvas.bar@1", rows: { tables: ["scenes"], value: "cost" } },
  { kind: "sync", table: "audio", row: "v1" },
  { kind: "gap", gap: "render", choice: "manual", step: "Dựng phim trong phần mềm của bạn" },
  { kind: "sketch", section: "sketch-1", sketch: { example: "Góc rộng", note: "Cửa hàng ở bên trái" } },
];

export function createEditViewTool(deps: EditViewToolDeps): ToolDefinition {
  return {
    name: "edit_view",
    label: "Sửa bản xem đang có",
    description:
      "Change a composed view that is already on screen and has tables, instead of drawing it again: everything the person " +
      "changed or selected stays. read shows its parts, tables, row ids and fields; read before you name a row. edit applies " +
      "one change now, as one step that undo takes back. For a change to many rows, use propose with a transform: the person " +
      "sees every row before and after and applies it. preview only tells you. Use apply or discard when the person says yes " +
      "or no to a waiting change. Forms of \"edit\": " +
      EDIT_FORMS.map((form) => JSON.stringify(form)).join(" ") +
      ` A calculation is a value, {"field"}, {"input":"<state key>"}, {"op","args"} with ${EXPRESSION_OPS.join("|")}, ` +
      `{"lookup":{"table","by","field"}} for one row of another table, or {"total":"${EXPRESSION_TOTALS.join("|")}","of","from","matching":{"theirs","mine"}}. ` +
      "Never write code or a formula as text. Amounts in two units are never added, subtracted or compared; multiply one by a rate first. " +
      "A date is YYYY-MM-DD, and days-between is the only arithmetic on one. chosen is true, false (left out) or null. A part takes the same widget, props and rows as in show_view; " +
      "sync says a row matches what it follows again, only when the person says so. gap records the way on the person chose for something the view " +
      "cannot do: extension, manual, done or null; it installs nothing. Set origin to user for a value the person " +
      "gave, file for one read from a file, assumed for one you chose; user stays only on a value in the person's own words or file. Do not edit to fill in a value nobody gave: ask.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { type: "string", enum: [...EDIT_VIEW_ACTIONS] },
        instanceId: { type: "string", maxLength: 128, description: "The view, from read. The newest one in this conversation when left out." },
        table: { type: "string", maxLength: 40, description: "For read: only this table, with all its rows." },
        edit: { type: "object", description: "For preview, propose and edit: one change." },
      },
    },
    promptSnippet: "edit_view — change the rows, order, transformations or one part of a composed view already shown",
    execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
      const action = params.action as EditViewAction;
      if (!(EDIT_VIEW_ACTIONS as readonly unknown[]).includes(action)) return refused("UNKNOWN_ACTION", `"${inertLine(String(params.action))}" is not an action here; use ${EDIT_VIEW_ACTIONS.join(", ")}.`, "Call with one of the listed actions.");
      const services = deps.services();
      const owner = services.runtime.identity.ownerPrincipalId;
      const held = conversationComposedViews(services.conductor, owner, deps.conversationId);
      const focused = deps.widgetTarget?.()?.instanceId ?? deps.viewInFront?.();
      const named = typeof params.instanceId === "string" && params.instanceId.trim() !== "" ? params.instanceId.trim() : undefined;
      const instanceId = named ?? (focused !== undefined && held.includes(focused) ? focused : held[0]);
      if (instanceId === undefined || !held.includes(instanceId)) {
        return refused("VIEW_NOT_FOUND", `${named === undefined ? "No view with tables is" : `${inertLine(named)} is not a view with tables`} in this conversation. Make one with show_view and props.tables. Nothing was changed.`, "Make one with show_view and props.tables.");
      }
      const read = readComposedView(services.conductor, owner, instanceId);
      if (read === undefined || !read.ok) return refused("VIEW_UNREADABLE", `The view cannot be read: ${inertLine(read?.problem ?? "it is gone")}. Nothing was changed.`, "Make the view again with show_view.");
      const { view } = read;
      const others = held.length > 1 && named === undefined ? `\nOther views with tables here: ${held.filter((id) => id !== instanceId).slice(0, 8).join(", ")}` : "";
      if (action === "read") {
        const table = typeof params.table === "string" && params.table !== "" ? params.table : undefined;
        if (table !== undefined && !view.derived.some((entry) => entry.key === table)) return refused("UNKNOWN_TABLE", `There is no table "${inertLine(table)}"; the tables are ${view.derived.map((entry) => entry.key).join(", ")}.`, "Name one of the listed tables.");
        return { text: composedViewText(view, table) + others };
      }

      const needsEdit = action === "preview" || action === "propose" || action === "edit";
      if (needsEdit && (typeof params.edit !== "object" || params.edit === null || Array.isArray(params.edit))) return refused("EDIT_REQUIRED", `${action} needs "edit". Nothing was changed.`, "Call again with `edit`.");
      const cells = needsEdit ? (params.edit as { cells?: unknown }).cells : undefined;
      const [rounded] = Object.entries(typeof cells === "object" && cells !== null ? cells : {}).find(([, value]) => isRounded(value)) ?? [];
      if (rounded !== undefined) {
        return refused("NUMBER_TOO_PRECISE", `Not done: ${inertLine(rounded)} has more digits than a number keeps exactly, so another number would be written. A field of text holds it, copied as it stands. Nothing was changed.`, "Use a text field for it, or round it with the user.");
      }
      const locale = services.conductor.locale?.(owner) ?? "vi";
      const dated = needsEdit ? readEditDates(view.spec, params.edit, locale) : undefined;
      if (dated?.ok === false) return refused("INVALID_EDIT", `Not done: ${inertLine(dated.problem)}. Nothing was changed.`, "Correct the edit as the message says.");
      const { db, dataDir, identity } = services.runtime;
      const given = dated === undefined ? undefined : withGivenEdit(view.spec, dated.edit, givenIn({ db, nodeId: identity.nodeId, principalId: owner, dataDir }, deps.conversationId, locale));
      const change = needsEdit ? given?.edit : action === "apply" ? view.document.pending?.edit : undefined;
      const previewed = change === undefined ? undefined : previewCompositionEdit(view.document, change, editContextOf(services.conductor, owner, view));
      if (previewed?.ok === false) return refused("INVALID_EDIT", `Not done: ${inertLine(previewed.problem)}. Nothing was changed.`, "Correct the edit as the message says.");
      const guessed = given === undefined || given.assumed.length === 0 ? ""
        : `\nMarked as assumed, because the person did not say it here or in a file they gave: ${given.assumed.map((label) => inertLine(label)).join(", ")}.`;
      const effect = previewed === undefined ? "" : `\n${editPreviewText(view, previewed.preview)}${guessed}`;
      if (action === "preview") return { text: `This would change:${effect}\nNothing has been changed yet.` };

      const operation = OPERATION[action];
      const actionBindingId = view.composition.actions.find((entry) => {
        const proposal = getActionBinding(services.conductor, entry.actionBindingId)?.proposal;
        return proposal?.kind === "view" && proposal.operation === operation;
      })?.actionBindingId;
      if (actionBindingId === undefined) return refused("ACTION_NOT_OFFERED", `This view does not take ${action}. Nothing was changed.`, "Read the view to see what it takes.");
      const origin = deps.origin?.();
      const pressed = await pressWidgetBinding(services, {
        conversationId: deps.conversationId, instanceId, actionBindingId, input: needsEdit ? { edit: change } : {}, source: "agent",
        ...(origin === undefined ? {} : { origin }),
      });
      if (pressed.kind === "gone") return refused("VIEW_GONE", "The view is gone. Nothing was changed.", "Tell the user it is gone, or make it again.");
      if (!pressed.result.ok) return refused("EDIT_REFUSED", `Not done: ${inertLine(pressed.result.message)} (${pressed.result.code}). Nothing was changed.`, "Read the view again, then correct the edit.");
      return { text: `${doneText(action, view)}${effect}` };
    },
  };
}

function doneText(action: EditViewAction, before: ComposedView): string {
  const { past, future, pending } = before.document;
  const step = action === "undo" ? past[past.length - 1] : action === "redo" ? future[0] : undefined;
  const steps = step === undefined ? "" : `: ${describeStep(step)}`;
  switch (action) {
    case "propose": {
      return "Waiting: the view shows this change with every row before and after, and the person applies or drops it. Nothing has moved yet; do not say it is done.";
    }
    case "apply":
      return `Done: applied ${pending?.edit.kind === "transform" && pending.edit.transform !== undefined ? inertLine(describeTransform(before.spec, pending.edit.transform)) : "the waiting change"}.`;
    case "discard":
      return "Done: the waiting change was dropped, and no row moved.";
    case "undo":
      return `Done: took back one step${steps}.`;
    case "redo":
      return `Done: made one step again${steps}.`;
    default:
      return "Done, as one step that undo takes back:";
  }
}
