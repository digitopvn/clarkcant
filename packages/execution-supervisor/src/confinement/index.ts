export {
  confineLaunch,
  confinement,
  ISOLATION_VARIABLE,
  setConfinementForTests,
  type ConfinedLaunch,
  type Confinement,
  type ConfinementGap,
  type ConfinementMechanism,
  type LaunchAnswer,
  type LaunchRequest,
} from "./confine.ts";
export { SHELL_STARTUP_FILES } from "./host-paths.ts";
export { changesBehind } from "./mount-plan.ts";
export { SETUP_FAILED_EXIT } from "./namespace-launch.ts";
export { makeOwnCaches, removeOwnCaches } from "./own-caches.ts";
export { createExecutionScope, isInside, realPath, scopeCovers, type ExecutionScope } from "./scope.ts";
