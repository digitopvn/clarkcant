/**
 * Which change the person has open line by line. Page state only: what is pointed at is held by the node.
 *
 * The sheet is not part of the card it was opened from: a card leaves the stage when the next turn starts, and the person
 * keeps speaking about the change after that.
 */
import { useSyncExternalStore } from "react";

import type { GitObservationBinding, TaskId } from "@clarkcant/contracts";

export interface OpenDiffReview {
  taskId: TaskId;
  binding: GitObservationBinding;
  /** Where the keyboard goes back to when the sheet closes, if it is still on the page. */
  opener?: HTMLElement | undefined;
}

let open: OpenDiffReview | undefined;
const listeners = new Set<() => void>();

function show(next: OpenDiffReview | undefined): void {
  open = next;
  for (const listener of listeners) listener();
}

export function openDiffReview(review: OpenDiffReview): void {
  show(review);
}

export function closeDiffReview(): void {
  show(undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOpenDiffReview(): OpenDiffReview | undefined {
  return useSyncExternalStore(subscribe, () => open, () => undefined);
}
