import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

import {
  type CapabilityRef,
  type ExecutionEnvelope,
  type IntentAction,
  type TaskResource,
  EXECUTION_ENVELOPE_VERSION,
} from "@clarkcant/contracts";

/** Marks a path that could not be followed. It is not absolute, so no envelope of real folders contains it. */
export const UNRESOLVED = "unresolved:";

/**
 * The path with every symbolic link and junction on the way to it followed, on this machine.
 *
 * A part that does not exist yet is kept as written under its resolved parent. A link that leads nowhere has no place
 * to compare, so it is left as a marker no envelope contains.
 */
export function resolvedFolder(path: string): string {
  if (!isAbsolute(path)) return path;
  try {
    return realpathSync.native(path);
  } catch {
    try {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return `${UNRESOLVED}${path}`;
    } catch {
      return `${UNRESOLVED}${path}`;
    }
    const parent = dirname(path);
    return parent === path ? path : join(resolvedFolder(parent), basename(path));
  }
}

/**
 * The worker capabilities a task over these folders and repositories is run with: reading always, and changing and
 * running commands only where something may be written. None for work with no folder, which names its own.
 */
export function resourceCapabilities(resources: readonly TaskResource[]): CapabilityRef[] {
  if (resources.length === 0) return [];
  const writes = resources.some((resource) => resource.kind === "repository" || resource.access === "write");
  return (writes
    ? ["project.code.change@1", "project.file.read@1", "project.command.run@1"]
    : ["project.file.read@1"]) as CapabilityRef[];
}

/**
 * The envelope with the capabilities it gives spelled out. One recorded before folder work named them gives what its
 * folders were then run with.
 */
export function standingEnvelope(envelope: ExecutionEnvelope): ExecutionEnvelope {
  const capabilities = envelope.capabilities ?? resourceCapabilities(envelope.resources ?? []);
  return capabilities.length === 0 ? envelope : { ...envelope, capabilities };
}

/**
 * What one action reaches, as an envelope. Folders of this node are followed to where they really are; a paired node's
 * paths are its own to resolve, so they are kept as written.
 */
export function actionEnvelope(
  nodeId: string,
  executor: string | undefined,
  resources: readonly TaskResource[],
  allowedCategories: ExecutionEnvelope["allowedEffects"],
  budget?: ExecutionEnvelope["budget"],
  capabilities?: readonly string[],
): ExecutionEnvelope {
  const here = executor === undefined;
  const given = capabilities ?? resourceCapabilities(resources);
  return {
    version: EXECUTION_ENVELOPE_VERSION,
    resources: resources.map((resource) => (here ? { ...resource, path: resolvedFolder(resource.path) } : resource)),
    allowedEffects: [...allowedCategories],
    ...(given.length === 0 ? {} : { capabilities: [...given] as NonNullable<ExecutionEnvelope["capabilities"]> }),
    executor: { nodeIds: [(executor ?? nodeId) as NonNullable<NonNullable<ExecutionEnvelope["executor"]>["nodeIds"]>[number]] },
    ...(budget === undefined ? {} : { budget }),
  };
}

export function intentEnvelope(nodeId: string, action: IntentAction, budget?: ExecutionEnvelope["budget"]): ExecutionEnvelope {
  return action.kind === "task"
    ? actionEnvelope(nodeId, action.executor, action.resources, action.allowedCategories, budget, action.capabilities)
    : actionEnvelope(nodeId, undefined, [], [], budget); // A reminder runs nothing, so it is past no limit.
}
