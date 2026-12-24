import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { RELEASE_BOXES, RELEASE_JOURNEYS, SCENARIOS, releaseProofs, type Scenario } from "../evidence/scenarios.ts";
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

describe("the release suite", () => {
  it("runs every journey there is, and through the harness, which fails on one that was skipped", () => {
    const written = readdirSync(join(REPO_ROOT, RELEASE_JOURNEYS)).filter((name) => name.endsWith(".spec.ts")).flatMap((name) =>
      [...(readSpec(`${RELEASE_JOURNEYS}${name}`) ?? "").matchAll(/^test\("([^"]+)"/gmu)].map((match) => `${RELEASE_JOURNEYS}${name}: ${match[1] ?? ""}`));
    expect(written.length).toBeGreaterThanOrEqual(4);
    expect([...new Set(releaseProofs().flatMap(({ file, titles }) => titles.map((title) => `${file}: ${title}`)))].toSorted()).toEqual(written.toSorted());
    const { scripts } = JSON.parse(readSpec("package.json") ?? "") as { scripts: Record<string, string> };
    expect(scripts["test:release-783"]).toMatch(/&& node tools\/evidence\/cli\.ts release$/u);
  });
});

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
    const closed = SCENARIOS.map((scenario) => (scenario.id === "UX-14" ? { ...scenario, proofs: [], openGates: [] } : scenario));
    expect(problems({ scenarios: closed, ledger: withRow("UX-14", () => "| UX-14 | PASS | Phone during a desktop run (#794) | Looked at. |") }))
      .toEqual(["UX-14 says PASS and quotes no test", "UX-14 says PASS and tools/evidence/scenarios.ts maps no test to it"]);
  });

  describe("a title in a spec", () => {
    const FILE = "apps/web/e2e/example.spec.ts";
    const wrong = (source: string, title: string): string[] => problemsWithScenarios({
      ledger: "", scenarios: [], readSpec: () => source,
      boxes: [{ ...(RELEASE_BOXES[0] as Scenario), proofs: [{ level: "chromium", file: FILE, titles: [title] }] }],
    });

    it("does not count when its test is switched off", () => {
      for (const off of ["test.skip", "it.skip", "test.fixme", "it.todo"]) {
        expect(wrong(`${off}("two things are kept", async () => {});`, "two things are kept"), off)
          .toEqual([`tools/evidence/scenarios.ts maps BOX-1 to a test that ${FILE} has switched off: "two things are kept"`]);
      }
      expect(wrong('test("two things are kept", async () => {});', "two things are kept")).toEqual([]);
    });

    it("may be one the spec fills in, and then has to be the whole of it", () => {
      const source = "for (const how of HOW) it(`asks which one is meant when ${how}, and stops only that one`, async () => {});\nit(`${a} ${b}`, run);\nit.each([\n  1,\n])(\"asks again when a press %s\", run);";
      for (const filled of ["asks which one is meant when spoken, and stops only that one", "asks again when a press has no time"]) expect(wrong(source, filled), filled).toEqual([]);
      for (const other of ["asks which one is meant when spoken", "stops everything when spoken"]) expect(wrong(source, other), other).toHaveLength(1);
    });
  });

  it("is refused when a test the harness runs by name was renamed", () => {
    const [box] = RELEASE_BOXES.filter(({ proofs }) => proofs.length > 0);
    const renamed = { ...(box as Scenario), proofs: [{ level: "chromium" as const, file: "apps/web/e2e/canvas.spec.ts", titles: ["an old name"] }] };
    expect(problems({ boxes: [renamed] }))
      .toEqual([`tools/evidence/scenarios.ts maps ${renamed.id} to a test that apps/web/e2e/canvas.spec.ts does not have: "an old name"`]);
  });
});
