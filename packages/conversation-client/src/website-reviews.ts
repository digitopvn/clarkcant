import { websiteReviewSchema, type WebsiteReview } from "@clarkcant/contracts";
import type { WebsiteShot } from "./website-preview-shots.ts";

export interface WebsiteReviewSelection {
  review: WebsiteReview;
  current: () => boolean;
}

/** VirtualTranscript keeps overscan and focused rows mounted. Only the visible part of the scroll area counts. */
function visible(list: HTMLElement): boolean {
  const doc = list.ownerDocument;
  const window = doc.defaultView;
  const viewport = list.closest(".cc-scroll")?.getBoundingClientRect();
  if (!list.isConnected || doc.hidden || !window || !viewport ||
    list.checkVisibility?.({ visibilityProperty: true, contentVisibilityAuto: true }) === false) return false;
  const bounds = list.getBoundingClientRect();
  const screen = window.visualViewport;
  const left = screen?.offsetLeft ?? 0;
  const top = screen?.offsetTop ?? 0;
  return Math.max(bounds.left, viewport.left, left) < Math.min(bounds.right, viewport.right, left + (screen?.width ?? window.innerWidth)) &&
    Math.max(bounds.top, viewport.top, top) < Math.min(bounds.bottom, viewport.bottom, top + (screen?.height ?? window.innerHeight));
}

/** One conversation's open previews. An incomplete review can make a number ambiguous but cannot supply a target. */
export function createWebsiteReviews(conversationId: string | undefined) {
  const open = new Map<HTMLElement, { expires: number; review: WebsiteReview | undefined }>();
  let generation = 0;
  function invalidate(): void { generation += 1; }

  function register(list: HTMLElement, taskId: string, cardId: string, shots: readonly WebsiteShot[], ready: boolean) {
    const expires = Date.parse(shots[0]!.preview.expiresAt);
    const review = ready && shots.length === 2 && shots.every(({ preview }) =>
      preview.conversationId === conversationId && Date.parse(preview.expiresAt) === expires)
      ? websiteReviewSchema.safeParse({
        version: 1, taskId, cardId, conversationId, revision: crypto.randomUUID(),
        shots: shots.map(({ slot, preview }) => ({ slot, digest: preview.digest })),
      }).data : undefined;
    open.set(list, { expires, review });
    let showing = visible(list);
    if (showing) invalidate();
    // Leaving the viewport and coming back during speech must not revive the earlier selection.
    const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const seen = entry.intersectionRatio > 0;
        if (seen !== showing) invalidate();
        showing = seen;
      }
    });
    observer?.observe(list);
    list.ownerDocument.addEventListener("visibilitychange", invalidate);
    return () => {
      observer?.disconnect();
      if (open.delete(list) && showing) invalidate();
      if (!open.size) list.ownerDocument.removeEventListener("visibilitychange", invalidate);
    };
  }

  function soleReview(target?: HTMLElement): WebsiteReview | undefined {
    const displayed = [...open].filter(([list, { expires }]) => expires > Date.now() && visible(list));
    const only = displayed[0];
    return displayed.length === 1 && only && (!target || target === only[0]) ? only[1].review : undefined;
  }

  function capture(target?: HTMLElement): WebsiteReviewSelection | undefined {
    const review = soleReview(target);
    const captured = generation;
    return review && { review, current: () => generation === captured && soleReview() === review };
  }
  return { register, capture };
}

export type WebsiteReviews = ReturnType<typeof createWebsiteReviews>;
