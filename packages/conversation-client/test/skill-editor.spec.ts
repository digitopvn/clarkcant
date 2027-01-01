import { describe, expect, it } from "vitest";

import { casesFromSuite, suiteFromCases } from "../src/skill-editor.tsx";

describe("the cases a skill editor tests with", () => {
  const filled = [1, 2, 3].map((index) => ({ input: `task ${String(index)}`, includes: "a\n\nb", excludes: "" }));

  it("needs three complete cases, and leaves empty rows out", () => {
    expect(suiteFromCases(filled.slice(0, 2))).toBeUndefined();
    expect(suiteFromCases([...filled, { input: "half", includes: "", excludes: "" }])).toBeUndefined();
    const suite = suiteFromCases([...filled, { input: "", includes: "", excludes: "" }]);
    expect(suite?.cases).toHaveLength(3);
    expect(suite?.cases[0]?.checks).toEqual([{ kind: "includes", text: "a" }, { kind: "includes", text: "b" }]);
  });

  it("shows a drafted suite back as the rows it makes", () => {
    const suite = suiteFromCases(filled);
    expect(suite === undefined ? undefined : suiteFromCases(casesFromSuite(suite))).toEqual(suite);
  });
});
