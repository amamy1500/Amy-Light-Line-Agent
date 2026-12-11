import type { BusinessConfig } from "@/lib/business-rules/config";
import { isRingHours, localDate } from "@/lib/business-rules/routing";
import { EVALUATION_CRITERIA } from "@/lib/elevenlabs/criteria";
import { localMinutes, localTimeToUtc } from "@/lib/telephony/hours";
import { currentCustomerSql } from "./current-customer";
import { staleSql, VIEW_WHERE } from "./dashboard";
import type { Queryable } from "./migrate";

// The overview: what needs Amy now, and how the business is doing over a period she picks.
// Every number comes from the same tables (and the same tab rules) as the calls inbox, so a count here
// always matches the tab it links to. Read-only; every query is bounded by a time window or a limit.

export type OverviewPeriod = "today" | "7d" | "30d" | "season";
export const OVERVIEW_PERIODS: OverviewPeriod[] = ["today", "7d", "30d", "season"];

export interface Bucket {
  start: Date;
  /** "9 AM", "Sat 14", "Nov 9". */
  label: string;
}

export interface PeriodWindow {
  period: OverviewPeriod;
  from: Date;
  to: Date;
  /** The same stretch of time just before, for the change shown on each tile; none for the season. */
  previous: { from: Date; to: Date } | null;
  /** How the activity chart splits the window: hours today, days for a week or a month, weeks for the season. */
  bucket: "hour" | "day" | "week";
  buckets: Bucket[];
}

/** "YYYY-MM-DD" plus whole days, on the calendar alone (no clock, so no daylight-saving slips). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The light season runs September to February: the 1st of September it started. */
export function seasonStart(today: string): string {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return `${m >= 9 ? y : y - 1}-09-01`;
}

const PERIOD_DAYS: Record<Exclude<OverviewPeriod, "season">, number> = { today: 1, "7d": 7, "30d": 30 };

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Sat 14" for a day in a week, "Nov 14" otherwise. */
function dayLabel(date: string, withWeekday: boolean): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d));
  return withWeekday ? `${WEEKDAY[at.getUTCDay()]} ${d}` : `${MONTH[m - 1]} ${d}`;
}

