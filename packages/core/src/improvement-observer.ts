import {
  IMPROVEMENT_EVIDENCE_REFS_MAX,
  IMPROVEMENT_HYPOTHESES_MAX,
  IMPROVEMENT_VERSION,
  type ImprovementHypothesis,
  type ImprovementSignal,
  type Instant,
  improvementHypothesisSchema,
} from "@clarkcant/contracts";

/**
 * Decides when the records are enough to say something. Pure: the same observations give the same hypotheses, and
 * nothing is written, changed or permitted.
 */

/** How many of one subject's records there were, and how many of them showed the weakness. */
export interface ImprovementTally {
  signal: ImprovementSignal;
  subjectId: string;
  subjectLabel: string;
  total: number;
  count: number;
  from: Instant;
  to: Instant;
  refs: readonly string[];
}

/**
 * How much is enough. A single failed run can never reach any of these, and a share is asked for as well as a count so
 * that something used often is not reported for its rare failures.
 */
export const IMPROVEMENT_THRESHOLDS: Readonly<Record<ImprovementSignal, { count: number; total: number; share: number }>> = {
  "assistant-failed": { count: 3, total: 5, share: 0.3 },
  "assistant-needed-more": { count: 3, total: 5, share: 0.3 },
  "tool-failed": { count: 3, total: 5, share: 0.3 },
  "tool-outcome-unknown": { count: 3, total: 5, share: 0.3 },
  "approval-repeated": { count: 5, total: 5, share: 0.8 },
  "approval-refused": { count: 3, total: 3, share: 0.6 },
  "skill-failed": { count: 2, total: 3, share: 0.3 },
};

function confidenceOf(count: number, total: number): ImprovementHypothesis["confidence"] {
  if (total >= 20 && count / total >= 0.5) return "high";
  return total >= 10 ? "medium" : "low";
}

export function proposeImprovements(tallies: readonly ImprovementTally[], windowDays: number): ImprovementHypothesis[] {
  const found: ImprovementHypothesis[] = [];
  for (const tally of tallies) {
    const { signal, count, total } = tally;
    const needs = IMPROVEMENT_THRESHOLDS[signal];
    if (count < needs.count || total < needs.total || count / total < needs.share) continue;
    const parsed = improvementHypothesisSchema.safeParse({
      version: IMPROVEMENT_VERSION,
      hypothesisId: `${signal}:${tally.subjectId}`,
      signal,
      subject: {
        kind: signal.startsWith("assistant-") ? "assistant" : signal.startsWith("skill-") ? "skill" : "tool",
        id: tally.subjectId,
        label: tally.subjectLabel.slice(0, 300),
      },
      evidence: {
        count,
        total,
        windowDays,
        from: tally.from,
        to: tally.to,
        refs: tally.refs.slice(0, IMPROVEMENT_EVIDENCE_REFS_MAX),
      },
      confidence: confidenceOf(count, total),
      dataClass: "internal",
    });
    // A record with an id or a time this build cannot read supports no claim.
    if (parsed.success) found.push(parsed.data);
  }

  return found
    .sort(
      (a, b) =>
        b.evidence.count / b.evidence.total - a.evidence.count / a.evidence.total ||
        b.evidence.count - a.evidence.count ||
        a.hypothesisId.localeCompare(b.hypothesisId),
    )
    .slice(0, IMPROVEMENT_HYPOTHESES_MAX);
}
