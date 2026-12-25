import { runInNewContext } from "node:vm";

import { widgetDocument } from "@clarkcant/core";
import { createFrameSession } from "@clarkcant/widget-host";
import { describe, expect, it } from "vitest";

/**
 * The script a node puts in front of a widget's own, run against the host session that answers it: a widget whose script
 * fails tells the host once, in the words the bridge accepts.
 */

const NONCE = "nonce-for-this-frame-1";

/** The part of the document the failure script runs, from its own tag, so the test runs exactly what a frame runs. */
function failureScript(): string {
  const document = widgetDocument({ html: '<body><script type="module" src="./main.js"></script></body>', nonce: "n" });
  const source = /<script nonce="n">\n([\s\S]*?)\n<\/script>/.exec(document)?.[1];
  if (source === undefined) throw new Error("no failure script in the document");
  return source;
}

function frame(options: { offers?: boolean; body?: { innerText: string; hasControls?: boolean } } = {}) {
  const reported: string[] = [];
  const listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>();
  const listen = (type: string, listener: (event: Record<string, unknown>) => void): void => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  };
  const emit = (type: string, event: Record<string, unknown>): void => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const parent = {
    postMessage: (data: unknown) => {
      expect(session.accept({ data, sourceMatchesExpectedWindow: true }).ok).toBe(true);
    },
  };
  const window: Record<string, unknown> = { parent, addEventListener: listen };
  const body = options.body ?? { innerText: "a chart", hasControls: true };
  const document = {
    addEventListener: listen,
    body: { innerText: body.innerText, querySelector: () => (body.hasControls === true ? {} : null) },
  };
  runInNewContext(failureScript(), { window, document, String, Array, TypeError, ReferenceError, SyntaxError, RangeError });

  const session = createFrameSession({
    instanceId: "inst_1",
    nonce: NONCE,
    props: {},
    revision: 0,
    brokeredCapabilities: [],
    allowedOrigins: [],
    knownActionBindings: [],
    invokeAction: async () => ({ status: "accepted", message: "ok" }),
    chrome: {
      focus: () => {},
      resize: () => {},
      requestPin: () => {},
      openExternal: () => {},
      ...(options.offers === false ? {} : { scriptFailed: (reason: string) => reported.push(reason) }),
    },
    post: (message) => emit("message", { source: parent, data: message }),
  });
  return { session, emit, reported };
}

describe("a widget whose script fails", () => {
  it("is reported once, after the host has given the frame its nonce", () => {
    const { session, emit, reported } = frame();
    emit("error", { target: undefined, message: "Uncaught Error: boom" });
    emit("error", { target: undefined, message: "Uncaught Error: and again" });
    expect(reported).toEqual([]);
    session.init();
    expect(reported).toEqual(["Uncaught Error: boom"]);
    expect(session.transcript()).toContainEqual({ kind: "script.failed", detail: "Uncaught Error: boom" });
  });

  it("is reported when a script file does not load, or one breaks after the frame started", () => {
    const missing = frame();
    missing.session.init();
    missing.emit("error", { target: { tagName: "SCRIPT", getAttribute: () => "./main.js" } });
    expect(missing.reported).toEqual(["a script did not load: ./main.js"]);

    const later = frame();
    later.session.init();
    later.emit("unhandledrejection", { reason: new TypeError("x is not a function") });
    expect(later.reported).toEqual(["x is not a function"]);
  });

  it("is not reported for what is not a failure of its script", () => {
    const { session, emit, reported } = frame();
    session.init();
    emit("error", { target: { tagName: "IMG", getAttribute: () => "./photo.png" } });
    emit("error", { target: undefined, message: "ResizeObserver loop completed with undelivered notifications." });
    // A library asking whether `eval` is allowed, under a policy that says no, and carrying on.
    emit("securitypolicyviolation", { effectiveDirective: "script-src", blockedURI: "eval" });
    // A request the host refused, while the widget still shows what it had.
    emit("unhandledrejection", { reason: new Error("JOB_BUSY: try again") });
    expect(reported).toEqual([]);
    emit("securitypolicyviolation", { effectiveDirective: "script-src-elem", blockedURI: "https://cdn.example/x.js" });
    expect(reported).toEqual(["the frame's policy blocked a script"]);
  });

  it("is reported when a refusal left the widget with nothing on screen", () => {
    const { session, emit, reported } = frame({ body: { innerText: "  " } });
    session.init();
    emit("unhandledrejection", { reason: new Error("JOB_BUSY: try again") });
    expect(reported).toEqual(["JOB_BUSY: try again"]);
  });

  it("says nothing to a host that did not offer to hear it", () => {
    const { session, emit, reported } = frame({ offers: false });
    emit("error", { target: undefined, message: "boom" });
    session.init();
    expect(reported).toEqual([]);
    expect(session.transcript()).toEqual([]);
  });
});
