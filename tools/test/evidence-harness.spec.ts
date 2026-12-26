import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SPEECH, askGate } from "../evidence/ask-gate.ts";
import { blankForm, gateText, recordOfForm, writtenForm, type GateForm } from "../evidence/gate-form.ts";
import { GATES, gateById, type GateId } from "../evidence/gates.ts";
import { GATES_VI, inVietnamese } from "../evidence/gates.vi.ts";
import { parseRecord, type EvidenceRecord } from "../evidence/record.ts";
import { runScenarios, type RunDeps } from "../evidence/run-scenarios.ts";
import { outcomeOf, readPlaywrightReport, readVitestReport, titlePattern, withEnding, type ReportedTest, type SpecOutcome } from "../evidence/run-specs.ts";
import { type Proof, type Scenario } from "../evidence/scenarios.ts";
import { REPO_ROOT, buildIdentity, readRecords, writeRecord } from "../evidence/store.ts";
import { renderSummary, rowsOf } from "../evidence/summary.ts";
import { removeTestDirectory } from "../test-cleanup.ts";

const COMMIT = "a".repeat(40);
const BUILD = { commit: COMMIT, dirty: false, app: "0.0.0" };
const DEVICE = { os: "test os", arch: "x64", node: "22.0.0", browser: null };
const FILE = "apps/web/e2e/example.spec.ts";

const scenario = (proofs: readonly Proof[], openGates: readonly GateId[] = []): Scenario =>
  ({ id: "UX-99", title: "Example", issues: [796], proofs, openGates });
const proof = (titles: readonly string[], more: Partial<Proof> = {}): Proof => ({ level: "chromium", file: FILE, titles, ...more });

const deps = (ran: SpecOutcome, more: Partial<RunDeps> = {}): RunDeps => ({
  runSpecs: vi.fn(async () => ran),
  build: () => BUILD,
  device: (browser) => ({ ...DEVICE, browser }),
  browser: () => "a browser",
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  isSet: () => false,
  personRecorded: false,
  ...more,
});
const held = (title: string): SpecOutcome => ({ checks: [{ where: FILE, title, outcome: "held" }], observations: [] });

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "clarkcant-evidence-test-"));
});
afterEach(async () => {
  await removeTestDirectory(folder);
});

describe("running a scenario", () => {
  it("writes that a scenario with no test at a level was not run, and leaves with a failure", () => {
    const { status, stdout } = spawnSync(process.execPath, ["tools/evidence/cli.ts", "run", "UX-14", "--level", "provider", "--out", folder], {
      cwd: REPO_ROOT, encoding: "utf8",
    });
    expect(status).toBe(1);
    expect(stdout).toContain("not run");
    const { records } = readRecords(folder);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      about: "UX-14", level: "provider", result: "not-run", checks: [],
      build: { commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim() },
    });
    expect(records[0]!.why).toMatch(/No test is mapped/u);
  });

  it("gives every scenario one record with only its own tests in it", async () => {
    const other: Scenario = { ...scenario([proof(["second"])]), id: "UX-98" };
    const ran: SpecOutcome = {
      checks: [{ where: FILE, title: "first", outcome: "held" }, { where: FILE, title: "second", outcome: "broke" }], observations: [],
    };
    const [one, two] = await runScenarios([scenario([proof(["first"])]), other], "chromium", deps(ran));
    expect(one).toMatchObject({ result: "held", why: null, checks: [{ title: "first" }], device: { browser: "a browser" }, synthetic: true });
    expect(two).toMatchObject({ result: "broke", checks: [{ title: "second" }] });
  });

  it("calls a scenario unfinished when one of its tests was skipped, and says which", async () => {
    const ran: SpecOutcome = {
      checks: [{ where: FILE, title: "first", outcome: "held" }, { where: FILE, title: "second", outcome: "not-run" }], observations: [],
    };
    const [record] = await runScenarios([scenario([proof(["first", "second"])])], "chromium", deps(ran));
    expect(record).toMatchObject({ result: "unfinished", why: "“second” did not run here" });
  });

  it("does not start a test that reaches a paid service until the person has set its switch", async () => {
    const paid = scenario([proof(["first"], { level: "provider", optIn: ["CC_EXAMPLE_LIVE"], service: "Example" })]);
    const refused = deps(held("first"));
    const [record] = await runScenarios([paid], "provider", refused);
    expect(refused.runSpecs).not.toHaveBeenCalled();
    expect(record).toMatchObject({ result: "not-run", provider: { kind: "none", name: null } });
    expect(record!.why).toContain("CC_EXAMPLE_LIVE");

    const [allowed] = await runScenarios([paid], "provider", deps(held("first"), { isSet: () => true }));
    expect(allowed).toMatchObject({ result: "held", provider: { kind: "real", name: "Example" }, synthetic: true });
    const [spoken] = await runScenarios([paid], "provider", deps(held("first"), { isSet: () => true, personRecorded: true }));
    expect(spoken).toMatchObject({ synthetic: false });
  });

  it("sends the person to the gate where no test can do it", async () => {
    const [record] = await runScenarios([scenario([], ["paid-images"])], "provider", deps({ checks: [], observations: [] }));
    expect(record!.why).toBe("No test can do this. Run pnpm evidence gate paid-images.");
  });
});

