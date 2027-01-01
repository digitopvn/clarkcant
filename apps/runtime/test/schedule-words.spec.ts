import { describe, expect, it } from "vitest";

import { scheduleWords } from "../src/schedule-words.ts";

describe("a calendar schedule's time zone across daylight saving", () => {
  const schedule = {
    calendar: { rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0", timezone: "America/New_York", startAt: "2026-01-01T00:00:00.000Z", misfire: "run-once" },
  } as never;

  it("takes the offset from the next run, not from when the schedule started", () => {
    expect(scheduleWords(schedule, "en", "UTC", "2026-07-01T13:00:00.000Z")).toContain("(Eastern Time, GMT-4)");
    expect(scheduleWords(schedule, "en", "UTC", "2026-12-01T14:00:00.000Z")).toContain("(Eastern Time, GMT-5)");
  });

  it("names no offset when there is no next run", () => {
    expect(scheduleWords(schedule, "en", "UTC")).toContain("(Eastern Time)");
  });
});
