/**
 * The note's one view binding: what its Save writes through, made when a note is placed and given to a note placed
 * before notes could be saved.
 *
 * Those older notes were placed with no binding, so their Save button said "saved" and nothing was. They are upgraded
 * where the node already reads an older widget in its current shape, the timeline, with the binding placement gives a
 * new one. Nothing else about the instance changes; the binding is an ordinary row, written once.
 */

import {
  type ActionBinding,
  type WidgetInstance,
  NOTE_ID,
  NOTE_SAVE_OPERATION,
  compileActionBinding,
} from "@clarkcant/contracts";
import { type WidgetDeps, getActionBinding, getInstance, saveActionBindingWithinTransaction } from "@clarkcant/core";
import { transaction } from "@clarkcant/storage";

export function noteSaveBinding(
  deps: WidgetDeps,
  input: { instanceId: string; definitionRef: { id: string; version: string; packageDigest: string } },
): ActionBinding {
  const compiled = compileActionBinding({
    bindingId: deps.newId("act"),
    instance: {
      instanceId: input.instanceId,
      ownerNodeId: deps.nodeId,
      definitionRef: input.definitionRef,
      actionBindingRevision: 1,
    },
    packageGeneration: input.definitionRef.packageDigest,
    label: "Save note",
    proposal: { kind: "view", operation: NOTE_SAVE_OPERATION, args: {} },
    inputSchema: { type: "object" },
    allowedDataRefs: [],
    fixedConstraints: {},
    // Saving keeps the person's words in the widget's own state; nothing outside the node changes.
    effectCategory: "read",
    requiresApproval: false,
    limits: {},
    bindingDigest: `sha256:${NOTE_SAVE_OPERATION}:${input.instanceId}`,
    at: deps.now(),
    knownCapabilities: new Set(),
  });
  if (!compiled.ok) throw new Error(compiled.message);
  return compiled.binding;
}

function hasSaveBinding(deps: WidgetDeps, instance: WidgetInstance): boolean {
  return instance.actionBindingIds.some((bindingId) => {
    const proposal = getActionBinding(deps, bindingId)?.proposal;
    return proposal?.kind === "view" && proposal.operation === NOTE_SAVE_OPERATION;
  });
}

/** The note with its Save binding, given one when it was placed without. Only a note this node owns is upgraded. */
export function withNoteSaveBinding(deps: WidgetDeps, instance: WidgetInstance): WidgetInstance {
  if (instance.definitionRef.id !== NOTE_ID || instance.ownerNodeId !== deps.nodeId) return instance;
  if (hasSaveBinding(deps, instance)) return instance;
  return transaction(deps.db, () => {
    const current = getInstance(deps, instance.instanceId);
    if (current === undefined || hasSaveBinding(deps, current)) return current ?? instance;
    saveActionBindingWithinTransaction(deps, noteSaveBinding(deps, current));
    return getInstance(deps, current.instanceId) ?? current;
  });
}
