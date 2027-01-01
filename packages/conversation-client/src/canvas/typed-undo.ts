/**
 * Undo and Redo asked for in words, which mean the newest thing wherever it was done (`view-changes.ts`).
 *
 * A change inside a view is taken back through the node, by the view's own Undo operation, so it does not matter whether
 * the view is drawn. Nothing is said to be done before the node says it was.
 */

import { type CompositionDataSpec, type EditSummary, currentDataSpec, randomUuid, readCompositionDocument } from "@clarkcant/contracts";

import { type ActionInvocationResult, GatewayError, type IsolatedFrameLiveResponse, type LiveWidgetResponse, type McpAppLiveResponse } from "../api.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { nodeDecidedRefusal } from "../node-view-refusal.ts";
import { type ViewChange, type ViewChanges, stepName } from "./view-changes.ts";

export interface ViewRef {
  conversationId: string;
  instanceId: string;
}

/** What taking a change back asks of the node. */
export interface ViewNode {
  /** The conversation on screen. */
  conversationId: () => string | undefined;
  /** Reads the views of the conversation on screen again, these included, and has them numbered. */
  read: (also: readonly ViewRef[]) => Promise<void>;
  live: (conversationId: string, instanceId: string) => Promise<LiveWidgetResponse | IsolatedFrameLiveResponse | McpAppLiveResponse>;
  invoke: (
    conversationId: string,
    instanceId: string,
    invocation: { actionBindingId: string; expectedRevision: number; expectedBindingDigest: string; input: Record<string, unknown>; invocationId: string },
  ) => Promise<ActionInvocationResult>;
}

/** What became of a change inside a view. */
export type TypedOutcome = { ok: true; summary: EditSummary; spec: CompositionDataSpec } | { ok: false; why: MessageKey };

type Way = "undo" | "redo";

/** How long a change still on its way is waited for before it is said to be on its way. */
const SENDS_MS = 8_000;

const WHY = {
  undo: {
    changed: "canvas.said.changedSince",
    unreachable: "composition.undo.unreachable",
    unconfirmed: "composition.undo.unconfirmed",
    refused: "composition.undo.refused",
  },
  redo: {
    changed: "canvas.said.redoChanged",
    unreachable: "composition.redo.unreachable",
    unconfirmed: "composition.redo.unconfirmed",
    refused: "composition.redo.refused",
  },
} as const satisfies Record<Way, Record<string, MessageKey>>;

export function createTypedUndo(deps: {
  changes: ViewChanges;
  node: ViewNode;
  canvas: {
    /** Where the canvas's newest step that can be taken back stands, when it has one. */
    latestOrder: () => number | undefined;
    redoable: () => boolean;
    version: () => number;
    /** The views on the canvas, drawn or not. */
    views: () => readonly ViewRef[];
  };
  sendsMs?: number;
}) {
  const { changes, node, canvas } = deps;
  /** The changes taken back inside views, with where the canvas's history stood then. */
  const undone: { change: ViewChange; version: number }[] = [];
  const inScope = (change: ViewChange): boolean => change.conversationId === node.conversationId()
    || canvas.views().some((view) => view.conversationId === change.conversationId && view.instanceId === change.instanceId);

  async function take(way: Way, change: ViewChange): Promise<TypedOutcome> {
    const why = WHY[way];
    // A second try when something else of the view moved between the read and the press, such as how it is sorted.
    for (let again = true; ; again = false) {
      let live: LiveWidgetResponse | IsolatedFrameLiveResponse | McpAppLiveResponse;
      try {
        live = await node.live(change.conversationId, change.instanceId);
      } catch {
        return { ok: false, why: why.unreachable };
      }
      if (live.kind !== "composition" || live.spec.data === undefined) return { ok: false, why: why.refused };
      const document = live.data !== undefined && "document" in live.data ? readCompositionDocument(live.data.document) : undefined;
      const step = way === "undo" ? document?.past.at(-1) : document?.future[0];
      if (document === undefined || step === undefined || stepName(step) !== change.step) {
        changes.forget(change);
        const never = change.unsure === true && document?.past.some((entry) => stepName(entry) === change.step) !== true;
        return { ok: false, why: never ? "composition.undo.neverSaved" : why.changed };
      }
      const operation = way === "undo" ? "data.undo" : "data.redo";
      const actionBindingId = live.spec.actions.find((action) => action.operation === operation)?.actionBindingId;
      const binding = live.bindings.find((entry) => entry.actionBindingId === actionBindingId);
      // The person may have left this conversation or taken the view off the canvas while the read was in flight.
      if (binding === undefined || live.readOnly || !inScope(change)) return { ok: false, why: why.refused };
      try {
        const result = await node.invoke(change.conversationId, change.instanceId, {
          actionBindingId: binding.actionBindingId,
          expectedRevision: live.revision,
          expectedBindingDigest: binding.bindingDigest,
          input: {},
          invocationId: randomUuid(),
        });
        if (!Number.isSafeInteger(result.revision)) return { ok: false, why: why.unconfirmed };
      } catch (cause) {
        if (again && cause instanceof GatewayError && cause.code === "REVISION_MISMATCH") continue;
        return { ok: false, why: nodeDecidedRefusal(cause) ? why.refused : why.unconfirmed };
      }
      changes.changed(change.instanceId);
      return { ok: true, summary: step.summary, spec: currentDataSpec(live.spec.data, document) };
    }
  }

  return {
    /** Takes back the newest change when it was made inside a view. Nothing when the canvas's own history is meant. */
    async undo(): Promise<TypedOutcome | undefined> {
      await changes.settled(deps.sendsMs ?? SENDS_MS);
      // What cannot be read now keeps the order it had; taking it back will say that the node cannot be reached.
      await node.read(canvas.views()).catch(() => undefined);
      // Only where the person is looking: this conversation, or a view on the canvas.
      const change = changes.latest(inScope);
      if (change === undefined || (canvas.latestOrder() ?? -1) > change.order) return undefined;
      if (change.open !== undefined) return { ok: false, why: "composition.undo.stillSaving" };
      const outcome = await take("undo", change);
      if (outcome.ok) {
        changes.forget(change);
        undone.push({ change, version: canvas.version() });
      }
      return outcome;
    },
    async redo(): Promise<TypedOutcome | undefined> {
      const index = undone.findLastIndex(({ change }) => inScope(change));
      const last = undone[index];
      // Something the canvas took back after this one comes first.
      if (last === undefined || (last.version !== canvas.version() && canvas.redoable())) return undefined;
      undone.splice(index, 1);
      // It was the node's to have when it was taken back.
      const change: ViewChange = { ...last.change };
      delete change.unsure;
      const outcome = await take("redo", change);
      if (outcome.ok) changes.doneAgain(change);
      else if (outcome.why === WHY.redo.unreachable || outcome.why === WHY.redo.unconfirmed || !inScope(change)) undone.splice(index, 0, last);
      return outcome;
    },
  };
}
