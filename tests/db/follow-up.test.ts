import { beforeAll, describe, expect, it } from "vitest";
import { awaitingOutcome, callbackQueue, inbox, leadCard, unclaimedDanger, type InboxQuery } from "@/lib/db/dashboard";
import { addNote, followUp, leadNotes, ownRecentTaps, undoFollowUp } from "@/lib/db/follow-up";
import { freshDb, type TestDb } from "./helpers";

// Amy's follow-up flow (Pavan, 2026-12-03): one tap per outcome, each undoable, by name; notes; Josh; later; danger.
let t: TestDb;
const HOUR = 3600_000;
const q = (over: Partial<InboxQuery> = {}): InboxQuery => ({ view: "all", filters: [], search: "", sort: "priority", businessId: null, ...over });
const names = async (over: Partial<InboxQuery>) => (await inbox(t.db, q(over))).leads.map((l) => l.contactName);

let n = 0;
/** A caller with an open callback, waiting `hoursAgo`. */
async function caller(name: string, opts: { hoursAgo?: number; intent?: string; urgent?: string } = {}): Promise<string> {
  n += 1;
  const { rows } = await t.db.query<{ id: string }>(
    `insert into public.lead (tenant_id, business_id, source, state, intent, contact_name, contact_phone, service_wanted, created_at)
     values ($1, $2, 'call_recovery', 'new', $3, $4, $5, 'roofline', now() - make_interval(hours => $6::int)) returning id`,
    [t.seed.tenantId, t.seed.businessId, opts.intent ?? "warm", name, `+1512555${String(3000 + n).padStart(4, "0")}`, opts.hoursAgo ?? 1],
  );
  const id = rows[0]!.id;
  await t.db.query(
    "insert into public.task (tenant_id, business_id, lead_id, kind, created_at) values ($1, $2, $3, 'callback', now() - make_interval(hours => $4::int))",
    [t.seed.tenantId, t.seed.businessId, id, opts.hoursAgo ?? 1],
  );
  if (opts.urgent) {
    await t.db.query(
      `insert into public.outbox (tenant_id, business_id, lead_id, kind, channel, to_address, dedupe_key, detail)
       values ($1, $2, $3, 'urgent', 'email', 'amy@example.com', $4, $5::jsonb)`,
      [t.seed.tenantId, t.seed.businessId, id, `urgent:${id}`, JSON.stringify({ urgent: opts.urgent, summary: "test" })],
    );
  }
  return id;
}

const state = async (id: string) => (await t.db.query<{ state: string }>("select state from public.lead where id = $1", [id])).rows[0]!.state;

beforeAll(async () => {
  t = await freshDb();
});

describe("Amy's list, in the order she works it", () => {
  it("danger nobody has taken first, then urgent, then ready to talk, then whoever waited longest", async () => {
    const old = await caller("Olivia Old", { hoursAgo: 30 });
    const hot = await caller("Hank Hot", { hoursAgo: 2, intent: "hot" });
    const urgent = await caller("Una Urgent", { hoursAgo: 1, urgent: "service_issue" });
    const danger = await caller("Dee Danger", { hoursAgo: 0, urgent: "safety" });
    const order = (await callbackQueue(t.db, 10)).map((c) => c.id);
    expect(order.slice(0, 4)).toEqual([danger, urgent, hot, old]);
    expect(await names({ view: "needs_you" })).toEqual(["Dee Danger", "Una Urgent", "Hank Hot", "Olivia Old"]);

    // "I've got it" takes danger off every page; it stays urgent on the list.
    expect((await unclaimedDanger(t.db)).map((c) => c.id)).toEqual([danger]);
    const ack = await followUp(t.db, { leadId: danger, action: "ack", by: "Amy" });
    expect(await unclaimedDanger(t.db)).toEqual([]);
    expect((await leadCard(t.db, danger))!.urgentAckBy).toBe("Amy");
    expect(await undoFollowUp(t.db, ack, "Amy")).toBe(true);
    expect((await unclaimedDanger(t.db)).map((c) => c.id)).toEqual([danger]);
    await followUp(t.db, { leadId: danger, action: "ack", by: "Amy" });
    for (const id of [old, hot, urgent, danger]) await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });
});

