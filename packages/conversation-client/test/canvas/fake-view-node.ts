import { type CompositionDocument, type CompositionOperation, applyCompositionOperation, startCompositionDocument } from "@clarkcant/contracts";

import { FILM, FILM_ROWS, editContext } from "../../../contracts/test/composition-data-fixtures.ts";
import { GatewayError, type LiveWidgetResponse } from "../../src/api.ts";
import type { ViewNode } from "../../src/canvas/typed-undo.ts";
import type { ViewChanges, ViewRead } from "../../src/canvas/view-changes.ts";

export const VIEW_CONVERSATION = "conv_1";
export const VIEW_INSTANCE = "winst_film";

/**
 * One composed view as a node holds it, with the routes a typed undo uses. Its clock is years behind this machine's, so
 * an order that compared the two would come out wrong.
 */
export function fakeView(changes: () => ViewChanges) {
  const opened = startCompositionDocument(FILM, FILM_ROWS);
  if (!opened.ok) throw new Error(opened.problems.join("; "));
  let document: CompositionDocument = opened.document;
  let revision = 1;
  let seconds = 0;
  let gestures = 0;
  const failures: unknown[] = [];
  let onScreen = VIEW_CONVERSATION;
  const invoked: CompositionOperation[] = [];

  function apply(operation: CompositionOperation, input: Record<string, unknown>, by: "person" | "agent" = "person"): void {
    const at = new Date(Date.UTC(2001, 0, 1, 0, 0, (seconds += 1))).toISOString();
    const outcome = applyCompositionOperation(document, operation, input, editContext(FILM, { at, by }));
    if (!outcome.ok) throw new Error(outcome.problem);
    document = outcome.document;
    revision += 1;
  }
  const read = (): ViewRead => ({ instanceId: VIEW_INSTANCE, revision, compositionId: "cmp_film", state: { data: document } });
  const longer = (length: number) => ({ kind: "set", table: "scenes", row: "s2", cells: { length } });

  const node: ViewNode = {
    conversationId: () => onScreen,
    read: async () => changes().observe(VIEW_CONVERSATION, [read()]),
    live: async () =>
      ({
        kind: "composition",
        revision,
        readOnly: false,
        spec: { instanceId: VIEW_INSTANCE, data: FILM, actions: [{ actionBindingId: "bind_undo", operation: "data.undo" }, { actionBindingId: "bind_redo", operation: "data.redo" }] },
        bindings: [{ actionBindingId: "bind_undo", bindingDigest: "digest_undo" }, { actionBindingId: "bind_redo", bindingDigest: "digest_redo" }],
        data: { document },
      }) as unknown as LiveWidgetResponse,
    invoke: async (_conversationId, _instanceId, invocation) => {
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      if (invocation.expectedRevision !== revision) throw new GatewayError(409, "REVISION_MISMATCH", "the instance moved on");
      const operation = invocation.actionBindingId === "bind_undo" ? "data.undo" : "data.redo";
      apply(operation, {});
      invoked.push(operation);
      return { revision } as never;
    },
  };

  return {
    node,
    read,
    invoked,
    /** The person opens another conversation. */
    leave: () => void (onScreen = "conv_other"),
    /** The next presses of Undo or Redo fail with these, one each. */
    fail: (...causes: unknown[]) => void failures.push(...causes),
    lengthOfSecondScene: () => document.tables.scenes?.[1]?.cells.length,
    /** A value changed by hand in the view and kept by the node. */
    byHand(length: number): string {
      const gesture = `gesture_${String((gestures += 1))}`;
      const input = { edit: longer(length), gesture };
      const answer = changes().began(VIEW_CONVERSATION, VIEW_INSTANCE, "data.edit", input);
      apply("data.edit", input);
      answer("accepted");
      return gesture;
    },
    /** A value Clark changed, which this screen only learns of by reading. */
    byClark: (length: number) => apply("data.edit", { edit: longer(length), gesture: `clark_${String((gestures += 1))}` }, "agent"),
    /** Taken back by a press in the view. */
    pressUndo: () => apply("data.undo", {}),
  };
}
