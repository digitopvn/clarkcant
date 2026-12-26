/**
 * The dev host's shell: its state, its accessibility audit, and its markup.
 *
 * The dev host is a browser application, which is why this file is split the way it is. The state model and the
 * accessibility audit are plain functions with no DOM in them, so the behaviour an author relies on — switch the
 * fixture, check 320px, turn on reduced motion, deny a capability, see what the widget published — is testable
 * without a browser. The markup is a thin renderer over that state, and the in-page script only collects facts and
 * forwards actions.
 *
 * That split is not tidiness. A dev host whose logic lived in an inline `<script>` would be verified by nothing at
 * all, and the accessibility checks in particular are the ones most likely to be written as a badge that always
 * says "pass".
 */

import {
  PREVIEW_THEMES,
  applyPreviewAction,
  type PreviewState,
} from "@clarkcant/widget-catalog/preview";
import {
  initialServiceState,
  serviceStatus,
  transitionServiceState,
  type ServiceReadiness,
  type ServiceStatus,
} from "./service-simulator.ts";
import type { DeclaredCompositionEvent } from "./dev-composition.ts";
import { describeSimulatedGrant, simulateResourceGrant, type DevProfileMode, type DevTokenMode } from "./dev-resources.ts";
import type { ResourceRequest } from "@clarkcant/contracts";

export const DEV_VIEWPORTS = ["narrow-320", "conversation", "compact", "expanded"] as const;
export type DevViewport = (typeof DEV_VIEWPORTS)[number];

/**
 * The theme vocabulary is the shared one, not a second copy.
 *
 * The two playgrounds disagreed about nothing here, so keeping a local list was only a way for them to
 * start disagreeing later.
 */
export const DEV_THEMES = PREVIEW_THEMES;
export type DevTheme = (typeof DEV_THEMES)[number];

/** The widths the standard names, with 320 as the floor rather than an afterthought. */
export const VIEWPORT_WIDTHS: Record<DevViewport, number> = {
  "narrow-320": 320,
  conversation: 480,
  compact: 720,
  expanded: 1024,
};

export interface DevShellState {
  fixture: string;
  viewport: DevViewport;
  theme: DevTheme;
  reducedMotion: boolean;
  offline: boolean;
  readOnly: boolean;
  /** Declared capabilities, and what the simulator has decided for each. */
  capabilities: Record<string, "granted" | "denied">;
  /** Simulated service readiness is separate from host capability grants. */
  serviceReadiness: Record<string, ServiceReadiness>;
  /**
   * What the simulated picker answers the widget's next `artifacts.pick` with: a file in `fixtures/files/` by name, or
   * `""` for a person who closes the picker. Both are real paths a widget has to handle, so both are a click away.
   */
  pickFile: string;
  /**
   * Whether the simulated execution policy grants the package's resource profile. Granted by default, as a node with
   * room does; "refused" shows what the package does when its services are not started.
   */
  profile: DevProfileMode;
  /** What the simulated provider answers a declared browser-token request with. */
  tokens: DevTokenMode;
}

export const DEV_SHELL_ACTION_KINDS = [
  "fixture",
  "viewport",
  "theme",
  "reduced-motion",
  "offline",
  "read-only",
  "capability",
  "pick-file",
  "service-readiness",
  "service-restart",
  "resource-profile",
  "browser-token",
] as const;

export interface DevShellAction {
  kind: (typeof DEV_SHELL_ACTION_KINDS)[number];
  value: string | boolean;
  capabilityRef?: string;
  status?: ServiceStatus;
  reason?: string;
}

/**
 * A shell control change as it arrives over HTTP, or `undefined` when it is not one.
 *
 * Checked at the edge because `applyShellAction` trusts its type: an unknown kind matches no case and would hand back
 * no state at all, and the next read of the state would take the dev host down. `value` may be left out, as the
 * service-readiness control does; it then reads as `""`, which no control takes as a choice.
 */
