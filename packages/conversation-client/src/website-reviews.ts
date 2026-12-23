import { websiteReviewSchema, type WebsiteReview, type WebsiteShotEdit } from "@clarkcant/contracts";
import type { WebsiteShot, WebsiteSubmission } from "./website-preview-shots.ts";
import type { WebsitePreviewBinding } from "./website-preview-bytes.ts";
import { readTabEdits, saveTabEdit, type WebsiteReviewTab } from "./website-review-tab.ts";

export interface WebsiteReviewSelection {
  review: WebsiteReview;
  current: () => boolean;
}

export interface DashboardPair {
  review: WebsiteReview;
  first: WebsiteShot;
}

export interface WebsiteEditSelection {
  revision: string;
  current: () => boolean;
  apply: (edit: WebsiteShotEdit) => boolean;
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

export function websiteReviewKey(taskId: string, cardId: string, shots: readonly WebsiteShot[]): string {
  return JSON.stringify([taskId, cardId, shots]);
}

/** One conversation's edits survive virtualization. Only visible, verified previews can supply voice targets. */
export function createWebsiteReviews(conversationId: string | undefined, tab?: WebsiteReviewTab) {
  const saved = new Map<string, {
    expires: number;
    slots: WebsiteShot["slot"][][];
    submitted: WebsiteSubmission | undefined;
  }>();
  if (tab && conversationId) {
    for (const { nodeId, taskId, cardId, shots, swaps, omit } of readTabEdits(tab)) {
      if (nodeId !== tab.nodeId || shots[0].preview.conversationId !== conversationId) continue;
      const original = shots.map(({ slot }) => slot);
      const reversed = original.toReversed();
      const slots = Array.from({ length: swaps + 1 }, (_, index) => index % 2 ? reversed : original);
      if (omit) slots.push([slots.at(-1)![omit === "omit-first" ? 1 : 0]!]);
      saved.set(websiteReviewKey(taskId, cardId, shots), {
        expires: Date.parse(shots[0].preview.expiresAt), slots, submitted: undefined,
      });
    }
  }
  const open = new Map<HTMLElement, {
    expires: number;
    pair: DashboardPair | undefined;
    edit: Pick<WebsiteEditSelection, "revision" | "apply"> | undefined;
  }>();
  let generation = 0;
  function invalidate(): void { generation += 1; }
  let composerRevision = 0;
  const listeners = new Set<() => void>();
  function subscribePairs(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function notifyPairs() { for (const listener of listeners) listener(); }
  function visibilityChanged() {
    invalidate();
    notifyPairs();
  }

  // The explicit button names the retained shot even when both open cards won't fit on one screen.
  // Never infer a pair from saved edits, stale cards, or another request in the same conversation.
  function forDashboard(taskId: string, dashboard: WebsitePreviewBinding): DashboardPair | undefined {
    if (dashboard.conversationId !== conversationId || Date.parse(dashboard.expiresAt) <= Date.now()) return;
    let match: DashboardPair | undefined;
    for (const [element, { pair }] of open) {
      if (!pair || pair.review.taskId !== taskId || !element.isConnected || element.ownerDocument.hidden) continue;
      if (match || pair.first.preview.expiresAt !== dashboard.expiresAt ||
        pair.review.shots.some(({ digest }) => digest === dashboard.digest)) return;
      match = pair;
    }
    return match;
  }

  function save(taskId: string, cardId: string, history: readonly WebsiteShot[][], submitted?: WebsiteSubmission) {
    const now = Date.now();
    for (const [key, entry] of saved) if (entry.expires <= now) saved.delete(key);
    const original = history[0]!;
    const expires = Date.parse(original[0]!.preview.expiresAt);
    if (expires <= now || original.some(({ preview }) => preview.conversationId !== conversationId)) return;
    const key = websiteReviewKey(taskId, cardId, original);
    if (!submitted && history.length === 1) saved.delete(key);
    else saved.set(key, { expires, slots: history.map((selection) => selection.map(({ slot }) => slot)), submitted });
    if (tab && !submitted) saveTabEdit(tab, taskId, cardId, history);
  }

  function resume(taskId: string, cardId: string, shots: readonly WebsiteShot[]) {
    const entry = saved.get(websiteReviewKey(taskId, cardId, shots));
    if (!entry || entry.expires <= Date.now()) return;
    // Rebuild from the new card, leaving every image read and retake revision to the mounted view.
    return {
      history: entry.slots.map((slots) => slots.map((slot) => shots.find((shot) => shot.slot === slot)!)),
      submitted: entry.submitted,
    };
  }

  function register(
    list: HTMLElement, taskId: string, cardId: string, shots: readonly WebsiteShot[], ready: boolean,
    editor?: { original: readonly WebsiteShot[]; apply: WebsiteEditSelection["apply"] },
  ) {
    const expires = Date.parse(shots[0]!.preview.expiresAt);
    // An omission leaves one reader. Validate its original pair for Undo without exposing a retake.
    const pair = shots.length === 1 && editor?.original.includes(shots[0]!) ? editor.original : shots;
    const verified = ready && pair.length === 2 && pair.every(({ preview }) =>
      preview.conversationId === conversationId && Date.parse(preview.expiresAt) === expires)
      ? websiteReviewSchema.safeParse({
        version: 1, taskId, cardId, conversationId, revision: crypto.randomUUID(),
        shots: pair.map(({ slot, preview }) => ({ slot, digest: preview.digest })),
      }).data : undefined;
    const readyPair = shots.length === 2 && verified ? { review: verified, first: shots[0]! } : undefined;
    open.set(list, {
      expires,
      pair: readyPair,
      edit: verified && editor && { revision: verified.revision, apply: editor.apply },
    });
    if (readyPair) notifyPairs();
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
    list.ownerDocument.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      observer?.disconnect();
      if (open.delete(list)) {
        if (showing) invalidate();
        if (readyPair) notifyPairs();
      }
      if (!open.size) list.ownerDocument.removeEventListener("visibilitychange", visibilityChanged);
    };
  }

  function soleReview(target?: HTMLElement) {
    const displayed = [...open].filter(([list, { expires }]) => expires > Date.now() && visible(list));
    const only = displayed[0];
    return displayed.length === 1 && only && (!target || target === only[0]) ? only[1] : undefined;
  }

  function capture(target?: HTMLElement): WebsiteReviewSelection | undefined {
    const review = soleReview(target)?.pair?.review;
    const captured = generation;
    return review && { review, current: () => generation === captured && soleReview()?.pair?.review === review };
  }

  function captureEdit(): WebsiteEditSelection | undefined {
    const entry = soleReview();
    const edit = entry?.edit;
    if (!edit) return;
    const captured = generation;
    let used = false;
    const current = () => !used && generation === captured && soleReview() === entry;
    return {
      revision: edit.revision,
      current,
      apply(change) {
        const allowed = current();
        used = true;
        return allowed && (change === "undo" || !!entry.pair) && edit.apply(change);
      },
    };
  }
  const inUse = () => open.size > 0 || saved.size > 0;
  return {
    nodeId: tab?.nodeId, inUse, save, resume, register, capture, captureEdit, forDashboard, subscribePairs,
    composerChanged: () => { composerRevision += 1; },
    composerRevision: () => composerRevision,
  } as const;
}

export type WebsiteReviews = ReturnType<typeof createWebsiteReviews> & { waitingForNode?: boolean };
