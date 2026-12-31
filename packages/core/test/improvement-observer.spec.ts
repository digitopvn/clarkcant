import { describe, expect, it } from "vitest";

import { type Instant, improvementHypothesisSchema } from "@clarkcant/contracts";

import { type ImprovementObservation, proposeImprovements } from "../src/improvement-observer.ts";

const runs = (total: number, weak: number, subjectId = "rt_one"): ImprovementObservation[] =>
  Array.from({ length: total }, (_, index) => ({
    signal: "assistant-failed",
    subjectId,
    subjectLabel: "Some Agent",
    ref: `run_${subjectId}_${String(index).padStart(2, "0")}`,
    at: `2026-12-${String((index % 28) + 1).padStart(2, "0")}T00:00:00.000Z` as Instant,
    weak: index < weak,
  }));

describe("proposeImprovements", () => {
  it("says nothing about one failed run, a few runs, or a rare failure", () => {
    expect(proposeImprovements(runs(1, 1), 30)).toEqual([]);
    expect(proposeImprovements(runs(4, 4), 30)).toEqual([]);
    expect(proposeImprovements(runs(20, 3), 30)).toEqual([]);
  });

  it("cites the counts and the records that showed the weakness", () => {
    const [found] = proposeImprovements(runs(14, 5), 30);
    expect(improvementHypothesisSchema.parse(found)).toEqual(found);
    expect(found?.evidence).toMatchObject({ count: 5, total: 14, windowDays: 30 });
    expect(found?.evidence.refs).toHaveLength(5);
    expect(found?.confidence).toBe("medium");
  });

  it("keeps subjects apart, puts the worst first and bounds the list and its refs", () => {
    const many = Array.from({ length: 12 }, (_, index) => runs(20, index === 7 ? 20 : 12, `rt_${String(index)}`)).flat();
    const found = proposeImprovements(many, 30);
    expect(found).toHaveLength(10);
    expect(found[0]?.subject.id).toBe("rt_7");
    expect(found[0]?.confidence).toBe("high");
    expect(found[0]?.evidence.refs).toHaveLength(10);
  });
});
