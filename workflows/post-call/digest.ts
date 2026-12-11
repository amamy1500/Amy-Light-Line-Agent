import { enqueueJob, type ClaimedJob } from "@/lib/db/agent";
import { DEFAULT_ALERTS, type BusinessConfig } from "@/lib/business-rules/config";
import { loadActiveConfig } from "@/lib/db/config";
import { emailUsage, summariesPaused } from "@/lib/db/email-budget";
import type { Queryable } from "@/lib/db/migrate";
import { localDate } from "@/lib/business-rules/routing";
import { DANGER_SQL, staleSql } from "@/lib/db/dashboard";
import { BUCKET_LABEL, bucketOf, waitText } from "@/lib/server/follow-up-view";
import { localTimeToUtc } from "@/lib/telephony/hours";
import { callingDay } from "@/lib/business-rules/follow-up-times";

/**
 * Amy's two summary emails (Pavan, 2026-12-03: email is the doorbell, the console does the reminding):
 *  - the morning list: who to call, who's with Josh, and the likely spam held back from alerting her one by one
 *    (docs/research/spam-screening.md). Only when there's something on it, only on days with callback hours.
 *  - the afternoon check: one more email, only if a "ready to talk" or urgent caller still hasn't been touched.
 * Both share a subject per day, so Gmail keeps them in one thread. They pause before the email allowance runs out.
 * Plus one danger follow-up per danger report nobody has taken in 20 minutes; that one never pauses.
 */

export { localTimeToUtc };

/** The next summary time after `now`: today at `time` local (8:00 unless Amy changed it), or tomorrow if that has passed. */
export function nextDigestAt(now: Date, timeZone: string, time = DEFAULT_ALERTS.dailySummaryTime): { at: Date; date: string } {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const at = localTimeToUtc(today, time, timeZone);
  if (at > now) return { at, date: today };
  const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(now.getTime() + 24 * 3600 * 1000),
  );
  return { at: localTimeToUtc(tomorrow, time, timeZone), date: tomorrow };
}

/**
 * Makes sure each business with alert contacts has its next morning list and afternoon check scheduled
 * (idempotent per day). One already queued for an old time still goes out once; a new time applies from the next day.
 */
export async function ensureDigestJobs(db: Queryable, now: Date = new Date()): Promise<void> {
  const { rows } = await db.query<{ tenant_id: string; business_id: string }>(
    `select distinct b.tenant_id, b.id as business_id
       from public.business b join public.alert_contact ac on ac.business_id = b.id and ac.active`,
  );
  for (const row of rows) {
    const config = (await loadActiveConfig(db, row.business_id).catch(() => null))?.config;
    const alerts = config?.alerts ?? DEFAULT_ALERTS;
    const tz = config?.timezone ?? "America/Chicago";
    const schedule = async (kind: "daily_digest" | "afternoon_check", time: string) => {
      const next = nextDigestAt(now, tz, time);
      await enqueueJob(db, {
        tenantId: row.tenant_id,
        businessId: row.business_id,
        kind,
        subjectId: row.business_id,
        dedupeKey: `${kind}:${row.business_id}:${next.date}`,
        runAfterSeconds: Math.max(0, Math.round((next.at.getTime() - now.getTime()) / 1000)),
      });
    };
    if (alerts.dailySummary) await schedule("daily_digest", alerts.dailySummaryTime);
    if (alerts.afternoonCheck) await schedule("afternoon_check", alerts.afternoonCheckTime);
  }
}

/** True when today has callback hours and isn't a closed day: no summaries on the team's days off or holidays. */
function workingDay(config: BusinessConfig | undefined, now: Date): boolean {
  if (!config) return true;
  return callingDay(config, now);
}

interface Waiting {
  name: string | null;
  phone: string | null;
  intent: string;
  urgent: string | null;
  urgentAt: string | null;
  ackAt: string | null;
  since: string;
  calledAgainAt: string | null;
  lastActionAt: string | null;
}

