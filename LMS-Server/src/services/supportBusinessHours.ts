import { queryOne } from '../config/database.js';

const localOffset = 2 * 60 * 60 * 1000;
const minute = 60 * 1000;
const day = 24 * 60 * minute;
export const supportCalendarKey = 'support_business_calendar';

type Calendar = { weekdays: number[]; opens: number; closes: number; holidays: Set<string> };
const defaultCalendar: Calendar = { weekdays: [1, 2, 3, 4, 5], opens: 8 * 60, closes: 17 * 60, holidays: new Set() };

function parseTime(value: unknown): number {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

export function getSupportCalendar(): Calendar {
  const row = queryOne<{ value: string }>('SELECT value FROM system_config WHERE key = ?', [supportCalendarKey]);
  if (!row) return defaultCalendar;
  try {
    const { weekdays, opens, closes, holidays = [] } = JSON.parse(row.value);
    const opening = parseTime(opens);
    const closing = parseTime(closes);
    if (!Array.isArray(weekdays) || !weekdays.length ||
        weekdays.some(value => !Number.isInteger(value) || value < 0 || value > 6) ||
        !(opening < closing) || !Array.isArray(holidays) ||
        holidays.some(value => typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))) return defaultCalendar;
    return { weekdays, opens: opening, closes: closing, holidays: new Set(holidays) };
  } catch {
    return defaultCalendar;
  }
}

function hoursFor(midnight: number, calendar: Calendar): [number, number] | null {
  // Johannesburg remains UTC+02:00. The shifted calendar is represented with UTC date methods.
  const date = new Date(midnight);
  if (!calendar.weekdays.includes(date.getUTCDay()) || calendar.holidays.has(date.toISOString().slice(0, 10))) return null;
  return [midnight + calendar.opens * minute, midnight + calendar.closes * minute];
}

export function supportDeadline(start: Date, businessMinutes: number, calendar = getSupportCalendar()): string {
  if (businessMinutes <= 0) return start.toISOString();
  const shifted = start.getTime() + localOffset;
  let remaining = Math.round(businessMinutes * minute);
  let midnight = new Date(shifted).setUTCHours(0, 0, 0, 0);
  while (true) {
    const hours = hoursFor(midnight, calendar);
    if (hours) {
      const begin = Math.max(shifted, hours[0]);
      const available = Math.max(hours[1] - begin, 0);
      if (available >= remaining) return new Date(begin + remaining - localOffset).toISOString();
      remaining -= available;
    }
    midnight += day;
  }
}

export function supportBusinessMillisecondsBetween(start: Date, end: Date, calendar = getSupportCalendar()): number {
  const first = start.getTime() + localOffset;
  const last = end.getTime() + localOffset;
  let total = 0;
  for (let midnight = new Date(first).setUTCHours(0, 0, 0, 0); midnight < last; midnight += day) {
    const hours = hoursFor(midnight, calendar);
    if (hours) total += Math.max(Math.min(last, hours[1]) - Math.max(first, hours[0]), 0);
  }
  return total;
}
