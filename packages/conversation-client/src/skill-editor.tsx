import { useEffect, useId, useState, type ReactElement } from "react";

import {
  SKILL_EVAL_CASES_MIN,
  type SkillEvalSuite,
  type SkillRevisionAnswer,
  type SkillRevisionRequest,
} from "@clarkcant/contracts";

import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { refusalReason } from "./node-view-refusal.ts";

/**
 * Writes and tests a new version of one skill. Every step is the person's own press on `POST /skill-revisions`; a draft
 * and its cases are only words in this form until they are saved, and nothing is used before the person tries it.
 */

export interface SkillCase {
  input: string;
  /** One phrase per line. */
  includes: string;
  excludes: string;
}

const emptyCase = (): SkillCase => ({ input: "", includes: "", excludes: "" });
const lines = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter((line) => line !== "");

/** The suite the form holds, or undefined while it is not enough to test with. Empty rows are left out. */
export function suiteFromCases(cases: readonly SkillCase[]): SkillEvalSuite | undefined {
  const filled = cases.filter((entry) => entry.input.trim() !== "" || entry.includes.trim() !== "" || entry.excludes.trim() !== "");
  const built = filled.map((entry, index) => ({
    caseId: `case-${String(index + 1)}`,
    input: entry.input.trim(),
    checks: [
      ...lines(entry.includes).map((text) => ({ kind: "includes" as const, text })),
      ...lines(entry.excludes).map((text) => ({ kind: "excludes" as const, text })),
    ],
  }));
  if (built.length < SKILL_EVAL_CASES_MIN || built.some((entry) => entry.input === "" || entry.checks.length === 0)) return undefined;
  return { suiteId: "editor", cases: built };
}

/** What a verdict was given for: the text and the cases that are tested. An empty row changes neither. */
export const testedWords = (content: string, cases: readonly SkillCase[]): string => JSON.stringify([content, suiteFromCases(cases) ?? null]);

export function casesFromSuite(suite: SkillEvalSuite): SkillCase[] {
  return suite.cases.map((entry) => ({
    input: entry.input,
    includes: entry.checks.filter((check) => check.kind === "includes").map((check) => check.text).join("\n"),
    excludes: entry.checks.filter((check) => check.kind === "excludes").map((check) => check.text).join("\n"),
  }));
}