/** Callers on "Needs you" for one business at `now`, in Amy's order (dashboard.ts NEEDS_YOU_ORDER). */
async function needsYou(db: Queryable, businessId: string, now: Date, untouchedFor?: number): Promise<Waiting[]> {
  const { rows } = await db.query<Waiting>(
    `select l.contact_name as name, l.contact_phone as phone, l.intent, u.kind as urgent, u.at as "urgentAt", l.urgent_ack_at as "ackAt", t.created_at as since,
            t.called_again_at as "calledAgainAt", t.last_action_at as "lastActionAt"
       from public.task t join public.lead l on l.id = t.lead_id
       left join lateral (select coalesce(o.detail ->> 'urgent', 'urgent') as kind, o.created_at as at from public.outbox o
                           where o.lead_id = l.id and o.kind = 'urgent' order by o.created_at desc limit 1) u on true
      where t.business_id = $1 and t.kind = 'callback' and t.status = 'open'
        and t.waiting_on is null and (t.next_try_at is null or t.next_try_at <= $2::timestamptz)
        ${untouchedFor === undefined ? "" : `and t.tries = 0 and t.dialed_at is null and t.last_action_at is null
        and t.created_at < $2::timestamptz - make_interval(mins => ${Math.round(untouchedFor)})
        and (l.intent = 'hot' or u.kind is not null) and not ${staleSql("$2::timestamptz")}`}
      order by case when ${DANGER_SQL} then 0 when ${staleSql("$2::timestamptz")} then 4
                    when u.kind is not null then 1 when l.intent = 'hot' then 2 else 3 end, t.created_at asc`,
    [businessId, now.toISOString()],
  );
  return rows;
}

function topLines(list: Waiting[], now: Date): Array<{ name: string; label: string; wait: string }> {
  return list.slice(0, 5).map((w) => ({
    name: w.name ?? (w.phone ? `Caller ending ${w.phone.replace(/\D/g, "").slice(-4)}` : "A caller"),
    label: BUCKET_LABEL[
      bucketOf(
        {
          urgentKind: w.urgent,
          urgentAt: w.urgentAt ? new Date(w.urgentAt) : null,
          urgentAckAt: w.ackAt ? new Date(w.ackAt) : null,
          intent: w.intent as never,
          waitingSince: new Date(w.since),
          calledAgainAt: w.calledAgainAt ? new Date(w.calledAgainAt) : null,
          lastActionAt: w.lastActionAt ? new Date(w.lastActionAt) : null,
          createdAt: new Date(w.since),
        },
        now,
      )
    ],
    wait: waitText((now.getTime() - new Date(w.since).getTime()) / 60_000),
  }));
}

async function queueSummary(db: Queryable, job: ClaimedJob, detail: Record<string, unknown>): Promise<void> {
  await db.query(
    `insert into public.outbox (tenant_id, business_id, lead_id, call_id, kind, channel, to_address, dedupe_key, detail)
     select $1, $2, null, null, 'digest', ac.channel, ac.address, $3 || ':' || ac.id::text, $4::jsonb
       from public.alert_contact ac where ac.business_id = $2 and ac.active
     on conflict (dedupe_key) do nothing`,
    [job.tenantId, job.businessId, `digest:${job.id}`, JSON.stringify(detail)],
  );
}

export interface SummaryResult {
  sent: boolean;
  needs: number;
  held?: number;
  why?: "nothing" | "day_off" | "email_allowance";
}