function hourLabel(hour: number): string {
  if (hour === 0) return "12 AM";
  if (hour === 12) return "12 PM";
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

/** The window for a period, ending now, in the business's time zone. */
export function periodWindow(period: OverviewPeriod, now: Date, timezone: string): PeriodWindow {
  const today = localDate(now, timezone);
  const midnight = (date: string) => localTimeToUtc(date, "00:00", timezone);

  if (period === "season") {
    const first = seasonStart(today);
    // Weeks start on Monday; the first one starts on the season's first day.
    const buckets: Bucket[] = [];
    let date = first;
    while (date <= today) {
      buckets.push({ start: midnight(date), label: dayLabel(date, false) });
      const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
      date = addDays(date, weekday === 1 ? 7 : (8 - weekday) % 7 || 7);
    }
    return { period, from: midnight(first), to: now, previous: null, bucket: "week", buckets };
  }

  const days = PERIOD_DAYS[period];
  const firstDay = addDays(today, -(days - 1));
  const from = midnight(firstDay);
  const prevFrom = midnight(addDays(firstDay, -days));
  const previous = { from: prevFrom, to: new Date(prevFrom.getTime() + (now.getTime() - from.getTime())) };

  if (period === "today") {
    const hourNow = Math.floor(localMinutes(now, timezone) / 60);
    const buckets = Array.from({ length: hourNow + 1 }, (_, h) => ({
      start: localTimeToUtc(today, `${String(h).padStart(2, "0")}:00`, timezone),
      label: hourLabel(h),
    }));
    return { period, from, to: now, previous, bucket: "hour", buckets };
  }

  const buckets = Array.from({ length: days }, (_, i) => {
    const date = addDays(firstDay, i);
    return { start: midnight(date), label: dayLabel(date, days <= 7) };
  });
  return { period, from, to: now, previous, bucket: "day", buckets };
}

// ---------------------------------------------------------------- what needs Amy now

export interface Attention {
  /** Callers on the "Needs you" list: due now, not with Josh, not parked until later. */
  waiting: number;
  /** ...handed to someone else ("Waiting on Josh"), and parked for later. */
  withOthers: number;
  later: number;
  /** ...the hottest callers among them. */
  hotWaiting: number;
  /** ...callers the assistant flagged urgent mid-call. */
  urgentWaiting: number;
  /** ...waiting more than a day; untouched for a week ("Waiting over a week" on the list). */
  waitingOverADay: number;
  stale: number;
  /** When the longest-waiting caller's callback was opened. */
  oldestWaitingSince: Date | null;
  /** Calls tagged "Check what was said". */
  needsReview: number;
  /** The latest call to any of the office's numbers. */
  lastCallAt: Date | null;
}

/** An open callback that's on "Needs you" at `now` (the inbox's needs_you rule, with the page's clock). */
const DUE = "(t.waiting_on is null and (t.next_try_at is null or t.next_try_at <= $1::timestamptz))";

export async function attention(db: Queryable, now: Date): Promise<Attention> {
  const { rows } = await db.query<Record<keyof Attention, unknown>>(
    `select (count(*) filter (where ${DUE}))::int as waiting,
            (count(*) filter (where t.waiting_on is not null))::int as "withOthers",
            (count(*) filter (where t.waiting_on is null and t.next_try_at > $1::timestamptz))::int as later,
            (count(*) filter (where ${DUE} and l.intent = 'hot'))::int as "hotWaiting",
            (count(*) filter (where ${DUE} and exists (select 1 from public.outbox o where o.lead_id = l.id and o.kind = 'urgent')))::int as "urgentWaiting",
            (count(*) filter (where ${DUE} and t.created_at < $1::timestamptz - interval '24 hours'))::int as "waitingOverADay",
            (count(*) filter (where ${DUE} and ${staleSql("$1::timestamptz")}))::int as stale,
            min(t.created_at) filter (where ${DUE}) as "oldestWaitingSince",
            (select count(*)::int from public.lead r where r.needs_review) as "needsReview",
            (select max(c.started_at) from public.call c) as "lastCallAt"
       from public.task t join public.lead l on l.id = t.lead_id
      where t.kind = 'callback' and t.status = 'open'`,
    [now.toISOString()],
  );
  const r = rows[0]!;
  return {
    waiting: Number(r.waiting),
    withOthers: Number(r.withOthers),
    later: Number(r.later),
    hotWaiting: Number(r.hotWaiting),
    urgentWaiting: Number(r.urgentWaiting),
    waitingOverADay: Number(r.waitingOverADay),
    stale: Number(r.stale),
    oldestWaitingSince: r.oldestWaitingSince ? new Date(r.oldestWaitingSince as string) : null,
    needsReview: Number(r.needsReview),
    lastCallAt: r.lastCallAt ? new Date(r.lastCallAt as string) : null,
  };
}

// ---------------------------------------------------------------- results for a period

export interface PeriodTotals {
  /** Every call to the business's numbers. */
  calls: number;
  /** ...the assistant talked to. */
  assistantCalls: number;
  /** Leads that aren't spam, duplicates or empty hang-ups (the inbox's rules). */
  leads: number;
  /** ...ready to talk. */
  hotLeads: number;
  /** Spam, duplicates and hang-ups that left nothing: the inbox's "Spam & hang-ups" tab. */
  noise: number;
  /** Real leads from the window that Amy has called back or logged an outcome for. */
  calledBack: number;
  /** Leads marked Won during the window, and what they're worth. */
  won: number;
  wonCents: number;
  /** The middle time from a callback being opened to Amy logging it, for callbacks logged in the window. */
  medianMinutesToCallback: number | null;
  /** Real leads from the window marked "Not going ahead", and those nobody has followed up yet. */
  lost: number;
  stillOpen: number;
  /** Calls the assistant flagged urgent. */
  urgent: number;
  /** Alert emails and texts to Amy: delivered, and given up on. */
  alertsSent: number;
  alertsFailed: number;
}

const OPEN_CALLBACK = "left join public.task t on t.lead_id = l.id and t.kind = 'callback' and t.status = 'open'";
const FOLLOWED_UP_STATES = "('attempted', 'connected', 'qualified', 'quoted', 'booked', 'won', 'lost')";

export async function periodTotals(db: Queryable, from: Date, to: Date): Promise<PeriodTotals> {
  const { rows } = await db.query<Record<keyof PeriodTotals, unknown>>(
    `with leads as (
       select l.id, l.state, l.intent, (${VIEW_WHERE.noise}) as noise
         from public.lead l ${OPEN_CALLBACK}
        where l.created_at >= $1 and l.created_at < $2
     ), won as (
       select distinct l.id, l.amount_cents
         from public.event e join public.lead l on l.id = e.aggregate_id
        where e.aggregate_type = 'lead' and e.type = 'lead.state_changed' and e.payload ->> 'to' = 'won'
          and e.occurred_at >= $1 and e.occurred_at < $2 and l.state = 'won'
     )
     select
       (select count(*)::int from public.call c where c.started_at >= $1 and c.started_at < $2) as calls,
       (select count(*)::int from public.agent_session s where s.started_at >= $1 and s.started_at < $2) as "assistantCalls",
       (select count(*)::int from leads where not noise) as leads,
       (select count(*)::int from leads where not noise and intent = 'hot') as "hotLeads",
       (select count(*)::int from leads where noise) as noise,
       (select count(*)::int from leads x where not x.noise and (x.state in ${FOLLOWED_UP_STATES}
          or exists (select 1 from public.task d where d.lead_id = x.id and d.kind = 'callback' and d.completed_at is not null))) as "calledBack",
       (select count(*)::int from leads where not noise and state = 'lost') as lost,
       (select count(*)::int from leads x where not x.noise and x.state not in ${FOLLOWED_UP_STATES}
          and not exists (select 1 from public.task d where d.lead_id = x.id and d.kind = 'callback' and d.completed_at is not null)) as "stillOpen",
       (select count(*)::int from won) as won,
       (select coalesce(sum(amount_cents), 0)::bigint from won) as "wonCents",
       (select percentile_cont(0.5) within group (order by extract(epoch from (d.completed_at - d.created_at)) / 60)
          from public.task d where d.kind = 'callback' and d.completed_at >= $1 and d.completed_at < $2) as "medianMinutesToCallback",
       (select count(distinct coalesce(o.call_id::text, o.id::text))::int from public.outbox o
         where o.kind = 'urgent' and o.created_at >= $1 and o.created_at < $2) as urgent,
       (select count(*)::int from public.outbox o where o.status = 'sent' and o.created_at >= $1 and o.created_at < $2) as "alertsSent",
       (select count(*)::int from public.outbox o where o.status = 'failed' and o.created_at >= $1 and o.created_at < $2) as "alertsFailed"`,
    [from.toISOString(), to.toISOString()],
  );
  const r = rows[0]!;
  return {
    calls: Number(r.calls),
    assistantCalls: Number(r.assistantCalls),
    leads: Number(r.leads),
    hotLeads: Number(r.hotLeads),
    noise: Number(r.noise),
    calledBack: Number(r.calledBack),
    won: Number(r.won),
    wonCents: Number(r.wonCents),
    medianMinutesToCallback: r.medianMinutesToCallback === null ? null : Math.round(Number(r.medianMinutesToCallback)),
    lost: Number(r.lost),
    stillOpen: Number(r.stillOpen),
    urgent: Number(r.urgent),
    alertsSent: Number(r.alertsSent),
    alertsFailed: Number(r.alertsFailed),
  };
}

// ---------------------------------------------------------------- when calls come in

export interface Activity {
  /** Calls per bucket, how many are real leads, and how many came outside ring hours; same order as the window's buckets. */
  perBucket: Array<{ calls: number; leads: number; outside: number }>;
  /** Calls by local hour of day, 0–23. */
  byHour: number[];
  /** Calls by local weekday, 0 = Sunday. */
  byWeekday: number[];
  /** Calls outside the office's ring hours (evenings, Sundays, closed days). */
  outsideHours: number;
  calls: number;
}

/** Bucketed in code from the window's call times, so the chart and the hour split read the same rows. */
export async function activity(db: Queryable, window: PeriodWindow, config: Pick<BusinessConfig, "ringHours" | "timezone" | "closures">): Promise<Activity> {
  const { rows } = await db.query<{ startedAt: Date | string; lead: boolean }>(
    `select c.started_at as "startedAt", (l.id is not null and not (${VIEW_WHERE.noise})) as lead
       from public.call c
       left join public.lead l on l.id = c.lead_id
       ${OPEN_CALLBACK}
      where c.started_at >= $1 and c.started_at < $2
      order by c.started_at
      limit 50000`,
    [window.from.toISOString(), window.to.toISOString()],
  );
  const perBucket = window.buckets.map(() => ({ calls: 0, leads: 0, outside: 0 }));
  const byHour = Array.from({ length: 24 }, () => 0);
  const byWeekday = Array.from({ length: 7 }, () => 0);
  const weekdayOf = new Intl.DateTimeFormat("en-US", { timeZone: config.timezone, weekday: "short" });
  let outsideHours = 0;
  const starts = window.buckets.map((b) => b.start.getTime());
  for (const row of rows) {
    const at = new Date(row.startedAt);
    let i = starts.length - 1;
    while (i > 0 && starts[i]! > at.getTime()) i--;
    perBucket[i]!.calls++;
    if (row.lead) perBucket[i]!.leads++;
    byHour[Math.floor(localMinutes(at, config.timezone) / 60)]!++;
    byWeekday[WEEKDAY.indexOf(weekdayOf.format(at))]!++;
    if (!isRingHours(config, at)) {
      outsideHours++;
      perBucket[i]!.outside++;
    }
  }
  return { perBucket, byHour, byWeekday, outsideHours, calls: rows.length };
}

// ---------------------------------------------------------------- who calls, and what for

export interface Share {
  key: string;
  label: string;
  count: number;
  /** ...of which marked Won so far, and what they're worth. */
  won: number;
  wonCents: number;
}

export interface CallerMix {
  jobs: Share[];
  /** Existing customers (lights we put up before) vs new ones. */
  existing: number;
  fresh: number;
  commercial: number;
  residential: number;
  /** Leads that said what they wanted done; the rest didn't get that far. */
  total: number;
}

const JOB_LABEL: Record<string, string> = {
  new_installation: "New installation",
  reinstall_existing: "Put up again",
  repair: "Repair",
  takedown: "Takedown",
  other: "Something else",
  unknown: "Not said yet",
};

export async function callerMix(db: Queryable, from: Date, to: Date): Promise<CallerMix> {
  const params = [from.toISOString(), to.toISOString()];
  const real = `from public.lead l ${OPEN_CALLBACK} where l.created_at >= $1 and l.created_at < $2 and not (${VIEW_WHERE.noise})`;
  const [jobs, kinds] = await Promise.all([
    db.query<{ key: string; count: number; won: number; wonCents: string | number }>(
      `select coalesce((select f.value from public.lead_fact_current f where f.lead_id = l.id and f.field = 'job_type'), 'unknown') as key,
              count(*)::int as count,
              (count(*) filter (where l.state = 'won'))::int as won,
              (coalesce(sum(l.amount_cents) filter (where l.state = 'won'), 0))::bigint as "wonCents"
         ${real} group by 1 order by 2 desc, 1`,
      params,
    ),
    db.query<{ existing: number; commercial: number; residential: number; total: number }>(
      `select (count(*) filter (where l.customer_type = 'returning' or ${currentCustomerSql("l.id")}))::int as existing,
              (count(*) filter (where l.property_type = 'commercial'))::int as commercial,
              (count(*) filter (where l.property_type = 'residential'))::int as residential,
              count(*)::int as total
         ${real}`,
      params,
    ),
  ]);
  const k = kinds.rows[0]!;
  return {
    jobs: jobs.rows.map((r) => ({
      key: r.key,
      label: JOB_LABEL[r.key] ?? r.key.replace(/_/g, " "),
      count: Number(r.count),
      won: Number(r.won),
      wonCents: Number(r.wonCents),
    })),
    existing: Number(k.existing),
    fresh: Number(k.total) - Number(k.existing),
    commercial: Number(k.commercial),
    residential: Number(k.residential),
    total: Number(k.total),
  };
}

// ---------------------------------------------------------------- how the assistant did

export interface CheckResult {
  id: string;
  name: string;
  passed: number;
  failed: number;
}

export interface AssistantChecks {
  /** Calls the vendor graded in the window. */
  graded: number;
  /** Lowest pass rate first; checks that never applied are left out. */
  checks: CheckResult[];
}

const CRITERION_NAME = new Map(EVALUATION_CRITERIA.map((c) => [c.id, c.name]));

export async function assistantChecks(db: Queryable, from: Date, to: Date): Promise<AssistantChecks> {
  const params = [from.toISOString(), to.toISOString()];
  const inWindow = "s.started_at >= $1 and s.started_at < $2 and jsonb_typeof(s.evaluation) = 'object'";
  const [checks, count] = await Promise.all([
    db.query<{ id: string; passed: number; failed: number }>(
      `select e.key as id,
              (count(*) filter (where e.value ->> 'result' = 'success'))::int as passed,
              (count(*) filter (where e.value ->> 'result' = 'failure'))::int as failed
         from public.agent_session s cross join lateral jsonb_each(s.evaluation) e
        where ${inWindow}
        group by e.key`,
      params,
    ),
    db.query<{ n: number }>(`select count(*)::int as n from public.agent_session s where ${inWindow} and s.evaluation <> '{}'::jsonb`, params),
  ]);
  const rate = (c: { passed: number; failed: number }) => c.passed / (c.passed + c.failed);
  return {
    graded: Number(count.rows[0]?.n ?? 0),
    checks: checks.rows
      .map((c) => ({ id: c.id, name: CRITERION_NAME.get(c.id) ?? c.id.replace(/_/g, " "), passed: Number(c.passed), failed: Number(c.failed) }))
      .filter((c) => c.passed + c.failed > 0)
      .sort((a, b) => rate(a) - rate(b) || b.failed - a.failed || a.name.localeCompare(b.name)),
  };
}
