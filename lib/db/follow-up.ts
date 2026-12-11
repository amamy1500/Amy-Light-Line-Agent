import type { Queryable } from "./migrate";

/**
 * What Amy does about a caller, one tap at a time (Pavan, 2026-12-03; docs/research/follow-up-console.md).
 * Every tap is one call to app.follow_up, which records the state before it, so Undo puts it back exactly.
 */
export type FollowUpAction =
  | "dialed"
  | "talked"
  | "no_answer"
  | "voicemail"
  | "later"
  | "now"
  | "sent_on"
  | "back"
  | "booked"
  | "not_interested"
  | "spam"
  | "handled"
  | "reopened"
  | "ack";

export const FOLLOW_UP_ACTIONS: readonly FollowUpAction[] = [
  "dialed",
  "talked",
  "no_answer",
  "voicemail",
  "later",
  "now",
  "sent_on",
  "back",
  "booked",
  "not_interested",
  "spam",
  "handled",
  "reopened",
  "ack",
];

/** The taps that take a caller off Amy's list for good (until reopened). */
export const DONE_ACTIONS: ReadonlySet<FollowUpAction> = new Set(["talked", "booked", "not_interested", "spam", "handled"]);

export interface FollowUpInput {
  leadId: string;
  action: FollowUpAction;
  /** Who tapped it: "Amy", "Josh". */
  by: string;
  /** When to try again ("no_answer", "voicemail") or remind ("later"). */
  until?: Date | null;
  /** Who it was sent to ("sent_on"). */
  to?: string | null;
}

/** Applies one tap; returns the event id Undo needs. Throws a readable error when it doesn't apply. */
export async function followUp(db: Queryable, input: FollowUpInput): Promise<number> {
  const { rows } = await db.query<{ id: string | number }>("select app.follow_up($1, $2, $3, $4, $5) as id", [
    input.leadId,
    input.action,
    input.by,
    input.until ? input.until.toISOString() : null,
    input.to ?? null,
  ]);
  return Number(rows[0]!.id);
}

/** Puts back what one tap changed. False when something newer was done to the same caller since. */
export async function undoFollowUp(db: Queryable, eventId: number, by: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>("select app.undo_follow_up($1, $2) as ok", [eventId, by]);
  return rows[0]?.ok === true;
}

export interface NoteRow {
  id: number;
  body: string;
  author: string;
  createdAt: Date;
}

export async function addNote(db: Queryable, leadId: string, body: string, by: string): Promise<number> {
  const { rows } = await db.query<{ id: string | number }>("select app.add_lead_note($1, $2, $3) as id", [leadId, body, by]);
  return Number(rows[0]!.id);
}

export async function leadNotes(db: Queryable, leadId: string): Promise<NoteRow[]> {
  const { rows } = await db.query<NoteRow>(
    `select id, body, author, created_at as "createdAt" from public.lead_note where lead_id = $1 order by created_at desc, id desc`,
    [leadId],
  );
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/** The lead an event belongs to, for Undo's redirect. */
export async function eventLead(db: Queryable, eventId: number): Promise<string | null> {
  const { rows } = await db.query<{ lead: string }>(
    "select aggregate_id as lead from public.event where id = $1 and aggregate_type = 'lead'",
    [eventId],
  );
  return rows[0]?.lead ?? null;
}

export interface TodayProgress {
  /** Outcomes logged today (talked, no answer, voicemail, booked, not interested, spam, handled, sent on), less any undone. */
  logged: number;
  booked: number;
}

/** How today is going, for a word of progress on the list ("Today: 6 logged · 2 booked"). `since` = local midnight. */
export async function todayProgress(db: Queryable, since: Date): Promise<TodayProgress> {
  const { rows } = await db.query<{ logged: string | number; booked: string | number; undone: string | number }>(
    `select count(*) filter (where type in ('follow_up.talked', 'follow_up.no_answer', 'follow_up.voicemail', 'follow_up.booked',
                                           'follow_up.not_interested', 'follow_up.spam', 'follow_up.handled', 'follow_up.sent_on')) as logged,
            count(*) filter (where type = 'follow_up.booked') as booked,
            count(*) filter (where type = 'follow_up.undone') as undone
       from public.event where aggregate_type = 'lead' and type like 'follow\_up.%' and occurred_at >= $1`,
    [since.toISOString()],
  );
  const r = rows[0];
  return { logged: Math.max(0, Number(r?.logged ?? 0) - Number(r?.undone ?? 0)), booked: Number(r?.booked ?? 0) };
}

/** Of these taps, the ones this person made in the last two hours: the only ones their Undo may put back. */
export async function ownRecentTaps(db: Queryable, eventIds: number[], by: string): Promise<number[]> {
  if (eventIds.length === 0) return [];
  const { rows } = await db.query<{ id: string | number }>(
    `select id from public.event
      where id = any($1::bigint[]) and aggregate_type = 'lead' and actor_id = $2 and occurred_at > now() - interval '2 hours'`,
    [eventIds, by],
  );
  return rows.map((r) => Number(r.id));
}

