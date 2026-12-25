import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/cli.ts";
import { startDevHost, type DevHost } from "../src/dev-host.ts";
import { createDevStateStore, type DevStateRules } from "../src/dev-state.ts";

/**
 * The dev host answers a widget's writes with a node's rules, so a widget that saves here saves once installed, and one
 * the node would refuse is refused here.
 */

const rules: DevStateRules = {
  stateSchema: { type: "object", properties: { text: { type: "string", maxLength: 20_000 } }, additionalProperties: false },
  ephemeralStateKeys: ["scroll"],
};

function store(readOnly = false) {
  return createDevStateStore({ rules: () => rules, readOnly: () => readOnly });
}

describe("the dev host's widget state", () => {
  it("saves a write planned at the current revision and refuses a stale one", () => {
    const state = store();

    expect(state.update(0, { text: "a" })).toEqual({ state: { text: "a" }, revision: 1 });
    expect(state.update(0, { text: "b" })).toMatchObject({ revision: 1, state: { text: "a" }, refused: { code: "STATE_REVISION_STALE" } });
    expect(state.current()).toEqual({ state: { text: "a" }, revision: 1 });
  });

  it("refuses what the stateSchema does not allow, keeping what was saved", () => {
    const state = store();

    expect(state.update(0, { other: 1 })).toMatchObject({ revision: 0, refused: { code: "STATE_SCHEMA_INVALID" } });
    expect(state.current()).toEqual({ state: {}, revision: 0 });
  });

  it("refuses more than a node stores", () => {
    expect(store().update(0, { text: "x".repeat(17_000) })).toMatchObject({ refused: { code: "STATE_TOO_LARGE" } });
  });

  it("answers view state without keeping it or moving the revision", () => {
    const state = store();

    expect(state.update(0, { scroll: 40 })).toEqual({ state: { scroll: 40 }, revision: 0 });
    expect(state.current()).toEqual({ state: {}, revision: 0 });
  });

  it("writes nothing while the read-only control is on", () => {
    expect(store(true).update(0, { text: "a" })).toMatchObject({ revision: 0, refused: { code: "STATE_READ_ONLY" } });
  });
});

describe("the dev host server", () => {
  const created: string[] = [];
  let host: DevHost | undefined;
  afterEach(async () => {
    await host?.close();
    host = undefined;
    for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("takes a form widget's write from its frame and hands it back to the next load", async () => {
    const root = mkdtempSync(join(tmpdir(), "clark-widget-"));
    created.push(root);
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await runCli(["widget", "init", root, "--template", "form"])).toBe(0);
    } finally {
      stdout.mockRestore();
    }
    host = await startDevHost({ root, port: 0, watchFiles: false });
    const state = async (): Promise<{ bridgeNonce: string; widgetState: unknown }> =>
      (await (await fetch(new URL("/dev/api/state", host?.url))).json()) as { bridgeNonce: string; widgetState: unknown };
    const { bridgeNonce } = await state();
    const write = (body: Record<string, unknown>) =>
      fetch(new URL("/dev/api/widget-state", host?.url), { method: "POST", body: JSON.stringify(body) });

    const saved = await write({ kind: "state.update", nonce: bridgeNonce, expectedRevision: 0, patch: { values: ["a", "b"] } });

    expect(await saved.json()).toEqual({ state: { values: ["a", "b"] }, revision: 1 });
    expect((await state()).widgetState).toEqual({ state: { values: ["a", "b"] }, revision: 1 });
    const forged = await write({ kind: "state.update", nonce: "0".repeat(32), expectedRevision: 1, patch: { values: [] } });
    expect(forged.status).toBe(400);
  });
});
