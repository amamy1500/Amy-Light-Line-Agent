import type { FactField, FactSource } from "./agent";
import type { Queryable } from "./migrate";
import type { CallState, Channel, LeadState } from "./repo";

// Read models for Amy's console. Every number and card on screen comes from
// one of these queries; nothing is computed or invented in the browser.

export type Intent = "hot" | "warm" | "cold" | "not_a_lead" | "unknown";

export interface TodaySummary {
  newLeads: number;
  needCallback: number;
  hot: number;
  transferred: number;
  notALead: number;
  needsReview: number;
  aiCalls: number;
  ownerAnswered: number;
}

/** Counts for "today" in the business's time zone. */
export async function todaySummary(db: Queryable, timezone: string, now = new Date()): Promise<TodaySummary> {
  const { rows } = await db.query<Record<keyof TodaySummary, string | number>>(
    `with bounds as (
       select (date_trunc('day', $2::timestamptz at time zone $1) at time zone $1) as start_at
     )
     select
       (select count(*) from public.lead l, bounds b where l.created_at >= b.start_at and l.intent <> 'not_a_lead') as "newLeads",
       (select count(*) from public.task t where t.kind = 'callback' and t.status = 'open') as "needCallback",
       (select count(*) from public.lead l, bounds b where l.created_at >= b.start_at and l.intent = 'hot') as "hot",
       (select count(*) from public.call c, bounds b where c.started_at >= b.start_at and c.state = 'transferred') as "transferred",
       (select count(*) from public.lead l, bounds b where l.created_at >= b.start_at and l.intent = 'not_a_lead') as "notALead",
       (select count(*) from public.lead l where l.needs_review) as "needsReview",
       (select count(*) from public.agent_session s, bounds b where s.started_at >= b.start_at) as "aiCalls",
       (select count(*) from public.call c, bounds b where c.started_at >= b.start_at and c.state = 'owner_answered') as "ownerAnswered"`,
    [timezone, now.toISOString()],
  );
  const r = rows[0]!;
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])) as unknown as TodaySummary;
}

export interface LeadCard {
  id: string;
  businessId: string;
  /** The company the lead is for ("Sublime Patio"), or the office line while unknown. */
  businessName: string;
  businessKind: "company" | "front_desk";
  intent: Intent;
  state: LeadState;
  source: string;
  campaignName: string | null;
  channel: Channel | null;
  contactName: string | null;
  contactPhone: string | null;
  address: string | null;
  zip: string | null;
  serviceWanted: string | null;
  timing: string | null;
  callbackWindow: string | null;
  /** yes / no / unsure: "no" means a site visit to set up on the callback (Amy, 2026-10-29). */
  mapsVisible: string | null;
  propertyType: string | null;
  customerType: string | null;
  statedSource: string | null;
  summary: string | null;
  needsReview: boolean;
  compliance: {
    summary?: { priceAsked: boolean; priceStated: boolean; dateRequested: boolean; availabilityPromised: boolean; humanRequested: boolean; messageTaken?: boolean };
    captured?: FactField[];
    missing?: FactField[];
    intentReasons?: string[];
    violations?: Array<{ code: string }>;
    transcript?: boolean;
    recordingDeclined?: boolean;
  };
  openTaskId: string | null;
  taskPriority: "high" | "normal" | null;
  taskWindow: string | null;
  /** When the open callback was opened: how long the caller has been waiting. */
  waitingSince: Date | null;
  /** Amy's follow-up on the open callback (0011_follow_up). */
  tries: number;
  nextTryAt: Date | null;
  waitingOn: string | null;
  lastOutcome: string | null;
  lastActionAt: Date | null;
  lastActionBy: string | null;
  dialedAt: Date | null;
  dialedBy: string | null;
  calledAgainAt: Date | null;
  /** What the assistant flagged mid-call ("safety" is danger), and whether someone said "I've got it". */
  urgentKind: string | null;
  /** When the latest urgent report came in; "I've got it" covers reports up to when it was tapped. */
  urgentAt: Date | null;
  urgentAckAt: Date | null;
  urgentAckBy: string | null;
  /** The latest note on the caller. */
  noteBody: string | null;
  noteAuthor: string | null;
  noteAt: Date | null;
  /** How the last finished callback ended, by whom and when (the Done tab). */
  doneOutcome: string | null;
  doneBy: string | null;
  doneAt: Date | null;
  /** The caller asked not to be contacted (a note the assistant saved): no Call button. */
  doNotContact: boolean;
  lastCallState: CallState | null;
  /** When the caller last called (null for a web form with no call), and how many calls the lead has. */
  lastCallAt: Date | null;
  callCount: number;
  transferred: boolean;
  createdAt: Date;
}