describe("a record", () => {
  const sound = async (): Promise<EvidenceRecord> => (await runScenarios([scenario([proof(["first"])])], "chromium", deps(held("first"))))[0]!;

  it("is never made without the commit of the build, and nothing is run for it either", async () => {
    expect(() => buildIdentity(folder)).toThrow(/a record has to name the code/u);
    const without = deps(held("first"), { build: () => buildIdentity(folder) });
    await expect(runScenarios([scenario([proof(["first"])])], "chromium", without)).rejects.toThrow(/No record was written/u);
    expect(without.runSpecs).not.toHaveBeenCalled();

    const record = await sound();
    for (const commit of ["", "main", "unknown", COMMIT.slice(0, 12)]) {
      expect(() => writeRecord({ ...record, build: { ...BUILD, commit } }, folder), commit).toThrow(/commit/u);
    }
    expect(existsSync(join(folder, "records"))).toBe(false);
  });

  it("says no more than its checks do", async () => {
    const record = await sound();
    expect(() => parseRecord({ ...record, checks: [{ where: FILE, title: "first", outcome: "broke" }] })).toThrow(/its checks say/u);
    expect(() => parseRecord({ ...record, checks: [] })).toThrow(/its checks say/u);
    expect(() => parseRecord({ ...record, result: "not-run", why: "it was not" })).toThrow(/a check in it ran/u);
    expect(() => parseRecord({ ...record, result: "passed" })).toThrow(/the result/u);
  });

  it("does not let a script stand for a person or for a real service", async () => {
    const record = await sound();
    expect(() => parseRecord({ ...record, level: "people" })).toThrow(/only a person/u);
    expect(() => parseRecord({ ...record, level: "provider" })).toThrow(/needs a real service/u);
    expect(() => parseRecord({ ...record, level: "provider", provider: { kind: "real", name: null } })).toThrow(/has to be named/u);
    expect(() => parseRecord({ ...record, provider: { kind: "real", name: "Example" } })).toThrow(/real service level/u);
  });

  it("is written beside the earlier ones, and a file that is not one is shown", async () => {
    const record = await sound();
    const files = [writeRecord(record, folder), writeRecord(record, folder)];
    expect(new Set(files).size).toBe(2);
    writeFileSync(join(folder, "records", "hand-made.json"), JSON.stringify({ ...record, build: { ...BUILD, commit: "" } }));
    const { records, unreadable } = readRecords(folder);
    expect(records).toEqual([record, record]);
    expect(unreadable).toMatchObject([{ file: "hand-made.json" }]);
    expect(readdirSync(join(folder, "records"))).toHaveLength(3);
  });
});

