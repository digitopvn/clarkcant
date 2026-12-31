import { calendarScheduleSchema, parseCalendarRule, type CalendarSchedule, type Instant } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { nextCalendarFire, zonedBound } from "../src/calendar-schedule.ts";

const schedule = (rrule: string, timezone: string, extra: Partial<CalendarSchedule> = {}) =>
  calendarScheduleSchema.parse({ rrule, timezone, ...extra });

function fires(value: CalendarSchedule, after: string, count: number): string[] {
  const out: string[] = [];
  let at = after as Instant;
  for (let i = 0; i < count; i += 1) {
    const next = nextCalendarFire(value, at);
    if (next === undefined) break;
    out.push(next);
    at = next;
  }
  return out;
}

const WEEKDAYS = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0";

describe("calendar schedules", () => {
  it("fires every weekday at 8:00 in Asia/Ho_Chi_Minh and skips the weekend", () => {
    // 2027-01-01 is a Friday.
    expect(fires(schedule(WEEKDAYS, "Asia/Ho_Chi_Minh"), "2026-12-31T02:00:00.000Z", 3)).toEqual([
      "2027-01-01T01:00:00.000Z",
      "2027-01-04T01:00:00.000Z",
      "2027-01-05T01:00:00.000Z",
    ]);
  });

  it("keeps the local time when the zone's clocks change", () => {
    expect(fires(schedule("FREQ=DAILY;BYHOUR=8;BYMINUTE=0", "America/New_York"), "2027-03-13T00:00:00.000Z", 2)).toEqual([
      "2027-03-13T13:00:00.000Z",
      "2027-03-14T12:00:00.000Z",
    ]);
  });

  it("fires a time the clocks jump over once, just after the jump", () => {
    expect(fires(schedule("FREQ=DAILY;BYHOUR=2;BYMINUTE=30", "America/New_York"), "2027-03-13T12:00:00.000Z", 2)).toEqual([
      "2027-03-14T07:30:00.000Z",
      "2027-03-15T06:30:00.000Z",
    ]);
  });

  it("fires a time that happens twice only at its first occurrence", () => {
    const daily = schedule("FREQ=DAILY;BYHOUR=1;BYMINUTE=30", "America/New_York");
    expect(fires(daily, "2027-11-07T00:00:00.000Z", 2)).toEqual(["2027-11-07T05:30:00.000Z", "2027-11-08T06:30:00.000Z"]);
    // Asked from between the two occurrences, the second one does not count.
    expect(nextCalendarFire(daily, "2027-11-07T06:00:00.000Z" as Instant)).toBe("2027-11-08T06:30:00.000Z");
  });

  it("counts INTERVAL from the start and respects both bounds", () => {
    const fortnightly = schedule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYHOUR=9;BYMINUTE=0", "UTC", {
      startAt: "2027-01-04T00:00:00.000Z" as Instant,
      endAt: "2027-02-01T09:00:00.000Z" as Instant,
    });
    expect(fires(fortnightly, "2026-01-01T00:00:00.000Z", 9)).toEqual([
      "2027-01-04T09:00:00.000Z",
      "2027-01-18T09:00:00.000Z",
      "2027-02-01T09:00:00.000Z",
    ]);
  });

  it("reads month days from either end and skips months without the day", () => {
    expect(fires(schedule("FREQ=MONTHLY;BYMONTHDAY=31;BYHOUR=0;BYMINUTE=0", "UTC"), "2027-01-31T00:00:00.000Z", 2)).toEqual([
      "2027-03-31T00:00:00.000Z",
      "2027-05-31T00:00:00.000Z",
    ]);
    expect(fires(schedule("FREQ=MONTHLY;BYMONTHDAY=-1;BYHOUR=0;BYMINUTE=0", "UTC"), "2027-02-01T00:00:00.000Z", 1)).toEqual([
      "2027-02-28T00:00:00.000Z",
    ]);
  });

  it("reads a bound without an offset on the zone's clock, with an end date included", () => {
    expect(zonedBound("2027-01-31", "Asia/Ho_Chi_Minh", "end")).toBe("2027-01-31T16:59:59.999Z");
    expect(zonedBound("2027-01-31", "Asia/Ho_Chi_Minh", "start")).toBe("2027-01-30T17:00:00.000Z");
    expect(zonedBound("2027-01-31T08:00", "Asia/Ho_Chi_Minh", "end")).toBe("2027-01-31T01:00:00.000Z");
    expect(zonedBound("2027-1-31T00:00:00.000", "Asia/Ho_Chi_Minh", "start")).toBe("2027-01-30T17:00:00.000Z");
    expect(zonedBound("2027-01-31T08:00:00Z", "Asia/Ho_Chi_Minh", "end")).toBe("2027-01-31T08:00:00Z");
    for (const bad of ["2027-02-30", "2027-02-30T00:00:00Z", "soon"]) {
      expect(zonedBound(bad, "Asia/Ho_Chi_Minh", "end")).toBe(`unreadable:${bad}`);
    }
  });

  it("refuses what it would not keep faithfully", () => {
    for (const rrule of ["FREQ=DAILY", "FREQ=DAILY;BYHOUR=8;BYMINUTE=0;COUNT=2", "FREQ=WEEKLY;BYHOUR=8;BYMINUTE=0", "FREQ=HOURLY;BYHOUR=1;BYMINUTE=0"]) {
      expect(typeof parseCalendarRule(rrule)).toBe("string");
    }
    for (const timezone of ["Mars/Olympus", "+07:00"]) {
      expect(calendarScheduleSchema.safeParse({ rrule: WEEKDAYS, timezone }).success).toBe(false);
    }
  });
});
