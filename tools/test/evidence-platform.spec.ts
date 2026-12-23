import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PLATFORM, platformComplete, platformRecord, smokeChecks } from "../evidence/platform.ts";
import { parseRecord } from "../evidence/record.ts";
import { readVitestReport, type ReportedTest } from "../evidence/run-specs.ts";
import { REPO_ROOT } from "../evidence/store.ts";
import { renderSummary } from "../evidence/summary.ts";

const BUILD = { commit: "a".repeat(40), dirty: false, app: "0.0.0" };
const HOME = ["C:", "Users", "example-account", "project"].join("\\");
const FILES = PLATFORM.flatMap(({ files }) => files);

const recordOf = (specs: readonly ReportedTest[], printed: string, started = true) => platformRecord({
  specs, smoke: { started, printed }, build: BUILD, device: { os: "win32 10.0.20348", arch: "x64", node: "24.0.0", browser: null },
  startedAt: "2026-01-02T03:04:05.000Z", endedAt: "2026-01-02T03:05:05.000Z",
});
const printedBy = (checks: unknown[]): string => `a line before it\n${JSON.stringify({ mode: "smoke-test", rendererUrl: `file:///${HOME}`, checks, failed: [] }, null, 2)}\n`;

describe("what a system checks by itself", () => {
  it("is written down without a folder, an account or a machine name", () => {
    const specs = readVitestReport({
      testResults: FILES.map((file) => ({
        name: join(REPO_ROOT, file),
        assertionResults: [{ title: "holds", status: "failed", failureMessages: [`Error: EPERM ${HOME}\\secret.txt on EXAMPLE-MACHINE`], meta: {} }],
      })),
    });
    const record = recordOf(specs, printedBy([["the window opens", false, { title: `${HOME}\\notes.txt`, host: "EXAMPLE-MACHINE" }]]));
    expect(parseRecord(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(record.result).toBe("broke");
    expect(record.checks.map(({ title }) => title)).toContain("the window opens");
    for (const text of [JSON.stringify(record), renderSummary({ stored: { records: [record], unreadable: [] }, speech: [], build: BUILD, madeAt: new Date(0) })]) {
      expect(text).not.toMatch(/example-account|EXAMPLE-MACHINE|notes\.txt/u);
    }
  });

  it("says which part does not exist on this system, instead of leaving it out", () => {
    const held = FILES.map((file): ReportedTest => ({ file, title: "holds", outcome: "held", observations: [] }));
    const record = recordOf(held, printedBy([["the window opens", true]]));
    expect(record.result).toBe("unfinished");
    expect(record.checks.filter(({ outcome }) => outcome === "not-run").map(({ title }) => title)).toEqual([
      "selections and pictures against another app's window, which the app's own check has only for X11",
    ]);
    const nothing = recordOf([], "", false);
    expect(nothing.result).toBe("not-run");
    expect(nothing.checks).toHaveLength(FILES.length + 1);
  });

  it("leaves with a failure when a file never reported or the desktop app never started, and not for a part this system lacks", () => {
    const held = FILES.map((file): ReportedTest => ({ file, title: "holds", outcome: "held", observations: [] }));
    const window = printedBy([["the window opens", true]]);
    expect(platformComplete(recordOf(held, window))).toBe(true);
    expect(platformComplete(recordOf(held.map((test, index) => (index === 0 ? { ...test, outcome: "not-run" } : test)), window))).toBe(true);
    // The runner fell over before its report: only the desktop app's own check ran.
    expect(platformComplete(recordOf([], window))).toBe(false);
    expect(platformComplete(recordOf(held.slice(1), window))).toBe(false);
    expect(platformComplete(recordOf(held, "", false))).toBe(false);
    expect(platformComplete(recordOf(held.map((test) => ({ ...test, outcome: "broke" })), window))).toBe(false);
  });

  it("counts a desktop app that started and gave no answer as one that did not hold", () => {
    for (const printed of ["", "smoke test failed", "{ cut off", JSON.stringify({ checks: [] })]) {
      expect(smokeChecks({ started: true, printed }), printed).toMatchObject([{ outcome: "broke" }]);
    }
    expect(smokeChecks({ started: false, printed: "" })).toMatchObject([{ outcome: "not-run" }]);
  });

  it("does not stand for the gate a person goes through on that system", () => {
    const record = recordOf(FILES.map((file) => ({ file, title: "holds", outcome: "held", observations: [] })), printedBy([["the window opens", true]]));
    expect(record).toMatchObject({ about: "platform-win32", gate: null, by: "test-runner", level: "fixture" });
    const page = renderSummary({ stored: { records: [record], unreadable: [] }, speech: [], build: BUILD, madeAt: new Date(0) });
    expect(page).toContain("it takes the place of no gate above");
    expect(page).toContain("Windows: not run");
  });

  it("runs on hosted machines only when somebody starts it, and no merge waits for it", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/platform-evidence.yml"), "utf8");
    expect(/^on:\n((?: .*\n)+)/mu.exec(workflow)?.[1]).toBe("  workflow_dispatch:\n");
    expect(workflow).toContain("os: [macos-latest, windows-latest]");
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/mu);
    expect(readFileSync(join(REPO_ROOT, ".github/required-checks.json"), "utf8")).not.toContain("platform evidence");
  });
});