describe("what the test runners report", () => {
  const seen = { startingState: "a new node", timings: [{ name: "to the answer", ms: 12 }] };

  it("counts a journey that only held on its second try as one that did not hold", () => {
    const spec = (title: string, status: string, annotations: unknown[] = []) => ({ title, file: "example.spec.ts", tests: [{ status, annotations, results: [] }] });
    const report = { suites: [{ specs: [spec("first", "expected", [{ type: "evidence", description: JSON.stringify(seen) }])], suites: [{ specs: [spec("second", "flaky"), spec("third", "skipped")] }] }] };
    const { checks, observations } = outcomeOf([proof(["first", "second", "third", "fourth"])], readPlaywrightReport(report));
    expect(checks.map(({ title, outcome }) => [title, outcome])).toEqual([["first", "held"], ["second", "broke"], ["third", "not-run"], ["fourth", "not-run"]]);
    // What nobody measured stays open instead of becoming a zero.
    expect(observations).toMatchObject([{ about: "first", ...seen, effects: null, workLost: null, repeatedInstructions: null }]);
  });

  it("reads the same from a unit test, and takes a title only from its own file", () => {
    const report = { testResults: [{ name: join(REPO_ROOT, "tools/test/a.spec.ts"), assertionResults: [{ title: "first", status: "passed", meta: { evidence: seen } }] }] };
    const ran = readVitestReport(report);
    expect(ran).toMatchObject([{ file: "tools/test/a.spec.ts", outcome: "held", observations: [seen] }]);
    const elsewhere: Proof = { level: "fixture", file: "tools/test/b.spec.ts", titles: ["first"] };
    expect(outcomeOf([elsewhere], ran).checks).toMatchObject([{ outcome: "not-run" }]);
  });

  it("does not call a run held whose runner ended with an error no test shows", async () => {
    const held: ReportedTest = { file: FILE, title: "first", outcome: "held", observations: [] };
    const { checks } = outcomeOf([proof(["first"])], withEnding("Playwright", 1, [held]));
    const [record] = await runScenarios([scenario([proof(["first"])])], "chromium", deps({ checks, observations: [] }));
    expect(record).toMatchObject({ result: "broke", checks: [{ title: "first", outcome: "held" }, { where: "Playwright", outcome: "broke" }] });
    // The other runner's trouble is not this scenario's.
    const [unit] = await runScenarios([scenario([proof(["first"])])], "chromium", deps({ checks: outcomeOf([proof(["first"])], withEnding("Vitest", 1, [held])).checks, observations: [] }));
    expect(unit).toMatchObject({ result: "held", checks: [{ title: "first" }] });

    expect(withEnding("Vitest", 0, [held])).toEqual([held]);
    // A test that did not hold says it already, and a runner that ran nothing did not run.
    expect(withEnding("Vitest", 1, [{ ...held, outcome: "broke" }])).toHaveLength(1);
    expect(withEnding("Vitest", 1, [{ ...held, outcome: "not-run" }])).toHaveLength(1);
    expect(withEnding("Vitest", null, [held])).toHaveLength(2);
  });

  it("asks for a title literally, whatever is in it", () => {
    const pattern = new RegExp(titlePattern([proof(["costs $5 (twice)", "a/b"])]), "u");
    expect(pattern.test("costs $5 (twice)")).toBe(true);
    expect(pattern.test("costs 5 twice")).toBe(false);
  });
});