export function parseShellAction(raw: unknown): DevShellAction | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { kind, value, capabilityRef, status, reason } = raw as Record<string, unknown>;
  if (typeof kind !== "string" || !(DEV_SHELL_ACTION_KINDS as readonly string[]).includes(kind)) return undefined;
  if (value !== undefined && typeof value !== "string" && typeof value !== "boolean") return undefined;
  if ([capabilityRef, status, reason].some((field) => field !== undefined && typeof field !== "string")) return undefined;
  return {
    kind: kind as DevShellAction["kind"],
    value: value ?? "",
    ...(capabilityRef === undefined ? {} : { capabilityRef: capabilityRef as string }),
    ...(status === undefined ? {} : { status: status as ServiceStatus }),
    ...(reason === undefined ? {} : { reason: reason as string }),
  };
}

export function initialState(input: {
  fixtures: readonly string[];
  requestedCapabilities: readonly string[];
  serviceCapabilities?: readonly string[];
  /** The names of the package's fixture files, which the simulated picker offers. */
  files?: readonly string[];
}): DevShellState {
  const first = input.fixtures[0] ?? "default";
  return {
    fixture: first,
    viewport: "conversation",
    theme: "system",
    reducedMotion: false,
    offline: false,
    readOnly: false,
    /*
     * Denied by default. A simulator that granted everything would let an author ship a widget that only works
     * when every capability is available, which is the state their users are least likely to be in.
     */
    capabilities: Object.fromEntries(input.requestedCapabilities.map((ref) => [ref, "denied" as const])),
    serviceReadiness: initialServiceState(input.serviceCapabilities ?? []),
    pickFile: input.files?.[0] ?? "",
    profile: "granted",
    tokens: "grant",
  };
}

/**
 * The dev shell's state, seen through the shared preview vocabulary.
 *
 * The viewport is a placeholder because the shared state carries one and the three transitions below
 * do not read it: the dev host keeps its own viewport names and widths on purpose (it previews a
 * standalone package, including a 1024 px desktop size, where the Lab previews conversation widths),
 * and that is the one genuine difference the two playgrounds document rather than hide.
 */
function basePreview(state: DevShellState): PreviewState {
  return {
    fixture: state.fixture,
    viewport: "conversation",
    theme: state.theme,
    reducedMotion: state.reducedMotion,
  };
}

export function applyShellAction(
  state: DevShellState,
  action: DevShellAction,
  known: { fixtures: readonly string[]; capabilities: readonly string[]; serviceCapabilities?: readonly string[]; files?: readonly string[] },
): DevShellState {
  switch (action.kind) {
    case "fixture": {
      // Delegated so "an unknown fixture is ignored rather than selected" has one implementation. A shell
      // that showed an empty widget for a typo would look like the widget's bug.
      const next = applyPreviewAction(
        basePreview(state),
        { kind: "fixture", value: String(action.value) },
        { fixtures: known.fixtures },
      );
      return { ...state, fixture: next.fixture };
    }
    case "theme": {
      const next = applyPreviewAction(
        basePreview(state),
        { kind: "theme", value: String(action.value) },
        { fixtures: known.fixtures },
      );
      return { ...state, theme: next.theme };
    }
    case "reduced-motion": {
      const next = applyPreviewAction(
        basePreview(state),
        { kind: "reduced-motion", value: action.value === true },
        { fixtures: known.fixtures },
      );
      return { ...state, reducedMotion: next.reducedMotion };
    }
    case "viewport":
      return typeof action.value === "string" && (DEV_VIEWPORTS as readonly string[]).includes(action.value)
        ? { ...state, viewport: action.value as DevViewport }
        : state;
    case "offline":
      return { ...state, offline: action.value === true };
    case "service-readiness": {
      if (typeof action.capabilityRef !== "string" || !known.serviceCapabilities?.includes(action.capabilityRef)) return state;
      if (action.status === undefined || !("loading ready blocked unhealthy".split(" ") as string[]).includes(action.status)) return state;
      return {
        ...state,
        serviceReadiness: transitionServiceState(state.serviceReadiness, action.capabilityRef, action.status, action.reason),
      };
    }
    case "service-restart":
      return {
        ...state,
        serviceReadiness: initialServiceState(known.serviceCapabilities ?? []),
      };
    case "read-only":
      return { ...state, readOnly: action.value === true };
    case "capability": {
      const ref = typeof action.value === "string" ? action.value : "";
      // Only capabilities the package declared: the simulator stands in for what the host would broker, and a host
      // does not broker what the manifest never asked for.
      if (!known.capabilities.includes(ref)) return state;
      const current = state.capabilities[ref] ?? "denied";
      return { ...state, capabilities: { ...state.capabilities, [ref]: current === "granted" ? "denied" : "granted" } };
    }
    case "pick-file": {
      // A fixture file the package has, or cancel. A name that is not there is ignored, like an unknown fixture.
      const name = typeof action.value === "string" ? action.value : "";
      return name === "" || (known.files ?? []).includes(name) ? { ...state, pickFile: name } : state;
    }
    case "resource-profile":
      return action.value === "granted" || action.value === "refused" ? { ...state, profile: action.value } : state;
    case "browser-token":
      return action.value === "grant" || action.value === "refuse" ? { ...state, tokens: action.value } : state;
  }
}

