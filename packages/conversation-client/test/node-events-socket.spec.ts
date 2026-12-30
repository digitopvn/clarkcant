import { describe, expect, it, vi } from "vitest";

import { apiSocketUrl, openNodeEventsSocket } from "../src/node-events-socket.ts";
import { createNodeEvents } from "../src/node-events.ts";

/** A socket the test plays the node on. */
function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const socket = {
    url: "",
    onopen: null as null | (() => void),
    onmessage: null as null | ((event: { data: string }) => void),
    onclose: null as null | ((event: { code: number }) => void),
    send: (text: string) => void sent.push(JSON.parse(text) as Record<string, unknown>),
    close: vi.fn(),
  };
  return {
    sent,
    socket,
    create: (url: string) => {
      socket.url = url;
      return socket as unknown as WebSocket;
    },
    says: (frame: unknown) => socket.onmessage?.({ data: JSON.stringify(frame) }),
  };
}

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("the event stream over the API socket", () => {
  it("names the socket after the node", () => {
    expect(apiSocketUrl("http://127.0.0.1:8765")).toBe("ws://127.0.0.1:8765/ws");
    expect(apiSocketUrl("https://home.example")).toBe("wss://home.example/ws");
  });

  it("authenticates, subscribes from the cursor and tells listeners what the node says", async () => {
    const node = fakeSocket();
    const events = createNodeEvents({
      open: (cursor, signal) =>
        openNodeEventsSocket({ nodeBaseUrl: "http://127.0.0.1:1", token: "secret", cursor, signal, createSocket: node.create }),
      page: undefined,
    });
    const heard: (string | undefined)[] = [];
    const leave = events.subscribe({ topics: ["inbox.changed"], onChange: (event) => heard.push(event?.type) });
    await settle();
    node.socket.onopen?.();
    node.says({ type: "ready", protocol: "x" });
    expect(node.sent).toEqual([{ type: "auth", token: "secret" }, { type: "subscribe" }]);
    node.says({ type: "subscribed", v: 1, resumed: false, cursor: "b-1" });
    node.says({ type: "keepalive" });
    node.says({ type: "node-event", cursor: "b-2", data: { v: 1, type: "inbox.changed" } });
    await settle();
    expect(events.status()).toBe("open");
    expect(heard).toEqual([undefined, "inbox.changed"]);
    leave();
    await settle();
    expect(node.socket.close).toHaveBeenCalled();
  });

  it("says when the node refuses the credential and when it cannot be reached", async () => {
    for (const [code, expected] of [[4401, "refused"], [1006, "unreachable"]] as const) {
      const node = fakeSocket();
      const told: string[] = [];
      await openNodeEventsSocket({
        nodeBaseUrl: "http://127.0.0.1:1",
        token: "secret",
        cursor: undefined,
        signal: new AbortController().signal,
        createSocket: node.create,
        onUnauthenticated: () => told.push("refused"),
        onUnreachable: () => told.push("unreachable"),
      });
      node.socket.onclose?.({ code });
      expect(told).toEqual([expected]);
    }
  });
});
