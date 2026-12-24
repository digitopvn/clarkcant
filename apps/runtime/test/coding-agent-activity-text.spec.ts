import { describe, expect, it } from "vitest";

import { readable } from "../src/coding-agents/activity-text.ts";

/** A token shape built at run time, so no secret-shaped literal sits in the repository. */
const token = `ghp_${"a1".repeat(18)}`;
const zeroWidth = "\u200B";

describe("what of an agent's text is kept", () => {
  it("redacts a secret that a character taking no room was put inside", () => {
    const split = `${token.slice(0, 6)}${zeroWidth}${token.slice(6)}`;
    const kept = readable(`pushed with ${split} just now`);
    expect(kept).toContain("[redacted]");
    expect(kept.replaceAll(zeroWidth, "")).not.toContain(token);
  });

  it("leaves a joined emoji whole when nothing was hidden", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect(readable(`done ${family}`)).toBe(`done ${family}`);
  });
});
