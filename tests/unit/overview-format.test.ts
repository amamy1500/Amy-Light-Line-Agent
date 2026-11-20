import { describe, expect, it } from "vitest";
import { busiest, change, duration, greeting, money, share, waited } from "@/lib/server/overview-format";

describe("overview words and numbers", () => {
  it("prints whole dollars and short durations", () => {
    expect(money(185000)).toBe("$1,850");
    expect(money(0)).toBe("$0");
    expect(duration(35)).toBe("35 min");
    expect(duration(120)).toBe("2 h");
    expect(duration(135)).toBe("2 h 15 min");
    expect(duration(1500)).toBe("1 d 1 h");
    expect(duration(2880)).toBe("2 d");
    expect(waited(new Date("2026-11-20T10:00:00Z"), new Date("2026-11-20T14:40:00Z"))).toBe("5 h");
    expect(waited(new Date("2026-11-20T14:00:00Z"), new Date("2026-11-20T14:25:00Z"))).toBe("25 min");
    expect(waited(new Date("2026-11-18T10:00:00Z"), new Date("2026-11-20T13:00:00Z"))).toBe("2 d 3 h");
  });

  it("never shows a percentage on a small base", () => {
    expect(share(1, 2)).toBe("1 of 2");
    expect(share(3, 9)).toBe("3 of 9");
    expect(share(3, 12)).toBe("25%");
    expect(share(0, 0)).toBe("–");
  });

  it("says the change in words, with time going the right way", () => {
    expect(change(12, 9, "the 7 days before")).toEqual({ delta: 3, text: "+3 vs the 7 days before" });
    expect(change(4, 9, "the 7 days before")).toEqual({ delta: -5, text: "−5 vs the 7 days before" });
    expect(change(5, 5, "the 7 days before").text).toBe("Same as the 7 days before");
    expect(change(48, 60, "the 7 days before", "minutes").text).toBe("12 min faster than the 7 days before");
    expect(change(130, 60, "the 7 days before", "minutes").text).toBe("1 h 10 min slower than the 7 days before");
    expect(change(185000, 250000, "the 7 days before", "cents").text).toBe("−$650 vs the 7 days before");
  });

  it("greets by the business's clock", () => {
    expect(greeting(new Date("2026-11-20T15:00:00Z"), "America/Chicago", "Amy")).toBe("Good morning, Amy"); // 9 AM
    expect(greeting(new Date("2026-11-20T21:30:00Z"), "America/Chicago", "Amy")).toBe("Good afternoon, Amy");
    expect(greeting(new Date("2026-11-21T01:00:00Z"), "America/Chicago", "")).toBe("Good evening");
  });

  it("names the busiest day and two-hour stretch, once there's enough to say", () => {
    const hours = Array.from({ length: 24 }, () => 0);
    hours[10] = 4;
    hours[11] = 3;
    hours[15] = 2;
    expect(busiest([0, 1, 1, 1, 1, 1, 4], hours)).toBe("Most calls come on Saturdays, and between 10 AM and 12 PM.");
    expect(busiest([0, 0, 0, 0, 0, 0, 2], [1, 1, ...Array(22).fill(0)])).toBeNull();
  });
});
