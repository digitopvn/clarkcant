import { NODE_EVENTS_VERSION, nodeEventSchema, parseSseChunk, type NodeEvent, type NodeEventType } from "@clarkcant/contracts";

/**
 * One connection to the node's event stream (what `GET /events` says), shared by everything on the page.
 *
 * `down` is the only state in which a surface asks on a timer again: the node is older, the stream was refused, or it
 * dropped and is being tried again with a growing wait. `idle` is a hidden page that needs nothing told to it.
 */
export type NodeEventsStatus = "idle" | "connecting" | "open" | "down";

export interface NodeEventsListener {
  topics: readonly NodeEventType[];
  /** Something changed. Without an event, anything may have: read again. */
  onChange: (event?: NodeEvent) => void;
  onStatus?: (status: NodeEventsStatus) => void;
  /** Whether this listener needs telling while the page is hidden. */
  whileHidden?: () => boolean;
}

export interface NodeEvents {
  subscribe(listener: NodeEventsListener): () => void;
  status(): NodeEventsStatus;
  /** Try now instead of waiting out the backoff: the node is known to answer again. */
  retry(): void;
  /** Ask the listeners again whether a hidden page still needs the stream. */
  review(): void;
}

/** The first wait before trying again, doubled up to the longest. */
export const NODE_EVENTS_RETRY_MS = 1_000;
export const NODE_EVENTS_RETRY_MAX_MS = 30_000;
/** The node writes something at least every 15 s, so a stream silent this long is dead. */
export const NODE_EVENTS_SILENCE_MS = 40_000;
const CONNECT_MS = 10_000;

interface PageVisibility {
  hidden: boolean;
  addEventListener(name: "visibilitychange", listener: () => void): void;
  removeEventListener(name: "visibilitychange", listener: () => void): void;
}

export interface NodeEventsDeps {
  open: (cursor: string | undefined, signal: AbortSignal) => Promise<Response>;
  /** A stream that was open ended without being asked to. */
  onLost?: () => void;
  page?: PageVisibility | undefined;
}

export function createNodeEvents(deps: NodeEventsDeps): NodeEvents {
  const listeners = new Set<NodeEventsListener>();
  const page = deps.page ?? (typeof document === "undefined" ? undefined : document);
  let status: NodeEventsStatus = "idle";
  let cursor: string | undefined;
  let attempt: AbortController | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let wait = NODE_EVENTS_RETRY_MS;

  const say = (next: NodeEventsStatus): void => {
    if (status === next) return;
    status = next;
    for (const listener of [...listeners]) listener.onStatus?.(next);
  };
  const needed = (): boolean => listeners.size > 0 && (page?.hidden !== true || [...listeners].some((listener) => listener.whileHidden?.() === true));

  const drop = (): void => {
    clearTimeout(retryTimer);
    clearTimeout(silence);
    retryTimer = undefined;
    attempt?.abort();
    attempt = undefined;
  };

  const again = (): void => {
    say("down");
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void connect();
    }, wait);
    wait = Math.min(wait * 2, NODE_EVENTS_RETRY_MAX_MS);
  };

  const take = (name: string, data: string): boolean => {
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      return false;
    }
    if (name === "error") return false;
    if (name === "ready") {
      const ready = value as { v?: unknown; resumed?: unknown; cursor?: unknown };
      if (ready.v !== NODE_EVENTS_VERSION || typeof ready.cursor !== "string") return false;
      cursor = ready.cursor;
      wait = NODE_EVENTS_RETRY_MS;
      say("open");
      if (ready.resumed !== true) for (const listener of [...listeners]) listener.onChange();
      return true;
    }
    // A type this page does not know is a newer node's: nothing here reads it.
    const event = nodeEventSchema.safeParse(value);
    if (event.success) {
      for (const listener of [...listeners]) if (listener.topics.includes(event.data.type)) listener.onChange(event.data);
    }
    return true;
  };

  async function connect(): Promise<void> {
    drop();
    if (!needed()) {
      say("idle");
      return;
    }
    const mine = new AbortController();
    attempt = mine;
    if (status !== "down") say("connecting");
    const quiet = (ms: number): void => {
      clearTimeout(silence);
      silence = setTimeout(() => {
        if (attempt !== mine) return;
        drop();
        again();
      }, ms);
    };
    quiet(CONNECT_MS);
    let wasOpen = false;
    try {
      const response = await deps.open(cursor, mine.signal);
      if (!response.ok || response.body === null || !(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
        throw new Error("no event stream");
      }
      const reader = response.body.getReader();
      mine.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined), { once: true });
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || attempt !== mine) break;
        quiet(NODE_EVENTS_SILENCE_MS);
        buffer += decoder.decode(chunk.value, { stream: true });
        // Frame by frame, so each one's cursor is kept only once it has been read.
        const blocks = buffer.split(/\r?\n\r?\n/u);
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const [frame] = parseSseChunk(`${block}\n\n`).events;
          if (frame === undefined) continue;
          if (!take(frame.event, frame.data)) throw new Error("the event stream was refused");
          wasOpen = true;
          const id = /^id: ?(.*)$/mu.exec(block)?.[1];
          if (id !== undefined && frame.event !== "ready") cursor = id;
        }
      }
    } catch {
      // Told below, as an end nobody asked for.
    }
    if (attempt !== mine) return;
    drop();
    if (wasOpen) deps.onLost?.();
    again();
  }

  /** Open, keep or close the stream for what the listeners need now. */
  const review = (): void => {
    if (!needed()) {
      drop();
      say("idle");
    } else if (attempt === undefined && retryTimer === undefined) {
      void connect();
    }
  };
  const onVisibility = (): void => {
    // A wait begun before the page was hidden is not worth keeping the person waiting for.
    if (page?.hidden !== true && status === "down") void connect();
    else review();
  };

  return {
    subscribe(listener) {
      const first = listeners.size === 0;
      listeners.add(listener);
      if (first) page?.addEventListener("visibilitychange", onVisibility);
      listener.onStatus?.(status);
      // In a microtask, so a page's listeners mounting together make one connection.
      queueMicrotask(review);
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size > 0) return;
        page?.removeEventListener("visibilitychange", onVisibility);
        queueMicrotask(review);
      };
    },
    status: () => status,
    retry() {
      if (status === "down") {
        wait = NODE_EVENTS_RETRY_MS;
        void connect();
      }
    },
    review,
  };
}
