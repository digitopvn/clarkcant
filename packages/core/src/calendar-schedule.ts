import { createHash } from "node:crypto";

import { type AutomationSchedule, type CalendarRule, type CalendarSchedule, type Instant, parseCalendarRule } from "@clarkcant/contracts";

/**
 * When a calendar schedule fires, computed from the rule and its IANA time zone alone.
 *
 * Daylight saving is read as RFC 5545 reads it: a local time that happens twice fires at its first occurrence only, and
 * one the clocks jump over fires when it would have on the clock as it was, which is just after the jump.
 */

const DAY_MS = 86_400_000;
/** How far ahead a rule is searched before it is taken to have no further time, such as the 31st of every February. */
const SEARCH_DAYS = 366 * 30;

/** What a clock in the zone reads at an instant, as milliseconds of the same reading in UTC. */
function wallClock(zone: Intl.DateTimeFormat, at: number): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of zone.formatToParts(at)) if (type !== "literal") parts[type] = Number(value);
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
}

function instantOfWallClock(zone: Intl.DateTimeFormat, wall: number): number {
  const offset = (at: number): number => wallClock(zone, at) - at;
  const before = offset(wall - DAY_MS);
  const real = [wall - before, wall - offset(wall + DAY_MS)].filter((at) => wallClock(zone, at) === wall);
  return real.length === 0 ? wall - before : Math.min(...real);
}

function zoneClock(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
}

/**
 * A schedule bound written without an offset, read on the zone's own clock rather than the node's. A date alone is its
 * first moment as a start and its last as an end, so the named day is inside the bounds. A bound with an offset is
 * returned as written. Anything else, a day the calendar does not have included, comes back unreadable so that the
 * schema refuses it instead of the node guessing a zone or rolling it into the next month.
 */
export function zonedBound(value: string, timeZone: string, edge: "start" | "end"): string {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(value);
  const refused = `unreadable:${value}`;
  if (!match) return refused;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const whole = match[4] === undefined && edge === "end";
  const [hour, minute, second] = whole ? [23, 59, 59] : [Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0)];
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const read = new Date(wall);
  if (read.getUTCMonth() !== month - 1 || read.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return refused;
  if (match[7] !== undefined) return value;
  try {
    return new Date(instantOfWallClock(zoneClock(timeZone), wall) + (whole ? 999 : 0)).toISOString();
  } catch {
    return refused;
  }
}

/** `day` and `anchor` are calendar dates as UTC midnights. */
function firesOn(rule: CalendarRule, day: number, anchor: number): boolean {
  const date = new Date(day);
  const from = new Date(anchor);
  const weekday = (date.getUTCDay() + 6) % 7;
  if (rule.weekdays && !rule.weekdays.includes(weekday)) return false;
  if (rule.freq === "DAILY") return Math.round((day - anchor) / DAY_MS) % rule.interval === 0;
  if (rule.freq === "WEEKLY") {
    const monday = (at: number) => at - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS;
    return Math.round((monday(day) - monday(anchor)) / (7 * DAY_MS)) % rule.interval === 0;
  }
  const months = (date.getUTCFullYear() - from.getUTCFullYear()) * 12 + date.getUTCMonth() - from.getUTCMonth();
  const length = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return months % rule.interval === 0 &&
    (rule.monthDays ?? []).some((wanted) => (wanted > 0 ? wanted : length + 1 + wanted) === date.getUTCDate());
}

/** The first time strictly after `after` that the schedule fires, inside its bounds. */
export function nextCalendarFire(schedule: CalendarSchedule, after: Instant): Instant | undefined {
  const rule = parseCalendarRule(schedule.rrule);
  if (typeof rule === "string") return undefined;
  const zone = zoneClock(schedule.timezone);
  const past = Math.max(Date.parse(after), schedule.startAt === undefined ? -Infinity : Date.parse(schedule.startAt) - 1);
  const end = schedule.endAt === undefined ? Infinity : Date.parse(schedule.endAt);
  const dateOf = (at: number) => Math.floor(wallClock(zone, at) / DAY_MS) * DAY_MS;
  const anchor = dateOf(schedule.startAt === undefined ? 0 : Date.parse(schedule.startAt));
  // A day early: a time the clocks jumped over can land on the following date.
  const first = dateOf(past) - DAY_MS;
  for (let day = first; day <= first + SEARCH_DAYS * DAY_MS; day += DAY_MS) {
    if (day - 2 * DAY_MS > end) return undefined;
    if (!firesOn(rule, day, anchor)) continue;
    let best = Infinity;
    for (const hour of rule.hours) {
      for (const minute of rule.minutes) {
        const at = instantOfWallClock(zone, day + (hour * 60 + minute) * 60_000);
        if (at > past && at < best) best = at;
      }
    }
    if (best !== Infinity) return best > end ? undefined : (new Date(best).toISOString() as Instant);
  }
  return undefined;
}

/** The jitter a schedule asks for, in milliseconds. A one-shot time has none. */
export function jitterBoundMs(schedule: AutomationSchedule): number {
  const minutes = "calendar" in schedule ? schedule.calendar.jitterMinutes : "everyMinutes" in schedule ? schedule.jitterMinutes : undefined;
  return (minutes ?? 0) * 60_000;
}

/**
 * How long after `slot` a jittered schedule fires.
 *
 * The same for every look at the same automation and slot, so a restart neither moves the time nor fires it twice. It
 * stays a minute short of the following slot, so a wide jitter on a close rule never pushes one time past the next.
 */
export function jitterOffsetMs(intentId: string, schedule: AutomationSchedule, slot: Instant): number {
  const bound = jitterBoundMs(schedule);
  if (bound === 0) return 0;
  const from = Date.parse(slot);
  const next = "calendar" in schedule
    ? nextCalendarFire(schedule.calendar, slot)
    : "everyMinutes" in schedule ? new Date(from + schedule.everyMinutes * 60_000).toISOString() : undefined;
  const window = Math.max(0, Math.min(bound, next === undefined ? bound : Date.parse(next) - from - 60_000));
  const seconds = createHash("sha256").update(`${intentId}\n${slot}`).digest().readUInt32BE(0) % (Math.floor(window / 1000) + 1);
  return seconds * 1000;
}
