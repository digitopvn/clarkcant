import type { SceneItemState } from "@clarkcant/contracts";
import type { Database } from "@clarkcant/storage";

import { locateIsolatedFrame } from "../routes/conversations.ts";

/** Whether the package that provides a widget can run it on this node now, and the widget's own one line about itself. */
export function widgetPackageState(
  runtime: { dataDir: string; db: Database; identity: { nodeId: string } },
  definitionId: string,
): { state: SceneItemState; about: string | null } {
  const found = locateIsolatedFrame(runtime, definitionId);
  if (found.ok) return { state: found.active ? "ready" : "disabled", about: found.definition.semanticDescription };
  switch (found.code) {
    // Its package was removed, replaced or never fetched: nothing on this node runs it.
    case "NOT_INSTALLED":
    case "NO_SUCH_WIDGET":
      return { state: "disabled", about: null };
    default:
      return { state: "incompatible", about: null };
  }
}