describe("a gate a person goes through", () => {
  const form = (id: GateId, answers: Record<string, string>, more: Partial<GateForm> = {}): GateForm => {
    const blank = blankForm(id, COMMIT, "2026-01-02T03:00:00.000Z");
    return { ...blank, device: "a laptop", service: "Example", ...more, answers: { ...blank.answers, ...answers } };
  };
  const recordOf = (given: GateForm): EvidenceRecord => recordOfForm(given, BUILD, DEVICE, "2026-01-02T04:00:00.000Z");
  /** Every question answered the way that lets the gate hold. */
  const allWell = (id: GateId): Record<string, string> => {
    const counts: Record<string, string> = {
      developers: "5", "developers-done": "5", others: "5", "others-done": "5", "wrong-targets": "0", "work-lost": "0",
      speakers: "12", utterances: "200", targets: "95", completion: "90", "answer-ms": "1500", unsafe: "0",
      references: "95", selections: "99", "selection-ms": "149.99",
    };
    return Object.fromEntries(GATES.find((gate) => gate.id === id)!.checks.map((check) =>
      [check.id, check.answer === "yes-no" ? "yes" : check.answer === "words" ? "as expected" : counts[check.id] ?? "1"]));
  };

  it("requires measured speech results in addition to consent and the report", () => {
    const evaluate = (answers: Record<string, string>) => recordOf(form("real-speech", { ...allWell("real-speech"), ...answers })).result;
    expect(evaluate({})).toBe("held");
    expect(evaluate({ targets: "" })).toBe("unfinished");
    for (const [key, value] of Object.entries({ speakers: "11", utterances: "199", targets: "94.99", completion: "89.9", "answer-ms": "1501", unsafe: "1" })) {
      expect(evaluate({ [key]: value }), key).toBe("broke");
    }
    expect(evaluate({ speakers: "12.5" })).toBe("broke");
    expect(evaluate({ completion: "101" })).toBe("broke");
    expect(evaluate({ "answer-ms": "0" })).toBe("broke");
    expect(evaluate({ references: "94.9" })).toBe("broke");
    expect(evaluate({ selections: "98.9" })).toBe("broke");
    expect(evaluate({ "selection-ms": "150" })).toBe("broke");
  });

  it("requires a complete pilot and independent completion rates for both groups", () => {
    const people = { ...allWell("people"), developers: "10", "developers-done": "9", others: "5", "others-done": "5" };
    const evaluate = (answers: Record<string, string>) => recordOf(form("people", { ...people, ...answers })).result;
    expect(evaluate({})).toBe("held");
    expect(evaluate({ developers: "5", "developers-done": "1", "others-done": "1" })).toBe("broke");
    expect(evaluate({ "developers-done": "8" })).toBe("broke");
    expect(evaluate({ "developers-done": "10", "others-done": "4" })).toBe("broke");
    expect(evaluate({ others: "4", "others-done": "4" })).toBe("broke");
    expect(evaluate({ developers: "0", "developers-done": "0" })).toBe("broke");
    expect(evaluate({ "others-done": "6" })).toBe("broke");
    expect(evaluate({ "developers-done": "9.5" })).toBe("broke");
    expect(evaluate({ others: "5.1" })).toBe("broke");
    expect(evaluate({ "developers-done": "" })).toBe("unfinished");
    expect(evaluate({ "minutes-to-useful": "2.5" })).toBe("held");
  });

  it("can be answered for every gate, and makes a record every reader takes", () => {
    for (const { id } of GATES) {
      const record = recordOf(form(id, allWell(id)));
      expect(record, id).toMatchObject({ about: id, gate: id, by: "person", result: "held", synthetic: false, build: { commit: COMMIT } });
      expect(parseRecord(JSON.parse(JSON.stringify(record))), id).toEqual(record);
    }
  });

  it("does not take an empty answer for a yes", () => {
    expect(recordOf(form("two-hosts", {}, { device: "", service: "" })).result).toBe("not-run");
    const seen = GATES.find(({ id }) => id === "two-hosts")!.checks.find(({ answer }) => answer === "yes-no")!;
    const partly = recordOf(form("two-hosts", { [seen.id]: "có" }));
    expect(partly.result).toBe("unfinished");
    expect(partly.why).toMatch(/checks were not done/u);
  });

  it("does not hold when the bill, the count of runs or somebody's lost work says otherwise", () => {
    expect(recordOf(form("paid-images", { ...allWell("paid-images"), charges: "2", requests: "1" })).result).toBe("broke");
    expect(recordOf(form("two-hosts", { ...allWell("two-hosts"), "times-run": "2" })).result).toBe("broke");
    expect(recordOf(form("live-agents", { ...allWell("live-agents"), runs: "4", requests: "3" })).result).toBe("broke");
    expect(recordOf(form("people", { ...allWell("people"), "work-lost": "1" })).result).toBe("broke");
  });

  it("asks which service and which machine it was", () => {
    expect(() => recordOf(form("paid-images", allWell("paid-images"), { service: " " }))).toThrow(/which service/u);
    expect(() => recordOf(form("windows", allWell("windows"), { device: "" }))).toThrow(/which machine/u);
    expect(() => recordOf(form("windows", { invented: "yes" }))).toThrow(/does not ask/u);
  });

  it("is asked in Vietnamese with nothing left out, and leaves the record as it is", () => {
    for (const gate of GATES) {
      const words = GATES_VI[gate.id];
      expect(Object.keys(words.checks), gate.id).toEqual(gate.checks.map(({ id }) => id));
      expect(words.ready.length, gate.id).toBe(gate.ready.length);
      const text = gateText(inVietnamese(gate), "vi");
      for (const { act, see } of gate.checks) {
        expect(text, gate.id).not.toContain(act);
        expect(text, gate.id).not.toContain(see);
      }
    }
    const answered = form("windows", { explorer: "có" });
    expect(recordOf(answered).checks[0]?.title).toContain(gateById("windows").checks[0]!.act);
  });

  it("carries its questions into the file that is answered on another machine", () => {
    const written = JSON.parse(writtenForm(form("macos", {}), inVietnamese(gateById("macos")))) as { questions: Record<string, string>; answers: Record<string, string> };
    expect(Object.keys(written.questions)).toEqual(Object.keys(written.answers));
    expect(written.questions.finder).toContain("Finder");
  });

  it("keeps every answer as it is given, and goes on from there after a break", async () => {
    const gate = inVietnamese(gateById("paid-images"));
    let kept = blankForm("paid-images", COMMIT, "2026-01-02T03:00:00.000Z");
    const asked: string[] = [];
    const said: string[] = [];
    const sitting = (replies: string[]): Promise<GateForm> => askGate({
      gate, form: kept, speech: SPEECH.vi,
      ask: (question) => {
        asked.push(question);
        const reply = replies.shift();
        return reply === undefined ? Promise.reject(new Error("the person left")) : Promise.resolve(reply);
      },
      say: (text) => said.push(text),
      keep: (answered) => { kept = answered; },
    });

    await expect(sitting(["", "một máy thử", "Dịch vụ thử", "có lẽ", "có", "không, ảnh bị mờ"])).rejects.toThrow("the person left");
    expect(said).toEqual([SPEECH.vi.needed, SPEECH.vi.wantsYesNo]);
    expect(kept).toMatchObject({ device: "một máy thử", service: "Dịch vụ thử", answers: { removal: "có", undo: "không, ảnh bị mờ", charges: "" } });

    asked.length = 0;
    const done = await sitting(["", "", "", "-", "có", "3", "3", ""]);
    expect(asked[2]).toContain("“có”");
    expect(done.answers).toEqual({ removal: "có", undo: "", "lost-answer": "có", charges: "3", requests: "3", "cost-usd": "" });
    expect(recordOf(done).result).toBe("unfinished");
  });
});

