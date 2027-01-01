import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

import type { ViteDevServer } from "vite";
import { closeDevModuleServer, createDevModuleServer, widgetModuleAllowList } from "./dev-module-server.ts";
import { browserRuntime, sendPrebundledRuntime } from "./package-assets.ts";

import { randomUuid, type BrowserTokenDeclaration, type ResourceRequest, type WidgetDevBuild } from "@clarkcant/contracts";
import { guardedDocument, readPackage, startDevEngine, widgetDocumentPolicy, widgetFailureScript, type DevEngine } from "@clarkcant/core";
import { compileAppearance } from "@clarkcant/design-tokens";
import { APPEARANCE_EXTENSION, widgetToHostSchema } from "@clarkcant/widget-sdk";
import { catalogFrameHtml, catalogTarget } from "./catalog-target.ts";
import {
  applyShellAction,
  initialState,
  parseShellAction,
  renderDetachedShell,
  renderShell,
  type DevShellAction,
  type DevShellState,
} from "./dev-shell.ts";
import { createDevArtifactBroker, readFixtureFiles, type DevArtifactEvent, type DevFixtureFile } from "./dev-artifacts.ts";
import { createDevJobBroker, type DevJobEvent } from "./dev-jobs.ts";
import { createDevStateStore, type DevStateRules } from "./dev-state.ts";
import { createDevTokenBroker, simulateResourceGrant, type DevTokenEvent } from "./dev-resources.ts";
import { openDevLeaseStore } from "./dev-lease.ts";
import {
  actionAvailability,
  actionResult,
  readServiceSimulator,
  readinessForStatus,
  serviceStatus,
  type ServiceBinding,
} from "./service-simulator.ts";
import { inspectSemanticProposal, type SemanticInspection } from "./dev-semantic.ts";
import {
  declaredCompositionEvents,
  declaredCompositionInputs,
  declaredWidgetEvents,
  validateCompositionEvent,
  validateDeclaredWidgetEvent,
} from "./dev-composition.ts";

/**
 * `clark widget dev` — the local isolated host.
 *
 * A dev host is a small server plus a page, and the two decisions that matter are both about not lying to the
 * author.
 *
 * **The frame gets the same sandbox the host gives it.** An opaque origin, no `allow-same-origin`. A dev host that
 * relaxed the policy would let an author build something that only works in development, which is the one failure
 * mode a dev host is supposed to prevent.
 *
 * **Nothing is served from outside the package.** A dev server that resolves a path without checking it is a
 * dev server that hands out the author's home directory, and it is the classic way a local tool becomes a way to
 * read files. Every path is resolved and then checked to be inside the root, and a refusal is a refusal rather
 * than a redirect.
 *
 * The shell's behaviour lives in `dev-shell.ts` as plain functions; this file only serves it and streams reloads.
 */

export interface DevHostOptions {
  /** The package directory to develop. Absent when `builtin` names a catalog definition instead. */
  root?: string;
  /**
   * A catalog definition id to develop in place of a package on disk.
   *
   * The frame is the same sandboxed frame, and the renderer is the same production renderer, so what an author sees
   * here is what the conversation would draw. Only where the definition and the frame's module come from differs.
   */
  builtin?: string;
  /** 0 asks the operating system for a free port, which is what a test wants. */
  port?: number;
  watchFiles?: boolean;
  /**
   * How a simulated service restart ends. By default its services report ready again two seconds later. `"held"`
   * keeps them loading until `finishServiceRestart()` is called, so a test can watch the restart on a machine too
   * slow to draw it inside two seconds.
   */
  serviceRestart?: "timed" | "held";
}

export interface DevHost {
  url: string;
  port: number;
  /** The shell's state, and the same transition the page performs, so a test drives the real model. */
  state: () => DevShellState;
  apply: (action: DevShellAction) => DevShellState;
  /** Reload notifications sent so far, so a test can prove the watcher fired without a browser. */
  reloads: () => number;
  /**
   * The latest build of the package folder (`startDevEngine`, the engine a conversation's dev session runs on), or
   * `undefined` for a catalog widget. A failed build sends no reload: the frame keeps the last version that read as a
   * package, and the shell says so.
   */
  build: () => WidgetDevBuild | undefined;
  /** Read the folder again now, as a change would, and say what the build did. `undefined` for a catalog widget. */
  rebuild: () => Promise<WidgetDevBuild | undefined>;
  /** What the simulated `artifacts@1` did — picks, creates, finalizes, exports, attaches — by name and size only. */
  artifactEvents: () => readonly DevArtifactEvent[];
  /** What the simulated `jobs@1` did — starts, steps, endings, cancels — by job id and status. */
  jobEvents: () => readonly DevJobEvent[];
  /** What the simulated `tokens@1` did — issues and refusals — by provider and code, never by value. */
  tokenEvents: () => readonly DevTokenEvent[];
  /** Ends a simulated service restart now, as its timer would. False when no restart is in progress. */
  finishServiceRestart: () => boolean;
  close: () => Promise<void>;
}

