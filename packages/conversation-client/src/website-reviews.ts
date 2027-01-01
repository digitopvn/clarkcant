import { randomUuid, websiteReviewSchema, type WebsiteEditOutcome, type WebsiteReview, type WebsiteShotEdit } from "@clarkcant/contracts";
import type { ShotHistory, WebsiteShot, WebsiteSubmission } from "./website-preview-shots.ts";
import { readTabEdits, saveTabEdit, type WebsiteReviewTab } from "./website-review-tab.ts";

export interface WebsiteReviewSelection {
  review: WebsiteReview;
  current: () => boolean;
}

export interface WebsiteEditSelection {
  revision: string;
  /** How many pictures are shown now. */
  count: number;
  current: () => boolean;
  apply: (edit: WebsiteShotEdit) => WebsiteEditOutcome;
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
  return JSON.stringify([taskId, cardId, shots.map(({ slot, preview }) => ({ slot, preview }))]);
}

/**
 * The pictures of pages only the person can open, by the request they were taken for. Every preview of that request,
 * the first one and each retake, shows the same one. They are gone when the page is.
 */
function createDashboards() {
  const pictures = new Map<string, WebsiteShot>();
  const leftOut = new Set<string>();
  const listeners = new Set<() => void>();
  const of = (request: string): WebsiteShot | undefined => {
    const shot = pictures.get(request);
    return shot && Date.parse(shot.preview.expiresAt) > Date.now() ? shot : undefined;
  };
  function set(request: string, shot: WebsiteShot): void {
    pictures.set(request, shot);
    leftOut.delete(request);
    for (const listener of listeners) listener();
  }
  return {
    of,
    any: () => pictures.size > 0,
    /** The person's choice, in place of an earlier one. */
    set,
    /** One that arrived by itself, which never replaces what the person already chose. */
    offer(request: string, shot: WebsiteShot): void {
      if (!of(request)) set(request, shot);
    },
    /** Whether the person left it out, so that a retake of another picture does not bring it back. */
    isLeftOut: (request: string) => leftOut.has(request),
    leaveOut(request: string, out: boolean): void {
      if (out) leftOut.add(request);
      else leftOut.delete(request);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** One conversation's edits survive virtualization. Only visible, verified previews can supply voice targets. */
export function createWebsiteReviews(conversationId: string | undefined, tab?: WebsiteReviewTab) {
  const saved = new Map<string, { expires: number; history: ShotHistory; submitted: WebsiteSubmission | undefined }>();
  if (tab && conversationId) {
    for (const { nodeId, taskId, cardId, shots, history } of readTabEdits(tab)) {
      if (nodeId !== tab.nodeId || shots[0]!.preview.conversationId !== conversationId) continue;
      saved.set(websiteReviewKey(taskId, cardId, shots), { expires: Date.parse(shots[0]!.preview.expiresAt), history, submitted: undefined });
    }
  }
  interface Shown {
    expires: number;
    review: WebsiteReview | undefined;
    edit: Pick<WebsiteEditSelection, "revision" | "count" | "apply"> | undefined;
  }
  const open = new Map<HTMLElement, Shown>();
  let generation = 0;
  function invalidate(): void { generation += 1; }

  /** `shots` are the card's own public pictures: they name the review, whatever is chosen among them. */
  function save(taskId: string, cardId: string, shots: readonly WebsiteShot[], history: ShotHistory, submitted?: WebsiteSubmission) {
    const now = Date.now();
    for (const [key, entry] of saved) if (entry.expires <= now) saved.delete(key);
    const expires = Date.parse(shots[0]!.preview.expiresAt);
    if (expires <= now || shots.some(({ preview }) => preview.conversationId !== conversationId)) return;
    const key = websiteReviewKey(taskId, cardId, shots);
    if (!submitted && history.length === 1) saved.delete(key);
    else saved.set(key, { expires, history, submitted });
    if (tab && !submitted) saveTabEdit(tab, taskId, cardId, shots, history);
  }

  function resume(taskId: string, cardId: string, shots: readonly WebsiteShot[]) {
    const entry = saved.get(websiteReviewKey(taskId, cardId, shots));
    if (!entry || entry.expires <= Date.now()) return;
    return { history: entry.history, submitted: entry.submitted };
  }

  /** `shots` are the chosen pictures as shown. `ready` when each one was read and is what its card says. */
  function register(
    list: HTMLElement, taskId: string, cardId: string, shots: readonly WebsiteShot[], ready: boolean, apply?: WebsiteEditSelection["apply"],
  ) {
    const expires = Date.parse(shots[0]!.preview.expiresAt);
    const own = shots.every(({ preview }) => preview.conversationId === conversationId && Date.parse(preview.expiresAt) === expires);
    const revision = randomUuid();
    const shown: Shown = {
      expires,
      review: ready && own ? websiteReviewSchema.safeParse({
        version: 1, taskId, cardId, conversationId, revision,
        shots: shots.map(({ slot, preview }) => slot === "dashboard" ? { slot } : { slot, digest: preview.digest }),
      }).data : undefined,
      edit: own && apply ? { revision, count: shots.length, apply } : undefined,
    };
    open.set(list, shown);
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

  function soleReview(target?: HTMLElement) {
    const displayed = [...open].filter(([list, { expires }]) => expires > Date.now() && visible(list));
    const only = displayed[0];
    return displayed.length === 1 && only && (!target || target === only[0]) ? only[1] : undefined;
  }

  function capture(target?: HTMLElement): WebsiteReviewSelection | undefined {
    const review = soleReview(target)?.review;
    const captured = generation;
    return review && { review, current: () => generation === captured && soleReview()?.review === review };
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
      count: edit.count,
      current,
      apply(change) {
        const allowed = current();
        used = true;
        return allowed ? edit.apply(change) : "unavailable";
      },
    };
  }
  const dashboards = createDashboards();
  const inUse = () => open.size > 0 || saved.size > 0 || dashboards.any();
  return { nodeId: tab?.nodeId, inUse, save, resume, register, capture, captureEdit, dashboards } as const;
}

export type WebsiteReviews = ReturnType<typeof createWebsiteReviews> & { waitingForNode?: boolean };
