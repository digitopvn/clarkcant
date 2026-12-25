/**
 * The scenarios of the voice-first workspace, UX-01 to UX-20, each have a row in the traceability document, and a row
 * may only say what a test the evidence harness runs can show.
 *
 * Four ways a row can claim too much are refused: quoting a title that is not in the file it names, quoting a test that
 * is switched off, quoting one that `pnpm evidence run` does not run for that scenario, and saying PASS while something
 * only the owner can run is open.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { existsSync, readFileSync } from "./context.mjs";

const LEDGER = "docs/conformance-traceability.md";
const REGISTRY = "tools/evidence/scenarios.ts";
const STATUSES = ["PASS", "PARTIAL", "BLOCKED", "NOT-IMPLEMENTED"];

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * What is wrong with a title as a spec has it, or nothing. It has to be a string of its own, not words inside a comment
 * or a longer title, and its test has to be one that runs. A title with blanks, such as `stops when ${how}` or
 * "stops when %s", stands for every title that fills them, as long as most of it is written out.
 */
function wrongWithTitle(source, title) {
  if (['"', "'", "`"].some((quote) => source.includes(`${quote}${title}${quote}`))) {
    return new RegExp(`\\.(?:skip|fixme|todo)\\(\\s*["'\`]${escaped(title)}["'\`]`).test(source) ? "has switched off" : undefined;
  }
  for (const [, template, each] of source.matchAll(/\b(?:it|test)\(\s*`([^`]*\$\{[^`]*)`|\](?:\s+as const)?\)\(\s*"([^"\n]*%s[^"\n]*)"/g)) {
    const parts = (template ?? each).split(/\$\{[^}]*\}|%s/);
    if (parts.join("").length * 2 > title.length && new RegExp(`^${parts.map(escaped).join(".+")}$`).test(title)) return undefined;
  }
  return "does not have";
}

/** The titles a row quotes, each with the spec file named before it. */
function citedIn(evidence) {
  const cited = [];
  let file;
  for (const match of evidence.matchAll(/`([^`]+\.spec\.tsx?)`|"([^"]+)"/g)) {
    if (match[1] !== undefined) file = match[1];
    else cited.push({ file, title: match[2] });
  }
  return cited;
}

/**
 * What is wrong with the ledger, in words. `readSpec` answers with a spec's text, or undefined when there is no file.
 */
export function problemsWithScenarios({ ledger, scenarios, boxes, readSpec }) {
  const problems = [];
  const rows = new Map();
  for (const [, id, status, , evidence] of ledger.matchAll(/^\| (UX-\d{2}) \| ([^|]+) \| ([^|]+) \| (.+) \|$/gm)) {
    if (rows.has(id)) problems.push(`${LEDGER} has two rows for ${id}`);
    rows.set(id, { status: status.trim(), evidence });
  }
  for (const id of rows.keys()) {
    if (!scenarios.some((scenario) => scenario.id === id)) problems.push(`${LEDGER} has a row for ${id}, which ${REGISTRY} does not know`);
  }

  for (const { id, proofs, openGates } of scenarios) {
    const row = rows.get(id);
    if (row === undefined) {
      problems.push(`${LEDGER} omits the ${id} row`);
      continue;
    }
    if (!STATUSES.includes(row.status)) problems.push(`${id} has the status "${row.status}", which is not one of ${STATUSES.join(", ")}`);
    if (row.status === "PASS" && openGates.length > 0) {
      problems.push(`${id} says PASS while ${openGates.join(", ")} still wait${openGates.length === 1 ? "s" : ""} for the owner`);
    }
    const cited = citedIn(row.evidence);
    if (row.status === "PASS" && cited.length === 0) problems.push(`${id} says PASS and quotes no test`);
    if (row.status !== "NOT-IMPLEMENTED" && proofs.length === 0) problems.push(`${id} says ${row.status} and ${REGISTRY} maps no test to it`);
    for (const { file, title } of cited) {
      const wrong = file === undefined ? undefined : wrongWithTitle(readSpec(file) ?? "", title);
      if (file === undefined) problems.push(`${id} quotes "${title}" without naming the spec it is in`);
      else if (wrong !== undefined) problems.push(`${id} quotes a test that ${file} ${wrong}: "${title}"`);
      else if (!proofs.some((proof) => proof.file === file && proof.titles.includes(title))) {
        problems.push(`${id} quotes a test that \`pnpm evidence run ${id}\` does not run: "${title}"`);
      }
    }
  }

  // The harness runs titles by name, so a renamed test would quietly become "not run".
  for (const { id, proofs } of [...scenarios, ...boxes]) {
    for (const { file, titles } of proofs) {
      const source = readSpec(file);
      if (source === undefined) problems.push(`${REGISTRY} maps ${id} to ${file}, which does not exist`);
      else for (const title of titles) {
        const wrong = wrongWithTitle(source, title);
        if (wrong !== undefined) problems.push(`${REGISTRY} maps ${id} to a test that ${file} ${wrong}: "${title}"`);
      }
    }
  }
  return problems;
}

export default async function run({ repoRoot, check }) {
  const c = check("workspace-scenarios-are-traceable");
  const { SCENARIOS, RELEASE_BOXES } = await import(pathToFileURL(join(repoRoot, REGISTRY)).href);
  const expected = Array.from({ length: 20 }, (_, index) => `UX-${String(index + 1).padStart(2, "0")}`);
  for (const id of expected) if (!SCENARIOS.some((scenario) => scenario.id === id)) c.failures.push(`${REGISTRY} omits ${id}`);

  const specs = new Map();
  const readSpec = (file) => {
    if (!specs.has(file)) {
      const path = join(repoRoot, file);
      specs.set(file, existsSync(path) ? readFileSync(path, "utf8") : undefined);
    }
    return specs.get(file);
  };
  c.failures.push(...problemsWithScenarios({
    ledger: readFileSync(join(repoRoot, LEDGER), "utf8"), scenarios: SCENARIOS, boxes: RELEASE_BOXES, readSpec,
  }));
  const waiting = SCENARIOS.filter(({ openGates }) => openGates.length > 0).length;
  c.notes.push(`${String(SCENARIOS.length)} scenarios, ${String(waiting)} of them waiting for a run only the owner can do; ${String(specs.size)} spec files read`);
}
