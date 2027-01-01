import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { catalogEntry } from "@clarkcant/widget-catalog";

import { runCli } from "../src/cli.ts";
import { createDevArtifactBroker, readFixtureFiles, type DevFixtureFile } from "../src/dev-artifacts.ts";
import { declaredWidgetEvents } from "../src/dev-composition.ts";
import { refusedRequest, startDevHost } from "../src/dev-host.ts";
import { serviceStatus } from "../src/service-simulator.ts";
import {
  DEV_VIEWPORTS,
  applyShellAction,
  auditFrame,
  initialState,
  parseShellAction,
  renderShell,
  shellAttributes,
  type DevShellState,
  type FrameFacts,
} from "../src/dev-shell.ts";

/**
 * The dev host.
 *
 * Two halves, tested differently on purpose. The shell's behaviour — switch the fixture, check 320px, deny a
 * capability, run the accessibility audit — is plain functions, so it is asserted directly and in the same place the
 * page's decisions are made. The server is asserted over HTTP, including the refusal that matters most for a tool
 * that serves a directory: a path outside the package is not served.
 *
 * What is *not* here is the in-page script. It collects facts and forwards actions, and it is the part a browser
 * would have to run; saying so is better than implying the whole host is covered by this file.
 */

const created: string[] = [];

async function tempPackage(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "clark-devhost-"));
  created.push(root);
  expect(await runCli(["widget", "init", root, "--template", "form"])).toBe(0);
  return root;
}

afterEach(() => {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
});

const KNOWN = { fixtures: ["default", "empty", "error", "compact"], capabilities: ["dataset.read@1"] };

describe("the shell's state", () => {
  it("denies every declared capability to begin with", () => {
    const state = initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: KNOWN.capabilities });

    /*
     * Denied, not granted. A simulator that started by granting everything would let an author ship a widget that
     * only works when every capability is available — the state their users are least likely to be in.
     */
    expect(state.capabilities).toEqual({ "dataset.read@1": "denied" });
    expect(state.viewport).toBe("conversation");
    expect(state.fixture).toBe("default");
  });

  it("ignores a fixture that does not exist rather than showing an empty widget", () => {
    const state = initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: [] });

    // A shell that selected a typo'd fixture would look like the widget's bug rather than the typo.
    expect(applyShellAction(state, { kind: "fixture", value: "nope" }, KNOWN).fixture).toBe("default");
    expect(applyShellAction(state, { kind: "fixture", value: "error" }, KNOWN).fixture).toBe("error");
  });

  it("offers 320px as a real viewport, not a note in the docs", () => {
    const state = initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: [] });
    const narrow = applyShellAction(state, { kind: "viewport", value: "narrow-320" }, KNOWN);

    expect(DEV_VIEWPORTS).toContain("narrow-320");
    expect(shellAttributes(narrow)["data-dev-width"]).toBe("320");
  });

  it("ignores a viewport or theme it does not have", () => {
    const state = initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: [] });

    expect(applyShellAction(state, { kind: "viewport", value: "ultrawide" }, KNOWN).viewport).toBe("conversation");
    expect(applyShellAction(state, { kind: "theme", value: "sepia" }, KNOWN).theme).toBe("system");
  });

  it("only simulates capabilities the package declared", () => {
    const state = initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: KNOWN.capabilities });

    // A host does not broker what the manifest never asked for, so neither does the simulator.
    const ignored = applyShellAction(state, { kind: "capability", value: "filesystem.write@1" }, KNOWN);
    expect(ignored.capabilities).toEqual({ "dataset.read@1": "denied" });

    const granted = applyShellAction(state, { kind: "capability", value: "dataset.read@1" }, KNOWN);
    expect(granted.capabilities["dataset.read@1"]).toBe("granted");
    // And it toggles back, because an author checks both paths.
    expect(applyShellAction(granted, { kind: "capability", value: "dataset.read@1" }, KNOWN).capabilities["dataset.read@1"]).toBe("denied");
  });

  it("carries the toggles into the markup as well as onto the screen", () => {
    const state = applyShellAction(
      initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: [] }),
      { kind: "reduced-motion", value: true },
      KNOWN,
    );

    expect(shellAttributes(state)["data-dev-reduced-motion"]).toBe("true");
  });

  it("renders the frame with the host's own sandbox policy", async () => {
    const root = await tempPackage();
    const html = renderShell(
      {
        packageId: "com.example.x",
        definitionId: "com.example.x.main@1",
        fixtures: KNOWN.fixtures,
        requestedCapabilities: KNOWN.capabilities,
        entryUrl: "/widgets/main/index.html",
        definition: { textFallback: "fallback", semanticDescription: "mô tả" },
      },
      initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: KNOWN.capabilities }),
    );

    /*
     * Read the attribute rather than searching the document for the string: the shell explains this policy in a
     * comment, so a substring check would have failed on its own explanation — and would have passed if the
     * attribute were wrong in a way the comment did not mention.
     */
    const sandbox = /sandbox="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(sandbox).toBe("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(html).toContain("data-dev-frame");
    expect(root).toBeTruthy();
  });
});