describe("one tap per outcome, every one undoable", () => {
  it("no answer: tried once, back later, and Undo puts it exactly back", async () => {
    const id = await caller("Nora Noanswer");
    const back = new Date(Date.now() + 3 * HOUR);
    const event = await followUp(t.db, { leadId: id, action: "no_answer", by: "Amy", until: back });
    const card = (await leadCard(t.db, id))!;
    expect(card).toMatchObject({ tries: 1, lastOutcome: "no_answer", lastActionBy: "Amy" });
    expect(new Date(card.nextTryAt!).getTime()).toBe(back.getTime());
    expect(await state(id)).toBe("attempted");
    expect(await names({ view: "later" })).toContain("Nora Noanswer");
    expect(await names({ view: "needs_you" })).not.toContain("Nora Noanswer");

    expect(await undoFollowUp(t.db, event, "Amy")).toBe(true);
    expect(await leadCard(t.db, id)).toMatchObject({ tries: 0, nextTryAt: null, lastOutcome: null });
    expect(await state(id)).toBe("new");
    expect(await names({ view: "needs_you" })).toContain("Nora Noanswer");
    // Undo only once.
    expect(await undoFollowUp(t.db, event, "Amy")).toBe(false);
  });

  it("a second try counts, and Undo can't jump over a newer tap", async () => {
    const id = await caller("Vic Voicemail");
    const first = await followUp(t.db, { leadId: id, action: "voicemail", by: "Amy", until: new Date(Date.now() - 1000) });
    await followUp(t.db, { leadId: id, action: "dialed", by: "Amy" }); // a Call tap doesn't block Undo
    expect(await undoFollowUp(t.db, first, "Amy")).toBe(true);
    const again = await followUp(t.db, { leadId: id, action: "voicemail", by: "Amy", until: new Date(Date.now() - 1000) });
    await followUp(t.db, { leadId: id, action: "no_answer", by: "Josh", until: new Date(Date.now() + HOUR) });
    expect((await leadCard(t.db, id))!.tries).toBe(2);
    expect(await undoFollowUp(t.db, again, "Amy")).toBe(false);
  });

  it("talked moves them to Done; Put back on my list reopens; Undo of that closes it again", async () => {
    const id = await caller("Tara Talked");
    await followUp(t.db, { leadId: id, action: "talked", by: "Amy" });
    expect(await state(id)).toBe("connected");
    expect(await leadCard(t.db, id)).toMatchObject({ openTaskId: null, doneOutcome: "talked", doneBy: "Amy" });
    expect(await names({ view: "done" })).toContain("Tara Talked");

    const reopen = await followUp(t.db, { leadId: id, action: "reopened", by: "Amy" });
    expect((await leadCard(t.db, id))!.openTaskId).not.toBeNull();
    expect(await names({ view: "needs_you" })).toContain("Tara Talked");
    expect(await undoFollowUp(t.db, reopen, "Amy")).toBe(true);
    expect((await leadCard(t.db, id))!.openTaskId).toBeNull();
  });

  it("booked and not interested move the funnel; spam goes to Spam and can come back", async () => {
    const booked = await caller("Bo Booked");
    await followUp(t.db, { leadId: booked, action: "booked", by: "Amy" });
    expect(await state(booked)).toBe("booked");
    const no = await caller("Nate Notinterested");
    await followUp(t.db, { leadId: no, action: "not_interested", by: "Amy" });
    expect(await state(no)).toBe("lost");
    const spam = await caller("Sal Spam");
    await followUp(t.db, { leadId: spam, action: "spam", by: "Amy" });
    expect(await names({ view: "noise" })).toContain("Sal Spam");
    await followUp(t.db, { leadId: spam, action: "reopened", by: "Amy" });
    expect(await state(spam)).toBe("new");
    expect(await names({ view: "needs_you" })).toContain("Sal Spam");
    await followUp(t.db, { leadId: spam, action: "handled", by: "Amy" });
  });

  it("a tap on someone already off the list says so instead of doing anything", async () => {
    const id = await caller("Gone Already");
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
    await expect(followUp(t.db, { leadId: id, action: "no_answer", by: "Josh", until: new Date() })).rejects.toThrow(/nothing open/);
  });
});

