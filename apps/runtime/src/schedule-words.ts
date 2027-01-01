import { type AppIntentLocale, type AutomationSchedule, parseCalendarRule } from "@clarkcant/contracts";

/**
 * A standing request's schedule in words a person reads: no rule syntax and no ISO instants.
 *
 * Deterministic and local, from the stored schedule and `Intl`. A calendar schedule is read in its own time zone; an
 * interval or a single time has none, so the caller names the node's.
 */

/** More times of day than this are counted rather than all listed. */
const TIMES_LISTED = 6;

const DATE_LOCALE: Record<AppIntentLocale, string> = { vi: "vi-VN", en: "en-US" };

export function scheduleZone(schedule: AutomationSchedule | undefined, nodeZone: string): string {
  return schedule !== undefined && "calendar" in schedule ? schedule.calendar.timezone : nodeZone;
}

/**
 * A time zone as a person names it, with its offset at that instant: `Indochina Time, GMT+7`. Without an instant the
 * offset is left out, since it changes with daylight saving.
 */
function zoneWords(zone: string, locale: AppIntentLocale, instant?: Date): string {
  const at = instant ?? new Date();
  const part = (style: "longGeneric" | "shortOffset"): string | undefined =>
    new Intl.DateTimeFormat(DATE_LOCALE[locale], { timeZone: zone, timeZoneName: style })
      .formatToParts(at)
      .find((entry) => entry.type === "timeZoneName")?.value;
  const name = part("longGeneric") ?? zone;
  const offset = instant === undefined ? undefined : part("shortOffset");
  // A zone with no name of its own is named by its offset (`GMT+00:00`), which is said once, and zero offset as UTC.
  if (/^GMT($|[+-])/u.test(name)) return name === "GMT" || name === "GMT+00:00" ? "UTC" : (offset ?? name);
  return offset === undefined || offset === name ? name : `${name}, ${offset}`;
}

/** An instant as a date and clock time in one zone, with the zone named. */
export function instantWords(instant: string, zone: string, locale: AppIntentLocale): string {
  const at = new Date(instant);
  const when = new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return `${when} (${zoneWords(zone, locale, at)})`;
}

function everyWords(minutes: number, locale: AppIntentLocale): string {
  const [count, unit] = minutes % 1440 === 0
    ? [minutes / 1440, { vi: "ngày", en: "day" }]
    : minutes % 60 === 0
      ? [minutes / 60, { vi: "giờ", en: "hour" }]
      : [minutes, { vi: "phút", en: "minute" }];
  if (locale === "vi") return count === 1 ? `Mỗi ${unit.vi}` : `Mỗi ${String(count)} ${unit.vi}`;
  return count === 1 ? `Every ${unit.en}` : `Every ${String(count)} ${unit.en}s`;
}

/** 2024-01-01 was a Monday, which is weekday 0 in a calendar rule. */
function weekdayName(day: number, locale: AppIntentLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], { timeZone: "UTC", weekday: "long" }).format(Date.UTC(2024, 0, 1 + day));
}

function monthDayWords(day: number, locale: AppIntentLocale): string {
  if (locale === "vi") return day > 0 ? `ngày ${String(day)}` : day === -1 ? "ngày cuối" : `ngày thứ ${String(-day)} từ cuối tháng`;
  if (day === -1) return "the last day";
  if (day < 0) return `day ${String(-day)} from the end`;
  return `day ${String(day)}`;
}

function calendarWords(rrule: string, locale: AppIntentLocale): string {
  const rule = parseCalendarRule(rrule);
  // A stored rule was checked when it was written; one this build cannot read is said as that, never guessed.
  if (typeof rule === "string") return locale === "vi" ? "Theo lịch" : "On a calendar";
  const vi = locale === "vi";
  const unit = { DAILY: vi ? "ngày" : "day", WEEKLY: vi ? "tuần" : "week", MONTHLY: vi ? "tháng" : "month" }[rule.freq];
  const often = rule.interval === 1
    ? vi ? `Hằng ${unit}` : `Every ${unit}`
    : vi ? `Mỗi ${String(rule.interval)} ${unit}` : `Every ${String(rule.interval)} ${unit}s`;
  const list = new Intl.ListFormat(DATE_LOCALE[locale], { type: "conjunction" });
  const days = rule.weekdays?.map((day) => weekdayName(day, locale));
  const dates = rule.monthDays?.map((day) => monthDayWords(day, locale));
  const on = days !== undefined
    ? vi ? ` vào ${list.format(days)}` : ` on ${list.format(days)}`
    : dates !== undefined
      ? vi ? ` vào ${list.format(dates)}` : ` on ${list.format(dates)}`
      : "";
  const times = rule.hours.flatMap((hour) =>
    rule.minutes.map((minute) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`),
  );
  const at = times.length <= TIMES_LISTED
    ? vi ? ` lúc ${list.format(times)}` : ` at ${list.format(times)}`
    : vi
      ? ` ${String(times.length)} lần mỗi ngày chạy, từ ${times[0]!} đến ${times.at(-1)!}`
      : ` ${String(times.length)} times on each of those days, from ${times[0]!} to ${times.at(-1)!}`;
  return `${often}${on}${at}`;
}

/** When it runs, with the zone its clock times are in. `nextRun` is the instant the zone's offset is read at. */
export function scheduleWords(schedule: AutomationSchedule, locale: AppIntentLocale, nodeZone: string, nextRun?: string): string {
  const vi = locale === "vi";
  const later = (minutes: number | undefined): string =>
    minutes === undefined ? "" : vi ? `, mỗi lần trễ tối đa ${String(minutes)} phút` : `, each time up to ${String(minutes)} minutes later`;
  if ("everyMinutes" in schedule) return `${everyWords(schedule.everyMinutes, locale)}${later(schedule.jitterMinutes)}`;
  if ("at" in schedule) return `${vi ? "Một lần, lúc" : "Once, at"} ${instantWords(schedule.at, nodeZone, locale)}`;
  const { rrule, timezone, endAt, jitterMinutes } = schedule.calendar;
  const until = endAt === undefined ? "" : `${vi ? ", đến " : ", until "}${instantWords(endAt, timezone, locale)}`;
  return `${calendarWords(rrule, locale)} (${zoneWords(timezone, locale, nextRun === undefined ? undefined : new Date(nextRun))})${until}${later(jitterMinutes)}`;
}
