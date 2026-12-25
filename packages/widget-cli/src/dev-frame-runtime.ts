import { createWidgetRuntime, type MessageEndpoint } from "@clarkcant/widget-sdk";

import { answerAudits } from "./dev-frame-audit.ts";

// A widget may import these from `/widget-runtime.js`, as it can from a node's.
export { createWidgetRuntime, readyMessage } from "@clarkcant/widget-sdk";
export { applyAppearanceToElement, bindAppearance } from "@clarkcant/widget-sdk/dom";

// Before the runtime listens, so it never sees the audit's request.
answerAudits(window);

const listeners = new Map<(event: { data: unknown }) => void, (event: MessageEvent) => void>();
const endpoint: MessageEndpoint = {
  postMessage: (message) => window.parent.postMessage(message, "*"),
  addEventListener: (_type, listener) => {
    const receive = (event: MessageEvent): void => listener({ data: event.data });
    listeners.set(listener, receive);
    window.addEventListener("message", receive);
  },
  removeEventListener: (_type, listener) => {
    const receive = listeners.get(listener);
    if (receive !== undefined) window.removeEventListener("message", receive);
    listeners.delete(listener);
  },
};

const runtime = createWidgetRuntime({ endpoint });
(window as unknown as { clarkcantWidget: typeof runtime }).clarkcantWidget = runtime;