/** The morning list: who to call today, who's with Josh, and the calls held back as likely spam. */
export async function processDigest(db: Queryable, job: ClaimedJob, now: Date = new Date()): Promise<SummaryResult> {
  const config = (await loadActiveConfig(db, job.businessId).catch(() => null))?.config;
  const tz = config?.timezone ?? "America/Chicago";
  // Likely spam since the last list went out (a Monday list covers the weekend), at most a week.
  const { rows: heldRows } = await db.query<{ n: number | string }>(
    `select count(*) as n from public.event
      where business_id = $1 and type = 'alert.held'
        and occurred_at > greatest($2::timestamptz - interval '7 days',
              coalesce((select max(o.created_at) from public.outbox o where o.business_id = $1 and o.kind = 'digest'
                          and coalesce(o.detail ->> 'list', 'morning') = 'morning'), $2::timestamptz - interval '24 hours'))`,
    [job.businessId, now.toISOString()],
  );
  const held = Number(heldRows[0]?.n ?? 0);
  const list = await needsYou(db, job.businessId, now);
  if (list.length === 0 && held === 0) return { sent: false, needs: 0, held, why: "nothing" };
  if (!workingDay(config, now)) return { sent: false, needs: list.length, held, why: "day_off" };
  if (summariesPaused(await emailUsage(db, now))) return { sent: false, needs: list.length, held, why: "email_allowance" };

  const { rows: other } = await db.query<{ with_others: number | string; later_today: number | string; josh_overdue: number | string }>(
    `select count(*) filter (where t.waiting_on is not null) as with_others,
            count(*) filter (where t.waiting_on is not null and t.last_action_at < $2::timestamptz - interval '2 days') as josh_overdue,
            count(*) filter (where t.waiting_on is null and t.next_try_at > $2::timestamptz
                               and t.next_try_at < $3::timestamptz) as later_today
       from public.task t where t.business_id = $1 and t.kind = 'callback' and t.status = 'open'`,
    [job.businessId, now.toISOString(), localTimeToUtc(localDate(new Date(now.getTime() + 86_400_000), tz), "00:00", tz).toISOString()],
  );
  await queueSummary(db, job, {
    list: "morning",
    date: localDate(now, tz),
    needs: list.length,
    top: topLines(list, now),
    withOthers: Number(other[0]?.with_others ?? 0),
    withOthersOverdue: Number(other[0]?.josh_overdue ?? 0),
    laterToday: Number(other[0]?.later_today ?? 0),
    held,
    hours: 24,
    sendTo: config?.followUp.sendTo ?? "Josh",
  });
  return { sent: true, needs: list.length, held };
}

/** A "ready to talk" or urgent caller nobody has touched for this long goes in the afternoon check. */
export const AFTERNOON_UNTOUCHED_MINUTES = 120;

/** The afternoon check: one email, only for "ready to talk" or urgent callers still untouched after two hours. */
export async function processAfternoonCheck(db: Queryable, job: ClaimedJob, now: Date = new Date()): Promise<SummaryResult> {
  const config = (await loadActiveConfig(db, job.businessId).catch(() => null))?.config;
  const tz = config?.timezone ?? "America/Chicago";
  const list = await needsYou(db, job.businessId, now, AFTERNOON_UNTOUCHED_MINUTES);
  if (list.length === 0) return { sent: false, needs: 0, why: "nothing" };
  if (!workingDay(config, now)) return { sent: false, needs: list.length, why: "day_off" };
  if (summariesPaused(await emailUsage(db, now))) return { sent: false, needs: list.length, why: "email_allowance" };
  await queueSummary(db, job, { list: "afternoon", date: localDate(now, tz), needs: list.length, top: topLines(list, now) });
  return { sent: true, needs: list.length };
}

/**
 * Danger reported and still nobody has said "I've got it" (or called them back): one more email, at any hour,
 * whatever the allowance. Never a second one.
 */
export async function processDangerFollowUp(db: Queryable, job: ClaimedJob): Promise<boolean> {
  const { rows } = await db.query<{ tenant_id: string; business_id: string; id: string; call_id: string | null }>(
    `select l.tenant_id, l.business_id, l.id,
            (select c.id from public.call c where c.lead_id = l.id order by c.started_at desc limit 1) as call_id
       from public.lead l
      where l.id = $1 and l.state not in ('spam', 'duplicate')
        and exists (select 1 from public.outbox o where o.lead_id = l.id and o.kind = 'urgent' and o.detail ->> 'urgent' = 'safety'
                      and (l.urgent_ack_at is null or o.created_at > l.urgent_ack_at))
        and exists (select 1 from public.task t where t.lead_id = l.id and t.kind = 'callback' and t.status = 'open')`,
    [job.subjectId],
  );
  const lead = rows[0];
  if (!lead) return false;
  await db.query(
    `insert into public.outbox (tenant_id, business_id, lead_id, call_id, kind, channel, to_address, dedupe_key, detail)
     select $1, $2, $3, $4, 'callback', ac.channel, ac.address, $5 || ':' || ac.id::text, '{"reminder":"danger"}'::jsonb
       from public.alert_contact ac where ac.business_id = $2 and ac.active
     on conflict (dedupe_key) do nothing`,
    [lead.tenant_id, lead.business_id, lead.id, lead.call_id, `danger_followup:${job.id}`],
  );
  return true;
}
