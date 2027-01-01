import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createRealtimeReceiver,
  REALTIME_LIMITS,
  REALTIME_REQUIRES,
  REALTIME_SOURCES,
  REALTIME_VERSION,
  realtimeFrameSchema,
} from "../src/realtime.ts";

/**
 * The conformance suite of the realtime protocol.
 *
 * `manifest.json` pins every file another implementation imports. A change to the schema, the limits, the sources or a
 * scenario fails here; `UPDATE_REALTIME_CONTRACT=1` rewrites the pins, and doing that is a statement that the change is
 * either compatible or carries a new version.
 */
const root = join(import.meta.dirname, "../fixtures/realtime/v1");
const UPDATE = process.env["UPDATE_REALTIME_CONTRACT"] === "1";
const scenarios = readdirSync(join(root, "scenarios")).sort();
const read = (path: string) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");

function pinned(path: string, current: unknown): void {
  const text = JSON.stringify(current, null, 2) + "\n";
  if (UPDATE) writeFileSync(join(root, path), text);
  expect(read(path)).toBe(text);
}

describe("realtime protocol v1", () => {
  it("matches the published JSON Schema and receiver rules", () => {
    pinned("schema.json", z.toJSONSchema(realtimeFrameSchema));
    pinned("rules.json", { version: REALTIME_VERSION, limits: REALTIME_LIMITS, sources: REALTIME_SOURCES, requires: REALTIME_REQUIRES });
  });

  // Without this, dropping the gate of one type would pass: every type that needs a capability is refused somewhere.
  it("refuses every gated type that was not negotiated in some scenario", () => {
    const refused = new Set(scenarios.flatMap((file) =>
      (JSON.parse(read(`scenarios/${file}`)) as { frames: { frame?: { type?: string }; expect: string }[] }).frames
        .filter((step) => step.expect === "unsupported_capability").map((step) => step.frame?.type)));
    expect(Object.keys(REALTIME_REQUIRES).filter((type) => !refused.has(type))).toEqual([]);
  });

  it("pins every file by digest", () => {
    const files = ["schema.json", "rules.json", ...scenarios.map((name) => `scenarios/${name}`)];
    pinned("manifest.json", {
      protocol: "clark.realtime",
      version: REALTIME_VERSION,
      files: Object.fromEntries(files.map((path) => [path, createHash("sha256").update(read(path)).digest("hex")])),
    });
  });

  it.each(scenarios)("%s", (file) => {
    const scenario = JSON.parse(read(`scenarios/${file}`)) as {
      frames: { frame?: unknown; raw?: string; expect: string }[];
      final?: Record<string, unknown>;
    };
    const receiver = createRealtimeReceiver("s1");
    const verdicts = scenario.frames.map(({ frame, raw }) => receiver.receive(raw ?? JSON.stringify(frame)));
    expect(verdicts).toEqual(scenario.frames.map((step) => step.expect));
    if (scenario.final) expect(receiver.state()).toMatchObject(scenario.final);
  });
});