/** The attributes the shell carries, so what the switchers did is visible in the markup as well as on screen. */
export function shellAttributes(state: DevShellState): Record<string, string> {
  return {
    "data-dev-fixture": state.fixture,
    "data-dev-viewport": state.viewport,
    "data-dev-width": String(VIEWPORT_WIDTHS[state.viewport]),
    "data-dev-theme": state.theme,
    "data-dev-reduced-motion": String(state.reducedMotion),
    "data-dev-offline": String(state.offline),
    "data-dev-read-only": String(state.readOnly),
    "data-dev-pick-file": state.pickFile,
    "data-dev-profile": state.profile,
    "data-dev-tokens": state.tokens,
  };
}

/* ------------------------------------------------------------------ a11y */

/**
 * What the accessibility audit is told about the rendered frame.
 *
 * Facts rather than a DOM: the audit is a decision about facts, and keeping it that way is what lets the checks be
 * tested. Collecting the facts needs a browser; deciding what they mean does not.
 */
export interface FrameFacts {
  /** Elements a keyboard can reach, in order, with whether the focus ring is visible. */
  tabbable: readonly { name: string; focusVisible: boolean }[];
  /** Interactive elements and their rendered size in CSS pixels. */
  targets: readonly { name: string; width: number; height: number }[];
  /** Images and whether each has a text alternative. */
  images: readonly { src: string; alt: string }[];
  /** Whether the frame's text was rendered over an animated background. */
  textOverMotion: boolean;
  /** Whether anything in the frame animates with a zero duration. */
  zeroDurationAnimation: boolean;
  /** The text alternative the definition declares. */
  declaredTextFallback: string;
  /**
   * What the frame was rendered with, when the collector knows.
   *
   * Optional because a fact nobody collected is not a fact: a check that needs this stays `requires-dev-host`
   * rather than being answered from an assumption about what the browser was doing.
   */
  reducedMotion?: boolean;
  /** Each declared layout, as it actually rendered at a viewport. */
  layouts?: readonly { name: "narrow" | "compact" | "expanded"; viewportWidth: number; rendered: boolean; overflows: boolean }[];
  /** Each declared state the collector asked the frame to show. */
  states?: readonly { name: "loading" | "readOnly" | "serviceBlocked" | "offline"; rendered: boolean }[];
  /**
   * What a real detach/reattach against the dev host's lease store showed, when the collector drove one.
   *
   * Every field here is read back from `openDevLeaseStore` (the same `claimLiveOwner`/`releaseLiveOwner` the
   * runtime calls), not asserted by the collector script — see `evaluateDetach` for what they are checked
   * against.
   */
  detach?: {
    /** The surface holding the lease right after the widget moved into its own window. */
    afterDetach: "inline" | "pin" | "detached" | "none";
    /**
     * Whether the lease was ever observed held by two different owner tokens for this instance at once, across
     * every poll the collector took between detach and reattach. `false` is not "never checked"; the collector
     * that produces this fact polls `current()` at each step of the handoff.
     */
    everDoubleOwned: boolean;
    /** The surface holding the lease after the detached window closed and handed the instance back. */
    afterReattach: "inline" | "pin" | "detached" | "none";
  };
}

