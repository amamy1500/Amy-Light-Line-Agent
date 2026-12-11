import { describe, expect, it } from "vitest";
import { backAtLabel, nextMorning, nextMorningLabel, remindOptions, retryAt } from "@/lib/business-rules/follow-up-times";
import { bucketOf, handOffMessage, smsHref, waitBadge } from "@/lib/server/follow-up-view";

// Amy's callback hours: weekdays nine to five, Austin time (CST in December: UTC-6).
const config = { timezone: "America/Chicago", callbackHours: [1, 2, 3, 4, 5].map((day) => ({ day, open: "09:00", close: "17:00" })) };
const at = (iso: string) => new Date(iso);

describe("when a caller comes back to the top of the list", () => {
  it("no answer in the morning: three hours later, the same day", () => {
    expect(retryAt(config, at("2026-12-02T16:00:00Z")).toISOString()).toBe("2026-12-02T19:00:00.000Z"); // Wed 10 AM → 1 PM
  });

  it("no answer late in the day: next morning at nine", () => {
    expect(retryAt(config, at("2026-12-02T21:00:00Z")).toISOString()).toBe("2026-12-03T15:00:00.000Z"); // Wed 3 PM → Thu 9 AM
  });

  it("no answer on a Friday afternoon or a weekend: Monday at nine", () => {
    expect(retryAt(config, at("2026-12-04T21:30:00Z")).toISOString()).toBe("2026-12-07T15:00:00.000Z"); // Fri 3:30 PM
    expect(retryAt(config, at("2026-12-05T18:00:00Z")).toISOString()).toBe("2026-12-07T15:00:00.000Z"); // Sat noon
  });

  it("before hours open today: at opening time", () => {
    expect(retryAt(config, at("2026-12-02T13:00:00Z")).toISOString()).toBe("2026-12-02T15:00:00.000Z"); // Wed 7 AM → 9 AM
  });

  it("without callback hours, the legal calling window (Sunday opens at noon)", () => {
    const anyTime = { timezone: "America/Chicago" };
    expect(nextMorning(anyTime, at("2026-12-05T23:00:00Z")).toISOString()).toBe("2026-12-06T18:00:00.000Z"); // Sat 5 PM → Sun noon
  });

  it("remind me offers only what fits in today's hours", () => {
    expect(remindOptions(config, at("2026-12-02T16:00:00Z")).map((o) => o.key)).toEqual(["1h", "3h", "tomorrow"]); // Wed 10 AM
    expect(remindOptions(config, at("2026-12-02T21:30:00Z")).map((o) => o.key)).toEqual(["1h", "tomorrow"]); // Wed 3:30 PM
    expect(remindOptions(config, at("2026-12-02T22:30:00Z")).map((o) => o.key)).toEqual(["tomorrow"]); // Wed 4:30 PM
    expect(nextMorningLabel(config, at("2026-12-02T21:30:00Z"))).toBe("Tomorrow morning");
    expect(nextMorningLabel(config, at("2026-12-04T21:30:00Z"))).toBe("Monday morning");
  });

  it("skips closed days like Christmas, and offers this morning before hours open", () => {
    const holidays = { ...config, closures: [{ date: "2026-12-25", label: "Christmas Day" }] };
    expect(nextMorning(holidays, at("2026-12-24T21:30:00Z")).toISOString()).toBe("2026-12-28T15:00:00.000Z"); // Thu → Mon
    expect(remindOptions(config, at("2026-12-02T13:00:00Z")).map((o) => [o.key, o.label])[0]).toEqual(["open", "At 9 AM today"]);
  });

  it("says when they're back in plain words", () => {
    const now = at("2026-12-02T16:00:00Z");
    expect(backAtLabel(at("2026-12-02T19:15:00Z"), now, "America/Chicago")).toBe("at 1:15 PM");
    expect(backAtLabel(at("2026-12-03T15:00:00Z"), now, "America/Chicago")).toBe("tomorrow at 9 AM");
    expect(backAtLabel(at("2026-12-07T15:00:00Z"), now, "America/Chicago")).toBe("Mon at 9 AM");
  });
});

describe("how a caller reads on the list", () => {
  const base = { intent: "warm" as const, urgentKind: null, urgentAckAt: null, createdAt: at("2026-12-02T10:00:00Z") };

  it("danger nobody took, then urgent, then ready to talk", () => {
    expect(bucketOf({ ...base, urgentKind: "safety" })).toBe("danger");
    expect(bucketOf({ ...base, urgentKind: "safety", urgentAckAt: at("2026-12-02T10:05:00Z") })).toBe("urgent");
    expect(bucketOf({ ...base, urgentKind: "complaint" })).toBe("urgent");
    expect(bucketOf({ ...base, intent: "hot" })).toBe("hot");
    expect(bucketOf(base)).toBe("waiting");
  });

  it("a week with no call, no tap and no new call from them is stale; danger nobody took never is", () => {
    const now = at("2026-12-10T12:00:00Z");
    const old = { ...base, waitingSince: at("2026-12-01T12:00:00Z"), calledAgainAt: null, lastActionAt: null };
    expect(bucketOf(old, now)).toBe("stale");
    expect(bucketOf({ ...old, lastActionAt: at("2026-12-08T12:00:00Z") }, now)).toBe("waiting");
    expect(bucketOf({ ...old, calledAgainAt: at("2026-12-09T12:00:00Z"), intent: "hot" }, now)).toBe("hot");
    expect(bucketOf({ ...old, urgentKind: "safety" }, now)).toBe("danger");
    expect(bucketOf(old)).toBe("waiting"); // without a clock, no stale group (the emails' labels)
  });

  it("the wait turns amber, then red, sooner for urgent callers", () => {
    const now = at("2026-12-02T12:00:00Z");
    expect(waitBadge({ ...base, waitingSince: at("2026-12-02T11:00:00Z") }, now)).toEqual({ label: "Waiting 1 h", tone: "" });
    expect(waitBadge({ ...base, waitingSince: at("2026-12-02T07:00:00Z") }, now).tone).toBe("amber");
    expect(waitBadge({ ...base, waitingSince: at("2026-12-01T07:00:00Z") }, now)).toEqual({ label: "Waiting 1 day", tone: "red" });
    expect(waitBadge({ ...base, urgentKind: "complaint", waitingSince: at("2026-12-02T09:00:00Z") }, now).tone).toBe("red");
  });

  it("the message to Josh has who, how to reach them, what, where, and a link", () => {
    const message = handOffMessage(
      { id: "11111111-1111-4111-8111-111111111111", contactName: "Linda Shaw", contactPhone: "+15125550142", serviceWanted: "roofline", summary: null, address: "12 Oak St, Austin", callbackWindow: "after 2", taskWindow: null, noteBody: "Wants the same as last year" },
      { to: "Josh", from: "Amy", baseUrl: "https://lightline.example" },
    );
    expect(message).toBe(
      "Hi Josh, can you call Linda Shaw at (512) 555-0142?\nWants: roofline\nWhere: 12 Oak St, Austin\nBest time: after 2\nNote: Wants the same as last year\nDetails: https://lightline.example/leads/11111111-1111-4111-8111-111111111111\n– Amy",
    );
    expect(smsHref(null, "Hi Josh")).toBe("sms:?&body=Hi%20Josh");
    expect(smsHref("+15125550100", "Hi")).toBe("sms:+15125550100?&body=Hi");
  });
});