/** What the assistant flagged mid-call, newest first: `u.kind` ("safety" is danger). Shared with the counts. */
const CARD_JOINS = `left join lateral (select coalesce(o.detail ->> 'urgent', 'urgent') as kind, o.created_at as at from public.outbox o
                       where o.lead_id = l.id and o.kind = 'urgent' order by o.created_at desc limit 1) u on true`;

const CARD_SELECT = `
  select l.id, l.business_id as "businessId", bz.name as "businessName", bz.kind as "businessKind",
         l.intent, l.state, l.source, c.name as "campaignName", c.channel,
         l.contact_name as "contactName", l.contact_phone as "contactPhone", l.address, l.zip,
         l.service_wanted as "serviceWanted", l.timing, l.callback_window as "callbackWindow",
         (select f.value from public.lead_fact_current f where f.lead_id = l.id and f.field = 'maps_visible') as "mapsVisible",
         l.property_type as "propertyType", l.customer_type as "customerType", l.stated_source as "statedSource",
         l.summary, l.needs_review as "needsReview", l.compliance,
         t.id as "openTaskId", t.priority as "taskPriority", t.due_window as "taskWindow", t.created_at as "waitingSince",
         coalesce(t.tries, 0) as tries, t.next_try_at as "nextTryAt", t.waiting_on as "waitingOn", t.last_outcome as "lastOutcome",
         t.last_action_at as "lastActionAt", t.last_action_by as "lastActionBy", t.dialed_at as "dialedAt", t.dialed_by as "dialedBy",
         t.called_again_at as "calledAgainAt",
         u.kind as "urgentKind", u.at as "urgentAt", l.urgent_ack_at as "urgentAckAt", l.urgent_ack_by as "urgentAckBy",
         nt.body as "noteBody", nt.author as "noteAuthor", nt.created_at as "noteAt",
         dn.last_outcome as "doneOutcome", dn.completed_by as "doneBy", dn.completed_at as "doneAt",
         exists (select 1 from public.lead_fact f where f.lead_id = l.id and f.field = 'notes'
                  and f.value ~* '(do not contact|take (me|us) off|remove (me|us) from|don''?t (call|contact) (me|us) (again|anymore|any more))') as "doNotContact",
         lc.state as "lastCallState", lc.started_at as "lastCallAt",
         (select count(*)::int from public.call x where x.lead_id = l.id) as "callCount",
         exists (select 1 from public.call x where x.lead_id = l.id and x.state = 'transferred') as transferred,
         l.created_at as "createdAt"
    from public.lead l
    join public.business bz on bz.id = l.business_id
    left join public.campaign c on c.id = l.campaign_id
    left join public.task t on t.lead_id = l.id and t.kind = 'callback' and t.status = 'open'
    ${CARD_JOINS}
    left join lateral (select n.body, n.author, n.created_at from public.lead_note n where n.lead_id = l.id order by n.created_at desc, n.id desc limit 1) nt on true
    left join lateral (select d.last_outcome, d.completed_by, d.completed_at from public.task d
                        where d.lead_id = l.id and d.kind = 'callback' and d.status = 'done' order by d.completed_at desc limit 1) dn on true
    left join lateral (select x.state, x.started_at from public.call x where x.lead_id = l.id order by x.started_at desc limit 1) lc on true`;

// ---------------------------------------------------------------- the calls inbox

/**
 * The inbox tabs (Pavan, 2026-12-03): who to call now, who's with Josh, who comes back later, what's done,
 * and the noise. Every caller with an open callback is in exactly one of the first three.
 */
export type InboxView = "needs_you" | "waiting_on" | "later" | "done" | "noise" | "all";
export const INBOX_VIEWS: InboxView[] = ["needs_you", "waiting_on", "later", "done", "noise", "all"];