export interface A11yFinding {
  id: string;
  severity: "error" | "warning";
  message: string;
}

/**
 * Audit the frame.
 *
 * The checks are the ones this project has rules about, and two of them are here because they are the two a
 * reviewer cannot see: a zero-duration infinite spinner is a bug rather than a reduced-motion implementation, and
 * text over an animated background is unreadable for exactly the people the animation was meant to help.
 */
export function auditFrame(facts: FrameFacts, state: { reducedMotion: boolean }): A11yFinding[] {
  const findings: A11yFinding[] = [];

  const unreachable = facts.tabbable.filter((element) => !element.focusVisible);
  if (unreachable.length > 0) {
    findings.push({
      id: "focus-visible",
      severity: "error",
      message: `focus is not visible on: ${unreachable.map((element) => element.name).join(", ")}`,
    });
  }
  if (facts.tabbable.length === 0) {
    // A frame with nothing focusable is fine only if it has nothing interactive, which the fact set cannot say.
    findings.push({
      id: "no-tab-stops",
      severity: "warning",
      message: "nothing in the frame is reachable by keyboard; confirm it has no interactive elements",
    });
  }

  const small = facts.targets.filter((target) => target.width < 24 || target.height < 24);
  if (small.length > 0) {
    findings.push({
      id: "target-size",
      severity: "error",
      message: `touch targets under 24px: ${small.map((target) => `${target.name} (${String(target.width)}x${String(target.height)})`).join(", ")}`,
    });
  }

  const noAlt = facts.images.filter((image) => image.alt.trim() === "");
  if (noAlt.length > 0) {
    findings.push({
      id: "image-alt",
      severity: "error",
      message: `images without a text alternative: ${noAlt.map((image) => image.src).join(", ")}`,
    });
  }

  if (facts.textOverMotion) {
    findings.push({
      id: "text-over-motion",
      severity: "error",
      message: "text is rendered over an animated background; readability has to win",
    });
  }
  if (facts.zeroDurationAnimation) {
    // The rule is explicit: this is a bug, not a reduced-motion implementation.
    findings.push({
      id: "zero-duration-animation",
      severity: "error",
      message: "an animation has a zero duration; that is a bug rather than reduced motion",
    });
  }
  if (state.reducedMotion && facts.tabbable.length > 0 && facts.tabbable.some((element) => !element.focusVisible)) {
    findings.push({
      id: "reduced-motion-focus",
      severity: "warning",
      message: "reduced motion is on and focus is still not visible",
    });
  }
  if (facts.declaredTextFallback.trim() === "") {
    findings.push({
      id: "text-fallback",
      severity: "error",
      message: "no text fallback is declared, so a reader who cannot see the frame gets nothing",
    });
  }

  return findings;
}

/**
 * Judge a collected detach/reattach fact set.
 *
 * The property that matters is the one in `docs/widgets-and-extensions.md` §6: "a player/call must not mount two
 * live effect owners" — applied to detaching, that means the lease must move to the detached surface and never be
 * held by both surfaces at once, and it must come back to the shell once the detached window is gone. A pass here
 * is not "a window opened"; it is "the lease behaved like a lease with one owner throughout the whole handoff".
 */
export function evaluateDetach(
  detach: NonNullable<FrameFacts["detach"]>,
): { ok: true } | { ok: false; reason: string } {
  if (detach.everDoubleOwned) {
    return { ok: false, reason: "the lease was held by two owners at once during the handoff" };
  }
  if (detach.afterDetach !== "detached") {
    return {
      ok: false,
      reason: `detaching did not move the lease to the detached surface (was ${detach.afterDetach})`,
    };
  }
  if (detach.afterReattach !== "inline") {
    return {
      ok: false,
      reason: `closing the detached window did not hand the lease back to the shell (was ${detach.afterReattach})`,
    };
  }
  return { ok: true };
}

