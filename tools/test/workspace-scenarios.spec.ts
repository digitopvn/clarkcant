import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { RELEASE_BOXES, SCENARIOS, type Scenario } from "../evidence/scenarios.ts";
import { REPO_ROOT } from "../evidence/store.ts";
import { problemsWithScenarios } from "../invariants/workspace-scenarios-are-traceable.mjs";

const ledger = readFileSync(join(REPO_ROOT, "docs", "conformance-traceability.md"), "utf8");
const readSpec = (file: string): string | undefined => {
  try {
    return readFileSync(join(REPO_ROOT, file), "utf8");
  } catch {
    return undefined;
  }
};
const problems = (changed: { ledger?: string; scenarios?: readonly Scenario[]; boxes?: readonly Scenario[] } = {}): string[] =>
  problemsWithScenarios({ ledger, scenarios: SCENARIOS, boxes: RELEASE_BOXES, readSpec, ...changed });

const row = (id: string): string => ledger.split("\n").find((line) => line.startsWith(`| ${id} |`)) ?? "";
const withRow = (id: string, change: (line: string) => string): string => ledger.replace(row(id), () => change(row(id)));

describe("the workspace scenarios in the traceability document", () => {
  it("has nothing wrong with it as it is, and passes none of the scenarios", () => {
    expect(problems()).toEqual([]);
    expect(SCENARIOS.map(({ id }) => id)).toEqual(Array.from({ length: 20 }, (_, index) => `UX-${String(index + 1).padStart(2, "0")}`));
    for (const { id } of SCENARIOS) expect(row(id)).not.toContain(`| ${id} | PASS |`);
  });

  it("is refused when a row is missing or written twice", () => {
    expect(problems({ ledger: withRow("UX-07", () => "") })).toEqual(["docs/conformance-traceability.md omits the UX-07 row"]);
    expect(problems({ ledger: withRow("UX-07", (line) => `${line}\n${line}`) })).toEqual(["docs/conformance-traceability.md has two rows for UX-07"]);
  });

  it("is refused when a row quotes a test that is not in the file it names", () => {
    const [{ file, titles: [title = ""] } = { file: "", titles: [] }] = SCENARIOS.find(({ id }) => id === "UX-12")?.proofs ?? [];
    expect(problems({ ledger: withRow("UX-12", (line) => line.replace(title, "a person used it at home")) }))
      .toEqual([`UX-12 quotes a test that ${file} does not have: "a person used it at home"`]);
  });

  it("is refused when a row quotes a real test the harness does not run for it", () => {
    const [proof] = SCENARIOS.find(({ id }) => id === "UX-16")?.proofs ?? [];
    const said = `\`${proof?.file ?? ""}\` — "${proof?.titles[0] ?? ""}"`;
    expect(problems({ ledger: withRow("UX-12", (line) => line.replace("**Open:**", `${said}. **Open:**`)) }))
      .toEqual([`UX-12 quotes a test that \`pnpm evidence run UX-12\` does not run: "${proof?.titles[0] ?? ""}"`]);
  });

  it("is refused when a row says PASS while something only the owner can run is open", () => {
    expect(problems({ ledger: withRow("UX-10", (line) => line.replace("| PARTIAL |", "| PASS |")) }))
      .toEqual(["UX-10 says PASS while paid-images still waits for the owner"]);
    // Taking the gate out of the list without a test behind the row does not help either.
    const closed = SCENARIOS.map((scenario) => (scenario.id === "UX-14" ? { ...scenario, openGates: [] } : scenario));
    expect(problems({ scenarios: closed, ledger: withRow("UX-14", (line) => line.replace("| NOT-IMPLEMENTED |", "| PASS |")) }))
      .toEqual(["UX-14 says PASS and quotes no test", "UX-14 says PASS and tools/evidence/scenarios.ts maps no test to it"]);
  });

  it("is refused when a test the harness runs by name was renamed", () => {
    const [box] = RELEASE_BOXES.filter(({ proofs }) => proofs.length > 0);
    const renamed = { ...(box as Scenario), proofs: [{ level: "chromium" as const, file: "apps/web/e2e/canvas.spec.ts", titles: ["an old name"] }] };
    expect(problems({ boxes: [renamed] }))
      .toEqual([`tools/evidence/scenarios.ts maps ${renamed.id} to a test that apps/web/e2e/canvas.spec.ts does not have: "an old name"`]);
  });
});