describe("Send to Josh, Remind me, and a call back from the same person", () => {
  it("send to Josh: waiting on him until he handles it, or it comes back to Amy", async () => {
    const id = await caller("Jo Handoff");
    await followUp(t.db, { leadId: id, action: "sent_on", by: "Amy", to: "Josh" });
    expect(await names({ view: "waiting_on" })).toContain("Jo Handoff");
    expect((await leadCard(t.db, id))!.waitingOn).toBe("Josh");
    await followUp(t.db, { leadId: id, action: "back", by: "Amy" });
    expect(await names({ view: "needs_you" })).toContain("Jo Handoff");
    await followUp(t.db, { leadId: id, action: "sent_on", by: "Amy", to: "Josh" });
    await followUp(t.db, { leadId: id, action: "handled", by: "Josh" });
    expect(await leadCard(t.db, id)).toMatchObject({ openTaskId: null, doneOutcome: "handled", doneBy: "Josh" });
  });

  it("remind me hides them until then; bring back now undoes the wait", async () => {
    const id = await caller("Remy Later");
    await followUp(t.db, { leadId: id, action: "later", by: "Amy", until: new Date(Date.now() + HOUR) });
    expect(await names({ view: "later" })).toContain("Remy Later");
    await followUp(t.db, { leadId: id, action: "now", by: "Amy" });
    expect(await names({ view: "needs_you" })).toContain("Remy Later");
    await expect(followUp(t.db, { leadId: id, action: "later", by: "Amy" })).rejects.toThrow(/when to try again/);
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });

  it("calling again brings a parked or handed-off caller back to the top, marked called again", async () => {
    const id = await caller("Cal Again");
    await followUp(t.db, { leadId: id, action: "sent_on", by: "Amy", to: "Josh" });
    const { rows } = await t.db.query<{ id: string }>(
      `insert into public.call (tenant_id, business_id, twilio_call_sid, state, lead_id) values ($1, $2, 'CAagain00000000000000000000000001', 'agent_completed', $3) returning id`,
      [t.seed.tenantId, t.seed.businessId, id],
    );
    await t.db.query("select app.request_callback($1, $2, null, 'called again', 'normal')", [id, rows[0]!.id]);
    const card = (await leadCard(t.db, id))!;
    expect(card.waitingOn).toBeNull();
    expect(card.calledAgainAt).not.toBeNull();
    expect(await names({ view: "needs_you" })).toContain("Cal Again");
    // The same call asking twice (the agent's tool, then the post-call run) is not "called again".
    await t.db.query("select app.request_callback($1, $2, null, 'same call', 'normal')", [id, rows[0]!.id]);
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });
});

describe("notes and How did it go?", () => {
  it("a note shows on the row with who wrote it, and search finds it", async () => {
    const id = await caller("Riley Notes");
    await addNote(t.db, id, "Already helped him with the timer", "Amy");
    expect(await leadCard(t.db, id)).toMatchObject({ noteBody: "Already helped him with the timer", noteAuthor: "Amy" });
    expect(await names({ search: "already helped" })).toEqual(["Riley Notes"]);
    expect((await leadNotes(t.db, id)).map((x) => x.author)).toEqual(["Amy"]);
    await expect(addNote(t.db, id, "   ", "Amy")).rejects.toThrow();
  });

  it("tapping Call asks How did it go? until an outcome is logged", async () => {
    const id = await caller("Dale Dialed");
    await followUp(t.db, { leadId: id, action: "dialed", by: "Amy" });
    expect((await awaitingOutcome(t.db, "Amy")).map((c) => c.id)).toContain(id);
    expect((await awaitingOutcome(t.db, "Josh")).map((c) => c.id)).not.toContain(id);
    await followUp(t.db, { leadId: id, action: "no_answer", by: "Amy", until: new Date(Date.now() + HOUR) });
    expect((await awaitingOutcome(t.db, "Amy")).map((c) => c.id)).not.toContain(id);
  });

  it("knows who asked not to be contacted", async () => {
    const id = await caller("Doug Dontcall");
    await t.db.query(
      "insert into public.lead_fact (tenant_id, business_id, lead_id, field, value, source) values ($1, $2, $3, 'notes', 'do not contact', 'caller_via_agent')",
      [t.seed.tenantId, t.seed.businessId, id],
    );
    expect((await leadCard(t.db, id))!.doNotContact).toBe(true);
  });
});

