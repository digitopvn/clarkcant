import type { LocalPhoto } from "./local-photo.ts";
import type { PhotoRevision, RemovalInput } from "./local-photo-removal.ts";
import { rebuildVersions, serviceRevision } from "./photo-service-edit.ts";
import type { PhotoServiceClient, PhotoServiceJob } from "./photo-service-job.ts";

export interface KnownVersions {
  edits: PhotoRevision[];
  current: number;
  service: PhotoServiceJob;
}

/** A version that is no longer in the list being edited. */
export const EARLIER_VERSION = -1;

/**
 * Bring back what the node kept about a photo this page no longer remembers: the version that was sent, made again from
 * the original and its steps, and the request's result or its state.
 *
 * Reads only. A page that still holds the photo's versions keeps them exactly as they are, and at most is offered a
 * result it is not holding.
 */
export async function restoreServiceEdit(
  client: PhotoServiceClient, photo: LocalPhoto, attachmentId: string, known: KnownVersions, signal: AbortSignal,
): Promise<{ versions: KnownVersions; outcome?: "restored" | "failed" }> {
  const same = { versions: known };
  const views = await client.imageEdits({ attachmentId }).catch(() => []);
  const view = views.find(({ decision }) => decision === "open" || decision === "adopted");
  const { service } = known;
  const lost = service.read();
  // This page once lost sight of a request it sent. The node answers for it again, so it is looked at again.
  if (view && lost.phase === "refused" && lost.sent) service.settle(client, "discarded");
  if (!view || service.read().phase !== "idle" || known.edits.some(({ id }) => id === view.requestId)) return same;
  const { requestId, region, source, part } = view;
  try {
    const held = known.edits.findIndex(({ id }) => id === source.revisionId);
    const fresh = known.edits.length === 1;
    const rebuilt = held < 0 || fresh ? await rebuildVersions(photo, view, (id) => client.imageEditResult(id), signal) : known.edits;
    const edits = fresh ? rebuilt : known.edits;
    const revision = fresh ? rebuilt.length - 1 : Math.max(held, EARLIER_VERSION);
    const input: RemovalInput = { originalSha256: photo.sha256, revision, edit: rebuilt[held < 0 || fresh ? rebuilt.length - 1 : held]!, region };
    if (fresh && view.decision === "adopted") {
      const result = await serviceRevision(photo, input, requestId, await client.imageEditResult(requestId), signal, part);
      return { versions: { edits: [...edits, result], current: edits.length, service }, outcome: "restored" };
    }
    signal.throwIfAborted();
    service.resume(client, photo, input, view);
    return { versions: { edits, current: fresh ? edits.length - 1 : known.current, service }, ...(fresh && { outcome: "restored" }) };
  } catch {
    signal.throwIfAborted();
    return { ...same, outcome: "failed" };
  }
}