/* ----------------------------------------------------------------- shell */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface ShellInput {
  packageId: string;
  definitionId: string;
  fixtures: readonly string[];
  requestedCapabilities: readonly string[];
  serviceCapabilities?: readonly string[];
  entryUrl: string;
  definition: { textFallback: string; semanticDescription: string };
  compositionEvents?: readonly DeclaredCompositionEvent[];
  compositionInputs?: readonly string[];
  /** Fixture files the simulated picker offers, by name. Absent for a catalog widget, which has no package. */
  files?: readonly string[];
  /**
   * The package's resource request and the providers its UI declared browser tokens from. Absent for a catalog
   * widget, which has no package to ask for either.
   */
  resources?: { request: ResourceRequest | undefined; browserTokenProviders: readonly string[] };
}

/**
 * The shell markup.
 *
 * The in-page script collects facts from the frame and forwards control changes; every decision it might make is a
 * function in this file instead. The frame is sandboxed with an opaque origin and no `allow-same-origin`, which is
 * the same policy the host applies — a dev host that relaxed it would let an author ship something that only works
 * in development.
 */
export function renderShell(input: ShellInput, state: DevShellState): string {
  const attributes = Object.entries(shellAttributes(state))
    .map(([key, value]) => `${key}="${escapeHtml(value)}"`)
    .join(" ");

  const fixtureButtons = input.fixtures
    .map(
      (name) =>
        `<button type="button" data-dev-action="fixture" data-dev-value="${escapeHtml(name)}"` +
        `${state.fixture === name ? ' data-dev-selected="true"' : ""}>${escapeHtml(name)}</button>`,
    )
    .join("\n        ");

  const compositionEvents = input.compositionEvents ?? [];
  const compositionInputs = input.compositionInputs ?? [];
  const compositionEventOptions = compositionEvents
    .map(
      (event) =>
        '<option value="' +
        escapeHtml(event.name) +
        '" data-example="' +
        escapeHtml(JSON.stringify(event.example)) +
        '">' +
        escapeHtml(event.name) +
        " — " +
        escapeHtml(event.fields.join(", ")) +
        "</option>",
    )
    .join("\n          ");
  const compositionEventPanel =
    compositionEvents.length === 0
      ? "<p>Widget này không khai báo composition event nào.</p>"
      : '<label for="dev-composition-name">Event đã khai báo</label>\n' +
        '<select id="dev-composition-name" data-dev-composition-name>' +
        compositionEventOptions +
        '</select>\n<label for="dev-composition-payload">Payload JSON</label>\n' +
        '<textarea id="dev-composition-payload" data-dev-composition-payload rows="4">' +
        escapeHtml(JSON.stringify(compositionEvents[0]?.example ?? {}, null, 2)) +
        '</textarea>\n<button type="button" data-dev-composition-send>Gửi event mô phỏng</button>\n' +
        '<p data-dev-composition-result role="status" aria-live="polite"></p>';
  const compositionInputList =
    compositionInputs.length === 0
      ? "Không khai báo input/feed composition."
      : compositionInputs.map(escapeHtml).join(", ");

  const viewportButtons = DEV_VIEWPORTS.map(
    (name) =>
      `<button type="button" data-dev-action="viewport" data-dev-value="${name}"` +
      `${state.viewport === name ? ' data-dev-selected="true"' : ""}>${name} (${String(VIEWPORT_WIDTHS[name])}px)</button>`,
  ).join("\n        ");

  const themeButtons = DEV_THEMES.map(
    (name) =>
      `<button type="button" data-dev-action="theme" data-dev-value="${name}"` +
      `${state.theme === name ? ' data-dev-selected="true"' : ""}>${name}</button>`,
  ).join("\n        ");

  const toggles = (
    [
      ["reduced-motion", "reduced motion", state.reducedMotion],
      ["offline", "offline", state.offline],
      ["read-only", "read-only", state.readOnly],
    ] as const
  )
    .map(
      ([kind, label, on]) =>
        `<label><input type="checkbox" data-dev-action="${kind}"${on ? " checked" : ""} /> ${label}</label>`,
    )
    .join("\n        ");

  const capabilityRows =
    input.requestedCapabilities.length === 0
      ? "<p>This widget requests no capabilities.</p>"
      : input.requestedCapabilities
          .map((ref) => {
            const granted = state.capabilities[ref] === "granted";
            return (
              `<label><input type="checkbox" data-dev-action="capability" data-dev-value="${escapeHtml(ref)}"` +
              `${granted ? " checked" : ""} /> ${escapeHtml(ref)} — ${granted ? "granted" : "denied"}</label>`
            );
          })
          .join("\n        ");

  const serviceRows = (input.serviceCapabilities ?? []).length === 0
    ? "<p>This package declares no service capabilities.</p>"
    : (input.serviceCapabilities ?? []).map((ref) => {
        const readiness = state.serviceReadiness[ref] ?? initialServiceState([ref])[ref];
        const status = readiness === undefined ? "loading" : serviceStatus(readiness);
        const reason = status === "blocked" || status === "unhealthy" ? readiness?.blockedReason ?? "" : "";
        return `<label>${escapeHtml(ref)}
          <select aria-label="Readiness for ${escapeHtml(ref)}" data-dev-action="service-readiness" data-dev-value="${escapeHtml(ref)}" data-dev-status="${status}">
            ${(["loading", "ready", "blocked", "unhealthy"] as const).map((nextStatus) => `<option value="${nextStatus}"${status === nextStatus ? " selected" : ""}>${nextStatus}</option>`).join("")}
          </select>
          <input aria-label="Reason for ${escapeHtml(ref)}" data-dev-reason="${escapeHtml(ref)}" maxlength="500" value="${escapeHtml(reason)}" placeholder="Reason when blocked or unhealthy" />
          <span data-dev-service-status="${escapeHtml(ref)}">${status}${reason === "" ? "" : `: ${escapeHtml(reason)}`}</span>
        </label>`;
      }).join("\n        ") + `<button type="button" data-dev-action="service-restart">Simulate service restart</button>`;

  const files = input.files ?? [];
  const pickerRows = [
    ...files.map(
      (name) =>
        `<button type="button" data-dev-action="pick-file" data-dev-value="${escapeHtml(name)}"` +
        `${state.pickFile === name ? ' data-dev-selected="true"' : ""}>${escapeHtml(name)}</button>`,
    ),
    `<button type="button" data-dev-action="pick-file" data-dev-value=""` +
      `${state.pickFile === "" ? ' data-dev-selected="true"' : ""}>Cancel</button>`,
  ].join("\n          ");
  const pickerNote =
    files.length === 0
      ? "<p>No fixture files. Put files in <code>fixtures/files/</code> and a pick returns the one chosen here.</p>"
      : "<p>The next pick returns the file chosen here. Exports and attaches are logged, never written to disk.</p>";

  const modeButtons = (kind: DevShellAction["kind"], values: readonly (readonly [string, string])[], current: string): string =>
    values
      .map(
        ([value, label]) =>
          `<button type="button" data-dev-action="${kind}" data-dev-value="${value}"` +
          `${current === value ? ' data-dev-selected="true"' : ""}>${label}</button>`,
      )
      .join("\n          ");
  const resources = input.resources;
  const tokenPanel =
    resources === undefined || resources.browserTokenProviders.length === 0
      ? ""
      : `<section data-dev-browser-tokens>
          <h2>Browser tokens · simulated</h2>
          <p>Declared: ${resources.browserTokenProviders.map((provider) => `<code>${escapeHtml(provider)}</code>`).join(", ")}. A simulated token is random and opens nothing; its value is never logged.</p>
          <div class="row">
          ${modeButtons("browser-token", [["grant", "Provider issues"], ["refuse", "Provider unavailable"]], state.tokens)}
          </div>
        </section>`;
  const resourcePanel =
    resources === undefined
      ? ""
      : `<section data-dev-resources>
          <h2>Resource profile · simulated</h2>
          <p>Requested: <code>${escapeHtml(resources.request?.profile ?? "interactive-light")}</code>${resources.request === undefined ? " (nothing declared)" : ""}</p>
          <div class="row">
          ${modeButtons("resource-profile", [["granted", "Policy grants"], ["refused", "Policy refuses"]], state.profile)}
          </div>
          <p data-dev-resource-grant role="status">${escapeHtml(describeSimulatedGrant(simulateResourceGrant({ request: resources.request, mode: state.profile })))}</p>
        </section>
        ${tokenPanel}`;

  return `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>dev — ${escapeHtml(input.definitionId)}</title>
    <style>
      :root { color-scheme: dark light; --bg: #0b0b0c; --fg: #f4f4f5; --muted: #a1a1aa; --line: #27272a; }
      [data-dev-theme="light"] { --bg: #fafafa; --fg: #18181b; --muted: #52525b; --line: #e4e4e7; }
      * { box-sizing: border-box; }
      body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; }
      header, aside { padding: 12px; border-bottom: 1px solid var(--line); }
      main { display: grid; grid-template-columns: minmax(0, 1fr) 360px; min-height: 100vh; }
      .stage { padding: 16px; }
      .frame-holder { width: var(--frame-width, 480px); max-width: 100%; outline: 1px solid var(--line); }
      iframe { width: 100%; height: 420px; border: 0; background: #fff; display: block; }
      button { background: transparent; color: inherit; border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; cursor: pointer; }
      button[data-dev-selected="true"] { border-color: currentColor; }
      input, select, textarea { color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 4px; }
      textarea { width: 100%; resize: vertical; font: 12px/1.4 ui-monospace, monospace; }
      button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 2px; }
      aside { border-left: 1px solid var(--line); border-bottom: 0; display: grid; gap: 16px; align-content: start; }
      aside section { display: grid; gap: 6px; }
      h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin: 0; }
      pre { margin: 0; padding: 8px; border: 1px solid var(--line); border-radius: 6px; max-height: 180px; overflow: auto; font-size: 12px; }
      .row { display: flex; flex-wrap: wrap; gap: 6px; }
      [data-dev-findings] li { margin-bottom: 4px; }
      [data-dev-findings] li[data-severity="error"] { color: #fca5a5; }
      @media (max-width: 800px) {
        main { grid-template-columns: minmax(0, 1fr); }
        aside { border-left: 0; border-top: 1px solid var(--line); }
      }
    </style>
  </head>
  <body ${attributes}>
    <header>
      <strong>${escapeHtml(input.packageId)}</strong> · <code>${escapeHtml(input.definitionId)}</code>
      <div class="row" style="margin-top: 8px">
        ${fixtureButtons}
      </div>
      <div class="row" style="margin-top: 6px">
        ${viewportButtons}
      </div>
      <div class="row" style="margin-top: 6px">
        ${themeButtons}
      </div>
      <div class="row" style="margin-top: 6px">
        ${toggles}
      </div>
    </header>
    <main>
      <div class="stage">
        <div class="frame-holder">
          <!--
            An opaque origin and no allow-same-origin, the same policy the host applies. A dev host that relaxed it
            would let an author ship a widget that only works in development.
          -->
          <iframe
            data-dev-frame
            title="${escapeHtml(input.definition.textFallback)}"
            sandbox="allow-scripts"
            src="${escapeHtml(input.entryUrl)}"
          ></iframe>
        </div>
        <p data-dev-semantic-description>${escapeHtml(input.definition.semanticDescription)}</p>
      </div>
      <aside>
        <section>
          <h2>Semantic inspector · source: frame</h2>
          <pre data-dev-semantic>chưa publish gì</pre>
          <p data-dev-semantic-dropped aria-live="polite"></p>
          <p data-dev-semantic-churn role="status"></p>
          <h2>Delta</h2>
          <pre data-dev-semantic-delta></pre>
          <h2>Ngữ cảnh lượt tiếp theo</h2>
          <pre data-dev-semantic-context></pre>
          <h2>inspect_ui</h2>
          <pre data-dev-semantic-inspect-ui></pre>
        </section>
        <section>
          <h2>Composition event simulator · mô phỏng</h2>
          <p>Input/feed được chấp nhận: ${compositionInputList}</p>
          <p>Chỉ áp dụng event vào graph kiểm thử cục bộ; không gọi capability.</p>
          ${compositionEventPanel}
        </section>
        <section>
          <h2>Action log</h2>
          <pre data-dev-log></pre>
        </section>
        <section>
          <h2>Service readiness</h2>
          ${serviceRows}
          <p data-dev-service-health>${Object.values(state.serviceReadiness).some((entry) => serviceStatus(entry) === "unhealthy") && Object.values(state.serviceReadiness).some((entry) => serviceStatus(entry) === "ready") ? "degraded" : ""}</p>
        </section>
        <section>
          <h2>Capability simulator</h2>
          ${capabilityRows}
        </section>
        ${resourcePanel}
        <section data-dev-jobs>
          <h2>Simulated jobs</h2>
          <p data-dev-job-empty>A press on a binding with a <code>job</code> in <code>fixtures/dev-host-services.json</code> starts one here. Nothing runs: each step is the fixture's, and every ending says it was simulated.</p>
          <ul data-dev-job-list></ul>
        </section>
        <section data-dev-picker>
          <h2>File picker</h2>
          ${pickerNote}
          <div class="row">
          ${pickerRows}
          </div>
        </section>
        <section>
          <h2>Accessibility</h2>
          <ul data-dev-findings></ul>
          <button type="button" data-dev-action="a11y-audit">Kiểm tra lại</button>
        </section>
        <section>
          <h2>Live owner</h2>
          <p data-dev-live-owner>chưa xác nhận</p>
          <button type="button" data-dev-detach="true">Detach</button>
        </section>
      </aside>
    </main>
    <script type="module" src="/dev/shell.js"></script>
  </body>
</html>
`;
}

