import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ImprovementListView } from "../src/improvement-list.tsx";

describe("ImprovementListView", () => {
  const draw = (answer: Parameters<typeof ImprovementListView>[0]["answer"]) =>
    renderToStaticMarkup(createElement(ImprovementListView, { t: (key) => key, answer }));

  it("draws each finding with its suggestion, and no button", () => {
    const html = draw({
      version: 1,
      checkedAt: "2026-12-31T00:00:00.000Z" as never,
      windowDays: 30,
      dismissed: 0,
      hypotheses: [{ hypothesisId: "a", finding: "Found this", proposedChange: "Try that" } as never],
    });
    expect(html).toContain("Found this");
    expect(html).toContain("Try that");
    expect(html).not.toContain("<button");
  });

  it("offers Start on each finding where the card can act", () => {
    const html = renderToStaticMarkup(createElement(ImprovementListView, {
      t: (key) => key,
      answer: {
        version: 1, checkedAt: "2026-12-31T00:00:00.000Z" as never, windowDays: 30, dismissed: 0,
        hypotheses: [{ hypothesisId: "a", finding: "Found this", proposedChange: "Try that" } as never],
      },
      onStart: () => undefined,
    }));
    expect(html).toContain("commandCard.improvements.start");
    expect(html).not.toContain("/improvements work");
  });

  it("offers Dismiss, and shows dismissed ones again", () => {
    const html = renderToStaticMarkup(createElement(ImprovementListView, {
      t: (key) => key,
      answer: {
        version: 1, checkedAt: "2026-12-31T00:00:00.000Z" as never, windowDays: 30, dismissed: 2,
        hypotheses: [{ hypothesisId: "a", finding: "Found this", proposedChange: "Try that" } as never],
      },
      onDismiss: () => undefined,
      onRestore: () => undefined,
    }));
    expect(html).toContain("commandCard.improvements.dismiss");
    expect(html).toContain("commandCard.improvements.restore");
  });

  it("says when it could not read, and when there is nothing", () => {
    expect(draw("failed")).toContain("commandCard.improvements.failed");
    expect(draw({ version: 1, checkedAt: "2026-12-31T00:00:00.000Z" as never, windowDays: 30, dismissed: 0, hypotheses: [] })).toContain(
      "commandCard.improvements.none",
    );
  });

  it("offers each installed agent on each finding, and none where the card cannot act", () => {
    const answer = {
      version: 1, checkedAt: "2026-12-31T00:00:00.000Z" as never, windowDays: 30, dismissed: 0,
      hypotheses: [{ hypothesisId: "a", finding: "Found this", proposedChange: "Try that" } as never],
    } as const;
    const props = { t: (key: string) => (key === "commandCard.improvements.handTo" ? "Give to {agent}" : key), agents: ["Claude Code", "Codex"] };
    const html = renderToStaticMarkup(createElement(ImprovementListView, { ...props, answer: answer as never, onStart: () => undefined }));
    expect(html).toContain("Give to Claude Code");
    expect(html).toContain("Give to Codex: Found this");
    expect(renderToStaticMarkup(createElement(ImprovementListView, { ...props, answer: answer as never }))).not.toContain("Give to");
  });
});