describe("callers stuck on the list for days (Pavan, 2026-12-03)", () => {
  it("a week with no call, no tap and no new call moves them below everyone fresh, never off the list", async () => {
    const stuckHot = await caller("Stu Stuckhot", { hoursAgo: 240, intent: "hot" });
    const stuck = await caller("Stella Stuck", { hoursAgo: 300 });
    const fresh = await caller("Fred Fresh", { hoursAgo: 2 });
    // Tried two days ago: being worked, so not stale even though the call came in ten days ago.
    const worked = await caller("Wanda Worked", { hoursAgo: 240 });
    await t.db.query("update public.task set last_action_at = now() - interval '2 days' where lead_id = $1 and status = 'open'", [worked]);
    // Called again yesterday: fresh again.
    const again = await caller("Abe Again", { hoursAgo: 400 });
    await t.db.query("update public.task set called_again_at = now() - interval '1 day' where lead_id = $1 and status = 'open'", [again]);

    const order = (await callbackQueue(t.db, 20)).map((c) => c.id);
    const at = (id: string) => order.indexOf(id);
    expect(at(fresh)).toBeLessThan(at(stuckHot)); // a fresh caller outranks a hot one nobody touched for 10 days
    expect(at(worked)).toBeLessThan(at(stuckHot));
    expect(at(again)).toBeLessThan(at(stuckHot));
    expect(order.slice(-2)).toEqual([stuck, stuckHot]); // the stale group last, longest wait first
    expect(await names({ view: "needs_you" })).toContain("Stella Stuck"); // still on the list
    // A voicemail whose retry has come due sorts with everyone else, above the stale group.
    const due = await caller("Dee Due", { hoursAgo: 30 });
    await followUp(t.db, { leadId: due, action: "voicemail", by: "Amy", until: new Date(Date.now() - 60_000) });
    const list = await names({ view: "needs_you" });
    expect(list.indexOf("Dee Due")).toBeLessThan(list.indexOf("Stella Stuck"));
    expect(list.slice(-2)).toEqual(["Stella Stuck", "Stu Stuckhot"]);
    await followUp(t.db, { leadId: due, action: "handled", by: "Amy" });

    // Clearing them in one go, and putting them all back with one Undo.
    const events = [
      await followUp(t.db, { leadId: stuck, action: "handled", by: "Amy" }),
      await followUp(t.db, { leadId: stuckHot, action: "not_interested", by: "Amy" }),
    ];
    expect(await names({ view: "needs_you" })).not.toContain("Stella Stuck");
    for (const e of [...events].reverse()) expect(await undoFollowUp(t.db, e, "Amy")).toBe(true);
    expect(await names({ view: "needs_you" })).toEqual(expect.arrayContaining(["Stella Stuck", "Stu Stuckhot"]));
    expect(await state(stuckHot)).toBe("new");
    for (const id of [stuckHot, stuck, fresh, worked, again]) await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });

  it("finishing with a danger caller takes the danger too, so the red bar doesn't stay; Undo brings it back", async () => {
    const danger = await caller("Dot Danger", { hoursAgo: 0, urgent: "safety" });
    expect((await unclaimedDanger(t.db)).map((c) => c.id)).toContain(danger);
    const talked = await followUp(t.db, { leadId: danger, action: "talked", by: "Amy" });
    expect(await unclaimedDanger(t.db)).toEqual([]);
    expect((await leadCard(t.db, danger))!.urgentAckBy).toBe("Amy");
    expect(await undoFollowUp(t.db, talked, "Amy")).toBe(true);
    expect((await unclaimedDanger(t.db)).map((c) => c.id)).toContain(danger);
    await followUp(t.db, { leadId: danger, action: "handled", by: "Amy" });
    // A caller with no urgent report gets no danger mark when finished.
    const plain = await caller("Pat Plain", { hoursAgo: 1 });
    await followUp(t.db, { leadId: plain, action: "talked", by: "Amy" });
    expect((await leadCard(t.db, plain))!.urgentAckAt).toBeNull();
  });
});

