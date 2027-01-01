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
const texts = readdirSync(join(root, "text")).sort();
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
    const files = ["schema.json", "rules.json", ...scenarios.map((name) => `scenarios/${name}`), ...texts.map((name) => `text/${name}`)];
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

  // The reading an implementation applies to what its provider heard or translated, spelled out by these verdicts.
  it.each(texts)("%s", (file) => {
    const fixture = JSON.parse(read(`text/${file}`)) as {
      check: "exact-terms" | "no-substitution" | "numbers-and-negation";
      rules?: { negators: string[] };
      cases: { said: string; candidate: string; keep?: string[]; never?: string[]; expect: "pass" | "fail" }[];
    };
    // A token keeps the punctuation inside it (`App.tsx`, `verify:full`) and drops what only ends a sentence.
    const tokens = (text: string) => text.normalize("NFC").split(/\s+/u).map((token) => token.replace(/^[("“]+|[)"”.,;:!?]+$/gu, ""));
    const numbers = (text: string) => (text.match(/\d+/gu) ?? []).sort();
    const negated = (text: string) => tokens(text.toLowerCase()).some((token) => fixture.rules?.negators.includes(token) === true);
    for (const { said, candidate, keep = [], never = [], expect: verdict } of fixture.cases) {
      const heard = tokens(candidate);
      const passes = fixture.check === "numbers-and-negation"
        ? JSON.stringify(numbers(candidate)) === JSON.stringify(numbers(said)) && negated(candidate) === negated(said)
        : keep.every((term) => heard.includes(term)) && never.every((term) => !heard.includes(term));
      expect(passes ? "pass" : "fail", `${said} -> ${candidate}`).toBe(verdict);
    }
  });
});
