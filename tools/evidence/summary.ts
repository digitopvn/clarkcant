import { GATES, gateById, type Gate } from "./gates.ts";
import { LEVELS, LEVEL_WORDS, type Level } from "./levels.ts";
import { RESULT_WORDS, type EvidenceRecord, type Observation } from "./record.ts";
import { RELEASE_BOXES, SCENARIOS, heldBackBy, levelsNeeded, type Scenario } from "./scenarios.ts";
import { type StoredRecords } from "./store.ts";

/**
 * One page that answers, for every scenario, what was run at each level and what still waits, without anybody having to
 * open a record. It repeats what the records say and adds no verdict of its own.
 */
export interface Cell {
  level: Level;
  /** `quiet`: nothing is needed here. `open`: something is needed and nothing was run. */
  state: "quiet" | "open" | EvidenceRecord["result"];
  words: string;
}

export interface Row {
  scenario: Scenario;
  cells: Cell[];
  waitsFor: Gate[];
}

/** The record to show: the newest one of this build, or the newest there is when this build has none. */
export function latest(records: readonly EvidenceRecord[], commit: string): EvidenceRecord | undefined {
  const newestFirst = [...records].sort((a, b) => b.endedAt.localeCompare(a.endedAt));
  return newestFirst.find(({ build }) => build.commit === commit) ?? newestFirst[0];
}

/**
 * What a record counts for on this build. One made on another build, or with changes nobody committed, is shown with
 * what it saw, and does not say that this build holds.
 */
function standing(record: EvidenceRecord | undefined, commit: string): EvidenceRecord["result"] | undefined {
  const ofThisBuild = record?.build.commit === commit && !record.build.dirty;
  return record?.result === "held" && !ofThisBuild ? "unfinished" : record?.result;
}

function about(record: EvidenceRecord, commit: string): string {
  const same = record.build.commit === commit;
  return [
    RESULT_WORDS[record.result],
    record.endedAt.slice(0, 10),
    same ? "" : `earlier build ${record.build.commit.slice(0, 8)}`,
    record.build.dirty ? "with uncommitted changes" : "",
    record.synthetic && record.level === "provider" ? "made-up audio" : "",
  ].filter(Boolean).join(", ");
}

export function rowsOf(scenarios: readonly Scenario[], records: readonly EvidenceRecord[], commit: string): Row[] {
  return scenarios.map((scenario) => {
    const needed = levelsNeeded(scenario);
    const waitsFor = scenario.openGates.map(gateById);
    const cells = LEVELS.map((level): Cell => {
      if (!needed.includes(level)) return { level, state: "quiet", words: "not needed" };
      const own = latest(records.filter((record) => record.about === scenario.id && record.level === level), commit);
      const gates = waitsFor.filter((gate) => gate.level === level).map((gate) => {
        const record = latest(records.filter(({ about: subject }) => subject === gate.id), commit);
        return { gate, record };
      });
      const mapped = scenario.proofs.some((proof) => proof.level === level);
      const said = [
        ...(own !== undefined && (mapped || gates.length === 0) ? [about(own, commit)] : mapped ? ["not run"] : []),
        ...gates.map(({ gate, record }) => `${gate.title}: ${record === undefined ? "not run" : about(record, commit)}`),
        ...(mapped || gates.length > 0 ? [] : own === undefined ? [`no test yet, belongs to #${String(scenario.issues[0])}`] : []),
      ];
      const results = [...(mapped ? [own] : []), ...gates.map(({ record }) => record)].map((record) => standing(record, commit));
      const state = results.includes("broke") ? "broke"
        : results.length === 0 || results.every((result) => result === undefined || result === "not-run") ? "open"
        : results.every((result) => result === "held") ? "held" : "unfinished";
      return { level, state, words: said.join("\n") };
    });
    return { scenario, cells, waitsFor };
  });
}

/** A scored set of recordings, as `pnpm evidence speech score` writes it. */
export interface SpeechSummary {
  build: EvidenceRecord["build"] | null;
  synthetic: boolean;
  utterances: number;
  speakers: number;
  endedAt: string;
  lines: string[];
}

export interface SummaryInput {
  stored: StoredRecords;
  speech: readonly SpeechSummary[];
  build: EvidenceRecord["build"];
  madeAt: Date;
}

const html = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\n", "<br>");

const seconds = (ms: number): string => (ms < 1_000 ? `${String(Math.round(ms))} ms` : `${(ms / 1_000).toFixed(1)} s`);
const orNot = (value: number | null, words: (value: number) => string = String): string => (value === null ? "not measured" : words(value));

