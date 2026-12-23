import { capabilityRefSchema } from "@clarkcant/contracts";
import { type ConductorDeps, registerCapability } from "@clarkcant/core";

/** Exercise real routing and task storage without launching a worker on a regression. */
export function installTaskRunner(conductor: ConductorDeps) {
  delete conductor.runTask;
  registerCapability(conductor, {
    ref: capabilityRefSchema.parse("project.code.change@1"), executionNodeId: conductor.nodeId,
    summary: "Apply changes", resourceKinds: ["workspace"], effectCategory: "local-write",
    supportsCancellation: true, requiresConnection: false, uiAffordances: [],
    readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
  });
}
