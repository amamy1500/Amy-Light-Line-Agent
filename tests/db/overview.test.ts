import { beforeAll, describe, expect, it } from "vitest";
import { callbackQueue, inbox } from "@/lib/db/dashboard";
import { activity, addDays, assistantChecks, attention, callerMix, periodTotals, periodWindow, seasonStart } from "@/lib/db/overview";
import { freshDb, newCallSid, type TestDb } from "./helpers";

// The overview (2026-11-20): what needs Amy now, and results over a period, counted with the inbox's own rules.
const TZ = "America/Chicago";
// Friday, Nov 20 2026, 3:30 PM in Austin.
const NOW = new Date("2026-11-20T21:30:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3600_000);
const RING_HOURS = [1, 2, 3, 4, 5, 6].map((day) => ({ day, open: "09:00", close: "18:00" }));
const CONFIG = { timezone: TZ, ringHours: RING_HOURS, closures: [] };

let t: TestDb;
const ids: Record<string, string> = {};

async function lead(name: string, f: { at: Date; state?: string; intent?: string; job?: string; returning?: boolean; commercial?: boolean; callback?: "open" | { doneAfterMinutes: number }; review?: boolean; urgent?: boolean; won?: { at: Date; cents: number }; callAt?: Date | null }) {
  const { rows } = await t.db.query<{ id: string }>(
    `insert into public.lead (tenant_id, business_id, source, state, intent, contact_name, contact_phone, property_type, customer_type, needs_review, amount_cents, created_at)
     values ($1, $2, 'call_recovery', $3, $4, $5, '+15125550130', $6, $7, $8, $9, $10) returning id`,
    [t.seed.tenantId, t.seed.businessId, f.state ?? "new", f.intent ?? "warm", name, f.commercial ? "commercial" : "residential",
     f.returning ? "returning" : "new", Boolean(f.review), f.won ? f.won.cents : null, f.at.toISOString()],
  );
  const id = rows[0]!.id;
  ids[name] = id;
  const callAt = f.callAt === undefined ? f.at : f.callAt;
  let callId: string | null = null;
  if (callAt) {
    const call = await t.db.query<{ id: string }>(
      "insert into public.call (tenant_id, business_id, twilio_call_sid, lead_id, started_at) values ($1, $2, $3, $4, $5) returning id",
      [t.seed.tenantId, t.seed.businessId, newCallSid(), id, callAt.toISOString()],
    );
    callId = call.rows[0]!.id;
  }
  if (f.callback === "open") {
    await t.db.query("insert into public.task (tenant_id, business_id, lead_id, kind, created_at) values ($1, $2, $3, 'callback', $4)", [t.seed.tenantId, t.seed.businessId, id, f.at.toISOString()]);
  } else if (f.callback) {
    await t.db.query(
      `insert into public.task (tenant_id, business_id, lead_id, kind, status, created_at, completed_at, completed_by)
       values ($1, $2, $3, 'callback', 'done', $4, $4::timestamptz + make_interval(mins => $5::int), 'amy')`,
      [t.seed.tenantId, t.seed.businessId, id, f.at.toISOString(), f.callback.doneAfterMinutes],
    );
  }
  if (f.job) {
    await t.db.query("insert into public.lead_fact (tenant_id, business_id, lead_id, field, value, source) values ($1, $2, $3, 'job_type', $4, 'caller_via_agent')", [t.seed.tenantId, t.seed.businessId, id, f.job]);
  }
  if (f.urgent) {
    await t.db.query(
      "insert into public.outbox (tenant_id, business_id, lead_id, call_id, kind, channel, to_address, dedupe_key, created_at) values ($1, $2, $3, $4, 'urgent', 'email', 'amy@example.com', $5, $6)",
      [t.seed.tenantId, t.seed.businessId, id, callId, `urgent:${id}`, f.at.toISOString()],
    );
  }
  if (f.won) {
    await t.db.query(
      `insert into public.event (tenant_id, business_id, aggregate_type, aggregate_id, type, payload, actor_type, occurred_at)
       values ($1, $2, 'lead', $3, 'lead.state_changed', jsonb_build_object('from', 'connected', 'to', 'won', 'amount_cents', $4::bigint), 'user', $5)`,
      [t.seed.tenantId, t.seed.businessId, id, f.won.cents, f.won.at.toISOString()],
    );
  }
  return callId;
}

async function graded(callId: string, results: Record<string, "success" | "failure" | "unknown">, at: Date) {
  await t.db.query(
    `insert into public.agent_session (tenant_id, business_id, call_id, provider, route_reason, started_at, evaluation)
     values ($1, $2, $3, 'simulator', 'ai_first', $4, $5::jsonb)`,
    [t.seed.tenantId, t.seed.businessId, callId, at.toISOString(),
     JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, result]) => [k, { criteria_id: k, result, rationale: "…" }])))],
  );
}

