import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNodeEvents, NODE_EVENTS_RETRY_MS, NODE_EVENTS_SILENCE_MS, type NodeEventsStatus } from "../src/node-events.ts";

/** A node whose stream the test writes. */
function node() {
  const asked: (string | undefined)[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let refuse = false;
  const open = async (cursor: string | undefined): Promise<Response> => {
    asked.push(cursor);
    if (refuse) return new Response("{}", { status: 404 });
    const body = new ReadableStream<Uint8Array>({ start: (mine) => void (controller = mine) });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return {
    open,
    asked,
    refuse: (value: boolean) => void (refuse = value),
    send: (text: string) => controller?.enqueue(new TextEncoder().encode(text)),
    end: () => controller?.close(),
  };
}

function page() {
  let listener = (): void => undefined;
  const fake = {
    hidden: false,
    addEventListener: (_name: "visibilitychange", next: () => void) => void (listener = next),
    removeEventListener: () => void (listener = () => undefined),
    set(hidden: boolean) {
      fake.hidden = hidden;
      listener();
    },
  };
  return fake;
}

const ready = (resumed: boolean, cursor: string): string => `id: ${cursor}\nevent: ready\ndata: ${JSON.stringify({ v: 1, resumed, cursor })}\n\n`;
const changed = (cursor: string, type: string, conversationId?: string): string =>
  `id: ${cursor}\nevent: ${type}\ndata: ${JSON.stringify({ v: 1, type, ...(conversationId === undefined ? {} : { conversationId }) })}\n\n`;

const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function listen(events: ReturnType<typeof createNodeEvents>, whileHidden?: () => boolean) {
  const heard: (string | undefined)[] = [];
  const statuses: NodeEventsStatus[] = [];
  const leave = events.subscribe({
    topics: ["inbox.changed"],
    onChange: (event) => heard.push(event?.type),
    onStatus: (status) => statuses.push(status),
    ...(whileHidden === undefined ? {} : { whileHidden }),
  });
  return { heard, statuses, leave };
}

describe("the shared event stream", () => {
  it("opens one connection for every listener and tells each only its topics", async () => {
    const server = node();
    const events = createNodeEvents({ open: server.open, page: page() });
    const first = listen(events);
    const second = listen(events);
    await settle();
    server.send(ready(false, "b-1"));
    server.send(changed("b-2", "work.changed"));
    server.send(changed("b-3", "inbox.changed"));
    await settle();
    expect(server.asked).toEqual([undefined]);
    expect(first.heard).toEqual([undefined, "inbox.changed"]);
    expect(second.heard).toEqual([undefined, "inbox.changed"]);
    expect(events.status()).toBe("open");
    first.leave();
    second.leave();
    await settle();
    expect(events.status()).toBe("idle");
  });

  it("comes back with the last cursor after a drop, waiting longer each time it cannot", async () => {
    const server = node();
    const lost = vi.fn();
    const events = createNodeEvents({ open: server.open, page: page(), onLost: lost });
    const listener = listen(events);
    await settle();
    server.send(ready(false, "b-1"));
    server.send(changed("b-7", "inbox.changed"));
    await settle();
    server.refuse(true);
    server.end();
    await settle();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(events.status()).toBe("down");
    await vi.advanceTimersByTimeAsync(NODE_EVENTS_RETRY_MS);
    expect(server.asked).toEqual([undefined, "b-7"]);
    await vi.advanceTimersByTimeAsync(NODE_EVENTS_RETRY_MS);
    expect(server.asked).toHaveLength(2);
    server.refuse(false);
    await vi.advanceTimersByTimeAsync(NODE_EVENTS_RETRY_MS);
    expect(server.asked).toHaveLength(3);
    server.send(ready(true, "b-7"));
    await settle();
    // Resumed: nothing is read again beyond what the node replays.
    expect(listener.heard).toEqual([undefined, "inbox.changed"]);
    expect(events.status()).toBe("open");
    listener.leave();
  });

  it("gives up on a stream that has gone silent", async () => {
    const server = node();
    const events = createNodeEvents({ open: server.open, page: page() });
    const listener = listen(events);
    await settle();
    server.send(ready(false, "b-1"));
    await settle();
    await vi.advanceTimersByTimeAsync(NODE_EVENTS_SILENCE_MS);
    expect(events.status()).toBe("down");
    listener.leave();
  });

  it("lets a hidden page go, unless something must still be told, and catches up when it is shown", async () => {
    const server = node();
    const screen = page();
    let tell = false;
    const events = createNodeEvents({ open: server.open, page: screen });
    const listener = listen(events, () => tell);
    await settle();
    server.send(ready(false, "b-4"));
    await settle();
    screen.set(true);
    await settle();
    expect(events.status()).toBe("idle");
    screen.set(false);
    await settle();
    expect(server.asked).toEqual([undefined, "b-4"]);

    tell = true;
    server.send(ready(true, "b-4"));
    await settle();
    screen.set(true);
    await settle();
    expect(events.status()).toBe("open");
    listener.leave();
  });
});