describe("the accessibility audit", () => {
  const base: FrameFacts = {
    tabbable: [{ name: "Nút", focusVisible: true }],
    targets: [{ name: "Nút", width: 40, height: 32 }],
    images: [{ src: "a.png", alt: "mô tả" }],
    textOverMotion: false,
    zeroDurationAnimation: false,
    declaredTextFallback: "fallback",
  };

  it("passes a frame with nothing to say", () => {
    expect(auditFrame(base, { reducedMotion: false })).toEqual([]);
  });

  it("reports focus that cannot be seen", () => {
    const findings = auditFrame({ ...base, tabbable: [{ name: "Nút", focusVisible: false }] }, { reducedMotion: false });

    expect(findings.map((finding) => finding.id)).toContain("focus-visible");
    expect(findings[0]?.severity).toBe("error");
  });

  it("reports a touch target that is too small, and says how small", () => {
    const findings = auditFrame({ ...base, targets: [{ name: "Nút", width: 16, height: 16 }] }, { reducedMotion: false });
    const finding = findings.find((f) => f.id === "target-size");

    expect(finding).toBeDefined();
    expect(finding?.message).toContain("16x16");
  });

  it("reports an image with no text alternative", () => {
    const findings = auditFrame({ ...base, images: [{ src: "a.png", alt: "  " }] }, { reducedMotion: false });

    expect(findings.map((finding) => finding.id)).toContain("image-alt");
  });

  it("reports text over motion, because readability has to win", () => {
    const findings = auditFrame({ ...base, textOverMotion: true }, { reducedMotion: false });

    expect(findings.map((finding) => finding.id)).toContain("text-over-motion");
  });

  it("treats a zero-duration animation as a bug rather than as reduced motion", () => {
    // The project's rule is explicit about this, and it is the check a reviewer cannot see.
    const findings = auditFrame({ ...base, zeroDurationAnimation: true }, { reducedMotion: true });

    expect(findings.map((finding) => finding.id)).toContain("zero-duration-animation");
  });

  it("reports a missing text fallback, because a reader who cannot see the frame gets nothing", () => {
    const findings = auditFrame({ ...base, declaredTextFallback: "" }, { reducedMotion: false });

    expect(findings.map((finding) => finding.id)).toContain("text-fallback");
  });

  it("warns when nothing is reachable at all rather than calling it clean", () => {
    const findings = auditFrame({ ...base, tabbable: [] }, { reducedMotion: false });
    const finding = findings.find((f) => f.id === "no-tab-stops");

    expect(finding?.severity).toBe("warning");
  });
});

