import { describe, expect, it } from "vitest";

import { TIMELINE_PAGE_MAX_INSTANCES, parseTimelinePageQuery } from "../src/timeline-window.ts";

describe("widgets asked for by name with a page of the timeline", () => {
  it("are read once each, beside whichever page was asked for", () => {
    expect(parseTimelinePageQuery({ window: "latest", limit: "1", instances: "wi_a,wi_b,wi_a" })).toEqual({
      ok: true,
      page: { kind: "latest" },
      limit: 1,
      instanceIds: ["wi_a", "wi_b"],
    });
    expect(parseTimelinePageQuery({ before: "9", instances: "wi_a" })).toMatchObject({ page: { kind: "before", beforeSequence: 9 }, instanceIds: ["wi_a"] });
  });

  it("are not in the answer when none were named, so an existing reader sees what it always did", () => {
    expect(parseTimelinePageQuery({ window: "latest" })).not.toHaveProperty("instanceIds");
  });

  it("are refused when there are too many or one is not an id", () => {
    const many = Array.from({ length: TIMELINE_PAGE_MAX_INSTANCES + 1 }, (_, index) => `wi_${String(index)}`).join(",");
    for (const instances of [many, "", "wi_a,,wi_b", "wi a", "../x"]) {
      expect(parseTimelinePageQuery({ window: "latest", instances })).toMatchObject({ ok: false });
    }
  });
});