export function SkillEditor({ t, skillName, hypothesisId, act }: {
  t: (key: MessageKey) => string;
  skillName: string;
  hypothesisId?: string | undefined;
  act: (request: SkillRevisionRequest) => Promise<SkillRevisionAnswer>;
}): ReactElement {
  const id = useId();
  const [content, setContent] = useState<string | undefined>(undefined);
  const [cases, setCases] = useState<SkillCase[]>(() => [emptyCase(), emptyCase(), emptyCase()]);
  const [busy, setBusy] = useState<"drafting" | "testing" | undefined>(undefined);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [verdict, setTested] = useState<{ of: string; answer: SkillRevisionAnswer } | undefined>(undefined);
  const [onTrial, setOnTrial] = useState(false);

  const refused = (error: unknown): void => setSaid(fillMessage(t("skillEditor.failed"), { reason: refusalReason(error) }));

  useEffect(() => {
    let shown = true;
    act({ action: "read", skillName }).then(
      (answer) => shown && setContent(answer.content ?? ""),
      (error: unknown) => shown && setSaid(fillMessage(t("skillEditor.unreadable"), { reason: refusalReason(error) })),
    );
    return () => {
      shown = false;
    };
    // The text is read once per card: a later change of the page's handlers must not overwrite what is being typed.
  }, [skillName]);

  if (content === undefined) {
    return <p className="cc-list-subtitle" role={said === undefined ? undefined : "alert"}>{said ?? t("skillEditor.loading")}</p>;
  }

  const draft = (): void => {
    setBusy("drafting");
    setSaid(undefined);
    setTested(undefined);
    act({ action: "draft", skillName, ...(hypothesisId === undefined ? {} : { hypothesisId }) })
      .then((answer) => {
        if (answer.content !== undefined) setContent(answer.content);
        if (answer.suite !== undefined) setCases(casesFromSuite(answer.suite));
        setSaid(t("skillEditor.drafted"));
      }, refused)
      .finally(() => setBusy(undefined));
  };

  const test = (): void => {
    const suite = suiteFromCases(cases);
    if (suite === undefined) {
      setSaid(t("skillEditor.incomplete"));
      return;
    }
    setBusy("testing");
    setSaid(undefined);
    setTested(undefined);
    setOnTrial(false);
    act({ action: "propose", skillName, content, ...(hypothesisId === undefined ? {} : { hypothesisId }) })
      .then((proposed) => {
        if (proposed.revisionId === undefined) throw new Error("no revision");
        return act({ action: "evaluate", skillName, revisionId: proposed.revisionId, suite });
      })
      .then((answer) => setTested({ of: testedWords(content, cases), answer }), refused)
      .finally(() => setBusy(undefined));
  };

  // Once the words change there is nothing to try: Try would start the earlier text.
  const tested = verdict?.of === testedWords(content, cases) ? verdict.answer : undefined;
  const candidate = tested?.skill.candidates.find((entry) => entry.revisionId === tested.revisionId);
  const reach = candidate === undefined ? [] : [...candidate.addedReach.tools, ...candidate.addedReach.networkHosts, ...candidate.addedReach.paths];
  const tryIt = (): void => {
    if (tested?.revisionId === undefined || candidate === undefined) return;
    act({ action: "try", skillName, revisionId: tested.revisionId, consentedReach: candidate.addedReach }).then(() => setOnTrial(true), refused);
  };
  const change = (index: number, patch: Partial<SkillCase>): void =>
    setCases((current) => current.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
  const mark = (passed: boolean): string => t(passed ? "skillEditor.passed" : "skillEditor.failedCase");

  return (
    <div data-skill-editor={skillName}>
      <label className="cc-list-subtitle" htmlFor={`${id}-content`}>{t("skillEditor.content")}</label>
      <textarea id={`${id}-content`} className="cc-field-input" rows={12} value={content} disabled={busy !== undefined} onChange={(event) => setContent(event.target.value)} />
      <button type="button" className="cc-action" disabled={busy !== undefined} onClick={draft}>{t("skillEditor.draft")}</button>
      <p className="cc-list-title">{t("skillEditor.cases")}</p>
      {cases.map((entry, index) => (
        <fieldset key={index} disabled={busy !== undefined}>
          {(["input", "includes", "excludes"] as const).map((field) => {
            const label = field === "input" ? fillMessage(t("skillEditor.task"), { n: index + 1 }) : t(`skillEditor.${field}`);
            return (
              <label key={field} className="cc-list-subtitle">
                {label}
                <textarea className="cc-field-input" rows={2} value={entry[field]} onChange={(event) => change(index, { [field]: event.target.value })} />
              </label>
            );
          })}
        </fieldset>
      ))}
      <button type="button" className="cc-action" disabled={busy !== undefined} onClick={() => setCases((current) => [...current, emptyCase()])}>{t("skillEditor.addCase")}</button>
      <button type="button" className="cc-action" disabled={busy !== undefined || content.trim() === ""} onClick={test}>{t("skillEditor.test")}</button>
      <p className="cc-list-subtitle" role="status">{busy === undefined ? said : t(`skillEditor.${busy}`)}</p>
      {tested?.verdict === undefined ? null : (
        <div role="status">
          <p className="cc-list-title">{t(`skillEditor.${tested.verdict}`)}</p>
          <ul className="cc-list">
            {(tested.results ?? []).map((result, index) => (
              <li key={`${result.caseId}-${String(index)}`} className="cc-list-subtitle">
                {fillMessage(t("skillEditor.result"), { n: result.caseId.replace(/^case-/u, ""), control: mark(result.control), candidate: mark(result.candidate) })}
              </li>
            ))}
          </ul>
          {reach.length === 0 ? null : <p className="cc-list-subtitle">{fillMessage(t("skillEditor.reach"), { reach: reach.join(", ") })}</p>}
          {onTrial ? <p className="cc-list-subtitle">{t("skillEditor.trying")}</p> : candidate?.ready === true ? (
            <button type="button" className="cc-action" onClick={tryIt}>{t("skillEditor.try")}</button>
          ) : null}
        </div>
      )}
    </div>
  );
}