describe("the dev host server", () => {
  async function started(): Promise<{ url: string; root: string; stop: () => Promise<void>; host: Awaited<ReturnType<typeof startDevHost>> }> {
    const root = await tempPackage();
    // Watching is off in tests: the reload path is asserted through the counter, not through the filesystem's
    // timing, which differs per platform.
    const host = await startDevHost({ root, port: 0, watchFiles: false });
    return { url: host.url, root, stop: host.close, host };
  }

  it("serves the shell with the package's fixtures on it", async () => {
    const { url, stop } = await started();
    try {
      const response = await fetch(url);
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain("data-dev-frame");
      expect(html).toContain('data-dev-action="fixture" data-dev-value="empty"');
      expect(html).toContain('data-dev-action="viewport" data-dev-value="narrow-320"');
      expect(html).toContain("Capability simulator");
      expect(html).toContain("Action log");
      expect(html).toContain("Semantic");
    } finally {
      await stop();
    }
  });

  it("keeps the last good build on screen when a change does not read as a package, and says so", async () => {
    const { url, root, stop, host } = await started();
    try {
      const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as { facets: { kind: string; definition?: string }[] };
      const definitionPath = join(root, manifest.facets.find((facet) => facet.kind === "ui")?.definition ?? "");
      const definition = readFileSync(definitionPath, "utf8");
      expect(host.build()?.ok).toBe(true);

      writeFileSync(definitionPath, "{ not json");
      const failed = await host.rebuild();

      // No reload: the frame keeps the version that worked, and the shell is told what failed instead.
      expect(failed?.ok).toBe(false);
      expect(host.reloads()).toBe(0);
      const reported = (await (await fetch(`${url}dev/api/build`)).json()) as { build: { ok: boolean; diagnostics: unknown[] } };
      expect(reported.build.ok).toBe(false);
      expect(reported.build.diagnostics.length).toBeGreaterThan(0);

      writeFileSync(definitionPath, definition);
      writeFileSync(join(root, "fixtures", "touched.json"), "{}");
      const fixed = await host.rebuild();
      expect(fixed?.ok).toBe(true);
      expect(host.reloads()).toBe(1);
    } finally {
      await stop();
    }
  });

  it("takes the failure off the shell when the files are put back to the version on screen", async () => {
    const { url, root, stop, host } = await started();
    const stream = await fetch(`${url}dev/events`, { headers: { accept: "text/event-stream" } });
    const reader = stream.body?.getReader();
    const decoder = new TextDecoder();
    const builds: { ok: boolean }[] = [];
    let buffered = "";
    /** The `build` events the shell is sent, read until there are `count` of them. */
    const readBuilds = async (count: number): Promise<{ ok: boolean }[]> => {
      while (builds.length < count && reader !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`only ${String(builds.length)} build events`)), 2000);
        });
        const chunk = await Promise.race([reader.read(), timeout]).finally(() => clearTimeout(timer));
        if (chunk.done) break;
        buffered += decoder.decode(chunk.value, { stream: true });
        let end = buffered.indexOf("\n\n");
        while (end !== -1) {
          const message = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          const data = /^data: (.*)$/m.exec(message)?.[1];
          if (message.startsWith("event: build") && data !== undefined) builds.push(JSON.parse(data) as { ok: boolean });
          end = buffered.indexOf("\n\n");
        }
      }
      return builds;
    };
    try {
      const manifest = JSON.parse(readFileSync(join(root, "clarkcant.json"), "utf8")) as { facets: { kind: string; definition?: string }[] };
      const definitionPath = join(root, manifest.facets.find((facet) => facet.kind === "ui")?.definition ?? "");
      const definition = readFileSync(definitionPath, "utf8");

      writeFileSync(definitionPath, "{ not json");
      expect((await host.rebuild())?.ok).toBe(false);
      expect((await readBuilds(1)).map((build) => build.ok)).toEqual([false]);

      // The same bytes as the frame's version: no new generation and no reload, but the failure is over.
      writeFileSync(definitionPath, definition);
      expect((await host.rebuild())?.ok).toBe(true);
      expect(host.reloads()).toBe(0);
      expect((await readBuilds(2)).map((build) => build.ok)).toEqual([false, true]);

      // With no failure before it, an unchanged build is sent as well: the shell follows the engine's last build, and
      // a failure the dev host never reported (one released while watching stopped) still gets taken away.
      expect((await host.rebuild())?.ok).toBe(true);
      expect((await readBuilds(3)).map((build) => build.ok)).toEqual([false, true, true]);
    } finally {
      await reader?.cancel();
      await stop();
    }
  });

  it("serves the package's own files", async () => {
    const { url, stop } = await started();
    try {
      const shell = await fetch(url);
      const html = await shell.text();
      const framePath = /<iframe[^>]+src="([^"]+)"/.exec(html)?.[1];
      expect(framePath).toBeDefined();
      const framePathname = new URL(framePath ?? "", url).pathname;
      const framePrefix = framePathname.slice(0, framePathname.indexOf("/widgets/"));
      const fixture = await fetch(`${url}${framePrefix.slice(1)}/fixtures/default.json`);
      expect(fixture.status, `request path: ${new URL("fixtures/default.json", new URL(framePath ?? "", url)).pathname}; frame prefix: ${framePrefix}`).toBe(200);
      expect((await fixture.json()) as unknown).toEqual({ title: "Xin chào" });

      const entry = await fetch(new URL(framePath ?? "", url));
      expect(entry.status).toBe(200);
      expect(await entry.text()).toContain("<!doctype html>");
      expect((await fetch(`${url}widgets/main/index.html`)).status).toBe(404);
    } finally {
      await stop();
    }
  });

  it("serves the entry under the node's own policy, so what works here works once installed", async () => {
    /*
     * The dev host once served the entry with no policy, so a widget that fetched a file from its own package drew
     * here and failed with "Failed to fetch" once placed, where `connect-src` reaches only what the manifest declares.
     */
    const { url, root, stop } = await started();
    try {
      const framePath = /<iframe[^>]+src="([^"]+)"/.exec(await (await fetch(url)).text())?.[1] ?? "";
      const entry = await fetch(new URL(framePath, url));
      const policy = entry.headers.get("content-security-policy") ?? "";
      const nonce = /'nonce-([0-9a-f]+)'/.exec(policy)?.[1];
      expect(nonce).toBeDefined();
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toContain("sandbox allow-scripts");
      expect(policy).toContain("frame-ancestors 'self'");
      const html = await entry.text();
      expect(html).toContain(`nonce="${nonce ?? ""}"`);
      // `base-uri 'none'` would refuse one, and the entry's own URL already resolves its relative paths.
      expect(html).not.toContain("<base");
      // The node's guard against WebRTC and nested frames runs here too, ahead of every other script.
      expect(html.indexOf("<script")).toBe(html.indexOf(`<script nonce="${nonce ?? ""}" data-frame-guard>`));
      // A file next to the entry is served without a document policy, as the node serves it.
      const fixture = await fetch(new URL("../../fixtures/default.json", new URL(framePath, url)));
      expect(fixture.headers.get("content-security-policy")).toBeNull();

      const manifestPath = join(root, "clarkcant.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { permissions: Record<string, unknown> };
      writeFileSync(
        manifestPath,
        JSON.stringify({ ...manifest, permissions: { ...manifest.permissions, networkOrigins: ["https://api.example.com"] } }),
      );
      const declared = await fetch(new URL(framePath, url));
      expect(declared.headers.get("content-security-policy")).toContain("connect-src https://api.example.com");
    } finally {
      await stop();
    }
  });

  it("refuses a path outside the package", async () => {
    const { url, stop } = await started();
    try {
      /*
       * The refusal that matters most for a tool that serves a directory. A dev server that resolves a path without
       * checking it hands out the author's home directory, which is the ordinary way a local tool becomes a way to
       * read files.
       */
      const escaped = await fetch(`${url}../../../etc/passwd`, { redirect: "manual" });
      expect([403, 404]).toContain(escaped.status);
      expect(await escaped.text()).not.toContain("root:");
    } finally {
      await stop();
    }
  });

  it("answers 404 for a file that is not there, rather than the shell", async () => {
    const { url, stop } = await started();
    try {
      const missing = await fetch(`${url}fixtures/nope.json`);
      expect(missing.status).toBe(404);
    } finally {
      await stop();
    }
  });

  it("applies a control change and reports the new state", async () => {
    const { url, stop, host } = await started();
    try {
      const response = await fetch(`${url}dev/api/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "viewport", value: "narrow-320" }),
      });

      expect(response.status).toBe(200);
      expect(host.state().viewport).toBe("narrow-320");
      // The server's own state is the same model the page drives, so the two cannot disagree.
      expect(((await response.json()) as DevShellState).viewport).toBe("narrow-320");
    } finally {
      await stop();
    }
  });

  it("keeps a held service restart loading until it is finished", async () => {
    const host = await startDevHost({ root: `${process.cwd()}/apps/web/e2e/fixtures/notes-service`, port: 0, watchFiles: false, serviceRestart: "held" });
    try {
      expect(host.finishServiceRestart()).toBe(false);
      host.apply({ kind: "service-readiness", capabilityRef: "com.example.notes.add@1", status: "ready", reason: "", value: true });
      const response = await fetch(`${host.url}dev/api/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "service-restart", value: true }),
      });
      expect(response.status).toBe(200);
      const statuses = () => Object.values(host.state().serviceReadiness).map((entry) => serviceStatus(entry));
      expect(statuses().length).toBeGreaterThan(0);
      expect(statuses().every((status) => status === "loading")).toBe(true);

      expect(host.finishServiceRestart()).toBe(true);
      expect(statuses().every((status) => status === "ready")).toBe(true);
      expect(host.finishServiceRestart()).toBe(false);
    } finally {
      await host.close();
    }
  });

  it("refuses a malformed action without resetting the shell", async () => {
    const { url, stop, host } = await started();
    try {
      host.apply({ kind: "viewport", value: "compact" });
      const response = await fetch(`${url}dev/api/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      });

      expect(response.status).toBe(400);
      // The state is left alone: a bad request should not cost the author their setup.
      expect(host.state().viewport).toBe("compact");
    } finally {
      await stop();
    }
  });

  it("refuses JSON that names no shell control, and keeps answering for the state", async () => {
    const { url, stop, host } = await started();
    try {
      host.apply({ kind: "viewport", value: "compact" });
      const bodies = [{}, null, [], { kind: "not-a-control", value: "x" }, { kind: "viewport", value: { nested: true } }, { kind: "fixture", value: "default", reason: 3 }];
      for (const body of bodies) {
        const response = await fetch(`${url}dev/api/action`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        expect(response.status, JSON.stringify(body)).toBe(400);
      }
      // A bad action once left no state behind, and the next read of it took the whole dev host down.
      expect(host.state().viewport).toBe("compact");
      const state = await fetch(`${url}dev/api/state`);
      expect(state.status).toBe(200);
      expect(((await state.json()) as DevShellState).viewport).toBe("compact");
    } finally {
      await stop();
    }
  });

  it("parses a shell control without a value, as the service-readiness control sends it", () => {
    expect(parseShellAction({ kind: "service-readiness", capabilityRef: "x@1", status: "ready", reason: "" })).toEqual({
      kind: "service-readiness",
      value: "",
      capabilityRef: "x@1",
      status: "ready",
      reason: "",
    });
    expect(parseShellAction({ kind: "service-restart", value: true })).toEqual({ kind: "service-restart", value: true });
  });

  it("inspects bounded semantic proposals and refuses a forged frame nonce", async () => {
    const { url, stop } = await started();
    try {
      const state = (await (await fetch(`${url}dev/api/state`)).json()) as { bridgeNonce: string };
      const proposal = {
        summary: "quarterly widget summary ".repeat(16),
        selectedIds: ["row-1"],
        values: { query: "north region ".repeat(18) },
      };
      const accepted = await fetch(`${url}dev/api/semantic`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: state.bridgeNonce, proposal }),
      });
      const inspection = (await accepted.json()) as {
        doc: { summary: string; values: Record<string, unknown>; source: string };
        clippedOrDropped: string[];
        delta: string[];
        contextNote: string;
        inspectUi: string;
      };

      expect(accepted.status).toBe(200);
      expect(inspection.doc.summary).toHaveLength(300);
      expect(inspection.doc.values.query).toHaveLength(200);
      expect(inspection.doc.source).toBe("frame");
      expect(inspection.clippedOrDropped).toEqual(["summary", "values.query (cleaned or clipped)"]);
      expect(inspection.contextNote).toContain(inspection.doc.summary.slice(0, 30));
      expect(inspection.inspectUi).toContain(inspection.doc.summary.slice(0, 30));

      const changed = await fetch(`${url}dev/api/semantic`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: state.bridgeNonce, proposal: { summary: "updated", selectedIds: ["row-2"] } }),
      });
      expect(((await changed.json()) as { delta: string[] }).delta).toContain('summary: "updated"');

      const forged = await fetch(`${url}dev/api/semantic`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: "not-the-frame-nonce", proposal: { summary: "forged" } }),
      });
      expect(forged.status).toBe(403);
    } finally {
      await stop();
    }
  });

  it("simulates only declared composition events with a valid frame nonce", async () => {
    const root = await tempPackage();
    const definitionPath = join(root, "widgets", "main", "widget.json");
    const definition = JSON.parse(readFileSync(definitionPath, "utf8")) as Record<string, unknown>;
    definition.eventSchemas = {
      "demo.changed": {
        type: "object",
        properties: { count: { type: "integer", minimum: 0 } },
        required: ["count"],
        additionalProperties: false,
      },
    };
    writeFileSync(definitionPath, JSON.stringify(definition, null, 2) + "\n");
    const host = await startDevHost({ root, port: 0, watchFiles: false });
    const { url } = host;
    try {
      const state = (await (await fetch(`${url}dev/api/state`)).json()) as { bridgeNonce: string };
      const accepted = await fetch(`${url}dev/api/composition-event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: state.bridgeNonce, name: "demo.changed", payload: { count: 2 } }),
      });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ ok: true, event: { name: "demo.changed", payload: { count: 2 } } });

      const undeclared = await fetch(`${url}dev/api/composition-event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: state.bridgeNonce, name: "not.declared", payload: {} }),
      });
      expect(undeclared.status).toBe(400);
      expect((await undeclared.json() as { problem: string }).problem).toContain("does not declare event");

      const malformed = await fetch(`${url}dev/api/composition-event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: state.bridgeNonce, name: "demo.changed", payload: { count: "invalid" } }),
      });
      expect(malformed.status).toBe(400);

      const forged = await fetch(`${url}dev/api/composition-event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: "not-the-frame-nonce", name: "query.change", payload: { query: "x" } }),
      });
      expect(forged.status).toBe(403);
    } finally {
      await host.close();
    }
  });

  it("runs the audit over facts posted from the page", async () => {
    const { url, stop } = await started();
    try {
      const response = await fetch(`${url}dev/api/a11y`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tabbable: [{ name: "Nút", focusVisible: false }],
          targets: [],
          images: [],
          textOverMotion: false,
          zeroDurationAnimation: false,
          declaredTextFallback: "fallback",
        }),
      });
      const body = (await response.json()) as { findings: { id: string }[] };

      expect(response.status).toBe(200);
      expect(body.findings.map((finding) => finding.id)).toContain("focus-visible");
    } finally {
      await stop();
    }
  });

  it("opens the reload stream", async () => {
    const { url, stop } = await started();
    try {
      const response = await fetch(`${url}dev/events`, { headers: { accept: "text/event-stream" } });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      // The stream is left open by design; closing the reader is what ends it.
      await response.body?.cancel();
    } finally {
      await stop();
    }
  });

  /*
   * DNS rebinding: a website points its own name at 127.0.0.1 and talks to the dev host as a same-origin page. Its
   * requests still name that website in `Host`, which `fetch` cannot forge, so these are sent with `node:http`.
   */
  function raw(
    url: string,
    path: string,
    headers: Record<string, string>,
    method = "GET",
    body?: string,
  ): Promise<{ status: number; text: string }> {
    return new Promise((done, failed) => {
      const sent = httpRequest(new URL(path, url), { method, headers }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          // The stream never ends on its own; its first bytes are enough to know it was opened.
          if (response.headers["content-type"]?.includes("text/event-stream") === true) response.destroy();
        });
        response.on("close", () => done({ status: response.statusCode ?? 0, text }));
      });
      sent.on("error", failed);
      sent.end(body);
    });
  }

  it("refuses every route to a request that names another host, so a rebound page reads and changes nothing", async () => {
    const { url, stop, host } = await started();
    try {
      const nonce = ((await (await fetch(`${url}dev/api/state`)).json()) as { bridgeNonce: string }).bridgeNonce;
      const foreign = { host: `rebind.attacker.test:${String(host.port)}` };
      for (const path of ["/dev/api/state", "/dev/api/build", "/dev/events", "/", `/dev/frame/${nonce}/fixtures/default.json`]) {
        const answer = await raw(url, path, foreign);
        expect(answer.status, path).toBe(403);
        expect(answer.text, path).not.toContain(nonce);
      }
      // Another port on loopback is another server's name, not this one's.
      expect((await raw(url, "/dev/api/state", { host: `127.0.0.1:${String(host.port + 1)}` })).status).toBe(403);

      const action = JSON.stringify({ kind: "viewport", value: "narrow-320" });
      const posted = await raw(url, "/dev/api/action", { ...foreign, "content-type": "application/json" }, "POST", action);
      expect(posted.status).toBe(403);
      expect(host.state().viewport).not.toBe("narrow-320");
    } finally {
      await stop();
    }
  });

  it("answers to each loopback name it listens on", async () => {
    const { url, stop, host } = await started();
    try {
      for (const name of ["127.0.0.1", "localhost", "LocalHost", "[::1]"]) {
        const answer = await raw(url, "/dev/api/state", { host: `${name}:${String(host.port)}` });
        expect(answer.status, name).toBe(200);
      }
      expect((await raw(url, "/dev/events", { host: `localhost:${String(host.port)}` })).status).toBe(200);
    } finally {
      await stop();
    }
  });

  it("refuses a change posted from another origin, and takes one from its own page", async () => {
    const { url, stop, host } = await started();
    try {
      const loopback = { host: `127.0.0.1:${String(host.port)}`, "content-type": "application/json" };
      const action = JSON.stringify({ kind: "viewport", value: "narrow-320" });
      for (const origin of ["https://attacker.test", "null", `http://127.0.0.1:${String(host.port + 1)}`]) {
        const answer = await raw(url, "/dev/api/action", { ...loopback, origin }, "POST", action);
        expect(answer.status, origin).toBe(403);
      }
      expect(host.state().viewport).not.toBe("narrow-320");

      const own = await raw(url, "/dev/api/action", { ...loopback, origin: `http://localhost:${String(host.port)}` }, "POST", action);
      expect(own.status).toBe(200);
      expect(host.state().viewport).toBe("narrow-320");
    } finally {
      await stop();
    }
  });

  it("answers to the bare loopback names on port 80, where a browser leaves the port out", () => {
    const at = (port: number, headers: Record<string, string>, method = "GET") => refusedRequest({ headers, method, socket: { localPort: port } });
    expect(at(80, { host: "127.0.0.1" })).toBeUndefined();
    expect(at(80, { host: "localhost" })).toBeUndefined();
    expect(at(80, { host: "127.0.0.1:80" })).toBeUndefined();
    expect(at(80, { host: "localhost", origin: "http://localhost" }, "POST")).toBeUndefined();
    expect(at(80, { host: "attacker.test" })).toBeDefined();
    expect(at(80, { host: "localhost", origin: "http://attacker.test" }, "POST")).toBeDefined();
    // Any other port still has to be named: a bare name is the default port, which is another server's.
    expect(at(5173, { host: "127.0.0.1" })).toBeDefined();
    expect(at(5173, { host: "127.0.0.1:5173" })).toBeUndefined();
  });

  /*
   * The frame is sandboxed, so its module requests carry `Origin: null`, and so does a website's own sandboxed
   * iframe: the origin cannot tell them apart. The nonce in the path can. Each answer below is what a page that does
   * not know the nonce gets, with the headers a browser's module request carries.
   */
  it("serves Vite's modules only under the frame's nonce, so another website reads no file through them", async () => {
    const { url, stop } = await started();
    try {
      const nonce = ((await (await fetch(`${url}dev/api/state`)).json()) as { bridgeNonce: string }).bridgeNonce;
      const frame = { origin: "null", "sec-fetch-dest": "script" };
      // The frame's own runtime, which also starts Vite: its imports are rewritten under the nonce prefix.
      const runtime = await fetch(`${url}dev/frame/${nonce}/widget-runtime.js`, { headers: frame });
      const code = await runtime.text();
      expect(runtime.status).toBe(200);
      expect(runtime.headers.get("access-control-allow-origin")).toBe("null");
      const imported = [...code.matchAll(/from\s+["'](\/[^"']+)["']/g)].map((match) => match[1] ?? "");
      expect(imported.length).toBeGreaterThan(0);
      for (const path of imported) expect(path.startsWith(`/dev/modules/${nonce}/`), path).toBe(true);
      const dependency = await fetch(new URL(imported[0] ?? "", url), { headers: frame });
      expect(dependency.status).toBe(200);
      expect(dependency.headers.get("access-control-allow-origin")).toBe("null");

      const repository = process.cwd().replaceAll("\\", "/");
      for (const origin of ["https://attacker.test", "null"]) {
        for (const path of [`/@fs/${repository}/pnpm-workspace.yaml`, "/@id/@vite/client", "/@vite/client", "/src/dev-frame-runtime.ts"]) {
          const answer = await fetch(new URL(path, url), { headers: { origin, "sec-fetch-dest": "script" } });
          const body = await answer.text();
          expect(answer.headers.get("access-control-allow-origin"), `${origin} ${path}`).toBeNull();
          expect(answer.status, `${origin} ${path}`).not.toBe(200);
          expect(body, `${origin} ${path}`).not.toContain("wsToken");
        }
      }

      // Under the nonce, Vite still reads only what a frame imports: the workspace packages, not the repository.
      const outside = await fetch(new URL(`/dev/modules/${nonce}/@fs/${repository}/AGENTS.md`, url), { headers: frame });
      expect(outside.status).toBe(403);
    } finally {
      await stop();
    }
  });

  it("refuses to start for a directory that is not a widget package", async () => {
    const empty = mkdtempSync(join(tmpdir(), "clark-devhost-empty-"));
    created.push(empty);

    // Named, so an author who ran it in the wrong directory is told which directory was wrong.
    await expect(startDevHost({ root: empty, port: 0, watchFiles: false })).rejects.toThrow(/no widget facet/);
  });
});

