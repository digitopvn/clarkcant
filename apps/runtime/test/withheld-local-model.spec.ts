import type { UserModelProfile } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { hasLocalModelFor } from "../src/model-router.ts";
import { toolResultGuardFor, withheldToolResult } from "../src/send-boundary.ts";

const profile = (over: Partial<UserModelProfile>): UserModelProfile =>
  ({ alias: "a", provider: "ollama", modelId: "m", enabled: true, priority: 1, roles: [], ...over }) as UserModelProfile;

describe("a withheld result and a model on this machine", () => {
  it("counts only an enabled local profile that may receive the class", () => {
    expect(hasLocalModelFor({ profiles: [profile({ trustClass: "local" })] }, "secret")).toBe(true);
    expect(hasLocalModelFor({ profiles: [profile({ trustClass: "local", enabled: false })] }, "secret")).toBe(false);
    expect(hasLocalModelFor({ profiles: [profile({ trustClass: "local", allowedDataClasses: ["public"] })] }, "secret")).toBe(false);
    expect(hasLocalModelFor({ profiles: [profile({ trustClass: "first-party" })] }, "confidential")).toBe(false);
  });

  it("says whether one is set up, and nothing when that is not known", () => {
    const about = { dataClass: "confidential" as const, model: "x/y" };
    expect(withheldToolResult({ ...about, localModel: true })).toMatch(/machine that may receive confidential data is set up/u);
    expect(withheldToolResult({ ...about, localModel: false })).toMatch(/No model on this machine/u);
    expect(withheldToolResult(about)).not.toMatch(/on this machine/u);
  });

  it("still withholds when the pool cannot be read", () => {
    const guard = toolResultGuardFor({
      model: () => ({ provider: "x", id: "y" }),
      allowed: () => ["public"],
      localModel: () => {
        throw new Error("unreadable");
      },
    });
    const answer = guard({ tool: "read", text: "key sk-ant-api03-" + "A".repeat(90) });
    expect(answer).toMatchObject({ withheld: true });
    expect(JSON.stringify(answer)).not.toMatch(/on this machine/u);
  });
});
