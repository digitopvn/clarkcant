import { type ReactElement, useEffect, useRef, useState } from "react";

import {
  createMcpAppSession,
  type McpAppCallResult,
  type McpAppSession,
} from "@clarkcant/widget-host/mcp-app-session";

import { type ActionInvocationResult, codedMessage, type McpAppLiveResponse } from "./api.ts";
import { freshFramePress, takePress } from "./frame-press.ts";
import { keepFootprint, noteFootprint } from "./host-question-place.ts";
import { useLocale, useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { useWidgetAppearance } from "./use-widget-appearance.ts";
import { webAddress } from "./widget-links.tsx";
import { afterFrameLoad, DEFAULT_FRAME_HEIGHT, type FrameSource, startFrameMount } from "./WidgetFrame.tsx";
import { refusalReason } from "./node-view-refusal.ts";

/**
 * A tool result drawn by the tool's own MCP app.
 *
 * The frame is `sandbox="allow-scripts"` without `allow-same-origin`, and holds the node's sandbox document, which runs
 * the app in a second sandboxed frame. Everything the app may do is decided by `createMcpAppSession`; this component
 * owns the element and the browser's message event.
 */

/** A tool the app may call, and the binding the node compiled for it. */
export type McpAppToolBinding = NonNullable<McpAppLiveResponse["tools"]>[number];

/**
 * The app's `tools/call`, as a press of the binding the node compiled for that tool.
 *
 * The same route a widget button takes, so the node checks owner, revision, binding digest, rate, input and policy. A
 * call the policy asks about is not run: the card is in the conversation, and the app is told it is waiting.
 */
export function mcpAppToolCaller(input: {
  tools: readonly McpAppToolBinding[];
  invoke: (binding: McpAppToolBinding, args: Record<string, unknown>, framePress: string | undefined) => Promise<ActionInvocationResult>;
  t: (key: MessageKey) => string;
  onTimeline?: (timeline: ActionInvocationResult["timeline"]) => void;
  onRefused?: () => void;
}): (name: string, args: Record<string, unknown>, framePress: string | undefined) => Promise<McpAppCallResult> {
  const failed = (text: string): McpAppCallResult => ({ content: [{ type: "text", text }], isError: true });
  return async (name, args, framePress) => {
    const binding = input.tools.find((entry) => entry.name === name);
    if (binding === undefined) return failed(input.t("shell.live.actionUnbound"));
    let result: ActionInvocationResult;
    try {
      result = await input.invoke(binding, args, framePress);
    } catch (cause) {
      input.onRefused?.();
      return failed(codedMessage(cause));
    }
    if (result.timeline !== undefined) input.onTimeline?.(result.timeline);
    if (result.approvalRequired !== undefined) return failed(input.t("mcpApp.awaitingApproval"));
    return {
      content: [{ type: "text", text: result.output ?? result.message ?? "" }],
      ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
      isError: false,
    };
  };
}

export interface McpAppFrameProps {
  instanceId: string;
  url: string;
  urlExpiresAt?: number | undefined;
  /** Re-reads the view for a fresh URL to the same document, when this one's grant has lapsed. */
  renewUrl?: (() => Promise<FrameSource>) | undefined;
  title: string;
  app: NonNullable<McpAppLiveResponse["app"]>;
  tools: readonly McpAppToolBinding[];
  callTool: (name: string, args: Record<string, unknown>, framePress: string | undefined) => Promise<McpAppCallResult>;
  /** Puts the host's question about opening this address beside the frame. */
  openExternal: (url: string) => void;
}

export function McpAppFrame(input: McpAppFrameProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  const element = useRef<HTMLIFrameElement>(null);
  const appearance = useWidgetAppearance(element);
  const latest = useRef({ ...input, locale, appearance });
  latest.current = { ...input, locale, appearance };
  const session = useRef<McpAppSession | undefined>(undefined);
  const [height, setHeight] = useState(DEFAULT_FRAME_HEIGHT);
  const [ready, setReady] = useState(false);
  const [left, setLeft] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const startMount = () =>
    startFrameMount(
      { url: input.url, urlExpiresAt: input.urlExpiresAt, ...(input.renewUrl === undefined ? {} : { renewUrl: input.renewUrl }) },
      Date.now(),
    );
  const [mount, setMount] = useState(startMount);
  const current = useRef(mount);
  current.current = mount;
  if (mount.given !== input.url) setMount(startMount());

  const needsUrl = mount.source === undefined && mount.failure === undefined;
  useEffect(() => {
    if (!needsUrl) return;
    const renew = latest.current.renewUrl;
    if (renew === undefined) {
      setMount((state) => ({ ...state, failure: "" }));
      return;
    }
    let cancelled = false;
    renew().then(
      (fresh) => {
        if (!cancelled) setMount((state) => ({ ...state, source: fresh }));
      },
      (cause: unknown) => {
        if (!cancelled) setMount((state) => ({ ...state, failure: refusalReason(cause) }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [needsUrl]);

  // Where the frame has stood is where a person may be pressing: the host's questions and buttons take account of it.
  useEffect(() => (element.current === null ? undefined : keepFootprint(element.current)), []);

  // One session per document: a document loaded again starts the handshake again.
  const source = mount.source?.url;
  useEffect(() => {
    const frame = element.current;
    if (frame === null || source === undefined) return;
    setReady(false);
    setLeft(false);
    setLoaded(false);
    const live = createMcpAppSession({
      tool: latest.current.app.tool,
      args: latest.current.app.args,
      result: latest.current.app.result,
      callableTools: latest.current.tools.map((entry) => entry.name),
      csp: latest.current.app.csp,
      hostContext: () => ({
        theme: latest.current.appearance?.scheme === "dark" ? "dark" : "light",
        locale: latest.current.locale === "en" ? "en-US" : "vi-VN",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        platform: "web",
        containerDimensions: { width: frame.clientWidth, maxHeight: 1200 },
      }),
      callTool: async (name, args, framePress) => {
        const free = latest.current.tools.find((entry) => entry.name === name)?.usesPress === false;
        return latest.current.callTool(name, args, free ? framePress : await takePress(frame, framePress));
      },
      openLink: (url) => {
        if (webAddress(url) === undefined) return false;
        latest.current.openExternal(url);
        return true;
      },
      resize: (next) => {
        // Where the frame stood is kept: the person may still be pressing there.
        noteFootprint(frame);
        setHeight(next);
      },
      left: () => setLeft(true),
      ready: () => setReady(true),
      // The frame has an opaque origin, so there is no origin to name; the session checks which window spoke.
      post: (message) => frame.contentWindow?.postMessage(message, "*"),
    });
    session.current = live;
    const onMessage = (event: MessageEvent): void => {
      if (frame.contentWindow !== null && event.source === frame.contentWindow) live.accept(event.data, freshFramePress(frame));
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      live.dispose();
      session.current = undefined;
    };
  }, [source]);

  const onLoad = (): void => {
    if (current.current.source === undefined) return;
    // A document loaded after its URL's grant lapsed is the node's refusal: one re-read, or the failure.
    const next = afterFrameLoad(current.current, latest.current.renewUrl !== undefined, Date.now());
    if (next !== current.current) {
      current.current = next;
      setMount(next);
      return;
    }
    setLoaded(true);
  };

  const reload = (): void => {
    setLeft(false);
    setMount((state) => ({ ...state, source: undefined, renewed: true, failure: undefined }));
  };

  const failed = mount.failure !== undefined;
  return (
    <div
      className="cc-widget-frame cc-mcp-app"
      data-mcp-app={input.instanceId}
      data-mcp-app-status={failed ? "failed" : left ? "left" : ready ? "ready" : "loading"}
    >
      <iframe
        ref={element}
        className="cc-widget-frame-document"
        src={source}
        hidden={source === undefined || failed || left}
        onLoad={onLoad}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ height, ...(input.app.prefersBorder === false ? { border: "none" } : {}) }}
        title={input.title}
      />
      {!failed && !ready && !loaded && !left && <p className="cc-freshness">{t("widgets.frame.opening")}</p>}
      {(failed || left) && (
        <div className="cc-widget-frame-failure" role="alert" data-mcp-app-failure={left ? "left" : "load"}>
          <p>{t(left ? "mcpApp.left" : "widgets.frame.reloadFailed")}</p>
          {input.renewUrl !== undefined && (
            <button type="button" data-frame-retry="true" onClick={reload}>
              {t("widgets.frame.retry")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