function scenarioTable(heading: string, rows: readonly Row[]): string {
  return `<h2>${html(heading)}</h2>
<div class="wide" tabindex="0" role="region" aria-label="${html(heading)}"><table>
<thead><tr><th scope="col">Scenario</th>${LEVELS.map((level) => `<th scope="col">${LEVEL_WORDS[level].name}</th>`).join("")}</tr></thead>
<tbody>
${rows.map(({ scenario, cells }) => `<tr><th scope="row"><span class="id">${scenario.id}</span> ${html(scenario.title)}<br><span class="owner">${scenario.issues.map((issue) => `#${String(issue)}`).join(" ")}${scenario.note === undefined ? "" : ` · ${html(scenario.note)}`}</span></th>${
    cells.map(({ state, words }) => `<td class="${state}">${html(words)}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;
}

function gateTable(records: readonly EvidenceRecord[], commit: string): string {
  return `<h2>What only the owner can run</h2>
<div class="wide" tabindex="0" role="region" aria-label="What only the owner can run"><table>
<thead><tr><th scope="col">Gate</th><th scope="col">Last run</th><th scope="col">Checks</th><th scope="col">How to run it</th><th scope="col">Holds back</th></tr></thead>
<tbody>
${GATES.map((gate) => {
    const record = latest(records.filter(({ about: subject }) => subject === gate.id), commit);
    const checks = record === undefined ? [] : record.checks
      .filter(({ outcome, value }) => outcome !== "held" || value !== undefined)
      .map(({ title, outcome, value }) => `${outcome === "broke" ? "Did not hold" : outcome === "not-run" ? "Not done" : "Noted"}: ${title}${value === undefined ? "" : ` (${value})`}`);
    return `<tr><th scope="row">${html(gate.title)}<br><span class="owner">${gate.issues.map((issue) => `#${String(issue)}`).join(" ")}</span></th><td class="${
      record === undefined || record.result === "not-run" ? "open" : String(standing(record, commit))}">${html(record === undefined ? "not run" : about(record, commit))}</td><td>${
      html(checks.length === 0 ? (record === undefined ? "" : "every check held") : checks.join("\n"))}</td><td><code>pnpm evidence gate ${gate.id}</code></td><td>${
      heldBackBy(gate.id).map(({ id }) => id).join(" ")}</td></tr>`;
  }).join("\n")}
</tbody></table></div>`;
}

/** What a hosted or local machine checked of its own system. It stands beside the owner's gates and fills none. */
function platformSection(records: readonly EvidenceRecord[], commit: string): string {
  const names = [...new Set(records.map(({ about: subject }) => subject).filter((subject) => subject.startsWith("platform-")))].sort();
  if (names.length === 0) return "";
  return `<h2>What a system checked by itself</h2>
<p>Without a person in front of it, so it takes the place of no gate above.</p>
<ul>${names.map((name) => {
    const record = latest(records.filter(({ about: subject }) => subject === name), commit)!;
    const broke = record.checks.filter(({ outcome }) => outcome === "broke");
    return `<li>${html(`${record.device.os}: ${about(record, commit)}${record.why === null ? "" : `. ${record.why}`}${
      broke.length === 0 ? "" : `. Did not hold: ${broke.map(({ title }) => title).join("; ")}`}`)}</li>`;
  }).join("")}</ul>`;
}

function measured(records: readonly EvidenceRecord[], commit: string): string {
  // Each test's own newest measurement: an older one of the same test would only repeat it.
  const seen = new Set<string>();
  const rows = [...records]
    .sort((a, b) => Number(b.build.commit === commit) - Number(a.build.commit === commit) || b.endedAt.localeCompare(a.endedAt))
    .flatMap((record) => record.observations.map((observation) => ({ record, observation })))
    .filter(({ record, observation }) => {
      const key = `${record.level}\n${observation.about}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
  if (rows.length === 0) return "<h2>What was measured</h2>\n<p>Nothing yet. A test reports its measurements only when it runs.</p>";
  const effects = ({ effects: count }: Observation): string => count === null ? "not measured"
    : `${String(count.requested)} asked for, ${String(count.recorded)} recorded, ${String(count.duplicates)} twice, ${String(count.unmatched)} nobody asked for, ${String(count.wrongTarget)} on the wrong thing`;
  return `<h2>What was measured</h2>
<div class="wide" tabindex="0" role="region" aria-label="What was measured"><table>
<thead><tr><th scope="col">Test</th><th scope="col">Started from</th><th scope="col">Seen</th><th scope="col">Kept</th><th scope="col">Effects, from the node's own record</th><th scope="col">Said again</th><th scope="col">Wrong targets</th><th scope="col">Work lost</th><th scope="col">Recovery</th><th scope="col">Times and costs</th></tr></thead>
<tbody>
${rows.map(({ record, observation }) => `<tr><th scope="row">${html(observation.about)}<br><span class="owner">${html(`${LEVEL_WORDS[record.level].name}, ${about(record, commit)}`)}</span></th>${[
    observation.startingState ?? "not measured",
    observation.visibleOutcome ?? "not measured",
    observation.persistedState ?? "not measured",
    effects(observation),
    orNot(observation.repeatedInstructions),
    orNot(observation.wrongTargets),
    orNot(observation.workLost),
    orNot(observation.recoveryMs, seconds),
    [...observation.timings.map(({ name, ms }) => `${name}: ${seconds(ms)}`),
      ...observation.costs.map(({ name, usd, estimated }) => `${name}: $${usd.toFixed(4)}${estimated ? " (estimated)" : ""}`)].join("\n") || "not measured",
  ].map((cell) => `<td>${html(cell)}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;
}

function speechSection(speech: readonly SpeechSummary[], commit: string): string {
  if (speech.length === 0) return "<h2>Speech</h2>\n<p>No recordings were scored.</p>";
  return `<h2>Speech</h2>\n${speech.map((report) => `<section class="${report.synthetic ? "open" : ""}"><p><strong>${
    report.synthetic ? "Made-up audio. It checks the scorer and says nothing about people." : "Recordings of people."}</strong> ${
    html(`${String(report.utterances)} utterances, ${String(report.speakers)} speakers, scored ${report.endedAt.slice(0, 10)}.`)} ${
    html(report.build?.commit ? `${report.build.commit === commit ? "build" : "earlier build"} ${report.build.commit}${report.build.dirty ? ", with uncommitted changes" : ""}` : "Build unknown.")}</p><ul>${
    report.lines.map((line) => `<li>${html(line)}</li>`).join("")}</ul></section>`).join("\n")}`;
}

export function renderSummary({ stored, speech, build, madeAt }: SummaryInput): string {
  const { records, unreadable } = stored;
  const { commit } = build;
  const rows = rowsOf([...RELEASE_BOXES, ...SCENARIOS], records, commit);
  const waiting = rows.filter(({ cells }) => cells.some(({ state }) => state !== "quiet" && state !== "held")).length;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>What the workspace has shown so far</title>
<style>
:root { color-scheme: light dark; --line: light-dark(#d5d5da, #3a3a42); --soft: light-dark(#5c5c66, #a6a6b0); }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 96rem; padding: 1.5rem; font: 1rem/1.5 system-ui, sans-serif; }
h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 .5rem; text-wrap: balance; }
h2 { font-size: 1.15rem; margin: 2.25rem 0 .5rem; }
p { max-width: 70ch; }
.wide { overflow-x: auto; }
table { border-collapse: collapse; min-width: 64rem; width: 100%; font-size: .875rem; }
th, td { border-bottom: 1px solid var(--line); padding: .6rem .7rem .6rem 0; text-align: left; vertical-align: top; font-weight: 400; overflow-wrap: anywhere; }
thead th { color: var(--soft); white-space: nowrap; }
tbody th { min-width: 16rem; }
.id { font-weight: 600; }
.owner { color: var(--soft); }
.quiet { color: var(--soft); }
.held { color: light-dark(#0b6b3a, #6fd39c); }
.broke { color: light-dark(#a81818, #ff9a90); font-weight: 600; }
.unfinished, .open { color: light-dark(#7a4d00, #f0c069); }
code { font: .85em ui-monospace, monospace; }
</style>
</head>
<body>
<h1>What the workspace has shown so far</h1>
<p>${String(waiting)} of ${String(rows.length)} still wait for a run at some level. This page repeats what the records say. It never says that a scenario passed: a person decides that, on the release build, and writes it in <code>docs/conformance-traceability.md</code>.</p>
<p class="owner">Build ${html(commit.slice(0, 12))}${build.dirty ? " with uncommitted changes" : ""}, version ${html(build.app)}. Made ${html(madeAt.toISOString().slice(0, 16).replace("T", " "))} UTC.</p>
<ul>${LEVELS.map((level) => `<li><strong>${LEVEL_WORDS[level].name}.</strong> ${html(LEVEL_WORDS[level].means)}</li>`).join("")}</ul>
${scenarioTable("Before a release", rows.filter(({ scenario }) => RELEASE_BOXES.includes(scenario)))}
${scenarioTable("Scenarios", rows.filter(({ scenario }) => SCENARIOS.includes(scenario)))}
${gateTable(records, commit)}
${platformSection(records, commit)}
${measured(records, commit)}
${speechSection(speech, commit)}
${unreadable.length === 0 ? "" : `<h2>Files that could not be read</h2>\n<ul>${unreadable.map(({ file, why }) => `<li><code>${html(file)}</code>: ${html(why)}</li>`).join("")}</ul>`}
</body>
</html>
`;
}