describe("what the independent review found (2026-12-11)", () => {
  it("a refused Undo changes nothing, and anything newer (a Won, a new call) blocks it", async () => {
    const id = await caller("Rhea Refused");
    const talked = await followUp(t.db, { leadId: id, action: "talked", by: "Amy" });
    // They call again: a new call and a new callback, after the tap.
    const { rows } = await t.db.query<{ id: string }>(
      `insert into public.call (tenant_id, business_id, twilio_call_sid, state, lead_id, started_at)
       values ($1, $2, 'CArefused0000000000000000000000001', 'agent_completed', $3, now() + interval '1 second') returning id`,
      [t.seed.tenantId, t.seed.businessId, id],
    );
    await t.db.query("select app.request_callback($1, $2, null, 'called again', 'normal')", [id, rows[0]!.id]);
    expect(await undoFollowUp(t.db, talked, "Amy")).toBe(false);
    expect(await state(id)).toBe("connected"); // untouched
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });

    // An outcome logged on their page after the tap blocks it too.
    const won = await caller("Wes Won");
    const booked = await followUp(t.db, { leadId: won, action: "talked", by: "Amy" });
    await t.db.query("select app.transition_lead($1, 'won', 'user', 'Amy', 450000)", [won]);
    expect(await undoFollowUp(t.db, booked, "Amy")).toBe(false);
    expect(await state(won)).toBe("won");
  });

  it("no answer on someone sent to Josh brings them back to Amy, as the message says", async () => {
    const id = await caller("Jay Josh");
    await followUp(t.db, { leadId: id, action: "sent_on", by: "Amy", to: "Josh" });
    await followUp(t.db, { leadId: id, action: "no_answer", by: "Josh", until: new Date(Date.now() - 1000) });
    expect((await leadCard(t.db, id))!.waitingOn).toBeNull();
    expect(await names({ view: "needs_you" })).toContain("Jay Josh");
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });

  it("the post-call run for a second call doesn't undo what Amy did after it", async () => {
    const id = await caller("Ron Repeat");
    const { rows } = await t.db.query<{ id: string }>(
      `insert into public.call (tenant_id, business_id, twilio_call_sid, state, lead_id) values ($1, $2, 'CArepeat00000000000000000000000001', 'agent_completed', $3) returning id`,
      [t.seed.tenantId, t.seed.businessId, id],
    );
    await t.db.query("select app.request_callback($1, $2, null, 'agent tool', 'normal')", [id, rows[0]!.id]);
    expect((await leadCard(t.db, id))!.calledAgainAt).not.toBeNull();
    await followUp(t.db, { leadId: id, action: "later", by: "Amy", until: new Date(Date.now() + HOUR) });
    await t.db.query("select app.request_callback($1, $2, null, 'post-call run', 'normal')", [id, rows[0]!.id]); // same call again
    expect(await names({ view: "later" })).toContain("Ron Repeat");
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });

  it("only a real do-not-contact note hides the Call button", async () => {
    const note = async (name: string, value: string) => {
      const id = await caller(name);
      await t.db.query(
        "insert into public.lead_fact (tenant_id, business_id, lead_id, field, value, source) values ($1, $2, $3, 'notes', $4, 'caller_via_agent')",
        [t.seed.tenantId, t.seed.businessId, id, value],
      );
      return (await leadCard(t.db, id))!.doNotContact;
    };
    expect(await note("Ned Nights", "Don't call before 5, works nights")).toBe(false);
    expect(await note("Dina Done", "do not contact")).toBe(true);
    expect(await note("Tim Takeoff", "Take me off your list")).toBe(true);
  });

  it("Undo puts back only your own taps from the last two hours", async () => {
    const id = await caller("Owen Own");
    const amys = await followUp(t.db, { leadId: id, action: "later", by: "Amy", until: new Date(Date.now() + HOUR) });
    expect(await ownRecentTaps(t.db, [amys], "Josh")).toEqual([]);
    expect(await ownRecentTaps(t.db, [amys], "Amy")).toEqual([amys]);
    await followUp(t.db, { leadId: id, action: "handled", by: "Amy" });
  });
});

