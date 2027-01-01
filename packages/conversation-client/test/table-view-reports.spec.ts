import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTableViewReporter } from "../src/table-view-reports.ts";
import { type TableViewState } from "../src/table-model.ts";

const view = (query: string): TableViewState => ({ sort: null, page: 1, query, filters: {}, selectedIds: [] });
const TARGET = { conversationId: "conv_1", instanceId: "wid_1" };

describe("telling the node how a table is looked at", () => {
  const sent: { changed: boolean; query?: string | undefined }[] = [];
  const reporter = () =>
    createTableViewReporter({
      reportTableView: (_conversation, _instance, report) => {
        sent.push({ changed: report.changed, query: report.query });
        return Promise.resolve();
      },
    });

  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("sends once typing settles, as the person's change", () => {
    const report = reporter();

    report(TARGET, view("h"), "changed");
    report(TARGET, view("ha"), "changed");
    report(TARGET, view("han"), "followed");
    vi.runAllTimers();

    expect(sent).toEqual([{ changed: true, query: "han" }]);
  });

  it("does not let a table drawn again undo what the node was told", () => {
    const report = reporter();
    report(TARGET, view(""), "opened");
    vi.runAllTimers();
    report(TARGET, view("hue"), "changed");
    vi.runAllTimers();

    report(TARGET, view(""), "opened");
    vi.runAllTimers();

    expect(sent).toEqual([{ changed: false, query: "" }, { changed: true, query: "hue" }]);
  });

  it("says when a table follows a control elsewhere, without calling it the person's change", () => {
    const report = reporter();
    report(TARGET, view(""), "opened");
    vi.runAllTimers();

    report(TARGET, view("da nang"), "followed");
    report(TARGET, view("da nang"), "followed");
    vi.runAllTimers();

    expect(sent.at(-1)).toEqual({ changed: false, query: "da nang" });
    expect(sent).toHaveLength(2);
  });
});