/**
 * The detached window's markup.
 *
 * Deliberately the narrowest page this file renders: the same sandboxed frame, and one control — Reattach — which
 * is the only thing `apps/desktop`'s detached window lets a person do to it either. `data-detached-surface` and
 * `data-detached-instance` mirror the attributes the real app's `?detached=1` view exposes
 * (`apps/web/e2e/detach.spec.ts`), so a collector or a person looking at either one is reading the same contract.
 */
export function renderDetachedShell(input: {
  definitionId: string;
  entryUrl: string;
  definition: { textFallback: string };
}): string {
  return `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <title>detached — ${escapeHtml(input.definitionId)}</title>
    <style>
      body { margin: 0; background: #0b0b0c; color: #f4f4f5; font: 14px/1.5 system-ui, sans-serif; }
      header { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; border-bottom: 1px solid #27272a; }
      iframe { width: 100%; height: calc(100vh - 45px); border: 0; background: #fff; display: block; }
      button { background: transparent; color: inherit; border: 1px solid #27272a; border-radius: 6px; padding: 4px 8px; cursor: pointer; }
    </style>
  </head>
  <body data-detached-surface="true" data-detached-instance="${escapeHtml(input.definitionId)}">
    <header>
      <strong>${escapeHtml(input.definitionId)}</strong>
      <button type="button" data-detached-reattach="true">Reattach</button>
    </header>
    <iframe
      data-dev-frame
      title="${escapeHtml(input.definition.textFallback)}"
      sandbox="allow-scripts"
      src="${escapeHtml(input.entryUrl)}"
    ></iframe>
    <script type="module" src="/dev/detached.js"></script>
  </body>
</html>
`;
}
