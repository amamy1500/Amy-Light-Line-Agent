import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanName, roleForToken, sessionCookieValue, tokenMatches } from "@/lib/server/auth";

// Two access codes (Pavan, 2026-12-03): the admin code changes settings; the office code works the calls.
const saved = { ...process.env };
beforeEach(() => {
  process.env.OPERATOR_TOKEN = "admin-code-for-tests";
  process.env.OFFICE_TOKEN = "office-code-for-tests";
});
afterEach(() => {
  process.env.OPERATOR_TOKEN = saved.OPERATOR_TOKEN;
  process.env.OFFICE_TOKEN = saved.OFFICE_TOKEN;
  if (saved.OPERATOR_TOKEN === undefined) delete process.env.OPERATOR_TOKEN;
  if (saved.OFFICE_TOKEN === undefined) delete process.env.OFFICE_TOKEN;
});

describe("console access codes", () => {
  it("each code opens its own role, and nothing else opens anything", () => {
    expect(roleForToken("admin-code-for-tests")).toBe("admin");
    expect(roleForToken("office-code-for-tests")).toBe("office");
    expect(roleForToken("guess")).toBeNull();
    expect(roleForToken("")).toBeNull();
    expect(tokenMatches("office-code-for-tests")).toBe(true);
  });

  it("without an office code, only the admin code works", () => {
    delete process.env.OFFICE_TOKEN;
    expect(roleForToken("office-code-for-tests")).toBeNull();
    expect(roleForToken("admin-code-for-tests")).toBe("admin");
  });

  it("the two sessions can't be mistaken for each other, and the admin's keeps its old form", () => {
    expect(sessionCookieValue("admin", "x")).not.toBe(sessionCookieValue("office", "x"));
    expect(sessionCookieValue("admin", "x")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a name is a first name: no markup, no long strings", () => {
    expect(cleanName("  Amy ")).toBe("Amy");
    expect(cleanName("Mary-Jo O'Neil")).toBe("Mary-Jo O'Neil");
    expect(cleanName("<script>")).toBeNull();
    expect(cleanName("")).toBeNull();
    expect(cleanName("A".repeat(31))).toBeNull();
    expect(cleanName(42)).toBeNull();
  });
});
