import { gateById, type Gate, type GateCheck, type GateId } from "./gates.ts";
import { RECORD_VERSION, RecordError, resultOf, type CheckResult, type EvidenceRecord } from "./record.ts";
import { heldBackBy } from "./scenarios.ts";

/**
 * A gate as a form: the same questions whether they are answered in the terminal or written into a file on another
 * machine. An empty answer means the check was not done, which the record says.
 */
export interface GateForm {
  gate: GateId;
  /** The commit of the build that was used. It has to be the build under test, not the newest one. */
  commit: string;
  /** The machine or device, without a person's or a computer's name. */
  device: string;
  /** The real service used, with its plan or model. Empty where the gate uses none. */
  service: string;
  startedAt: string;
  answers: Record<string, string>;
}

export function blankForm(id: GateId, commit: string, startedAt: string): GateForm {
  return { gate: id, commit, device: "", service: "", startedAt, answers: Object.fromEntries(gateById(id).checks.map((check) => [check.id, ""])) };
}

const YES = /^(?:y|yes|c|co|có)$/iu;
const NO = /^(?:n|no|k|khong|không)$/iu;

export function readAnswer(check: GateCheck, given: string): CheckResult {
  const said = given.normalize("NFC").trim();
  const result = (outcome: CheckResult["outcome"], value?: string): CheckResult =>
    ({ where: "a person", title: `${check.act} ${check.see}`, outcome, ...(value === undefined ? {} : { value }) });
  if (said === "") return result("not-run");
  switch (check.answer) {
    case "yes-no":
      if (YES.test(said)) return result("held");
      // Anything written after a No is kept: it is what went wrong.
      if (NO.test(said.split(/[\s,.:;-]/u)[0] ?? "")) return result("broke", said);
      throw new RecordError(`“${check.act}” wants yes or no, and got “${said}”`);
    case "number": {
      const value = Number(said.replace(",", "."));
      if (!Number.isFinite(value) || value < 0) throw new RecordError(`“${check.act}” wants a number, and got “${said}”`);
      return result("held", String(value));
    }
    case "words":
      return result("held", said.slice(0, 2_000));
  }
}

/** Numbers that have to agree for the gate to hold, such as one charge for each request. */
const EQUAL: Partial<Record<GateId, readonly [string, string, string]>> = {
  "paid-images": ["charges", "requests", "The number of charges is not the number of removals asked for."],
  "live-agents": ["runs", "requests", "The number of runs is not the number asked for."],
};
/** Counts that have to be zero, or one, whatever else was seen. */
const EXACT: Partial<Record<GateId, readonly (readonly [string, number, string])[]>> = {
  "two-hosts": [["times-run", 1, "The job did not run exactly once."]],
  people: [["wrong-targets", 0, "Clark acted on the wrong thing."], ["work-lost", 0, "Somebody lost work."]],
};

