import { learnedNameDeps } from "../heard-name-offer.ts";
import { adoptSavedAliases } from "../learned-names.ts";
import { createMemoryLearning } from "../memory-learning.ts";
import type { MemoryReader } from "../memory-reader.ts";
import type { NodeServices } from "../services.ts";
import { nodeWork } from "../work-supervisor.ts";

/**
 * Start the quiet part of memory: names saved before their source was kept, and the background check.
 *
 * Started on every node. With no reader it says there is no model to check with, and until the owner turns it on it
 * reads nothing at all.
 */
export function startMemory(services: NodeServices, reader: MemoryReader | undefined): void {
  const { identity, db } = services.runtime;
  try {
    adoptSavedAliases(learnedNameDeps(services));
  } catch (cause) {
    process.stderr.write(`memory: earlier project names were not listed (${cause instanceof Error ? cause.message : String(cause)})\n`);
  }
  services.memoryLearning = createMemoryLearning({
    db,
    nodeId: identity.nodeId,
    principalId: identity.ownerPrincipalId,
    now: services.projects.now,
    newId: services.conductor.newId,
    ...(reader === undefined ? {} : { reader }),
    working: () => (services.turnControl?.running().length ?? 0) > 0 || nodeWork().list().length > 0,
  });
  services.memoryLearning.start();
}