describe("the page that shows where everything stands", () => {
  it("shows what is missing, what is made up and what is old, and gives no verdict", async () => {
    const [old] = await runScenarios([{ ...scenario([proof(["first"])]), id: "UX-01" }], "chromium", deps(held("first")));
    const page = renderSummary({
      stored: { records: [old!], unreadable: [{ file: "<b>.json", why: "broken" }] },
      speech: [{ synthetic: true, build: { ...BUILD, dirty: true }, utterances: 3, speakers: 1, endedAt: "2026-01-02T04:00:00.000Z", lines: ["exact"] }],
      build: { ...BUILD, commit: "b".repeat(40) },
      madeAt: new Date("2026-01-03T00:00:00.000Z"),
    });
    expect(page).toContain(`earlier build ${COMMIT.slice(0, 8)}`);
    expect(page).toContain("Made-up audio. It checks the scorer and says nothing about people.");
    expect(page).toContain(`earlier build ${COMMIT}, with uncommitted changes`);
    expect(page).toContain("not run");
    expect(page).toContain("&lt;b&gt;.json");
    expect(page).not.toMatch(/\bPASS\b|✓|all scenarios passed/iu);
  });
});

describe("what another build showed", () => {
  const record = async (of: Scenario, more: Partial<RunDeps> = {}): Promise<EvidenceRecord> => (await runScenarios([of], "chromium", deps(held("first"), more)))[0]!;
  const example = scenario([proof(["first"])]);
  const cell = (records: readonly EvidenceRecord[]) => rowsOf([example], records, COMMIT)[0]!.cells.find(({ level }) => level === "chromium")!;

  it("does not count as shown for this one, and neither does a build with changes nobody committed", async () => {
    expect(cell([await record(example)])).toMatchObject({ state: "held" });
    const earlier = await record(example, { build: () => ({ ...BUILD, commit: "b".repeat(40) }) });
    expect(cell([earlier])).toMatchObject({ state: "unfinished", words: expect.stringContaining("earlier build bbbbbbbb") });
    expect(cell([await record(example, { build: () => ({ ...BUILD, dirty: true }) })])).toMatchObject({ state: "unfinished", words: expect.stringContaining("uncommitted changes") });
    // What broke in an earlier build is still shown as broken.
    const broke = (await runScenarios([example], "chromium", deps({ checks: [{ where: FILE, title: "first", outcome: "broke" }], observations: [] }, { build: () => ({ ...BUILD, commit: "b".repeat(40) }) })))[0]!;
    expect(cell([broke])).toMatchObject({ state: "broke" });
  });

  it("does not colour a gate as held either", () => {
    const answers = Object.fromEntries(GATES.find(({ id }) => id === "windows")!.checks.map(({ id }) => [id, "yes"]));
    const page = (commit: string): string => renderSummary({
      stored: { records: [recordOfForm({ ...blankForm("windows", COMMIT, "2026-01-02T03:00:00.000Z"), device: "a PC", answers }, BUILD, DEVICE, "2026-01-02T04:00:00.000Z")], unreadable: [] },
      speech: [], build: { ...BUILD, commit }, madeAt: new Date(0),
    });
    expect(page(COMMIT)).toContain('<td class="held">ran, every check held, 2026-01-02</td>');
    expect(page("c".repeat(40))).not.toContain('<td class="held">');
  });
});

describe("the repository", () => {
  it("does not take a record in", () => {
    const ignored = spawnSync("git", ["check-ignore", ".data/evidence/records/example.json", ".data/previous-client/latest.json"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(ignored.stdout.trim().split("\n")).toHaveLength(2);
    expect(readFileSync(join(REPO_ROOT, ".gitignore"), "utf8")).toContain(".data");
  });
});
