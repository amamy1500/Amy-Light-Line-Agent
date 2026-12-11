import { beforeEach, describe, expect, it } from "vitest";
import { claimPendingAlerts } from "@/lib/db";
import type { ClaimedJob } from "@/lib/db/agent";
import { emailUsage, summariesPaused } from "@/lib/db/email-budget";
import { followUp } from "@/lib/db/follow-up";
import { renderAlert } from "@/lib/server/alerts";
import { processAfternoonCheck, processDangerFollowUp, processDigest } from "@/workflows/post-call/digest";
import { freshDb, type TestDb } from "./helpers";

// Calm reminders (Pavan, 2026-12-03): email is the doorbell, the console does the reminding. At most a morning list,
// an afternoon check and one danger follow-up; the summaries pause before the email allowance runs out.
let t: TestDb;
const BASE = "https://lightline.example";
const WEDNESDAY_2PM = new Date("2026-12-02T20:00:00Z"); // 2 PM Austin
const SATURDAY_2PM = new Date("2026-12-05T20:00:00Z");
let jobs = 0;
const job = (kind: ClaimedJob["kind"], subjectId?: string): ClaimedJob => ({
  id: `00000000-0000-4000-8000-${String(++jobs).padStart(12, "0")}`,
  kind,
  subjectId: subjectId ?? t.seed.businessId,
  tenantId: t.seed.tenantId,
  businessId: t.seed.businessId,
  attempts: 1,
});

let n = 0;
async function caller(name: string, opts: { minutesAgo: number; intent?: string; urgent?: string }): Promise<string> {
  n += 1;
  const created = new Date(WEDNESDAY_2PM.getTime() - opts.minutesAgo * 60_000).toISOString();
  const { rows } = await t.db.query<{ id: string }>(
    `insert into public.lead (tenant_id, business_id, source, state, intent, contact_name, contact_phone, created_at)
     values ($1, $2, 'call_recovery', 'new', $3, $4, $5, $6) returning id`,
    [t.seed.tenantId, t.seed.businessId, opts.intent ?? "warm", name, `+1512555${String(4000 + n).padStart(4, "0")}`, created],
  );
  const id = rows[0]!.id;
  await t.db.query("insert into public.task (tenant_id, business_id, lead_id, kind, created_at) values ($1, $2, $3, 'callback', $4)", [
    t.seed.tenantId,
    t.seed.businessId,
    id,
    created,
  ]);
  if (opts.urgent) {
    await t.db.query(
      `insert into public.outbox (tenant_id, business_id, lead_id, kind, channel, to_address, dedupe_key, detail, status)
       values ($1, $2, $3, 'urgent', 'email', 'amy@example.com', $4, $5::jsonb, 'sent')`,
      [t.seed.tenantId, t.seed.businessId, id, `urgent:${id}`, JSON.stringify({ urgent: opts.urgent, summary: "sparking by the gutter" })],
    );
  }
  return id;
}

const pending = async (kind: string) => (await claimPendingAlerts(t.db, 100)).filter((a) => a.kind === kind && a.channel === "email");

beforeEach(async () => {
  t = await freshDb();
});

describe("the afternoon check", () => {
  it("only for ready-to-talk or urgent callers nobody has touched in two hours, once", async () => {
    await caller("Hal Hot", { minutesAgo: 180, intent: "hot" });
    const tried = await caller("Tia Tried", { minutesAgo: 180, intent: "hot" });
    await followUp(t.db, { leadId: tried, action: "dialed", by: "Amy" });
    await caller("Wes Warm", { minutesAgo: 600 }); // not ready to talk: waits for the morning list
    await caller("Fay Fresh", { minutesAgo: 30, intent: "hot" }); // not two hours yet

    const check = job("afternoon_check");
    expect(await processAfternoonCheck(t.db, check, WEDNESDAY_2PM)).toMatchObject({ sent: true, needs: 1 });
    await processAfternoonCheck(t.db, check, WEDNESDAY_2PM); // a replay sends nothing new
    const alerts = await pending("digest");
    expect(alerts).toHaveLength(1);
    const { subject, body, html } = renderAlert(alerts[0]!, BASE);
    expect(subject).toBe(`Re: ${alerts[0]!.companyName}: today's list · Wed, Dec 2`);
    expect(body).toContain("Still not called: 1 person who was ready to talk or urgent.");
    expect(body).toContain("• Hal Hot (ready to talk, waiting 3 h)");
    expect(html).toContain("Open Lightline");
  });

  it("sends nothing when everyone has been touched, or on a day off", async () => {
    expect(await processAfternoonCheck(t.db, job("afternoon_check"), WEDNESDAY_2PM)).toMatchObject({ sent: false, why: "nothing" });
    await caller("Sam Saturday", { minutesAgo: 180, intent: "hot" });
    expect(await processAfternoonCheck(t.db, job("afternoon_check"), SATURDAY_2PM)).toMatchObject({ sent: false, why: "day_off" });
  });
});

