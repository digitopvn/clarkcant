import { RESOURCE_REFERENCE_LIMITS, conversationIdSchema, instantSchema, workspaceClientIdSchema, type TurnSnapshot } from "@clarkcant/contracts";
import type { PointedThing } from "@clarkcant/core";

import type { Runtime } from "../node.ts";
import { referenceLabel } from "../resource-readers.ts";
import { resourceReferencesOf } from "../resource-references.ts";
import { standing, type GroundingDeps } from "./ground.ts";
import type { TurnEvidence, TurnTarget } from "./resolve.ts";

/**
 * What a sentence points at, as something a tool may hand on: a reference this node issues for each file, and for
 * everything else only its name, so it can be said that it stayed behind.
 *
 * The page names things and the node looks each one up. A file is the version its item on the canvas shows; one that has
 * changed, or left the screen since the sentence was said, is a name and nothing more.
 */
export function referencesTo(
  runtime: Pick<Runtime, "db" | "identity">, deps: GroundingDeps,
  { conversationId, targets, evidence }: { conversationId: string; targets: readonly TurnTarget[]; evidence: TurnEvidence },
): PointedThing[] {
  const { snapshot } = evidence;
  const clientId = workspaceClientIdSchema.safeParse(snapshot.clientId);
  return targets.map((target) => {
    const without = { label: referenceLabel(target.label, "something without a name") };
    const file = standing(deps, target, evidence) === "there" ? fileOf(runtime, deps, target) : undefined;
    if (file === undefined || !clientId.success) return without;
    const issued = resourceReferencesOf(runtime).issue({
      principalId: runtime.identity.ownerPrincipalId, at: instantSchema.parse(new Date(deps.now).toISOString()),
      request: {
        v: 1, clientId: clientId.data, ...file, label: referenceLabel(target.label, "file"),
        source: { surface: surfaceOf(snapshot, target), conversationId: conversationIdSchema.parse(conversationId) }, operations: ["read"],
        // Work can wait for a place or for the person's yes, and what goes with it must not run out before that does.
        ttlMs: RESOURCE_REFERENCE_LIMITS.maxTtlMs,
      },
    });
    return issued.ok ? issued.reference : without;
  });
}

const surfaceOf = (snapshot: TurnSnapshot, target: TurnTarget): "canvas" | "chat" => (target.itemId === null ? "chat" : snapshot.surface);

/** The file a thing on the screen is, by its own id here. A widget that shows one is still a widget. */
function fileOf(
  { identity }: Pick<Runtime, "identity">, deps: GroundingDeps, { ref, itemId }: TurnTarget,
): { kind: "artifact" | "attachment"; resourceId: string; revision?: string } | undefined {
  if (itemId !== null && ref === `item:${itemId}`) {
    const target = deps.scene?.items.find((item) => item.itemId === itemId)?.target;
    return target?.kind === "artifact" && target.nodeId === identity.nodeId
      ? { kind: "artifact", resourceId: target.artifactId, revision: target.revision } : undefined;
  }
  const [, kind, resourceId = ""] = /^(artifact|attachment):([^/]+)$/u.exec(ref) ?? [];
  return kind === "artifact" || kind === "attachment" ? { kind, resourceId } : undefined;
}
