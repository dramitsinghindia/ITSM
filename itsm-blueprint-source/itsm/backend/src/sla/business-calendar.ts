/**
 * Business-hours arithmetic with no runtime dependencies.
 *
 * All instants are epoch milliseconds (UTC). A calendar describes working
 * intervals in its own IANA timezone, so "09:00-17:00 Europe/London" stays
 * correct across DST changes: wall-clock times are resolved to UTC per day.
 */

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday

export interface WorkInterval {
  /** Local wall-clock time, "HH:mm". `end` may be "24:00". */
  start: string;
  end: string;
}

export interface BusinessCalendar {
  id: string;
  /** IANA zone, e.g. "Asia/Kolkata". */
  timezone: string;
  /** Working intervals per weekday. A missing or empty day is non-working. */
  week: Partial<Record<Weekday, WorkInterval[]>>;
  /** Local dates ("YYYY-MM-DD") with no working time. */
  holidays: ReadonlySet<string>;
}

export const ALWAYS_ON: BusinessCalendar = {
  id: '24x7',
  timezone: 'UTC',
  week: Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: '00:00', end: '24:00' }]]),
  ) as BusinessCalendar['week'],
  holidays: new Set(),
};

const DAY_MS = 86_400_000;
/** Upper bound on the search for working time: ten years of days. */
const MAX_DAYS = 3660;

interface LocalDate {
  y: number;
  m: number; // 1-12
  d: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timezone, f);
  }
  return f;
}

/** Offset of `timezone` from UTC at `instant`, in ms (east of Greenwich is positive). */
function offsetAt(timezone: string, instant: number): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(timezone).formatToParts(new Date(instant))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

function localDateOf(timezone: string, instant: number): LocalDate {
  const shifted = new Date(instant + offsetAt(timezone, instant));
  return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth() + 1, d: shifted.getUTCDate() };
}

/**
 * Resolve a local wall-clock time to a UTC instant.
 * In a DST gap (the wall time does not exist) the result is the first valid
 * instant after the gap; in an overlap it is the earlier of the two instants.
 */
function localToUtc(timezone: string, date: LocalDate, minutes: number): number {
  const wall = Date.UTC(date.y, date.m - 1, date.d) + minutes * 60_000;
  const first = wall - offsetAt(timezone, wall);
  const second = wall - offsetAt(timezone, first);
  if (first === second) return first;
  // The two guesses straddle a transition. A guess is valid when converting it
  // back to wall time gives what was asked for.
  const firstOk = first + offsetAt(timezone, first) === wall;
  const secondOk = second + offsetAt(timezone, second) === wall;
  if (firstOk && secondOk) return Math.min(first, second); // overlap
  if (firstOk) return first;
  if (secondOk) return second;
  return Math.max(first, second); // gap
}

function addDays(date: LocalDate, days: number): LocalDate {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d) + days * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function isoDate(date: LocalDate): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.y}-${p(date.m)}-${p(date.d)}`;
}

function weekdayOf(date: LocalDate): Weekday {
  return new Date(Date.UTC(date.y, date.m - 1, date.d)).getUTCDay() as Weekday;
}

function parseMinutes(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new Error(`Invalid time "${hhmm}", expected HH:mm`);
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  if (minutes < 0 || minutes > 1440) throw new Error(`Time out of range: "${hhmm}"`);
  return minutes;
}

/** Working intervals of one local day as UTC [start, end) pairs, in order. */
function intervalsOn(cal: BusinessCalendar, date: LocalDate): Array<[number, number]> {
  if (cal.holidays.has(isoDate(date))) return [];
  const day = cal.week[weekdayOf(date)] ?? [];
  return day
    .map(({ start, end }): [number, number] => [
      localToUtc(cal.timezone, date, parseMinutes(start)),
      localToUtc(cal.timezone, date, parseMinutes(end)),
    ])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
}

/** Throws when the calendar is malformed. Call once when a calendar is saved. */
export function validateCalendar(cal: BusinessCalendar): void {
  formatter(cal.timezone); // throws RangeError on an unknown zone
  let total = 0;
  for (const [day, intervals] of Object.entries(cal.week)) {
    let previousEnd = -1;
    const sorted = [...(intervals ?? [])].sort((a, b) => parseMinutes(a.start) - parseMinutes(b.start));
    for (const i of sorted) {
      const s = parseMinutes(i.start);
      const e = parseMinutes(i.end);
      if (e <= s) throw new Error(`Weekday ${day}: interval ${i.start}-${i.end} is empty`);
      if (s < previousEnd) throw new Error(`Weekday ${day}: intervals overlap at ${i.start}`);
      previousEnd = e;
      total += e - s;
    }
  }
  if (total === 0) throw new Error('Calendar has no working time');
}

/** Working milliseconds in [from, to). Zero when `to <= from`. */
export function businessMsBetween(cal: BusinessCalendar, from: number, to: number): number {
  if (to <= from) return 0;
  let total = 0;
  // Start one local day early: an interval ending at 24:00 can spill past
  // local midnight on a DST day.
  let date = addDays(localDateOf(cal.timezone, from), -1);
  const last = localDateOf(cal.timezone, to);
  const lastKey = isoDate(last);
  for (let i = 0; i < MAX_DAYS + 2; i++) {
    for (const [s, e] of intervalsOn(cal, date)) {
      const lo = Math.max(s, from);
      const hi = Math.min(e, to);
      if (hi > lo) total += hi - lo;
    }
    if (isoDate(date) === lastKey) return total;
    date = addDays(date, 1);
  }
  throw new Error('Range exceeds the supported SLA horizon');
}

/**
 * The instant at which `ms` of working time has elapsed after `from`.
 * With `ms = 0` this is `from` itself when inside working hours, otherwise the
 * start of the next working interval.
 */
export function addBusinessMs(cal: BusinessCalendar, from: number, ms: number): number {
  if (ms < 0) throw new Error('ms must be >= 0');
  let remaining = ms;
  let date = addDays(localDateOf(cal.timezone, from), -1);
  for (let i = 0; i < MAX_DAYS; i++) {
    for (const [s, e] of intervalsOn(cal, date)) {
      if (e <= from) continue;
      const lo = Math.max(s, from);
      const available = e - lo;
      if (remaining < available) return lo + remaining;
      if (remaining === available) return e; // due at closing time, not next morning
      remaining -= available;
    }
    date = addDays(date, 1);
  }
  throw new Error(`Calendar ${cal.id} has no working time within ${MAX_DAYS} days`);
}

/** True when `instant` falls inside a working interval. */
export function isBusinessTime(cal: BusinessCalendar, instant: number): boolean {
  return addBusinessMs(cal, instant, 0) === instant;
}
