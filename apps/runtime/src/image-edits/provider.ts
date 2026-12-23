import type { ImageEditCharge, ImageEditInstruction, ImageEditOffer, ImageEditOutput, ImageEditReason, ImageRegion } from "@clarkcant/contracts";

/**
 * What an image service has to be able to do to carry out an `ImageEditRequest`.
 *
 * Two calls, kept apart because they differ in the one way that matters: `submit` may cost money and is made at most once
 * per request, and `lookup` only reads and may be repeated for as long as the provider remembers the id. An adapter
 * says what it knows and nothing more. When it cannot tell whether a request was accepted it answers `unknown`, and the
 * application never turns that into a second submission.
 */
export interface ImageEditJob {
  /** The edited version to change, a PNG. */
  image: Uint8Array;
  region: ImageRegion;
  instruction: ImageEditInstruction;
  output: ImageEditOutput;
}

export type SubmitOutcome =
  /** The provider answered with its own id. `pollUrl` is where it said to ask about it, already checked by the adapter. */
  | { kind: "accepted"; providerRequestId: string; pollUrl: string; charge?: ImageEditCharge }
  /** The provider, or the network before it, turned the request away: nothing was accepted and nothing is owed. */
  | { kind: "refused"; reason: Extract<ImageEditReason, "unreachable" | "key-refused" | "no-credit" | "rejected" | "rate-limited">; detail: string }
  /** The request may have been accepted. */
  | { kind: "unknown"; detail: string };

export type LookupOutcome =
  | { kind: "pending" }
  | { kind: "ready"; bytes: Uint8Array; charge?: ImageEditCharge }
  | { kind: "failed"; reason: Extract<ImageEditReason, "moderated" | "provider-error" | "unreadable-result">; detail: string; charge?: ImageEditCharge }
  /** The provider does not know the id, or no longer does. */
  | { kind: "not-found" }
  /** The provider could not be asked just now; the request itself is untouched. */
  | { kind: "unreachable"; detail: string };

export interface ImageEditProvider {
  readonly offer: ImageEditOffer;
  submit(job: ImageEditJob, call: { key: string; signal: AbortSignal }): Promise<SubmitOutcome>;
  lookup(request: { providerRequestId: string; pollUrl: string }, call: { key: string; signal: AbortSignal }): Promise<LookupOutcome>;
}
