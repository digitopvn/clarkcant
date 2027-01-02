import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { modelConfigHoldsKey } from "../src/model-config-key.ts";

describe("a stored sign-in that refers to a variable", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "model-key-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const holds = (credential: object): boolean => {
    writeFileSync(join(dir, "auth.json"), JSON.stringify({ acme: credential }), "utf8");
    return modelConfigHoldsKey({ PI_CODING_AGENT_DIR: dir }, "acme");
  };

  it("counts it only when the sign-in carries every name itself", () => {
    expect(holds({ type: "api_key", key: "$ACME_KEY", env: { ACME_KEY: "sample" } })).toBe(true);
    expect(holds({ type: "api_key", key: "${ACME_KEY}-$ACME_TAIL", env: { ACME_KEY: "sample" } })).toBe(false);
    expect(holds({ type: "api_key", key: "$ACME_KEY" })).toBe(false);
  });
});
