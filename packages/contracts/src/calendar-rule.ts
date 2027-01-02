import { z } from "zod";

import { instantSchema } from "./primitives.ts";

/**
 * The part of iCalendar recurrence (RFC 5545 RRULE) a standing request is kept in.
 *
 * Every rule names its own hours and minutes, so when it fires depends on the rule and its time zone alone, never on
 * when it was written down or where the node happens to be. Anything outside this subset is refused rather than read
 * loosely: a part that was silently ignored would fire at times the person never asked for. A rule's end is `endAt`,
 * not COUNT or UNTIL.
 */

export const CALENDAR_WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

export interface CalendarRule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY";
  interval: number;
  /** 0 is Monday. */
  weekdays?: number[];
  /** A negative day counts back from the end of the month. */
  monthDays?: number[];
  hours: number[];
  minutes: number[];
}

function numbers(value: string, min: number, max: number): number[] | undefined {
  const out = value.split(",").map((item) => (/^-?\d{1,2}$/.test(item) ? Number(item) : Number.NaN));
  if (out.some((item) => !(item >= min && item <= max))) return undefined;
  return [...new Set(out)].sort((a, b) => a - b);
}

/** The rule, or why it is not one this build can keep. */
export function parseCalendarRule(rrule: string): CalendarRule | string {
  const parts = new Map<string, string>();
  for (const part of rrule.replace(/^RRULE:/i, "").toUpperCase().split(";")) {
    const [name, value, extra] = part.split("=");
    if (!name || !value || extra !== undefined || parts.has(name)) return `"${part}" is not one NAME=VALUE part`;
    parts.set(name, value);
  }
  const known = ["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYHOUR", "BYMINUTE"];
  const unknown = [...parts.keys()].find((name) => !known.includes(name));
  if (unknown !== undefined) return `${unknown} is not supported; use ${known.join(", ")}`;

  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY") return "FREQ is DAILY, WEEKLY or MONTHLY";
  const interval = numbers(parts.get("INTERVAL") ?? "1", 1, 99);
  if (interval?.length !== 1) return "INTERVAL is one whole number from 1 to 99";
  const hours = numbers(parts.get("BYHOUR") ?? "", 0, 23);
  const minutes = numbers(parts.get("BYMINUTE") ?? "", 0, 59);
  if (hours === undefined || minutes === undefined) return "BYHOUR (0-23) and BYMINUTE (0-59) say the time of day";

  const byDay = parts.get("BYDAY")?.split(",");
  const weekdays = byDay?.map((day) => CALENDAR_WEEKDAYS.indexOf(day as (typeof CALENDAR_WEEKDAYS)[number]));
  if (weekdays?.some((day) => day < 0)) return `BYDAY lists ${CALENDAR_WEEKDAYS.join(", ")}`;
  const monthDayText = parts.get("BYMONTHDAY");
  const monthDays = monthDayText === undefined ? undefined : numbers(monthDayText, -31, 31);
  if (monthDayText !== undefined && (monthDays === undefined || monthDays.includes(0))) return "BYMONTHDAY is 1 to 31, or -1 to -31";
  if (freq === "WEEKLY" && weekdays === undefined) return "a weekly rule names its days with BYDAY";
  if (freq === "MONTHLY" && (monthDays === undefined || weekdays !== undefined)) return "a monthly rule names its days with BYMONTHDAY";
  if (freq !== "MONTHLY" && monthDays !== undefined) return "BYMONTHDAY is for FREQ=MONTHLY";

  return { freq, interval: interval[0]!, ...(weekdays && { weekdays }), ...(monthDays && { monthDays }), hours, minutes };
}

function knownTimeZone(timezone: string): boolean {
  // Offsets such as +07:00 are accepted by Intl but carry no daylight-saving rules; only named zones are kept.
  if (!/^[A-Za-z]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** The most a schedule's jitter may hold a time back. */
export const SCHEDULE_JITTER_MAX_MINUTES = 30;

/**
 * Bounded jitter: each time fires up to this many minutes after it, by an amount fixed for that automation and that
 * time. For work that reaches a shared service and need not start on the dot. Absent, a time fires when it comes.
 */
export const scheduleJitterSchema = z.int().min(1).max(SCHEDULE_JITTER_MAX_MINUTES);

export const calendarScheduleSchema = z.strictObject({
  rrule: z
    .string()
    .min(1)
    .max(300)
    .superRefine((value, ctx) => {
      const rule = parseCalendarRule(value);
      if (typeof rule === "string") ctx.addIssue({ code: "custom", message: rule });
    }),
  timezone: z.string().min(1).max(64).refine(knownTimeZone, "an IANA time zone, such as Asia/Ho_Chi_Minh"),
  /** Nothing fires before this. It is also what INTERVAL counts from, so it is filled in when a rule needs it. */
  startAt: instantSchema.optional(),
  /** Nothing fires after this. */
  endAt: instantSchema.optional(),
  jitterMinutes: scheduleJitterSchema.optional(),
  /**
   * What happens to a time that passed while the node was not running: `run-once` fires once for it and then waits for
   * the next one; `skip` lets it go. Neither ever fires every missed time.
   */
  misfire: z.enum(["run-once", "skip"]).default("run-once"),
});
export type CalendarSchedule = z.infer<typeof calendarScheduleSchema>;
