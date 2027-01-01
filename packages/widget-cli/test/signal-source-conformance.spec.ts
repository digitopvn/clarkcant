import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { runConformance } from "../src/conformance.ts";

let root: string;
afterEach(() => removeTestDirectory(root));

/** A package of signal sources alone, as `clark widget validate` reads it. */
function pkg(ingress: string, document: unknown, origins?: readonly { origin: string; purpose: string }[]): ReturnType<typeof runConformance> {
  root = mkdtempSync(join(tmpdir(), "clarkcant-signal-conformance-"));
  mkdirSync(join(root, "signals"));
  writeFileSync(join(root, "clarkcant.json"), JSON.stringify({
    schemaVersion: 2,
    id: "com.example.alerts",
    version: "1.0.0",
    displayName: "Alerts",
    description: "Alerts from a monitoring system.",
    hostApi: { min: 1, max: 1 },
    facets: [{ kind: "signal-source", id: "monitor", entry: "signals/monitor.json", isolation: "declarative", ingress, ...(origins === undefined ? {} : { origins }) }],
    requestedCapabilities: [],
    permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
    platforms: ["linux-x64"],
  }));
  writeFileSync(join(root, "signals", "monitor.json"), JSON.stringify(document));
  return runConformance(root);
}

const DOCUMENT = {
  schemaVersion: 1,
  verify: { scheme: "hmac-sha256", header: "X-Signature-256" },
  event: { id: "id", name: "event", events: ["raised"], payload: { level: "level" } },
};

describe("conformance of a signal source", () => {
  it("passes a source the node can host", () => {
    expect(pkg("webhook", DOCUMENT).ok).toBe(true);
  });

  it("passes a polled source only when its address is on an origin the facet names", () => {
    const polled = { schemaVersion: 1, poll: { url: "https://api.example.com/alerts" }, event: DOCUMENT.event };
    expect(pkg("poll", polled, [{ origin: "https://api.example.com", purpose: "Read alerts." }]).ok).toBe(true);
    expect(pkg("poll", polled, [{ origin: "https://other.example.com", purpose: "Read alerts." }]).ok).toBe(false);
  });

  it("fails an ingress mode no node hosts, and a document that reads nothing it declares", () => {
    const streamed = pkg("stream", DOCUMENT);
    expect(streamed.ok).toBe(false);
    expect(streamed.checks.map((check) => check.detail).join(" ")).toContain("does not host stream");
    expect(pkg("poll", DOCUMENT).ok).toBe(false);
    expect(pkg("webhook", { ...DOCUMENT, event: { ...DOCUMENT.event, payload: { level: "__a.b c" } } }).ok).toBe(false);
  });
});
