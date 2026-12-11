import { localMinutes, localTimeToUtc, parseClock } from "@/lib/telephony/hours";
import type { BusinessConfig } from "./config";
import { localDate } from "./routing";

/**
 * When a caller comes back to the top of Amy's list (Pavan, 2026-12-03; docs/research/follow-up-console.md):
 * after "No answer" or "Left voicemail", and for "Remind me". Pure functions of the config and the clock.
 *
 * The hours are the team's callback hours (Settings → Callbacks; Amy: weekdays nine to five). Without them,
 * the legal calling window: Mon–Sat 9 AM–8 PM, Sun noon–8 PM (lib/business-rules/quiet-hours.ts).
 */

type Day = { open: number; close: number };
type Hours = Pick<BusinessConfig, "callbackHours" | "timezone"> & { closures?: BusinessConfig["closures"] };

/** A try later today needs at least this long before calling hours end, or it moves to the next morning. */
const RETRY_GAP_MINUTES = 180;
const LATE_IN_DAY_MINUTES = 45;

/** A day's calling hours, or null on a day off or a closed day (Settings → Hours & closed days: Christmas). */
function hoursFor(config: Hours, weekday: number, date?: string): Day | null {
  if (date && (config.closures ?? []).some((c) => c.date === date)) return null;
  if (config.callbackHours?.length) {
    const h = config.callbackHours.find((w) => w.day === weekday);
    return h ? { open: parseClock(h.open), close: parseClock(h.close) } : null;
  }
  return { open: weekday === 0 ? 12 * 60 : 9 * 60, close: 20 * 60 };
}

function shift(date: string, days: number): { date: string; weekday: number } {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() };
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** When calling hours next open on a later day than today (tomorrow, or Monday after a Friday). */
export function nextMorning(config: Hours, now: Date): Date {
  const today = localDate(now, config.timezone);
  for (let i = 1; i <= 21; i++) {
    const day = shift(today, i);
    const hours = hoursFor(config, day.weekday, day.date);
    if (hours) return localTimeToUtc(day.date, clock(hours.open), config.timezone);
  }
  return new Date(now.getTime() + 24 * 3600_000);
}

/** Today's calling hours, if today has them. */
function todayHours(config: Hours, now: Date): Day | null {
  const today = shift(localDate(now, config.timezone), 0);
  return hoursFor(config, today.weekday, today.date);
}

/** True when today has calling hours and isn't a closed day. */
export function callingDay(config: Hours, now: Date): boolean {
  return todayHours(config, now) !== null;
}

/**
 * After "No answer" or "Left voicemail": a few hours later if that's still inside today's calling hours,
 * otherwise when they next open. Before hours open today, at opening time.
 */
export function retryAt(config: Hours, now: Date): Date {
  const hours = todayHours(config, now);
  const minute = localMinutes(now, config.timezone);
  if (hours && minute < hours.open) {
    return localTimeToUtc(localDate(now, config.timezone), clock(hours.open), config.timezone);
  }
  if (hours && minute + RETRY_GAP_MINUTES <= hours.close - LATE_IN_DAY_MINUTES) {
    return new Date(now.getTime() + RETRY_GAP_MINUTES * 60_000);
  }
  return nextMorning(config, now);
}

export type RemindKey = "open" | "1h" | "3h" | "tomorrow";

export interface RemindOption {
  key: RemindKey;
  label: string;
  at: Date;
}

/** "Remind me" choices that make sense right now: later today only while calling hours have room for it. */
export function remindOptions(config: Hours, now: Date): RemindOption[] {
  const hours = todayHours(config, now);
  const minute = localMinutes(now, config.timezone);
  const open = hours ? minute >= hours.open && minute < hours.close : false;
  const out: RemindOption[] = [];
  // Before calling hours open today: "At 9 AM" today, not tomorrow.
  if (hours && minute < hours.open) {
    const at = localTimeToUtc(localDate(now, config.timezone), clock(hours.open), config.timezone);
    out.push({ key: "open", label: `At ${new Intl.DateTimeFormat("en-US", { timeZone: config.timezone, hour: "numeric", minute: "2-digit" }).format(at).replace(":00", "")} today`, at });
  }
  if (open && hours && minute + 60 <= hours.close) out.push({ key: "1h", label: "In 1 hour", at: new Date(now.getTime() + 3600_000) });
  if (open && hours && minute + 180 <= hours.close) out.push({ key: "3h", label: "In 3 hours", at: new Date(now.getTime() + 3 * 3600_000) });
  out.push({ key: "tomorrow", label: nextMorningLabel(config, now), at: nextMorning(config, now) });
  return out;
}

/** "Tomorrow morning", or "Monday morning" when tomorrow has no calling hours. */
export function nextMorningLabel(config: Hours, now: Date): string {
  const at = nextMorning(config, now);
  const days = Math.round((Date.parse(`${localDate(at, config.timezone)}T12:00:00Z`) - Date.parse(`${localDate(now, config.timezone)}T12:00:00Z`)) / 86_400_000);
  if (days <= 1) return "Tomorrow morning";
  return `${new Intl.DateTimeFormat("en-US", { timeZone: config.timezone, weekday: "long" }).format(at)} morning`;
}

/** The time a hidden caller comes back, as Amy reads it: "at 2:15 PM", "tomorrow at 9 AM", "Mon at 9 AM". */
export function backAtLabel(at: Date, now: Date, timeZone: string): string {
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at).replace(":00", "");
  const days = Math.round((Date.parse(`${localDate(at, timeZone)}T12:00:00Z`) - Date.parse(`${localDate(now, timeZone)}T12:00:00Z`)) / 86_400_000);
  if (days <= 0) return `at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  return `${new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(at)} at ${time}`;
}