/** Old tab names still in bookmarks and emails. */
export const LEGACY_VIEWS: Record<string, InboxView> = { waiting: "needs_you", followed_up: "done", won: "done", lost: "done", quiet: "noise" };

/** Quick filters that narrow any view. */
export type InboxFilter = "urgent" | "hot" | "site_visit" | "price" | "business" | "returning" | "review";
export const INBOX_FILTERS: InboxFilter[] = ["urgent", "hot", "site_visit", "price", "business", "returning", "review"];

export type InboxSort = "priority" | "newest" | "oldest";
export const INBOX_SORTS: InboxSort[] = ["priority", "newest", "oldest"];

/**
 * Which leads each tab holds. `l` is the lead, `t` its open callback (if any). Fixed SQL, never user text.
 * The overview counts with the same fragments, so its numbers always match the tabs.
 */
const NOISE = "(l.state in ('spam', 'duplicate') or (t.id is null and l.state = 'new' and l.intent in ('not_a_lead', 'unknown')))";

export const VIEW_WHERE: Record<InboxView, string> = {
  // An open callback that's due: not handed to someone else, not hidden until later.
  needs_you: "(t.id is not null and t.waiting_on is null and (t.next_try_at is null or t.next_try_at <= now()))",
  waiting_on: "(t.id is not null and t.waiting_on is not null)",
  later: "(t.id is not null and t.waiting_on is null and t.next_try_at > now())",
  done: `(t.id is null and not ${NOISE})`,
  // Spam, duplicates, and calls that left nothing a customer would say (held for the daily summary).
  noise: NOISE,
  all: "true",
};

/** Danger reported and not yet taken ("I've got it" or finishing the caller), per report (u = the latest one). */
export const DANGER_SQL = "(u.kind = 'safety' and (l.urgent_ack_at is null or l.urgent_ack_at < u.at))";

/** A caller untouched this long (no call, no tap, no new call from them) goes to "Waiting over a week". */
export const STALE_DAYS = 7;

/**
 * True for an open callback with no sign of life for STALE_DAYS (Pavan, 2026-12-03: old callers were stuck at the
 * top for weeks). They stay on the list, never closed on their own, but below everyone fresh, in their own group.
 * `now` is a SQL expression: now() on the page, a bound parameter in the emails.
 */
export function staleSql(now = "now()"): string {
  return `(greatest(t.created_at, coalesce(t.called_again_at, t.created_at), coalesce(t.last_action_at, t.created_at)) < ${now} - interval '${STALE_DAYS} days')`;
}

/**
 * Amy's order (docs/research/follow-up-console.md): danger nobody has taken yet, then other urgent reports,
 * then "ready to talk", then whoever has waited longest; last, anyone untouched for a week (their own group).
 * Used by the list, the overview and the emails.
 */
export function needsYouOrder(now = "now()"): string {
  return `case when ${DANGER_SQL} then 0 when ${staleSql(now)} then 4
               when u.kind is not null then 1 when l.intent = 'hot' then 2 else 3 end,
          coalesce(t.created_at, l.created_at) asc`;
}
export const NEEDS_YOU_ORDER = needsYouOrder();

const FILTER_WHERE: Record<InboxFilter, string> = {
  // The assistant flagged the call mid-conversation (danger, a problem, a complaint, an official).
  urgent: "exists (select 1 from public.outbox o where o.lead_id = l.id and o.kind = 'urgent')",
  hot: "l.intent = 'hot'",
  site_visit: "exists (select 1 from public.lead_fact_current f where f.lead_id = l.id and f.field = 'maps_visible' and f.value = 'no')",
  price: "coalesce((l.compliance -> 'summary' ->> 'priceAsked')::boolean, false)",
  business: "l.property_type = 'commercial'",
  returning: "l.customer_type = 'returning'",
  // Calls whose transcript broke a rule (a price, a date, a promise): Amy reads what was said.
  review: "l.needs_review",
};

const SORT_ORDER: Record<InboxSort, string> = {
  // Open callbacks first, in the order Amy works them; "Later" by when each comes back.
  // Only a retry still ahead orders "Later"; one that has come due sorts like everyone else on "Needs you".
  priority: `(t.id is not null) desc, (case when t.next_try_at > now() then t.next_try_at end) asc nulls first, ${NEEDS_YOU_ORDER}`,
  newest: "l.created_at desc",
  oldest: "l.created_at asc",
};

