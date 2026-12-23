/**
 * Uploads a person may still take back.
 *
 * A browser cancels by dropping the request, and a request dropped while its body is still arriving never reaches the
 * route at all. The gap is the moment after the last byte: the node has the file, the browser has not heard so, and a
 * cancel pressed then would leave a file nobody asked to keep. So an upload carries a name its sender chose, and a
 * cancel names it. A cancel that comes first is remembered and refuses the upload; one that comes second is told what
 * was stored, so the caller can remove it.
 *
 * In memory, and only for as long as a cancel can still be on its way: a file kept longer is an ordinary attachment.
 */
const REMEMBER_MS = 10 * 60_000;
const MAX_ENTRIES = 500;

type Entry = { state: "cancelled"; atMs: number } | { state: "stored"; attachmentId: string; atMs: number };

export class UploadLedger {
  readonly #entries = new Map<string, Entry>();

  wasCancelled(uploadId: string, nowMs: number): boolean {
    this.#forgetOld(nowMs);
    return this.#entries.get(uploadId)?.state === "cancelled";
  }

  stored(uploadId: string, attachmentId: string, nowMs: number): void {
    this.#remember(uploadId, { state: "stored", attachmentId, atMs: nowMs });
  }

  /** Cancel an upload by name. Answers the attachment it had already become, when it had. */
  cancel(uploadId: string, nowMs: number): string | undefined {
    const entry = this.#entries.get(uploadId);
    this.#remember(uploadId, { state: "cancelled", atMs: nowMs });
    return entry?.state === "stored" ? entry.attachmentId : undefined;
  }

  #remember(uploadId: string, entry: Entry): void {
    this.#entries.delete(uploadId);
    this.#entries.set(uploadId, entry);
    this.#forgetOld(entry.atMs);
  }

  /** Oldest first, which is the order a Map keeps, so this stops at the first entry worth keeping. */
  #forgetOld(nowMs: number): void {
    for (const [uploadId, entry] of this.#entries) {
      if (this.#entries.size <= MAX_ENTRIES && nowMs - entry.atMs < REMEMBER_MS) return;
      this.#entries.delete(uploadId);
    }
  }
}
