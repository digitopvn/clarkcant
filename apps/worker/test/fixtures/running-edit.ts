import { FakePiAdapter } from "@clarkcant/pi-adapter";

import { driveSelectedEdit } from "../../src/edit-steering.ts";

// Leave the last queue read behind so that delivery has to drain the original session.
const adapter = new FakePiAdapter();
const { sessionId } = await adapter.createWorkerSession({ goal: "Edit", projectRoots: [], allowedCapabilityRefs: [] });
const hold = adapter.holdAfterLastCheck(sessionId);
const additions: string[] = [];
adapter.subscribe(sessionId, (event) => {
  if (event.type === "text-delta" && event.delta.startsWith("[steered:")) additions.push(event.delta);
});
process.once("disconnect", hold.release);
process.on("message", (message) => { if (message === "release") hold.release(); });
await driveSelectedEdit({
  taskId: process.argv[2]!, runId: process.argv[3]!, taskRevision: 2, leaseEpoch: 1,
  allowedDataClasses: ["public", "internal"],
}, adapter, sessionId, "Edit", () => false);
if (process.connected) {
  process.send?.({ additions });
  process.disconnect();
}
