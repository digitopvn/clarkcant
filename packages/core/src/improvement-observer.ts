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

/** One record about one subject, and whether it showed the weakness. */
export interface ImprovementObservation {
  signal: ImprovementSignal;
  subjectId: string;
  subjectLabel: string;
  ref: string;
  at: Instant;
  weak: boolean;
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
};

function confidenceOf(count: number, total: number): ImprovementHypothesis["confidence"] {
  if (total >= 20 && count / total >= 0.5) return "high";
  return total >= 10 ? "medium" : "low";
}

export function proposeImprovements(
  observations: readonly ImprovementObservation[],
  windowDays: number,
): ImprovementHypothesis[] {
  const groups = new Map<string, ImprovementObservation[]>();
  for (const observation of observations) {
    const key = `${observation.signal}:${observation.subjectId}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [observation]);
    else group.push(observation);
  }

  const found: ImprovementHypothesis[] = [];
  for (const [key, group] of groups) {
    group.sort((a, b) => b.at.localeCompare(a.at) || a.ref.localeCompare(b.ref));
    const newest = group[0] as ImprovementObservation;
    const oldest = group[group.length - 1] as ImprovementObservation;
    const weak = group.filter((observation) => observation.weak);
    const needs = IMPROVEMENT_THRESHOLDS[newest.signal];
    if (weak.length < needs.count || group.length < needs.total || weak.length / group.length < needs.share) continue;
    const parsed = improvementHypothesisSchema.safeParse({
      version: IMPROVEMENT_VERSION,
      hypothesisId: key,
      signal: newest.signal,
      subject: {
        kind: newest.signal.startsWith("assistant-") ? "assistant" : "tool",
        id: newest.subjectId,
        label: newest.subjectLabel.slice(0, 300),
      },
      evidence: {
        count: weak.length,
        total: group.length,
        windowDays,
        from: oldest.at,
        to: newest.at,
        refs: weak.slice(0, IMPROVEMENT_EVIDENCE_REFS_MAX).map((observation) => observation.ref),
      },
      confidence: confidenceOf(weak.length, group.length),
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