describe("the morning list", () => {
  it("says who to call, who's with Josh and who comes back later, in Amy's order", async () => {
    await caller("Olive Older", { minutesAgo: 2000 });
    await caller("Una Urgent", { minutesAgo: 60, urgent: "complaint" });
    const josh = await caller("Jon Josh", { minutesAgo: 300 });
    await followUp(t.db, { leadId: josh, action: "sent_on", by: "Amy", to: "Josh" });
    const later = await caller("Lou Later", { minutesAgo: 300 });
    await followUp(t.db, { leadId: later, action: "later", by: "Amy", until: new Date(WEDNESDAY_2PM.getTime() + 3600_000) });

    expect(await processDigest(t.db, job("daily_digest"), WEDNESDAY_2PM)).toMatchObject({ sent: true, needs: 2 });
    const { subject, body } = renderAlert((await pending("digest"))[0]!, BASE);
    expect(subject).toMatch(/today's list · Wed, Dec 2$/);
    expect(body.split("\n").slice(0, 3)).toEqual(["2 people to call today:", "• Una Urgent (urgent, waiting 1 h)", "• Olive Older (waiting, waiting 1 day)"]);
    expect(body).toContain("1 person waiting on Josh.");
    expect(body).toContain("1 person coming back later today.");
  });
});

describe("danger nobody has taken", () => {
  it("gets one follow-up email, unless someone said I've got it", async () => {
    const danger = await caller("Dee Danger", { minutesAgo: 20, urgent: "safety" });
    const once = job("danger_followup", danger);
    expect(await processDangerFollowUp(t.db, once)).toBe(true);
    await processDangerFollowUp(t.db, once); // a replay of the same report's job sends nothing new
    const alerts = await pending("callback");
    expect(alerts).toHaveLength(1);
    const { subject, body } = renderAlert(alerts[0]!, BASE);
    expect(subject).toContain("Danger still not taken: Dee Danger");
    expect(body).toContain("This is the only reminder.");

    const taken = await caller("Tom Taken", { minutesAgo: 20, urgent: "safety" });
    await followUp(t.db, { leadId: taken, action: "ack", by: "Amy" });
    expect(await processDangerFollowUp(t.db, job("danger_followup", taken))).toBe(false);
    // A second danger report after "I've got it" is new danger: it gets its own follow-up.
    await t.db.query(
      `insert into public.outbox (tenant_id, business_id, lead_id, kind, channel, to_address, dedupe_key, detail, status, created_at)
       values ($1, $2, $3, 'urgent', 'email', 'amy@example.com', $4, '{"urgent":"safety","summary":"smoke now"}'::jsonb, 'sent', now() + interval '1 minute')`,
      [t.seed.tenantId, t.seed.businessId, taken, `urgent2:${taken}`],
    );
    expect(await processDangerFollowUp(t.db, job("danger_followup", taken))).toBe(true);
  });
});

describe("the email allowance", () => {
  it("summaries pause near the daily limit; danger still goes out", async () => {
    for (let i = 0; i < 80; i++) {
      await t.db.query(
        `insert into public.outbox (tenant_id, business_id, kind, channel, to_address, dedupe_key, status, sent_at)
         values ($1, $2, 'agent_lead', 'email', 'amy@example.com', $3, 'sent', $4)`,
        [t.seed.tenantId, t.seed.businessId, `bulk:${i}`, WEDNESDAY_2PM.toISOString()],
      );
    }
    const usage = await emailUsage(t.db, WEDNESDAY_2PM);
    expect(usage.today).toBe(80);
    expect(summariesPaused(usage)).toBe(true);
    await caller("Hal Hot", { minutesAgo: 180, intent: "hot" });
    expect(await processAfternoonCheck(t.db, job("afternoon_check"), WEDNESDAY_2PM)).toMatchObject({ sent: false, why: "email_allowance" });
    expect(await processDigest(t.db, job("daily_digest"), WEDNESDAY_2PM)).toMatchObject({ sent: false, why: "email_allowance" });
    const danger = await caller("Dee Danger", { minutesAgo: 20, urgent: "safety" });
    expect(await processDangerFollowUp(t.db, job("danger_followup", danger))).toBe(true);
  });
});
