import type { Queryable } from "./migrate";

/**
 * The email allowance (Resend's free plan: 100 emails a day, 3,000 a month). Pavan, 2026-12-03: reminders must
 * never crowd out the emails that matter, so the summaries pause first as the allowance runs low; new-caller and
 * danger emails always go out. Counts what was actually sent, by UTC day and month (how the plan counts them).
 */
export const EMAIL_LIMITS = { day: 100, month: 3000 } as const;
/** Above these, the morning list and the afternoon check stay in the console instead of the inbox. */
export const SUMMARY_PAUSE_AT = { day: 80, month: 2700 } as const;

export interface EmailUsage {
  today: number;
  month: number;
}

export async function emailUsage(db: Queryable, now: Date = new Date()): Promise<EmailUsage> {
  const { rows } = await db.query<{ today: string | number; month: string | number }>(
    `select count(*) filter (where o.sent_at >= date_trunc('day', $1::timestamptz at time zone 'UTC') at time zone 'UTC') as today,
            count(*) as month
       from public.outbox o
      where o.channel = 'email' and o.status = 'sent'
        and o.sent_at >= date_trunc('month', $1::timestamptz at time zone 'UTC') at time zone 'UTC'`,
    [now.toISOString()],
  );
  return { today: Number(rows[0]?.today ?? 0), month: Number(rows[0]?.month ?? 0) };
}

export function summariesPaused(usage: EmailUsage): boolean {
  return usage.today >= SUMMARY_PAUSE_AT.day || usage.month >= SUMMARY_PAUSE_AT.month;
}