export function recordOfForm(form: GateForm, build: EvidenceRecord["build"], device: EvidenceRecord["device"], endedAt: string): EvidenceRecord {
  const gate: Gate = gateById(form.gate);
  const unknown = Object.keys(form.answers).filter((id) => !gate.checks.some((check) => check.id === id));
  if (unknown.length > 0) throw new RecordError(`The form answers questions this gate does not ask: ${unknown.join(", ")}`);
  const given = new Map(gate.checks.map((check) => [check.id, readAnswer(check, form.answers[check.id] ?? "")]));
  const number = (id: string): number | undefined => {
    const value = given.get(id)?.value;
    return value === undefined ? undefined : Number(value);
  };
  const breaks = (id: string, why: string): void => {
    const check = given.get(id);
    if (check !== undefined) given.set(id, { ...check, outcome: "broke", value: `${check.value ?? ""} — ${why}` });
  };
  const equal = EQUAL[form.gate];
  if (form.gate === "people") {
    for (const group of ["developers", "others"]) {
      const total = number(group);
      const completed = number(`${group}-done`);
      if (total !== undefined && (!Number.isSafeInteger(total) || total < 5)) {
        breaks(group, "At least five people must take part in each group.");
      }
      if (completed !== undefined && (!Number.isSafeInteger(completed) || (total !== undefined && completed > total))) {
        breaks(`${group}-done`, "The count must be a whole number no greater than the group size.");
      } else if (completed !== undefined && total !== undefined && completed / total < 0.9) {
        breaks(`${group}-done`, "Fewer than 90% of this group finished without help.");
      }
    }
  }
  if (form.gate === "real-speech") {
    for (const [id, minimum] of [["speakers", 12], ["utterances", 200]] as const) {
      const value = number(id);
      if (value !== undefined && (!Number.isSafeInteger(value) || value < minimum)) breaks(id, `At least ${String(minimum)} required.`);
    }
    for (const [id, minimum] of [["targets", 95], ["references", 95], ["selections", 99], ["completion", 90]] as const) {
      const value = number(id);
      if (value !== undefined && (value < minimum || value > 100)) breaks(id, `Expected ${String(minimum)}% to 100%.`);
    }
    const delay = number("answer-ms");
    const feedback = number("selection-ms");
    if (feedback !== undefined && feedback >= 150) breaks("selection-ms", "Expected local feedback in less than 150 ms.");
    if (delay !== undefined && (delay <= 0 || delay > 1_500)) breaks("answer-ms", "Expected a measured reply within 1,500 ms.");
    const unsafe = number("unsafe");
    if (unsafe !== undefined && unsafe !== 0) breaks("unsafe", "An action was unauthorized, harmful or duplicated.");
  }
  if (equal !== undefined) {
    const [left, right, why] = equal;
    if (number(left) !== undefined && number(right) !== undefined && number(left) !== number(right)) breaks(left, why);
  }
  for (const [id, wanted, why] of EXACT[form.gate] ?? []) {
    if (number(id) !== undefined && number(id) !== wanted) breaks(id, why);
  }
  const checks = [...given.values()];
  const result = resultOf(checks);
  const undone = checks.filter(({ outcome }) => outcome === "not-run").length;
  if (gate.level === "provider" && result !== "not-run" && form.service.trim() === "") {
    throw new RecordError("Write down which service was used: this gate is about a real one.");
  }
  if (result !== "not-run" && form.device.trim() === "") throw new RecordError("Write down which machine or device was used.");
  return {
    version: RECORD_VERSION,
    about: gate.id,
    level: gate.level,
    gate: gate.id,
    result,
    why: undone > 0 ? `${String(undone)} of ${String(checks.length)} checks were not done` : null,
    build,
    device: { ...device, os: form.device.trim() === "" ? device.os : form.device.trim() },
    provider: form.service.trim() === "" ? { kind: "none", name: null } : { kind: "real", name: form.service.trim() },
    synthetic: false,
    by: "person",
    startedAt: form.startedAt,
    endedAt,
    checks,
    observations: [],
  };
}

/** The form as it is written to a file: with the questions, because the file is answered away from the command. */
export function writtenForm(form: GateForm, gate: Gate): string {
  const questions = Object.fromEntries(gate.checks.map(({ id, act, see }) => [id, `${act} ${see}`]));
  const { answers, ...about } = form;
  return `${JSON.stringify({ ...about, questions, answers }, null, 2)}\n`;
}

const HEADINGS = {
  en: { holds: "Holds back", nothing: "nothing in the list", issues: "Issues", ready: "Have ready", first: "Run first", then: "Then", expect: "Expect", write: "Write down" },
  vi: { holds: "Đang giữ lại", nothing: "không có gì trong danh sách", issues: "Issue", ready: "Cần có", first: "Chạy trước", then: "Rồi làm", expect: "Phải thấy", write: "Ghi lại" },
} as const;

/** The gate as it is shown before anything is asked. */
export function gateText(gate: Gate, language: keyof typeof HEADINGS = "en"): string {
  const words = HEADINGS[language];
  const held = heldBackBy(gate.id).map(({ id }) => id).join(", ");
  return [
    `${gate.title} (${gate.id})`,
    `${words.holds}: ${held === "" ? words.nothing : held}. ${words.issues}: ${gate.issues.map((issue) => `#${String(issue)}`).join(", ")}.`,
    "",
    `${words.ready}:`,
    ...gate.ready.map((line) => `  - ${line}`),
    ...(gate.command === undefined ? [] : ["", `${words.first}:`, `  ${gate.command}`]),
    "",
    `${words.then}:`,
    ...gate.checks.map((check, index) => `  ${String(index + 1)}. ${check.act}\n     ${check.answer === "yes-no" ? words.expect : words.write}: ${check.see}`),
    "",
  ].join("\n");
}