function contentType(path: string): string {
  switch (extname(path)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

/**
 * Only this host's own sandboxed frame may use the opaque-origin CORS exception.
 *
 * `Origin: null` cannot tell the frame apart from a website's own sandboxed iframe, which sends the same. What tells
 * them apart is the path: the frame's files and modules are served only under prefixes carrying this process's
 * nonce, which reaches no page but the shell this host renders. Called after `refusedRequest`, which has already
 * held `Host` to this host's loopback names.
 */
function isOwnFrameRequest(request: IncomingMessage, prefixes: readonly string[]): boolean {
  const url = request.url ?? "";
  return request.headers.origin === "null" && prefixes.some((prefix) => url.startsWith(`${prefix}/`));
}

/**
 * Why a request is refused before it reaches any route, or `undefined` when it may be answered.
 *
 * Binding to `127.0.0.1` keeps other machines out, but not other websites. A page can point its own hostname at
 * `127.0.0.1` (DNS rebinding) and then, as a same-origin page, read the shell's state with the bridge nonce, open the
 * event stream and post controls. Its requests still carry its own name in `Host`, so only the loopback names this
 * host listens on, with the port the request arrived on, are answered, the way Vite's `server.allowedHosts` refuses
 * any other name. A state-changing request that names its `Origin` must come from one of those same addresses: a
 * browser always names it on a cross-site `POST`, and the shell's own requests are same-origin. The sandboxed frame
 * (`Origin: null`) never posts here; the shell relays what it says.
 *
 * A browser leaves the scheme's default port out of both headers, so on port 80 the bare loopback names are this
 * host's too.
 */
export function refusedRequest(request: {
  headers: IncomingHttpHeaders;
  method?: string | undefined;
  socket: { localPort?: number | undefined };
}): string | undefined {
  const port = request.socket.localPort;
  const authorities = ["127.0.0.1", "localhost", "[::1]"].flatMap((name) =>
    port === 80 ? [`${name}:80`, name] : [`${name}:${String(port ?? "")}`],
  );
  if (!authorities.includes(request.headers.host?.toLowerCase() ?? "")) {
    return "refused: this dev host answers only to its loopback address\n";
  }
  const origin = request.headers.origin;
  const safe = request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS";
  if (!safe && origin !== undefined && !authorities.some((authority) => origin.toLowerCase() === `http://${authority}`)) {
    return "refused: a change to this dev host must come from its own page\n";
  }
  return undefined;
}

/**
 * The host's side of the bridge, for the window that shows the frame: the shell, and the detached window. It expects
 * `state`, `appendLog` and the panel elements it writes into to be declared by the script around it.
 */
const BRIDGE_SCRIPT = `
// The contracts' own helper, written into the page: only a secure page has crypto.randomUUID.
const randomUuid = ${randomUuid.toString()};
/* The frame speaks the bridge; a dev host shows what it said rather than silently accepting it. */
window.addEventListener("message", (event) => {
  if (event.source !== frameElement?.contentWindow || event.data?.nonce !== bridgeNonce) return;
  if (event.data.kind === "host.request" && event.data.request === "request-pin") {
    appendLog("widget asked to be pinned; ClarkCant asks the person before pinning");
  }
  if (event.data.kind === "event") {
    void fetch("/dev/api/composition-event", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce: bridgeNonce, name: event.data.name, payload: event.data.payload }),
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) {
        const problem = result.problem ?? "event refused";
        appendLog("widget event " + String(event.data.name) + " refused: " + problem);
        compositionResult.textContent = "Từ chối widget event: " + problem;
        return;
      }
      const validatedFields = result.event.payload ?? result.event.values;
      appendLog("widget event " + result.event.name + " validated fields " + JSON.stringify(validatedFields));
      compositionResult.textContent = "Widget event " + result.event.name + " đã được kiểm tra:\\n" + JSON.stringify(validatedFields);
    }).catch((error) => {
      const problem = String(error);
      appendLog("widget event refused: " + problem);
      compositionResult.textContent = "Không đọc được widget event: " + problem;
    });
    return;
  }
  if (event.data.kind === "script.failed") {
    appendLog("widget script failed: " + String(event.data.reason).slice(0, 300));
    return;
  }
  if (event.data.kind !== "semantic.publish") return;
  appendLog(new Date().toISOString() + " semantic.publish " + JSON.stringify(event.data).slice(0, 400));
  void fetch("/dev/api/semantic", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      nonce: bridgeNonce,
      proposal: {
        summary: event.data.summary,
        selectedIds: event.data.selectedIds,
        values: event.data.values,
      },
    }),
  }).then(async (response) => {
    const result = await response.json();
    if (!response.ok) {
      semantic.textContent = "Từ chối semantic.publish: " + (result.problems ?? []).join("; ");
      return;
    }
    semantic.textContent = JSON.stringify(result.doc, null, 2);
    semanticDropped.textContent = result.clippedOrDropped.length === 0 ? "Không có trường bị cắt hoặc loại bỏ." : result.clippedOrDropped.join("\\n");
    semanticDelta.textContent = result.delta.length === 0 ? "Không có thay đổi so với lần publish trước." : result.delta.join("\\n");
    semanticContext.textContent = result.contextNote || "(không có ngữ cảnh mới cho lượt tiếp theo)";
    semanticInspectUi.textContent = result.inspectUi;
    semanticChurn.textContent = result.churnWarning ? "Cảnh báo: widget publish hơn 4 lần trong 1 giây; việc này làm tăng delta cho lượt tiếp theo." : "";
  }).catch((error) => {
    semantic.textContent = "Không đọc được semantic.publish: " + String(error);
  });
});

/*
 * The bridge handshake, for a package's frame: the init a host sends, with a nonce minted for this page, the props of
 * the fixture on screen, the capabilities the simulator grants, and the artifacts@1 extension. Sent now and again on
 * every frame load, with the same nonce, because the frame may have loaded before this script ran; a runtime takes
 * the first and refuses the second as a duplicate, which is the behaviour the host relies on too.
 */
const frameElement = document.querySelector("[data-dev-frame]");
const bridgeNonce = state.bridgeNonce;
// Use the same immutable snapshots as the app. The browser resolves system preferences in this window.
const previews = ${JSON.stringify({
  light: { normal: compileAppearance({ scheme: "light" }), reduced: compileAppearance({ scheme: "light", reducedMotion: true }) },
  dark: { normal: compileAppearance({ scheme: "dark" }), reduced: compileAppearance({ scheme: "dark", reducedMotion: true }) },
})};
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const systemReduced = matchMedia("(prefers-reduced-motion: reduce)");
function previewAppearance() {
  const scheme = state.theme === "system" ? (systemDark.matches ? "dark" : "light") : state.theme;
  return previews[scheme][state.reducedMotion || systemReduced.matches ? "reduced" : "normal"];
}
function updateAppearance() {
  if (!state.bridge) return;
  const appearance = previewAppearance();
  frameElement.contentWindow?.postMessage({
    kind: "appearance.changed", nonce: bridgeNonce, revision: appearance.revision, appearance,
  }, "*");
}
systemDark.addEventListener("change", updateAppearance);
systemReduced.addEventListener("change", updateAppearance);
function sendInit() {
  if (state.bridge !== true) return;
  // Before init, as the app sends it, so the widget mounts in the browser's language.
  frameElement.contentWindow?.postMessage({ kind: "locale.changed", nonce: bridgeNonce, locale: navigator.language }, "*");
  frameElement.contentWindow?.postMessage({
    kind: "init",
    protocol: "agent.widgetbridge",
    version: 1,
    instanceId: "dev-instance",
    nonce: bridgeNonce,
    props: state.props ?? {},
    state: state.widgetState?.state ?? {},
    revision: 0,
    stateRevision: state.widgetState?.revision ?? 0,
    brokeredCapabilities: Object.entries(state.capabilities).filter(([, decision]) => decision === "granted").map(([ref]) => ref),
    allowedOrigins: [],
    appearance: previewAppearance(),
    extensions: ["${APPEARANCE_EXTENSION}", "artifacts@1", "jobs@1", "jobs.list@1", "failures@1", "pin.request@1", ...(state.browserTokens.length > 0 ? ["tokens@1"] : [])],
  }, "*");
}
frameElement?.addEventListener("load", sendInit);
sendInit();

/* state.update, answered by the dev host with a node's state rules; the frame's write resolves on this reply. */
window.addEventListener("message", async (event) => {
  const data = event.data;
  if (event.source !== frameElement?.contentWindow || data?.kind !== "state.update" || data.nonce !== bridgeNonce) return;
  let answer;
  try {
    const response = await fetch("/dev/api/widget-state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    answer = await response.json();
  } catch (error) {
    answer = { ...state.widgetState, refused: { code: "STATE_NOT_WRITTEN", message: "the dev host did not take the write: " + String(error) } };
  }
  state.widgetState = { state: answer.state, revision: answer.revision };
  appendLog(
    "state.update " +
      (answer.refused === undefined ? "saved at revision " + answer.revision : "refused " + answer.refused.code + ": " + answer.refused.message),
  );
  frameElement.contentWindow?.postMessage({ kind: "state", nonce: bridgeNonce, ...answer }, "*");
});

function announceActions() {
  if (state.bridge !== true || !state.serviceBindings?.length) return;
  frameElement.contentWindow?.postMessage({ kind: "actions", nonce: bridgeNonce, actions: state.actionAvailability }, "*");
}
window.addEventListener("message", (event) => {
  if (event.source !== frameElement?.contentWindow || event.data?.kind !== "ready" || event.data?.nonce !== bridgeNonce) return;
  announceActions();
});
window.addEventListener("message", async (event) => {
  const data = event.data;
  if (event.source !== frameElement?.contentWindow || data?.kind !== "action.invoke" || data.nonce !== bridgeNonce) return;
  const response = await fetch("/dev/api/service-action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  frameElement.contentWindow?.postMessage(result, "*");
  appendLog("action " + String(data.actionBindingId) + " -> " + String(result.status));
  void renderJobs();
});

/*
 * artifacts@1, answered by the dev host's simulated broker. Only this frame's messages with this page's nonce are
 * relayed; the answer carries the same request id, as a host's does. The picker is the "File picker" control.
 */
window.addEventListener("message", async (event) => {
  const data = event.data;
  if (event.source !== frameElement?.contentWindow || !data || data.kind !== "artifact.request" || data.nonce !== bridgeNonce) return;
  let outcome;
  try {
    const response = await fetch("/dev/api/artifacts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data.request),
    });
    outcome = await response.json();
  } catch (error) {
    outcome = { status: "refused", code: "ARTIFACT_UNAVAILABLE", message: "the dev host did not answer: " + error.message };
  }
  frameElement.contentWindow?.postMessage({ kind: "artifact-result", nonce: bridgeNonce, requestId: data.requestId, ...outcome }, "*");
  appendLog("artifacts " + String(data.request?.op) + " -> " + outcome.status + (outcome.code ? " " + outcome.code : ""));
});

/*
 * jobs@1, answered by the dev host's simulated broker, and the shell's "Simulated jobs" list, which moves a job along.
 * A widget reads its job by polling, so a step taken here reaches it on its next read, as a node's progress would.
 */
const jobList = document.querySelector("[data-dev-job-list]");
async function renderJobs() {
  if (!jobList) return;
  const body = await (await fetch("/dev/api/jobs")).json();
  jobList.replaceChildren(...body.jobs.map((job) => {
    const item = document.createElement("li");
    item.dataset.devJob = job.jobId;
    item.dataset.devJobStatus = job.status;
    const progress = job.progress ? " " + String(job.progress.current) + (job.progress.total ? "/" + String(job.progress.total) : "") + (job.progress.message ? " " + job.progress.message : "") : "";
    const label = document.createElement("span");
    label.textContent = job.actionBindingId + " · " + job.status + progress;
    item.append(label);
    for (const control of ["advance", "complete", "fail"]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = control === "advance" ? "Next step" : control === "complete" ? "Complete" : "Fail";
      button.dataset.devJobControl = control;
      button.disabled = !["queued", "running", "waiting"].includes(job.status);
      button.addEventListener("click", async () => {
        const response = await fetch("/dev/api/jobs/control", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jobId: job.jobId, control }),
        });
        const outcome = await response.json();
        appendLog("simulated job " + job.jobId + " " + control + " -> " + (outcome.job ? outcome.job.status : outcome.code));
        await renderJobs();
      });
      item.append(button);
    }
    return item;
  }));
  const empty = document.querySelector("[data-dev-job-empty]");
  if (empty) empty.hidden = body.jobs.length > 0;
}
window.addEventListener("message", async (event) => {
  const data = event.data;
  if (event.source !== frameElement?.contentWindow || !data || data.kind !== "job.request" || data.nonce !== bridgeNonce) return;
  let outcome;
  try {
    const response = await fetch("/dev/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data.request),
    });
    outcome = await response.json();
  } catch (error) {
    outcome = { status: "refused", code: "JOB_UNAVAILABLE", message: "the dev host did not answer: " + error.message };
  }
  frameElement.contentWindow?.postMessage({ kind: "job-result", nonce: bridgeNonce, requestId: data.requestId, ...outcome }, "*");
  if (data.request?.op === "cancel") {
    appendLog("simulated job " + String(data.request.jobId) + " cancel -> " + (outcome.job ? outcome.job.status : outcome.code));
    void renderJobs();
  }
});
void renderJobs();

/*
 * tokens@1, offered only when the package declared browser tokens, and answered by the dev host's simulated provider.
 * The log names the provider and the outcome; the value goes to the frame and is not written anywhere on this page.
 */
window.addEventListener("message", async (event) => {
  const data = event.data;
  if (event.source !== frameElement?.contentWindow || !data || data.kind !== "token.request" || data.nonce !== bridgeNonce) return;
  let outcome;
  try {
    const response = await fetch("/dev/api/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data.request),
    });
    outcome = await response.json();
  } catch (error) {
    outcome = { status: "refused", code: "TOKEN_UNAVAILABLE", message: "the dev host did not answer: " + error.message };
  }
  frameElement.contentWindow?.postMessage({ kind: "token-result", nonce: bridgeNonce, requestId: data.requestId, ...outcome }, "*");
  appendLog("simulated token " + String(data.request?.provider) + " -> " + (outcome.status === "ok" ? "issued" : outcome.code));
});
`;

/**
 * The in-page script.
 *
 * It collects facts and forwards control changes; every decision is a function in `dev-shell.ts`. Kept small on
 * purpose: logic in a page cannot be tested without a browser, and the checks an author relies on most are the ones
 * most likely to be written as a badge that always passes.
 */
const SHELL_SCRIPT = `
const stateUrl = "/dev/api/state";
let state = await (await fetch(stateUrl)).json();

const width = state.viewportWidths[state.viewport];
document.documentElement.style.setProperty("--frame-width", width + "px");

const log = document.querySelector("[data-dev-log]");
const semantic = document.querySelector("[data-dev-semantic]");
const semanticDropped = document.querySelector("[data-dev-semantic-dropped]");
const semanticDelta = document.querySelector("[data-dev-semantic-delta]");
const semanticContext = document.querySelector("[data-dev-semantic-context]");
const semanticInspectUi = document.querySelector("[data-dev-semantic-inspect-ui]");
const semanticChurn = document.querySelector("[data-dev-semantic-churn]");
const compositionName = document.querySelector("[data-dev-composition-name]");
const compositionPayload = document.querySelector("[data-dev-composition-payload]");
const compositionResult = document.querySelector("[data-dev-composition-result]");
const findings = document.querySelector("[data-dev-findings]");

function appendLog(line) {
  log.textContent = (log.textContent ?? "") + line + "\\n";
}

async function send(action) {
  const response = await fetch("/dev/api/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(action),
  });
  state = await response.json();
  if (action.kind === "service-restart") setTimeout(() => location.reload(), 500);
  else location.reload();
}

for (const button of document.querySelectorAll("[data-dev-action][data-dev-value]")) {
  button.addEventListener("click", () => {
    if (button.tagName === "INPUT") return;
    void send({ kind: button.dataset.devAction, value: button.dataset.devValue });
  });
}
for (const input of document.querySelectorAll("input[data-dev-action]")) {
  input.addEventListener("change", () => {
    void send({ kind: input.dataset.devAction, value: input.dataset.devValue ?? input.checked });
  });
}
for (const select of document.querySelectorAll("select[data-dev-action='service-readiness']")) {
  select.addEventListener("change", () => {
    const reason = [...document.querySelectorAll("[data-dev-reason]")].find((input) => input.dataset.devReason === select.dataset.devValue)?.value ?? "";
    void send({ kind: "service-readiness", capabilityRef: select.dataset.devValue, status: select.value, reason });
  });
}
document.querySelector("[data-dev-action='service-restart']")?.addEventListener("click", () => {
  void send({ kind: "service-restart", value: true });
});
/* The controls are drawn before this script has read the state; a change made before now would go nowhere. */
document.body.dataset.devShellReady = "true";

compositionName?.addEventListener("change", () => {
  const option = compositionName.selectedOptions[0];
  try {
    compositionPayload.value = JSON.stringify(JSON.parse(option?.dataset.example ?? "{}"), null, 2);
    compositionResult.textContent = "";
  } catch {
    compositionResult.textContent = "Không đọc được ví dụ event đã khai báo.";
  }
});
document.querySelector("[data-dev-composition-send]")?.addEventListener("click", async () => {
  try {
    const response = await fetch("/dev/api/composition-event", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nonce: bridgeNonce,
        name: compositionName.value,
        payload: JSON.parse(compositionPayload.value),
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      compositionResult.textContent = "Từ chối event: " + result.problem;
      appendLog("composition event refused: " + result.problem);
      return;
    }
    const values = result.event.values ?? result.event.payload;
    const mode = result.event.values === undefined ? "đã được kiểm tra theo schema khai báo" : "đã được kiểm tra và áp dụng vào graph mô phỏng";
    compositionResult.textContent = "Event " + result.event.name + " " + mode + ":\\n" + JSON.stringify(values);
    appendLog("composition event " + result.event.name + " " + JSON.stringify(result.event.payload));
  } catch (error) {
    compositionResult.textContent = "Payload phải là JSON hợp lệ: " + String(error);
  }
});

/*
 * The frame is sandboxed, so this page cannot read it: the frame is asked for its facts, and the decision about what they
 * mean lives in the CLI's tested code. A frame draws a focus indicator only while it holds the focus, so it is given it.
 */
function askFrame(frame) {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("message", answer);
    };
    const answer = (event) => {
      if (event.source !== frame.contentWindow || event.data?.devAuditFacts === undefined) return;
      done();
      resolve(event.data.devAuditFacts);
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("frame không trả lời"));
    }, 3000);
    window.addEventListener("message", answer);
    frame.focus();
    frame.contentWindow.postMessage({ devAudit: true }, "*");
  });
}

function renderFindings(list) {
  findings.innerHTML = "";
  if (list.length === 0) {
    const item = document.createElement("li");
    item.textContent = "không có phát hiện nào";
    findings.append(item);
    return;
  }
  for (const finding of list) {
    const item = document.createElement("li");
    item.dataset.severity = finding.severity;
    item.textContent = finding.severity + ": " + finding.message;
    findings.append(item);
  }
}

async function audit() {
  const frame = document.querySelector("[data-dev-frame]");
  const focused = document.activeElement;
  try {
    const facts = await askFrame(frame);
    if (focused && focused !== document.body) focused.focus();
    else frame.blur();
    const response = await fetch("/dev/api/a11y", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...facts, declaredTextFallback: frame.title }),
    });
    renderFindings((await response.json()).findings);
  } catch (error) {
    renderFindings([{ severity: "warning", message: "không đọc được frame: " + error.message }]);
  }
}

document.querySelector("[data-dev-action='a11y-audit']")?.addEventListener("click", () => void audit());
/*
 * Once the widget has had time to draw, and not while the author is busy: typing in a control here or anywhere in the
 * frame, whose fields this page cannot see, or having pressed a key or a pointer here already. The audit moves the focus,
 * so a key pressed while it runs would land in the frame. The body says when this is over, run or not.
 */
let authorActed = false;
for (const type of ["keydown", "pointerdown"]) window.addEventListener(type, () => { authorActed = true; }, { capture: true, once: true });
window.addEventListener("load", () => {
  setTimeout(async () => {
    if (!authorActed && !document.activeElement?.matches("input, textarea, select, iframe")) await audit();
    document.body.dataset.devAuditSettled = "true";
  }, 500);
});

/* Reload on change, so an author sees the edit rather than having to remember to refresh. */
const events = new EventSource("/dev/events");
events.addEventListener("reload", () => location.reload());

/*
 * A build that failed leaves the frame on the last version that read as a package. Said beside the frame, in the
 * shell's own chrome, so old code is never mistaken for the files as they are now.
 */
function showBuild(build) {
  let status = document.querySelector("[data-dev-build]");
  if (build === null || build === undefined || build.ok) {
    status?.remove();
    return;
  }
  if (status === null) {
    status = document.createElement("section");
    status.setAttribute("data-dev-build", "");
    status.setAttribute("role", "status");
    status.style.whiteSpace = "pre-line";
    document.querySelector("main")?.prepend(status);
  }
  const lines = build.diagnostics.map((item) => (item.path === undefined ? "" : item.path + ": ") + item.message);
  status.textContent = "Bản dựng mới lỗi — đang hiện bản dựng thành công gần nhất.\\n" + lines.join("\\n");
}
/*
 * The build state is asked for once the stream is open, because a build reported before then was sent to no one. The
 * answer and the stream's events travel on separate connections, in no fixed order. The stream is registered before the
 * answer is served, so any event on it is at least as new as the answer: once one has arrived, the answer is old news
 * and is left unshown. Stream events are always shown, so no clock decides what is current.
 *
 * Each opening is counted, so only the answer to the latest one counts, and only while no event has come since it.
 *
 * The stream opens again when the dev host went away and came back, most likely restarted on the same port. The answer
 * names the process by its bridge nonce. A new process has a new frame address and nonce, and a start build it
 * reported to no one, so the page is reloaded rather than left on the old process's frame looking current. A stream
 * that reopened on the same process, such as one that is still closing, only asks again.
 */
let opens = 0;
let streamedOn = 0;
events.addEventListener("build", (event) => {
  streamedOn = opens;
  showBuild(JSON.parse(event.data));
});
events.addEventListener("open", () => {
  const asked = ++opens;
  void fetch("/dev/api/build")
    .then((response) => response.json())
    .then((body) => {
      if (body.bridgeNonce !== state.bridgeNonce) {
        location.reload();
        return;
      }
      if (asked !== opens) return;
      if (streamedOn !== asked) showBuild(body.build);
      // Said once the answer is handled, shown or not, so a reader of the page can tell the shell is in step.
      document.body.dataset.devBuildSynced = "true";
    })
    .catch(() => undefined);
});

` + BRIDGE_SCRIPT + `/*
 * The live-owner lease, claimed by this window and released before a detached window claims it — the same
 * ordering apps/desktop's shell follows: the shell releases first, so there is never a moment with two owners.
 * Every claim/release here is a real HTTP call into the server's lease store (dev-lease.ts, over the same
 * @clarkcant/core functions the runtime calls), not a local flag.
 */
const liveOwnerText = document.querySelector("[data-dev-live-owner]");
const ownerToken = "shell-" + randomUuid();
const detachChannel = new BroadcastChannel("clark-dev-detach");

async function claimInline() {
  const response = await fetch("/dev/api/live-owner", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerToken, surface: "inline" }),
  });
  const body = await response.json();
  liveOwnerText.textContent = body.ok ? "inline (this window)" : "held by another surface: " + JSON.stringify(body);
}

document.querySelector("[data-dev-detach='true']")?.addEventListener("click", async () => {
  await fetch("/dev/api/live-owner", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerToken }),
  });
  liveOwnerText.textContent = "detached (in a second window)";
  window.open("/detached", "clark-widget-detached", "width=480,height=640");
});

/* The detached window tells us it released and closed; we reclaim inline exactly like the shell does on reattach. */
detachChannel.addEventListener("message", (event) => {
  if (event.data && event.data.kind === "reattached") void claimInline();
});

void claimInline();
`;

/**
 * The detached window's own in-page script: the same bridge as the shell, so the widget starts there too, plus its claim
 * on the lease for its surface and the reattach relay.
 */
const DETACHED_SCRIPT = `
let state = await (await fetch("/dev/api/state")).json();
/* This window shows the widget alone, so what the bridge writes for the shell's panels stays off the page. */
const [log, semantic, semanticDropped, semanticDelta, semanticContext, semanticInspectUi, semanticChurn, compositionResult] =
  Array.from({ length: 8 }, () => document.createElement("pre"));
function appendLog(line) {
  log.textContent = (log.textContent ?? "") + line + "\\n";
}
` + BRIDGE_SCRIPT + `
/* Reload on change, as the shell does, and when the dev host was restarted on the same port. */
const events = new EventSource("/dev/events");
events.addEventListener("reload", () => location.reload());
events.addEventListener("open", () => {
  void fetch("/dev/api/build")
    .then((response) => response.json())
    .then((body) => {
      if (body.bridgeNonce !== state.bridgeNonce) location.reload();
    })
    .catch(() => undefined);
});

/* Kept for this window's session, so a reload renews its claim instead of being refused by its own earlier one. */
const ownerToken = sessionStorage.getItem("clark-dev-detached-owner") ?? "detached-" + randomUuid();
sessionStorage.setItem("clark-dev-detached-owner", ownerToken);
const detachChannel = new BroadcastChannel("clark-dev-detach");

await fetch("/dev/api/live-owner", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ownerToken, surface: "detached" }),
});

document.querySelector("[data-detached-reattach='true']")?.addEventListener("click", async () => {
  await fetch("/dev/api/live-owner", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerToken }),
  });
  detachChannel.postMessage({ kind: "reattached" });
  window.close();
});
`;

/** Where a shell's facts come from, once the choice between a package and the catalog has been made. */
interface ShellSource {
  /** The directory whose files may be served, or `undefined` for a catalog widget, which has no package. */
  root: string | undefined;
  packageId: string;
  definitionId: string;
  fixtures: readonly string[];
  requestedCapabilities: readonly string[];
  serviceCapabilities: readonly string[];
  serviceBindings: readonly ServiceBinding[];
  eventSchemas: Record<string, Record<string, unknown>>;
  entryUrl: string;
  definition: { textFallback: string; semanticDescription: string };
  /** Fixture name to its props, handed to the frame in the handshake. Empty for a catalog widget. */
  fixtureProps: Record<string, Record<string, unknown>>;
  /** Files in `fixtures/files/` the simulated picker offers. Empty for a catalog widget. */
  files: readonly DevFixtureFile[];
  /** The package's resource request and its widget's browser-token declaration. Absent for a catalog widget. */
  resources?: { request: ResourceRequest | undefined; browserTokens: readonly BrowserTokenDeclaration[] };
}

/** The widget-cli package directory, which is Vite's root when the frame is a catalog widget. */

/**
 * The origins the manifest lets the widget reach, read per request so a newly declared origin takes effect on the next
 * reload. A manifest that cannot be read mid-edit declares nothing, which narrows the policy rather than widening it.
 */
function declaredOrigins(root: string): readonly string[] {
  try {
    return readPackage(root).manifest.permissions?.networkOrigins ?? [];
  } catch {
    return [];
  }
}

/**
 * The current definition's state rules, read per write so an edited `stateSchema` applies at once. A definition that
 * cannot be read mid-edit keeps the last rules that could.
 */
function stateRulesReader(root: string | undefined): () => DevStateRules {
  let rules: DevStateRules = {};
  return () => {
    try {
      const definition = root === undefined ? undefined : readPackage(root).facets[0]?.definition;
      if (definition !== undefined) rules = definition;
    } catch {
      // Kept as they were.
    }
    return rules;
  };
}

function packageSource(requested: string): ShellSource {
  const root = resolve(requested);
  const found = statSync(root, { throwIfNoEntry: false });
  if (found === undefined) throw new Error(`there is no folder at ${root}; name the folder of a widget package`);
  if (!found.isDirectory()) throw new Error(`${root} is a file, not a folder; name the folder that holds clarkcant.json`);
  const pkg = readPackage(root);
  const facet = pkg.facets[0];
  if (facet === undefined) {
    throw new Error(
      pkg.problems.length === 0
        ? `no widget facet is declared in ${root}, so there is nothing to develop`
        : `no widget facet can be read from ${root}, so there is nothing to develop:\n${pkg.problems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
  }
  const serviceCapabilities = pkg.manifest.facets.flatMap((item) => item.kind === "tools" ? item.capabilities.map((capability) => capability.ref) : []);
  const jobCapabilities = pkg.manifest.facets.flatMap((item) =>
    item.kind === "tools" ? item.capabilities.filter((capability) => capability.execution?.kind === "job").map((capability) => capability.ref) : []);
  const simulator = readServiceSimulator(root, serviceCapabilities, jobCapabilities);
  const uiFacet = pkg.manifest.facets.find((item) => item.kind === "ui" && item.id === facet.facetId);
  return {
    root,
    packageId: pkg.manifest.id,
    definitionId: facet.facetId,
    fixtures: Object.keys(pkg.fixtures),
    requestedCapabilities: facet.definition.requestedCapabilities,
    serviceCapabilities: simulator.capabilities,
    serviceBindings: simulator.bindings,
    eventSchemas: facet.definition.eventSchemas,
    entryUrl: `/${facet.entryPath}`,
    definition: {
      textFallback: facet.definition.textFallback,
      semanticDescription: facet.definition.semanticDescription,
    },
    fixtureProps: pkg.fixtures,
    files: readFixtureFiles(root).files,
    resources: {
      request: pkg.manifest.resources,
      browserTokens: uiFacet?.kind === "ui" ? (uiFacet.browserTokens?.providers ?? []) : [],
    },
  };
}

function catalogSource(definitionId: string): ShellSource {
  // Resolved through the catalog rather than trusted, so an id the catalog does not have is refused here and not in
  // the browser, where the frame would have to report it.
  const target = catalogTarget({ definitionId, fixtureId: "" });
  if (target === undefined) {
    throw new Error(`${definitionId} is not a definition in the catalog, so there is nothing to develop`);
  }
  return {
    root: undefined,
    packageId: "catalog",
    definitionId: target.entry.definition.id,
    fixtures: target.entry.fixtures.map((fixture) => fixture.id),
    requestedCapabilities: target.entry.definition.requestedCapabilities,
    serviceCapabilities: [],
    serviceBindings: [],
    eventSchemas: target.entry.definition.eventSchemas,
    entryUrl: "/catalog-runtime.html",
    definition: {
      textFallback: target.entry.definition.textFallback,
      semanticDescription: target.entry.definition.semanticDescription,
    },
    // A catalog widget is drawn by the production renderer, not by a bridge-speaking frame, so it has neither.
    fixtureProps: {},
    files: [],
  };
}

/** Listens on this machine only, and says a port that cannot be taken in a sentence the author can act on. */
function listenLocally(server: Server, requested: number): Promise<number> {
  return new Promise((done, failed) => {
    const refused = (error: NodeJS.ErrnoException): void => {
      failed(
        new Error(
          error.code === "EADDRINUSE"
            ? `port ${String(requested)} is already in use; choose another with --port, or leave --port out to pick a free one`
            : `the dev host could not listen on port ${String(requested)}: ${error.message}`,
        ),
      );
    };
    server.once("error", refused);
    server.listen(requested, "127.0.0.1", () => {
      server.removeListener("error", refused);
      const address = server.address();
      done(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
}

export async function startDevHost(options: DevHostOptions): Promise<DevHost> {
  if (options.builtin !== undefined && options.root !== undefined) {
    throw new Error("a dev host takes either a package directory or a builtin definition id, not both");
  }
  if (options.builtin === undefined && options.root === undefined) {
    throw new Error("a dev host needs a package directory, or a builtin definition id");
  }

  const source = options.builtin === undefined ? packageSource(options.root ?? "") : catalogSource(options.builtin);
  const compositionEvents = declaredWidgetEvents(source.definitionId, source.eventSchemas);
  const compositionInputs = declaredCompositionInputs(source.definitionId);
  /*
   * The one discriminator for "this host serves a catalog widget": a package has a directory whose files may be
   * served, and a catalog widget does not, which is also exactly when Vite is needed to serve the frame's module.
   */
  const root = source.root;

  /*
   * Vite serves the catalog frame's module graph from the workspace source, so the preview is the production
   * renderer rather than a copy of it, and there is no build step to forget. It is created only for a catalog
   * widget: a package's frame is its own entry HTML, which this server already knows how to serve.
   */
  let vite: ViteDevServer | undefined;

  const fixtures = source.fixtures;
  const capabilities = source.requestedCapabilities;
  const files = source.files.map((file) => file.name);
  let state = initialState({ fixtures, requestedCapabilities: capabilities, serviceCapabilities: source.serviceCapabilities, files });
  let semanticInspection: SemanticInspection | undefined;
  let semanticPublishTimes: number[] = [];
  const bridgeNonce = randomBytes(16).toString("hex");
  const framePrefix = `/dev/frame/${bridgeNonce}`;
  /*
   * Vite's base: every module the frame imports (`/@fs/`, `/@id/`, `/@vite/`, prebundled dependencies and sources) is
   * served and rewritten under it, and nothing outside it reaches Vite. Without the nonce a website could name a
   * module path itself; with it, only a page this host rendered knows where the modules are.
   */
  const modulePrefix = `/dev/modules/${bridgeNonce}`;
  const ownFramePrefixes = [framePrefix, modulePrefix];
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let vitePromise: Promise<ViteDevServer> | undefined;
  // Read on every pick, so switching the shell's picker control changes what the next pick returns.
  const artifacts = createDevArtifactBroker({ files: source.files, choosePick: () => state.pickFile });
  const jobs = createDevJobBroker();
  const declaredTokens = source.resources?.browserTokens ?? [];
  // Read on every write, so the shell's read-only control changes the next answer.
  const widgetState = createDevStateStore({ rules: stateRulesReader(source.root), readOnly: () => state.readOnly });
  // Read on every request, so the shell's "Provider unavailable" control changes the next answer.
  const tokens = createDevTokenBroker({ declared: declaredTokens, mode: () => state.tokens });
  /*
   * The profile the simulated policy grants, decided by the node's own function. Not granted: no service is started,
   * so every action bound to one is unavailable with the node's sentence, exactly as a degraded package on a node.
   */
  const profileRefusal = (): string | undefined => {
    if (source.resources === undefined) return undefined;
    const grant = simulateResourceGrant({ request: source.resources.request, mode: state.profile });
    return grant.status === "degraded" ? grant.reason : undefined;
  };
  let reloadCount = 0;
  let engine: DevEngine | undefined;
  /*
   * One lease store per dev host process, over the same claimLiveOwner/releaseLiveOwner the runtime calls
   * (dev-lease.ts). A dev host shows one widget instance, so one store, closed with the server.
   */
  const lease = openDevLeaseStore();
  // Typed as the response itself rather than a structural lookalike: a cast here would be a comment about
  // Node's types instead of a fact about this code.
  const clients = new Set<ServerResponse>();
  let restarting = false;
  const finishServiceRestart = (): boolean => {
    if (!restarting) return false;
    if (restartTimer !== undefined) clearTimeout(restartTimer);
    restartTimer = undefined;
    restarting = false;
    state = { ...state, serviceReadiness: Object.fromEntries(source.serviceCapabilities.map((ref) => [ref, readinessForStatus("ready")])) };
    for (const client of clients) client.write("event: reload\ndata: {}\n\n");
    return true;
  };

  const getVite = async (): Promise<ViteDevServer> => {
    if (vite !== undefined) return vite;
    vitePromise ??= createDevModuleServer(server, port, {
      isolatedCache: true,
      base: `${modulePrefix}/`,
      allow: widgetModuleAllowList(),
      // This middleware-only catalog server has no HTML entry to scan. Discovering dependencies from the whole
      // workspace source graph stalls cold-start optimization, so prebundle only React's runtime entry points and the
      // CommonJS highlighter the catalog's renderer imports, which a browser cannot load as it is. An installed CLI
      // serves self-contained bundles that import nothing, so there is nothing to prebundle.
      optimizeDeps: {
        noDiscovery: true,
        include: browserRuntime("dev-frame-runtime").prebundled
          ? []
          : ["react", "react-dom/client", "@clarkcant/conversation-client > highlight.js/lib/common"],
      },
    }).then(
      (created) => {
        vite = created;
        return created;
      },
      (error: unknown) => {
        vitePromise = undefined;
        throw error;
      },
    );
    return vitePromise;
  };

  const server: Server = createServer(async (request, response) => {
    // Every path, the frame's and Vite's included: the shell page, the stream and `/dev/api/*` all lead to the nonce.
    const refusal = refusedRequest(request);
    if (refusal !== undefined) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end(refusal);
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    const framePath = path.startsWith(`${framePrefix}/`) ? path.slice(framePrefix.length) : undefined;

    if (path === "/dev/events") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      response.write(": connected\n\n");
      clients.add(response);
      request.on("close", () => clients.delete(response));
      return;
    }

    if (path === "/dev/api/build") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(
        JSON.stringify({ build: engine?.lastBuild() ?? null, generation: engine?.latest()?.generation ?? null, bridgeNonce }),
      );
      return;
    }

    if (path === "/dev/api/state") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          ...state,
          viewportWidths: { "narrow-320": 320, conversation: 480, compact: 720, expanded: 1024 },
          // A package's frame speaks the bridge and is handed its fixture's props; a catalog frame is drawn directly.
          bridge: root !== undefined,
          bridgeNonce,
          props: source.fixtureProps[state.fixture] ?? {},
          serviceBindings: source.serviceBindings,
          actionAvailability: ((refusal) =>
            refusal === undefined
              ? actionAvailability({ bindings: source.serviceBindings, readiness: state.serviceReadiness, offline: state.offline })
              : source.serviceBindings.map((binding) => ({ actionBindingId: binding.actionBindingId, available: false, reason: refusal })))(
            profileRefusal(),
          ),
          browserTokens: declaredTokens.map((entry) => entry.provider),
          widgetState: widgetState.current(),
        }),
      );
      return;
    }

    if (path === "/dev/api/widget-state" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        // Above the state limit, so an oversized write gets the node's refusal rather than a dropped connection.
        if (body.length > 65_536) request.destroy();
      });
      request.on("end", () => {
        let raw: unknown;
        try {
          raw = JSON.parse(body);
        } catch {
          raw = undefined;
        }
        const parsed = widgetToHostSchema.safeParse(raw);
        const write = parsed.success && parsed.data.kind === "state.update" ? parsed.data : undefined;
        if (write === undefined || write.nonce !== bridgeNonce) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "write must be a valid state.update message" }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify(widgetState.update(write.expectedRevision, write.patch)));
      });
      return;
    }

    if (path === "/dev/api/semantic" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        if (body.length > 32_768) request.destroy();
      });
      request.on("end", () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: false, problems: ["request must be JSON"] }));
          return;
        }
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed) ||
          (parsed as { nonce?: unknown }).nonce !== bridgeNonce
        ) {
          response.writeHead(403, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: false, problems: ["frame nonce did not match this dev host"] }));
          return;
        }
        const result = inspectSemanticProposal({
          definitionId: source.definitionId,
          rawProposal: (parsed as { proposal?: unknown }).proposal,
          ...(semanticInspection === undefined
            ? {}
            : { previous: { doc: semanticInspection.doc, revision: semanticInspection.revision } }),
          revision: (semanticInspection?.revision ?? 0) + 1,
          recentPublishTimes: semanticPublishTimes,
          now: Date.now(),
        });
        if (!result.ok) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify(result));
          return;
        }
        semanticInspection = result.inspection;
        semanticPublishTimes = result.recentPublishTimes;
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify(result.inspection));
      });
      return;
    }

    if (path === "/dev/api/composition-event" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        if (body.length > 8_192) request.destroy();
      });
      request.on("end", () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: false, problem: "request must be JSON" }));
          return;
        }
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed) ||
          (parsed as { nonce?: unknown }).nonce !== bridgeNonce
        ) {
          response.writeHead(403, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: false, problem: "frame nonce did not match this dev host" }));
          return;
        }
        const name = (parsed as { name?: unknown }).name;
        const rawPayload = (parsed as { payload?: unknown }).payload;
        if (typeof name === "string" && declaredCompositionEvents(source.definitionId).some((event) => event.name === name)) {
          const props = root === undefined
            ? catalogTarget({ definitionId: source.definitionId, fixtureId: state.fixture })?.fixture.props
            : source.fixtureProps[state.fixture];
          const result = validateCompositionEvent(source.definitionId, name, rawPayload, props);
          response.writeHead(result.ok ? 200 : 400, { "content-type": "application/json", "cache-control": "no-store" });
          response.end(JSON.stringify(result));
          return;
        }
        const declaredSchema = typeof name === "string" ? source.eventSchemas[name] : undefined;
        if (declaredSchema !== undefined) {
          const validated = validateDeclaredWidgetEvent(declaredSchema, rawPayload);
          const result = validated.ok
            ? { ok: true, event: { name, payload: validated.payload } }
            : { ok: false, problem: validated.problem };
          response.writeHead(result.ok ? 200 : 400, { "content-type": "application/json", "cache-control": "no-store" });
          response.end(JSON.stringify(result));
          return;
        }
        const result = validateCompositionEvent(source.definitionId, name, rawPayload);
        response.writeHead(result.ok ? 200 : 400, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify(result));
      });
      return;
    }

    /*
     * The simulated artifacts@1 broker. `POST` answers one request exactly as a host would answer the frame; `GET`
     * lists what it did, by name and size. Bounded like the other endpoints: one write chunk plus its envelope.
     */
    if (path === "/dev/api/artifacts") {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ events: artifacts.events() }));
        return;
      }
      if (request.method === "POST") {
        let body = "";
        request.on("data", (chunk: unknown) => {
          body += String(chunk);
          if (body.length > 400_000) request.destroy();
        });
        request.on("end", () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(body);
          } catch {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ status: "refused", code: "SCHEMA_INVALID", message: "the request must be JSON" }));
            return;
          }
          void artifacts.handle(parsed).then((outcome) => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(outcome));
          });
        });
        return;
      }
    }

    /*
     * The simulated jobs@1 broker. `POST /dev/api/jobs` answers one frame request as a host would; `GET` lists the held
     * jobs for the shell; `POST /dev/api/jobs/control` is the shell moving a job along. Nothing here runs a service.
     */
    if (path === "/dev/api/jobs" || path === "/dev/api/jobs/control") {
      if (path === "/dev/api/jobs" && request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jobs: jobs.list(), events: jobs.events() }));
        return;
      }
      if (request.method === "POST") {
        let body = "";
        request.on("data", (chunk: unknown) => {
          body += String(chunk);
          if (body.length > 4_096) request.destroy();
        });
        request.on("end", () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(body);
          } catch {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ status: "refused", code: "SCHEMA_INVALID", message: "the request must be JSON" }));
            return;
          }
          const control = parsed as { jobId?: unknown; control?: unknown } | null;
          const outcome = path === "/dev/api/jobs"
            ? jobs.handle(parsed)
            : typeof control?.jobId === "string" && (control.control === "advance" || control.control === "complete" || control.control === "fail")
              ? jobs.control(control.jobId, control.control)
              : { status: "refused", code: "SCHEMA_INVALID", message: "a control is { jobId, control: advance | complete | fail }" };
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(outcome));
        });
        return;
      }
    }

    /*
     * The simulated tokens@1 provider. `POST` answers one frame request as the node would, held to the package's
     * declaration; nothing is asked of a provider, and the value answered is random bytes that open nothing.
     */
    if (path === "/dev/api/tokens" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        if (body.length > 8_192) request.destroy();
      });
      request.on("end", () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = undefined;
        }
        const outcome =
          declaredTokens.length === 0
            ? { status: "refused", code: "EXTENSION_NOT_OFFERED", message: "this package declares no browser tokens, so tokens@1 is not offered" }
            : tokens.handle(parsed);
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify(outcome));
      });
      return;
    }

    if (path === "/dev/api/action" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        // Bounded, because this endpoint is on a local port and an unbounded body is free memory for whoever
        // reaches it.
        if (body.length > 8_192) request.destroy();
      });
      request.on("end", () => {
        let action: DevShellAction | undefined;
        try {
          action = parseShellAction(JSON.parse(body));
        } catch {
          action = undefined;
        }
        // A malformed action leaves the state alone and is reported, rather than resetting the shell.
        if (action === undefined) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "action must be JSON naming a shell control: { kind, value }" }));
          return;
        }
        state = applyShellAction(state, action, { fixtures, capabilities, serviceCapabilities: source.serviceCapabilities, files });
        if (action.kind === "service-restart") {
          if (restartTimer !== undefined) clearTimeout(restartTimer);
          restartTimer = undefined;
          restarting = true;
          if (options.serviceRestart !== "held") restartTimer = setTimeout(finishServiceRestart, 2_000);
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(state));
      });
      return;
    }

    if (path === "/dev/api/service-action" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        if (body.length > 8_192) request.destroy();
      });
      request.on("end", () => {
        let raw: unknown;
        try { raw = JSON.parse(body); }
        catch {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "action must be JSON" }));
          return;
        }
        const parsed = widgetToHostSchema.safeParse(raw);
        const action = parsed.success && parsed.data.kind === "action.invoke" ? parsed.data : undefined;
        if (action === undefined || action.nonce !== bridgeNonce) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "action must be a valid action.invoke message" }));
          return;
        }
        const binding = source.serviceBindings.find((candidate) => candidate.actionBindingId === action.actionBindingId);
        const readiness = binding === undefined ? undefined : state.serviceReadiness[binding.capabilityRef];
        const refusal = profileRefusal();
        const available =
          binding !== undefined && readiness !== undefined && serviceStatus(readiness) === "ready" && !state.offline && refusal === undefined;
        // A binding whose capability runs as a job answers with its JobRef, as a node does; the job is the shell's to move.
        const started = available && binding.job !== undefined
          ? jobs.start({ actionBindingId: binding.actionBindingId, capabilityRef: binding.capabilityRef, job: binding.job })
          : undefined;
        const outcome = !available
          ? { status: "refused", message: state.offline ? "the node is offline" : refusal ?? readiness?.blockedReason ?? "service is unavailable" }
          : binding.job === undefined
            ? binding.outcome
            : started === undefined
              ? { status: "refused", message: "the dev host already holds as many running simulated jobs as it allows" }
              : { status: "accepted", message: "Simulated job started (clark widget dev)", output: started.jobId };
        const answer = actionResult({ nonce: action.nonce, actionBindingId: action.actionBindingId, invocationId: action.invocationId, outcome });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(answer));
      });
      return;
    }

    if (path === "/dev/api/a11y" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: unknown) => {
        body += String(chunk);
        if (body.length > 262_144) request.destroy();
      });
      request.on("end", () => {
        void import("./dev-shell.ts").then(({ auditFrame }) => {
          try {
            const facts = JSON.parse(body) as Parameters<typeof auditFrame>[0];
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ findings: auditFrame(facts, { reducedMotion: state.reducedMotion }) }));
          } catch {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: "facts must be JSON" }));
          }
        });
      });
      return;
    }

    if (path === "/dev/shell.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(SHELL_SCRIPT);
      return;
    }

    if (path === "/dev/detached.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(DETACHED_SCRIPT);
      return;
    }

    // The frame's module scripts are CORS requests from an opaque origin; answer that origin for this frame alone.
    if (isOwnFrameRequest(request, ownFramePrefixes)) {
      response.setHeader("access-control-allow-origin", "null");
      response.setHeader("vary", "Origin");
    }

    if (framePath === "/widget-runtime.js") {
      const runtime = browserRuntime("dev-frame-runtime");
      if (sendPrebundledRuntime(response, runtime.url)) return;
      const moduleServer = await getVite();
      request.url = `${modulePrefix}${runtime.url}`;
      moduleServer.middlewares(request, response, () => {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("widget runtime module not found\n");
      });
      return;
    }

    /*
     * An installed CLI's catalog runtime, under the nonce like the package frame's runtime above: the frame's opaque
     * origin is answered only under the nonce, and a bare `/runtime/` path is one any website can name. A checkout's
     * catalog frame loads its runtime from Vite instead, so there this path names nothing.
     */
    if (framePath === "/catalog-runtime.js" && root === undefined) {
      if (sendPrebundledRuntime(response, browserRuntime("catalog-runtime").url)) return;
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("catalog runtime module not found\n");
      return;
    }

    /*
     * The live-owner lease, read and written for real.
     *
     * `GET` answers with the current claim so a collector (or a test) can observe the handoff without guessing
     * from timing; `POST` claims and `DELETE` releases, both delegating straight to `lease`, which is `dev-lease.ts`
     * over `@clarkcant/core`'s real `claimLiveOwner`/`releaseLiveOwner`.
     */
    if (path === "/dev/api/live-owner") {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ current: lease.current() ?? null }));
        return;
      }
      if (request.method === "POST" || request.method === "DELETE") {
        let body = "";
        request.on("data", (chunk: unknown) => {
          body += String(chunk);
          if (body.length > 4_096) request.destroy();
        });
        request.on("end", () => {
          let parsed: { ownerToken?: unknown; surface?: unknown };
          try {
            parsed = JSON.parse(body) as { ownerToken?: unknown; surface?: unknown };
          } catch {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, refused: "body must be JSON" }));
            return;
          }
          const ownerToken = typeof parsed.ownerToken === "string" ? parsed.ownerToken : "";
          if (ownerToken === "") {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: false, refused: "ownerToken is required" }));
            return;
          }
          if (request.method === "DELETE") {
            const released = lease.release(ownerToken);
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: true, released }));
            return;
          }
          const surface = parsed.surface === "pin" || parsed.surface === "detached" ? parsed.surface : "inline";
          const claimed = lease.claim({ ownerToken, surface });
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(claimed));
        });
        return;
      }
    }

    /*
     * The detached window: the same sandboxed frame, opened by the shell's "Detach" button
     * (`window.open("/detached", ...)`), with its own claim on the lease.
     */
    if (path === "/detached") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        renderDetachedShell({
          definitionId: source.definitionId,
          entryUrl: root === undefined ? source.entryUrl : `${framePrefix}${source.entryUrl}`,
          definition: source.definition,
        }),
      );
      return;
    }

    /*
     * The frame's page for a catalog widget. Generated per request so it carries the fixture the shell is currently
     * showing: the shell reloads the frame on every control change, so the state read here is the state on screen.
     */
    if (path === "/catalog-runtime.html" && root === undefined) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      const runtime = browserRuntime("catalog-runtime");
      response.end(
        catalogFrameHtml(
          { definitionId: source.definitionId, fixtureId: state.fixture },
          runtime.prebundled ? `${framePrefix}/catalog-runtime.js` : `${modulePrefix}${runtime.url}`,
        ),
      );
      return;
    }

    if (path === "/" || path === "/index.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        renderShell(
          {
            packageId: source.packageId,
            definitionId: source.definitionId,
            fixtures,
            requestedCapabilities: capabilities,
            serviceCapabilities: source.serviceCapabilities,
            entryUrl: root === undefined ? source.entryUrl : `${framePrefix}${source.entryUrl}`,
            definition: source.definition,
            compositionEvents,
            compositionInputs,
            ...(root === undefined ? {} : { files }),
            ...(source.resources === undefined
              ? {}
              : { resources: { request: source.resources.request, browserTokenProviders: declaredTokens.map((entry) => entry.provider) } }),
          },
          state,
        ),
      );
      return;
    }

    /*
     * The frame's module graph belongs to Vite, which resolves the workspace's sources the way the app's own build
     * does. Handing the request over rather than answering it is what keeps a catalog preview the production renderer
     * instead of a second implementation of it. Only requests under the nonce prefix are handed over: Vite in
     * middleware mode would serve a bare `/@fs/` path too, and that path is one any website can name.
     */
    if (path.startsWith(`${modulePrefix}/`)) {
      const moduleServer = await getVite();
      moduleServer.middlewares(request, response, () => {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("module not found\n");
      });
      return;
    }

    if (root === undefined) {
      // A catalog widget has no package files to serve; its runtime is served under the nonce, above.
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found\n");
      return;
    }

    /*
     * Package files. Resolved, then checked to be inside the root: a dev server that serves whatever a path
     * resolves to hands out the author's home directory, and it is the ordinary way a local tool becomes a way to
     * read files.
     */
    const packagePath = framePath;
    if (packagePath === undefined) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found\n");
      return;
    }
    const candidate = resolve(join(root, normalize(packagePath)));
    const inside = candidate === root || candidate.startsWith(root + sep);
    if (!inside) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end("refused: that path is outside the package\n");
      return;
    }
    try {
      if (!statSync(candidate).isFile()) throw new Error("not a file");
      const contents = readFileSync(candidate);
      if (candidate === resolve(root, source.entryUrl.slice(1)) && extname(candidate) === ".html") {
        /*
         * The node's own policy, so a widget that works here works where it is installed. Without it the dev host ran
         * what the node refuses: a widget that fetched a file from its own package drew here and failed with "Failed
         * to fetch" once installed, where `connect-src` reaches only the origins the manifest declares. No `<base>`
         * either, which the policy's `base-uri 'none'` would refuse: the frame is already served from the entry's own
         * directory, so relative paths resolve the same without one.
         */
        const nonce = randomBytes(16).toString("hex");
        const html = contents.toString("utf8");
        const runtimeUrl = `${framePrefix}/widget-runtime.js`;
        // A widget may import the node's `/widget-runtime.js`; here that name is this host's copy, under its own prefix.
        const bridge =
          // First, as on a node, so a script that fails before the bridge exists is still reported.
          `${widgetFailureScript(nonce)}\n  ` +
          `<script type="importmap" nonce="${nonce}">${JSON.stringify({ imports: { "/widget-runtime.js": runtimeUrl } })}</script>\n  ` +
          `<script type="module" nonce="${nonce}" src="${runtimeUrl}"></script>`;
        const page = html.replace(/(<script\b[^>]*?\ssrc\s*=\s*["'])\/widget-runtime\.js(?=["'])/gi, `$1${runtimeUrl}`);
        const prepared = /<head\b[^>]*>/i.test(page)
          ? page.replace(/<head\b[^>]*>/i, (head) => `${head}\n  ${bridge}`)
          : `${bridge}\n${page}`;
        response.writeHead(200, {
          "content-type": contentType(candidate),
          "content-security-policy": widgetDocumentPolicy({ frameAncestors: "'self'", nonce, allowedOrigins: declaredOrigins(root) }),
        });
        // The node's guard too, so a widget that needs a nested frame or `document.write` fails here, not after install.
        response.end(guardedDocument(prepared, ` nonce="${nonce}" data-frame-guard`));
      } else {
        response.writeHead(200, { "content-type": contentType(candidate) });
        response.end(contents);
      }
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found\n");
    }
  });

  /*
   * The same engine a conversation's dev session runs on: every change is read as a package, and only one that reads
   * as a new generation reloads the shell. A change that does not read is a failed build the shell shows beside the
   * frame, which keeps the last version that worked rather than loading files that cannot run. A platform without
   * recursive watching still gets a working host; it needs a manual refresh, and the shell is not told a reload happened.
   * Files put back to the bytes of the frame's version build as unchanged, and every reported unchanged build is sent
   * on: after a failure it takes the failure away, and otherwise it says again that the frame is current, which the shell
   * shows as it already does. Sending each one keeps the shell in step with the engine's own last build, with no second
   * copy here of whether the last build failed.
   */
  if (root !== undefined) {
    engine = startDevEngine({
      root,
      watch: options.watchFiles !== false,
      onBuild: (event) => {
        if (event.kind === "generation") {
          reloadCount += 1;
          for (const client of clients) client.write("event: reload\ndata: {}\n\n");
          return;
        }
        for (const client of clients) client.write(`event: build\ndata: ${JSON.stringify(event.build)}\n\n`);
      },
    });
    await engine.ready;
  }

  let port: number;
  try {
    port = await listenLocally(server, options.port ?? 0);
  } catch (error) {
    // Nothing is left watching or open for a host that never started.
    engine?.close();
    lease.close();
    throw error;
  }

  return {
    url: `http://127.0.0.1:${String(port)}/`,
    port,
    state: () => state,
    apply: (action) => {
      state = applyShellAction(state, action, { fixtures, capabilities, serviceCapabilities: source.serviceCapabilities, files });
      return state;
    },
    reloads: () => reloadCount,
    build: () => engine?.lastBuild(),
    rebuild: async () => (engine === undefined ? undefined : (await engine.rebuild("rebuild")).build),
    artifactEvents: () => artifacts.events(),
    jobEvents: () => jobs.events(),
    tokenEvents: () => tokens.events(),
    finishServiceRestart,
    close: async () => {
      engine?.close();
      if (restartTimer !== undefined) clearTimeout(restartTimer);
      for (const client of clients) client.end();
      clients.clear();
      lease.close();
      const activeVite = await vitePromise?.catch(() => undefined);
      await closeDevModuleServer(activeVite);
      await new Promise<void>((done) => {
        server.close(() => done());
        // A shell's stream that reconnected over a kept-alive connection while this closed would hold the server open.
        server.closeAllConnections();
      });
    },
  };
}