beforeAll(async () => {
  t = await freshDb();
  // Today (Friday): two real callers waiting, one robocall, one urgent caller about lights we put up.
  const sam = await lead("Sam", { at: ago(2), intent: "hot", job: "new_installation", callback: "open" });
  await lead("Robocall", { at: ago(3), state: "spam", intent: "not_a_lead" });
  await lead("Matt", { at: ago(5), job: "repair", returning: true, callback: "open", urgent: true, review: true });
  // Earlier this week: called back after 30 and 90 minutes, one now won.
  await lead("Dana", { at: ago(30), state: "connected", job: "new_installation", callback: { doneAfterMinutes: 30 } });
  await lead("Lisa", { at: ago(50), state: "won", job: "new_installation", commercial: true, callback: { doneAfterMinutes: 90 }, won: { at: ago(4), cents: 185000 } });
  // Waiting more than a day, called on Sunday evening (outside ring hours).
  await lead("Colton", { at: new Date("2026-11-15T23:00:00Z"), callback: "open" });
  // A hang-up with no details last month: noise, and outside every window but the season.
  await lead("Hung up", { at: new Date("2026-10-25T15:00:00Z"), intent: "unknown" });
  // The vendor graded Sam's call.
  await graded(sam!, { no_price_given: "success", brief_turns: "failure", patient: "success", maps_asked: "unknown" }, ago(2));
  const matt = (await t.db.query<{ id: string }>("select id from public.call where lead_id = $1", [ids.Matt])).rows[0]!.id;
  await graded(matt, { no_price_given: "success", brief_turns: "success", patient: "success" }, ago(5));
});

describe("period windows", () => {
  it("does calendar arithmetic without clocks, and knows the light season starts in September", () => {
    expect(addDays("2026-11-20", -6)).toBe("2026-11-14");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(seasonStart("2026-11-20")).toBe("2026-09-01");
    expect(seasonStart("2027-01-05")).toBe("2026-09-01");
  });

  it("starts each window at local midnight, across the end of daylight saving time", () => {
    const week = periodWindow("7d", NOW, TZ);
    // Nov 14 (CST, UTC-6). The 7 days before start Nov 7 (also CST).
    expect(week.from.toISOString()).toBe("2026-11-14T06:00:00.000Z");
    expect(week.buckets.map((b) => b.label)).toEqual(["Sat 14", "Sun 15", "Mon 16", "Tue 17", "Wed 18", "Thu 19", "Fri 20"]);
    expect(week.previous!.from.toISOString()).toBe("2026-11-07T06:00:00.000Z");
    // The comparison covers the same length of time, so a Friday afternoon is never compared with a whole week.
    expect(week.previous!.to.getTime() - week.previous!.from.getTime()).toBe(NOW.getTime() - week.from.getTime());
    // A month back crosses Nov 1, when Austin left daylight saving: Oct 22 starts at 05:00 UTC (CDT).
    expect(periodWindow("30d", NOW, TZ).from.toISOString()).toBe("2026-10-22T05:00:00.000Z");
  });

  it("splits today by hour so far, and the season by week", () => {
    const today = periodWindow("today", NOW, TZ);
    expect(today.bucket).toBe("hour");
    expect(today.buckets).toHaveLength(16); // midnight through 3 PM
    expect(today.buckets.at(-1)!.label).toBe("3 PM");
    const season = periodWindow("season", NOW, TZ);
    expect(season.previous).toBeNull();
    expect(season.from.toISOString()).toBe("2026-09-01T05:00:00.000Z");
    expect(season.buckets[0]!.label).toBe("Sep 1");
    expect(season.buckets[1]!.label).toBe("Sep 7"); // the next Monday
    expect(season.buckets.at(-1)!.label).toBe("Nov 16");
  });
});