export interface InboxQuery {
  view: InboxView;
  filters: InboxFilter[];
  /** Matches name, address, what they want, the summary, a note, or any 3+ digits of the phone number. */
  search: string;
  sort: InboxSort;
  businessId: string | null;
  limit?: number;
}

export interface Inbox {
  leads: LeadCard[];
  /** How many leads each tab holds under the same search and filters. */
  counts: Record<InboxView, number>;
  /** True when the view holds more than `limit` leads. */
  truncated: boolean;
}

/** The calls inbox: one tab, narrowed by search and filters, in the chosen order, with every tab's count. */
export async function inbox(db: Queryable, q: InboxQuery): Promise<Inbox> {
  const limit = q.limit ?? 200;
  const params: unknown[] = [q.businessId];
  const where = ["($1::uuid is null or l.business_id = $1::uuid)"];
  const search = q.search.trim().slice(0, 100);
  if (search) {
    params.push(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const text = `$${params.length}`;
    const digits = search.replace(/\D/g, "");
    let phone = "";
    if (digits.length >= 3) {
      params.push(`%${digits}%`);
      phone = ` or regexp_replace(coalesce(l.contact_phone, ''), '[^0-9]', '', 'g') like $${params.length}`;
    }
    where.push(
      `(l.contact_name ilike ${text} or l.address ilike ${text} or l.service_wanted ilike ${text} or l.summary ilike ${text}
        or exists (select 1 from public.lead_note n where n.lead_id = l.id and n.body ilike ${text})${phone})`,
    );
  }
  for (const f of new Set(q.filters)) where.push(FILTER_WHERE[f]);
  const base = where.join(" and ");

  const [{ rows: leads }, { rows: countRows }] = await Promise.all([
    db.query<LeadCard>(`${CARD_SELECT} where ${base} and ${VIEW_WHERE[q.view]} order by ${SORT_ORDER[q.sort]} limit ${limit + 1}`, params),
    db.query<Record<InboxView, number | string>>(
      `select ${INBOX_VIEWS.map((v) => `count(*) filter (where ${VIEW_WHERE[v]}) as "${v}"`).join(", ")}
         from public.lead l
         left join public.task t on t.lead_id = l.id and t.kind = 'callback' and t.status = 'open'
         ${CARD_JOINS}
        where ${base}`,
      params,
    ),
  ]);
  const counts = Object.fromEntries(INBOX_VIEWS.map((v) => [v, Number(countRows[0]?.[v] ?? 0)])) as Record<InboxView, number>;
  return { leads: leads.slice(0, limit), counts, truncated: leads.length > limit };
}

/**
 * Who needs Amy now: open callbacks first (hot, then high priority), then
 * the rest by recency. Terminal leads (won, lost, spam, duplicate) drop off.
 */
export async function leadQueue(db: Queryable, opts: { businessId?: string | null; limit?: number } = {}): Promise<LeadCard[]> {
  const { rows } = await db.query<LeadCard>(
    `${CARD_SELECT}
     where l.state not in ('won', 'lost', 'spam', 'duplicate')
       and ($2::uuid is null or l.business_id = $2::uuid)
     order by (t.id is not null) desc,
              case l.intent when 'hot' then 0 when 'warm' then 1 when 'unknown' then 2 when 'cold' then 3 else 4 end,
              (t.priority = 'high') desc nulls last,
              l.created_at desc
     limit $1`,
    [opts.limit ?? 50, opts.businessId ?? null],
  );
  return rows;
}

export interface QueueCard extends LeadCard {
  /** The assistant flagged the call urgent mid-conversation. */
  urgent: boolean;
  waitingSince: Date;
}

/** The overview's "Needs you now": the top of the "Needs you" tab, in the same order, on the page's clock. */
export async function callbackQueue(db: Queryable, limit = 5, now: Date = new Date()): Promise<QueueCard[]> {
  const { rows } = await db.query<LeadCard>(
    `${CARD_SELECT}
      where t.id is not null and t.waiting_on is null and (t.next_try_at is null or t.next_try_at <= $2::timestamptz)
      order by ${needsYouOrder("$2::timestamptz")} limit $1`,
    [limit, now.toISOString()],
  );
  return rows.map((r) => ({ ...r, urgent: r.urgentKind !== null, waitingSince: r.waitingSince ?? r.createdAt }));
}

/** Danger nobody has taken yet ("I've got it"): shown on every page until someone does. */
export async function unclaimedDanger(db: Queryable, days = 7): Promise<LeadCard[]> {
  const { rows } = await db.query<LeadCard>(
    `${CARD_SELECT} where ${DANGER_SQL} and l.state not in ('spam', 'duplicate')
                      and t.id is not null and u.at > now() - make_interval(days => $1::int)
      order by l.created_at desc limit 5`,
    [days],
  );
  return rows;
}

/** The caller Amy last tapped Call for and hasn't logged yet: "How did it go?". */
export async function awaitingOutcome(db: Queryable, by: string | null, withinHours = 12): Promise<LeadCard[]> {
  const { rows } = await db.query<LeadCard>(
    `${CARD_SELECT} where t.dialed_at is not null and t.dialed_at > now() - make_interval(hours => $1::int)
                      and ($2::text is null or t.dialed_by = $2::text)
      order by t.dialed_at desc limit 3`,
    [withinHours, by],
  );
  return rows;
}

/**
 * Calls held back from texting Amy (looked like spam, or hung up with no
 * details) in the last `days`: the list behind the daily summary, so she can
 * spot a real customer the assistant misjudged.
 */
export async function quietLeads(db: Queryable, days = 7, limit = 50): Promise<LeadCard[]> {
  const { rows } = await db.query<LeadCard>(
    `${CARD_SELECT}
     where exists (select 1 from public.event e
                    where e.aggregate_type = 'lead' and e.aggregate_id = l.id and e.type = 'alert.held'
                      and e.occurred_at > now() - make_interval(days => $1::int))
       and l.state not in ('won', 'lost', 'duplicate')
     order by l.created_at desc
     limit $2`,
    [days, limit],
  );
  return rows;
}

export async function leadCard(db: Queryable, id: string): Promise<LeadCard | null> {
  const { rows } = await db.query<LeadCard>(`${CARD_SELECT} where l.id = $1`, [id]);
  return rows[0] ?? null;
}

export interface FactRow {
  field: FactField;
  value: string;
  source: FactSource;
  createdAt: Date;
  current: boolean;
}

export interface TimelineRow {
  id: number;
  type: string;
  actorType: string;
  actorId: string | null;
  payload: Record<string, unknown>;
  occurredAt: Date;
}

export interface CallRow {
  id: string;
  state: CallState;
  startedAt: Date;
  fromE164: string | null;
  routeReason: string | null;
  transferAttempts: number;
  hasRecording: boolean;
}

export interface SessionRow {
  id: string;
  callId: string;
  status: string;
  routeReason: string;
  endReason: string | null;
  startedAt: Date;
  transcript: Array<{ role: string; message: string | null }> | null;
  summary: string | null;
  metadata: Record<string, unknown>;
}

export interface ToolRow {
  toolName: string;
  outcome: string;
  latencyMs: number | null;
  input: unknown;
  output: unknown;
  createdAt: Date;
}

export interface IncidentRow {
  kind: string;
  severity: string;
  createdAt: Date;
  detail: Record<string, unknown>;
}

export interface LeadDetail {
  card: LeadCard;
  facts: FactRow[];
  calls: CallRow[];
  sessions: SessionRow[];
  tools: ToolRow[];
  timeline: TimelineRow[];
  incidents: IncidentRow[];
}

export async function leadDetail(db: Queryable, id: string): Promise<LeadDetail | null> {
  const card = await leadCard(db, id);
  if (!card) return null;
  const [facts, calls, sessions, tools, timeline, incidents] = await Promise.all([
    db.query<FactRow>(
      `select f.field, f.value, f.source, f.created_at as "createdAt",
              (cur.id = f.id) as current
         from public.lead_fact f
         left join public.lead_fact_current cur on cur.lead_id = f.lead_id and cur.field = f.field
        where f.lead_id = $1 order by f.id`,
      [id],
    ),
    db.query<CallRow>(
      `select id, state, started_at as "startedAt", from_e164 as "fromE164", route_reason as "routeReason",
              transfer_attempts as "transferAttempts", recording_url is not null as "hasRecording"
         from public.call where lead_id = $1 order by started_at`,
      [id],
    ),
    db.query<SessionRow>(
      `select s.id, s.call_id as "callId", s.status, s.route_reason as "routeReason", s.end_reason as "endReason",
              s.started_at as "startedAt", s.transcript, s.summary, s.metadata
         from public.agent_session s where s.lead_id = $1 order by s.started_at`,
      [id],
    ),
    db.query<ToolRow>(
      `select tool_name as "toolName", outcome, latency_ms as "latencyMs", input, output, created_at as "createdAt"
         from public.tool_call where lead_id = $1 order by created_at`,
      [id],
    ),
    db.query<TimelineRow>(
      `select e.id, e.type, e.actor_type as "actorType", e.actor_id as "actorId", e.payload, e.occurred_at as "occurredAt"
         from public.event e
        where (e.aggregate_type = 'lead' and e.aggregate_id = $1)
           or (e.aggregate_type = 'call' and e.aggregate_id in (select id from public.call where lead_id = $1))
        order by e.id`,
      [id],
    ),
    db.query<IncidentRow>(
      `select kind, severity, created_at as "createdAt", detail from public.incident where lead_id = $1 order by created_at`,
      [id],
    ),
  ]);
  return {
    card,
    facts: facts.rows,
    calls: calls.rows,
    sessions: sessions.rows,
    tools: tools.rows,
    timeline: timeline.rows,
    incidents: incidents.rows,
  };
}

export interface BusinessRow {
  tenantId: string;
  businessId: string;
  name: string;
  config: unknown;
  version: number;
}

/**
 * The first company this console serves (the office's own settings, time
 * zone and owner name, come from it). Per-user sign-in will choose by
 * membership instead.
 */
export async function primaryBusiness(db: Queryable): Promise<BusinessRow | null> {
  const { rows } = await db.query<BusinessRow>(
    `select b.tenant_id as "tenantId", b.id as "businessId", b.name, bc.config, bc.version
       from public.business b join public.business_config bc on bc.business_id = b.id and bc.active
      order by (b.kind = 'front_desk'), b.created_at limit 1`,
  );
  return rows[0] ?? null;
}

/** One business with its active config (the lead page uses the lead's own company). */
export async function businessById(db: Queryable, businessId: string): Promise<BusinessRow | null> {
  const { rows } = await db.query<BusinessRow>(
    `select b.tenant_id as "tenantId", b.id as "businessId", b.name, bc.config, bc.version
       from public.business b join public.business_config bc on bc.business_id = b.id and bc.active
      where b.id = $1`,
    [businessId],
  );
  return rows[0] ?? null;
}

export interface OfficeBusiness extends BusinessRow {
  kind: "company" | "front_desk";
  /** Callers on Amy's "Needs you" list (due now, not with Josh, not hidden until later). */
  waiting: number;
}

/** Every business the office answers for (companies first, then any shared-line front desk). */
export async function officeBusinesses(db: Queryable): Promise<OfficeBusiness[]> {
  const { rows } = await db.query<OfficeBusiness & { waiting: string | number }>(
    `select b.tenant_id as "tenantId", b.id as "businessId", b.name, b.kind, bc.config, bc.version,
            (select count(*) from public.task t where t.business_id = b.id and t.kind = 'callback' and t.status = 'open'
                and t.waiting_on is null and (t.next_try_at is null or t.next_try_at <= now())) as waiting
       from public.business b join public.business_config bc on bc.business_id = b.id and bc.active
      order by (b.kind = 'front_desk'), b.created_at`,
  );
  return rows.map((r) => ({ ...r, waiting: Number(r.waiting) }));
}

/** Amy logged a call attempt or outcome: the open callback is done. */
export async function completeOpenCallback(db: Queryable, leadId: string, by: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.task where lead_id = $1 and kind = 'callback' and status = 'open'",
    [leadId],
  );
  const task = rows[0];
  if (!task) return false;
  const done = await db.query<{ ok: boolean }>("select app.complete_task($1, $2) as ok", [task.id, by]);
  return done.rows[0]?.ok === true;
}