describe("the dev host serving a catalog widget", () => {
  async function started(builtin: string): Promise<{ url: string; stop: () => Promise<void> }> {
    // No package directory is read, because a catalog widget has none: this is the whole reason the option exists.
    const host = await startDevHost({ builtin, port: 0, watchFiles: false });
    return { url: host.url, stop: host.close };
  }

  it("serves the same shell, naming a catalog widget instead of a package", async () => {
    const { url, stop } = await started("canvas.line@1");
    try {
      const response = await fetch(url);
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain("canvas.line@1");
      // The same surface, so the same frame policy: a builtin preview is not given a weaker sandbox.
      expect(html).toContain('sandbox="allow-scripts"');
      expect(html).toContain('src="/catalog-runtime.html"');
    } finally {
      await stop();
    }
  });

  it("offers the entry's own fixtures, so the fixture control is not decorative", async () => {
    const { url, stop } = await started("canvas.line@1");
    try {
      const html = await (await fetch(url)).text();
      const first = catalogEntry("canvas.line@1")?.fixtures[0]?.id;

      expect(first).toBeDefined();
      expect(html).toContain(`data-dev-action="fixture" data-dev-value="${String(first)}"`);
    } finally {
      await stop();
    }
  });

  it.each(["canvas.gallery@1", "canvas.carousel@1"])("bounds the simulated picture selection by the %s fixture", async (builtin) => {
    const { url, stop } = await started(builtin);
    try {
      const state = await (await fetch(`${url}dev/api/state`)).json() as { bridgeNonce: string; fixture: string };
      const refs = catalogEntry(builtin)?.fixtures.find(({ id }) => id === state.fixture)?.props.imageRefs;
      if (!Array.isArray(refs)) throw new Error("expected a picture fixture");
      const example = declaredWidgetEvents(builtin, {}).find(({ name }) => name === "media.select")?.example;
      expect(example).toEqual({ selectedIndex: 0 });
      const simulate = (payload: unknown) => fetch(`${url}dev/api/composition-event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: state.bridgeNonce, name: "media.select", payload }),
      });
      expect((await simulate(example)).status).toBe(200);
      expect((await simulate({ selectedIndex: refs.length })).status).toBe(400);
    } finally {
      await stop();
    }
  });

  it("hands the frame the fixture the shell is showing", async () => {
    const host = await startDevHost({ builtin: "canvas.line@1", port: 0, watchFiles: false });
    try {
      const before = await (await fetch(`${host.url}catalog-runtime.html`)).text();
      const other = catalogEntry("canvas.line@1")?.fixtures[1]?.id;
      expect(other, "this test needs an entry with more than one fixture").toBeDefined();
      if (other === undefined) return;

      host.apply({ kind: "fixture", value: other });
      const after = await (await fetch(`${host.url}catalog-runtime.html`)).text();

      // The page carries the state on screen rather than a default, so changing the control changes what is drawn.
      expect(before).not.toBe(after);
      expect(after).toContain(`"fixtureId":"${other}"`);
    } finally {
      await host.close();
    }
  });

  it("serves the runtime module Vite builds from the workspace source", async () => {
    const { url, stop } = await started("canvas.note@1");
    try {
      // The module the frame loads. Serving it is what makes the preview the production renderer rather than a
      // second implementation of it, so this is the assertion the option rests on. `Sec-Fetch-Dest` is what a
      // browser's own module request carries and a bare fetch does not, and Vite answers only the former.
      const page = await (await fetch(`${url}catalog-runtime.html`)).text();
      const moduleUrl = /<script type="module" src="([^"]+)"><\/script>/.exec(page)?.[1] ?? "";
      expect(moduleUrl).toMatch(/^\/dev\/modules\/[0-9a-f]{32}\/src\/catalog-runtime\.tsx$/);
      const response = await fetch(new URL(moduleUrl, url), { headers: { origin: "null", "sec-fetch-dest": "script" } });
      const code = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("javascript");
      expect(response.headers.get("access-control-allow-origin")).toBe("null");
      expect(code).toContain("WidgetPreview");
    } finally {
      await stop();
    }
  });

  it("hands Vite no module path without the frame's nonce, so another website reads no source", async () => {
    const { url, stop } = await started("canvas.note@1");
    try {
      const repository = process.cwd().replaceAll("\\", "/");
      for (const origin of ["https://attacker.test", "null"]) {
        for (const path of ["/src/catalog-runtime.tsx", `/@fs/${repository}/pnpm-workspace.yaml`, "/@vite/client"]) {
          const answer = await fetch(new URL(path, url), { headers: { origin, "sec-fetch-dest": "script" } });
          await answer.text();
          expect(answer.headers.get("access-control-allow-origin"), `${origin} ${path}`).toBeNull();
          expect(answer.status, `${origin} ${path}`).toBe(404);
        }
      }
    } finally {
      await stop();
    }
  });

  it("answers no opaque origin on the bare runtime path, which any website can name", async () => {
    const { url, stop } = await started("canvas.note@1");
    try {
      for (const path of ["/runtime/catalog-runtime.js", "/runtime/dev-frame-runtime.js"]) {
        const answer = await fetch(new URL(path, url), { headers: { origin: "null", "sec-fetch-dest": "script" } });
        await answer.text();
        expect(answer.headers.get("access-control-allow-origin"), path).toBeNull();
        expect(answer.status, path).toBe(404);
      }
    } finally {
      await stop();
    }
  });

  it("refuses an id the catalog does not have, by name", async () => {
    await expect(startDevHost({ builtin: "canvas.nope@1", port: 0, watchFiles: false })).rejects.toThrow(
      /canvas\.nope@1 is not a definition in the catalog/,
    );
  });

  it("refuses to be given both a package and a catalog widget", async () => {
    await expect(
      startDevHost({ root: process.cwd(), builtin: "canvas.note@1", port: 0, watchFiles: false }),
    ).rejects.toThrow(/not both/);
  });
});

describe("the simulated file picker", () => {
  const encoder = new TextEncoder();
  const NOTES: DevFixtureFile = { name: "ghi-chu.txt", mimeType: "text/plain", bytes: encoder.encode("xin chào") };
  // Larger than one read, so a reader has to come back for the rest.
  const BIG: DevFixtureFile = { name: "lon.csv", mimeType: "text/csv", bytes: new Uint8Array(262_144 + 10).fill(97) };

  function broker(choice: { current: string }) {
    return createDevArtifactBroker({ files: [NOTES, BIG], choosePick: () => choice.current });
  }

  it("returns the fixture file the shell chose, by name and digest, and nothing about where it is", async () => {
    const choice = { current: "ghi-chu.txt" };
    const outcome = await broker(choice).handle({ op: "pick", accept: ["text/*"] });

    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(outcome.ref).toMatchObject({ v: 1, kind: "external", name: "ghi-chu.txt", mimeType: "text/plain", sizeBytes: 9 });
    expect(outcome.ref?.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    // The ref carries the bare name; the directory it was read from appears nowhere in the answer.
    expect(JSON.stringify(outcome)).not.toContain("fixtures");
  });

  it("answers a closed picker as cancelled, and a type the widget did not ask for as refused", async () => {
    const choice = { current: "" };
    const simulated = broker(choice);

    expect(await simulated.handle({ op: "pick", accept: [] })).toMatchObject({ status: "cancelled" });
    choice.current = "ghi-chu.txt";
    expect(await simulated.handle({ op: "pick", accept: ["image/*"] })).toMatchObject({
      status: "refused",
      code: "ARTIFACT_TYPE_NOT_ACCEPTED",
    });
  });

  it("streams a file larger than one chunk in bounded reads", async () => {
    const choice = { current: "lon.csv" };
    const simulated = broker(choice);
    const picked = await simulated.handle({ op: "pick", accept: ["text/csv"] });
    const artifactId = picked.status === "ok" ? (picked.ref?.artifactId ?? "") : "";

    const first = await simulated.handle({ op: "read", artifactId, offset: 0, length: 262_144 });
    const second = await simulated.handle({ op: "read", artifactId, offset: 262_144, length: 262_144 });

    expect(first).toMatchObject({ status: "ok", eof: false });
    expect(second).toMatchObject({ status: "ok", eof: true });
    const bytes = (outcome: typeof first) => (outcome.status === "ok" ? Buffer.from(outcome.chunkBase64 ?? "", "base64").byteLength : -1);
    expect(bytes(first)).toBe(262_144);
    expect(bytes(second)).toBe(10);
    // A read longer than one chunk is refused rather than served.
    expect(await simulated.handle({ op: "read", artifactId, offset: 0, length: 262_145 })).toMatchObject({ status: "refused" });
  });

  it("writes in order, finalizes, then saves and attaches — and refuses each step taken out of order", async () => {
    const simulated = broker({ current: "" });
    const created = await simulated.handle({ op: "create", mimeType: "text/plain", name: "bao-cao.txt" });
    const artifactId = created.status === "ok" ? (created.ref?.artifactId ?? "") : "";

    expect(await simulated.handle({ op: "export", artifactId, suggestedName: "bao-cao.txt" })).toMatchObject({
      code: "ARTIFACT_NOT_FINALIZED",
    });
    expect(await simulated.handle({ op: "write", artifactId, offset: 0, chunkBase64: "YWJj" })).toMatchObject({ status: "ok" });
    expect(await simulated.handle({ op: "write", artifactId, offset: 0, chunkBase64: "YWJj" })).toMatchObject({
      code: "ARTIFACT_OFFSET_MISMATCH",
    });
    expect(await simulated.handle({ op: "finalize", artifactId })).toMatchObject({ status: "ok", ref: { kind: "finalized", sizeBytes: 3 } });
    expect(await simulated.handle({ op: "write", artifactId, offset: 3, chunkBase64: "YWJj" })).toMatchObject({
      code: "ARTIFACT_NOT_WRITABLE",
    });
    expect(await simulated.handle({ op: "export", artifactId, suggestedName: "ban-sao.txt" })).toMatchObject({ status: "ok" });
    // A proposed name is logged as the node would store it: sanitized, with the bytes' type's extension.
    expect(await simulated.handle({ op: "attach", artifactId, name: "../tom tat.exe" })).toMatchObject({ status: "ok" });
    // As on a node, the first attach decides the name: a later one, with or without a proposal, keeps it.
    expect(await simulated.handle({ op: "attach", artifactId })).toMatchObject({ status: "ok" });
    expect(await simulated.handle({ op: "attach", artifactId, name: "khac.txt" })).toMatchObject({ status: "ok" });

    expect(simulated.events().map((event) => `${event.op} ${event.name}`)).toEqual([
      "create bao-cao.txt",
      "finalize bao-cao.txt",
      "export ban-sao.txt",
      "attach tom tat.txt",
      "attach tom tat.txt",
      "attach tom tat.txt",
    ]);
  });

  it("attaches without a proposal under the artifact's own name, sanitized as a node does", async () => {
    const simulated = broker({ current: "" });
    const created = await simulated.handle({ op: "create", mimeType: "text/plain", name: "hoa​don.exe" });
    const artifactId = created.status === "ok" ? (created.ref?.artifactId ?? "") : "";
    await simulated.handle({ op: "write", artifactId, offset: 0, chunkBase64: "YWJj" });
    await simulated.handle({ op: "finalize", artifactId });

    expect(await simulated.handle({ op: "attach", artifactId })).toMatchObject({ status: "ok" });
    expect(simulated.events().at(-1)).toMatchObject({ op: "attach", name: "hoadon.txt" });
  });

  it("discards a file the widget made, and refuses one the person chose, as the node does", async () => {
    const simulated = broker({ current: "ghi-chu.txt" });
    const created = await simulated.handle({ op: "create", mimeType: "text/plain", name: "nhap.txt" });
    const createdId = created.status === "ok" ? (created.ref?.artifactId ?? "") : "";
    const picked = await simulated.handle({ op: "pick", accept: ["text/plain"] });
    const pickedId = picked.status === "ok" ? (picked.ref?.artifactId ?? "") : "";

    expect(await simulated.handle({ op: "discard", artifactId: createdId })).toEqual({ status: "ok" });
    expect(await simulated.handle({ op: "read", artifactId: createdId, offset: 0, length: 1 })).toMatchObject({ code: "ARTIFACT_NOT_FOUND" });
    expect(await simulated.handle({ op: "discard", artifactId: pickedId })).toMatchObject({ code: "ARTIFACT_NOT_CREATOR" });
    // The refused discard is not recorded: only what the dev host did.
    expect(simulated.events().map((event) => event.op)).toEqual(["create", "pick", "discard"]);
  });

  it("holds a widget to its share of the node's space, so a widget that never discards is caught while developing", async () => {
    const quarterMiB = Buffer.alloc(262_144, 97).toString("base64");
    const simulated = broker({ current: "" });
    const created = await simulated.handle({ op: "create", mimeType: "text/plain" });
    const artifactId = created.status === "ok" ? (created.ref?.artifactId ?? "") : "";

    // 25 MiB per file, so the share is reached across several files.
    let refusal: Awaited<ReturnType<typeof simulated.handle>> | undefined;
    let current = artifactId;
    let offset = 0;
    for (let written = 0; written < 520 && refusal === undefined; written += 1) {
      if (offset + 262_144 > 26_214_400) {
        const next = await simulated.handle({ op: "create", mimeType: "text/plain" });
        current = next.status === "ok" ? (next.ref?.artifactId ?? "") : "";
        offset = 0;
      }
      const outcome = await simulated.handle({ op: "write", artifactId: current, offset, chunkBase64: quarterMiB });
      if (outcome.status === "refused") refusal = outcome;
      else offset += 262_144;
    }

    expect(refusal).toMatchObject({ code: "ARTIFACT_INSTANCE_QUOTA_EXCEEDED" });
  });

  it("refuses a type no node holds and an id it never minted", async () => {
    const simulated = broker({ current: "" });

    expect(await simulated.handle({ op: "create", mimeType: "application/x-msdownload" })).toMatchObject({
      code: "ARTIFACT_TYPE_UNSUPPORTED",
    });
    expect(await simulated.handle({ op: "read", artifactId: "art_someone_else", offset: 0, length: 1 })).toMatchObject({
      code: "ARTIFACT_NOT_FOUND",
    });
    expect(await simulated.handle({ op: "pick", accept: ["../etc"] })).toMatchObject({ code: "SCHEMA_INVALID" });
  });

  it("offers only files a node would hold, and says why the others were skipped", async () => {
    const root = await tempPackage();
    mkdirSync(join(root, "fixtures", "files"));
    writeFileSync(join(root, "fixtures", "files", "ghi-chu.txt"), "xin chào");
    writeFileSync(join(root, "fixtures", "files", "setup.exe"), "MZ");

    const read = readFixtureFiles(root);

    expect(read.files.map((file) => file.name)).toEqual(["ghi-chu.txt"]);
    expect(read.skipped).toEqual(["setup.exe: not a type a node holds"]);
  });

  it("switches the next pick between fixture files and Cancel, and ignores a file that is not there", () => {
    const known = { ...KNOWN, files: ["ghi-chu.txt", "lon.csv"] };
    const state = initialState({ fixtures: KNOWN.fixtures, requestedCapabilities: [], files: known.files });

    expect(state.pickFile).toBe("ghi-chu.txt");
    expect(applyShellAction(state, { kind: "pick-file", value: "lon.csv" }, known).pickFile).toBe("lon.csv");
    expect(applyShellAction(state, { kind: "pick-file", value: "" }, known).pickFile).toBe("");
    expect(applyShellAction(state, { kind: "pick-file", value: "C:/secrets.txt" }, known).pickFile).toBe("ghi-chu.txt");
  });

  it("answers the frame's pick through the dev host, from the package's fixture files", async () => {
    const root = await tempPackage();
    mkdirSync(join(root, "fixtures", "files"));
    writeFileSync(join(root, "fixtures", "files", "ghi-chu.txt"), "xin chào");
    const host = await startDevHost({ root, port: 0, watchFiles: false });
    try {
      const shell = await (await fetch(host.url)).text();
      expect(shell).toContain('data-dev-action="pick-file" data-dev-value="ghi-chu.txt"');

      host.apply({ kind: "fixture", value: "default" });
      const state = (await (await fetch(`${host.url}dev/api/state`)).json()) as { bridge: boolean; props: unknown };
      // A package's frame is handed the props of the fixture on screen in the handshake the shell sends.
      expect(state.bridge).toBe(true);
      expect(state.props).toEqual({ title: "Xin chào" });

      const response = await fetch(`${host.url}dev/api/artifacts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "pick", accept: ["text/plain"] }),
      });
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(JSON.parse(text)).toMatchObject({ status: "ok", ref: { name: "ghi-chu.txt", kind: "external" } });
      expect(text).not.toContain(root);
      expect(host.artifactEvents()).toEqual([{ op: "pick", name: "ghi-chu.txt", sizeBytes: 9 }]);

      host.apply({ kind: "pick-file", value: "" });
      const cancelled = await fetch(`${host.url}dev/api/artifacts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "pick", accept: [] }),
      });
      expect(await cancelled.json()).toMatchObject({ status: "cancelled" });
    } finally {
      await host.close();
    }
  });
});