describe("what needs Amy now", () => {
  it("counts open callbacks, the hot and urgent ones, the ones waiting over a day, and calls to check", async () => {
    const a = await attention(t.db, NOW);
    expect(a).toMatchObject({ waiting: 3, hotWaiting: 1, urgentWaiting: 1, waitingOverADay: 1, needsReview: 1 });
    expect(a.oldestWaitingSince?.toISOString()).toBe("2026-11-15T23:00:00.000Z");
    expect(a.lastCallAt?.toISOString()).toBe(ago(2).toISOString());
  });

  it("lists who to call: urgent first, then the hottest, then whoever has waited longest", async () => {
    const queue = await callbackQueue(t.db, 5, NOW);
    expect(queue.map((c) => [c.contactName, c.urgent])).toEqual([["Matt", true], ["Sam", false], ["Colton", false]]);
    expect(new Date(queue[2]!.waitingSince).toISOString()).toBe("2026-11-15T23:00:00.000Z");
    expect(await callbackQueue(t.db, 1, NOW)).toHaveLength(1);
  });

  it("matches the inbox's Urgent and Check-what-was-said filters", async () => {
    const names = async (f: "urgent" | "review") =>
      (await inbox(t.db, { view: "all", filters: [f], search: "", sort: "newest", businessId: null })).leads.map((l) => l.contactName);
    expect(await names("urgent")).toEqual(["Matt"]);
    expect(await names("review")).toEqual(["Matt"]);
  });
});

describe("results for a period", () => {
  it("counts calls, real leads, noise, callbacks and wins with the inbox's rules", async () => {
    const week = periodWindow("7d", NOW, TZ);
    const totals = await periodTotals(t.db, week.from, week.to);
    expect(totals).toMatchObject({
      calls: 6, // Sam, Robocall, Matt, Dana, Lisa, Colton
      assistantCalls: 2,
      leads: 5, // not the robocall
      hotLeads: 1,
      noise: 1,
      calledBack: 2, // Dana (connected), Lisa (won)
      won: 1,
      wonCents: 185000,
      medianMinutesToCallback: 60, // 30 and 90 minutes
      lost: 0,
      stillOpen: 3, // Sam, Matt, Colton
      urgent: 1,
      alertsSent: 0,
      alertsFailed: 0,
    });
    // The previous week holds nothing, and the season holds the October hang-up as noise.
    expect((await periodTotals(t.db, week.previous!.from, week.previous!.to)).calls).toBe(0);
    const season = periodWindow("season", NOW, TZ);
    expect(await periodTotals(t.db, season.from, season.to)).toMatchObject({ calls: 7, leads: 5, noise: 2 });
  });

  it("buckets calls by day and by hour, and counts the ones outside ring hours", async () => {
    const week = periodWindow("7d", NOW, TZ);
    const a = await activity(t.db, week, CONFIG);
    expect(a.calls).toBe(6);
    // Colton on Sunday, Lisa on Wednesday, Dana on Thursday, three today.
    expect(a.perBucket.map((b) => b.calls)).toEqual([0, 1, 0, 0, 1, 1, 3]);
    expect(a.perBucket.at(-1)).toEqual({ calls: 3, leads: 2, outside: 0 }); // the robocall isn't a lead
    expect(a.perBucket[1]).toEqual({ calls: 1, leads: 1, outside: 1 }); // Colton, Sunday evening
    expect(a.byHour.reduce((x, y) => x + y, 0)).toBe(6);
    expect(a.byHour[17]).toBe(1); // Colton, 5 PM Sunday
    expect(a.outsideHours).toBe(1);
    expect(a.byWeekday).toEqual([1, 0, 0, 1, 1, 3, 0]); // Sun, Wed, Thu, Fri
  });

  it("splits real leads by job and by kind of customer", async () => {
    const week = periodWindow("7d", NOW, TZ);
    const mix = await callerMix(t.db, week.from, week.to);
    expect(mix.jobs).toEqual([
      { key: "new_installation", label: "New installation", count: 3, won: 1, wonCents: 185000 },
      { key: "repair", label: "Repair", count: 1, won: 0, wonCents: 0 },
      { key: "unknown", label: "Not said yet", count: 1, won: 0, wonCents: 0 },
    ]);
    expect(mix).toMatchObject({ existing: 1, fresh: 4, commercial: 1, residential: 4, total: 5 });
  });

  it("reports each grading check's pass rate, weakest first, by its name", async () => {
    const week = periodWindow("7d", NOW, TZ);
    const checks = await assistantChecks(t.db, week.from, week.to);
    expect(checks.graded).toBe(2);
    expect(checks.checks[0]).toEqual({ id: "brief_turns", name: "Brief, natural turns", passed: 1, failed: 1 });
    // A check that only came back "unknown" never applied, so it isn't shown.
    expect(checks.checks.map((c) => c.id)).not.toContain("maps_asked");
    expect(checks.checks.map((c) => c.id)).toEqual(["brief_turns", "patient", "no_price_given"]);
  });
});
