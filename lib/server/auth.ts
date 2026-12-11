import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { readEnv } from "./env";

/**
 * Console access (Pavan, 2026-12-03): two access codes, each exchanged for an httpOnly cookie.
 *  - admin  (OPERATOR_TOKEN, Pavan): everything, including Settings, System health and turning the assistant off.
 *  - office (OFFICE_TOKEN, Amy and Josh): calls, notes, outcomes and answers to approve; Settings is read-only.
 * Whoever signs in also says who they are, so notes and outcomes carry a real name instead of "operator".
 * Per-user Supabase sign-in + RLS memberships can replace this later; those database policies exist and are tested.
 */
export const OPERATOR_COOKIE = "lgos_operator";
export const WHO_COOKIE = "lgos_who";

export type ConsoleRole = "admin" | "office";

export interface Viewer {
  role: ConsoleRole;
  /** "Amy", "Josh", "Pavan": who taps things. Falls back to the role when nobody said. */
  name: string;
}

/** The cookie for a role and its code. The admin's keeps its old form, so signed-in sessions survive the split. */
export function sessionCookieValue(role: ConsoleRole, token: string): string {
  return createHash("sha256").update(`${role === "admin" ? "lgos-operator" : "lgos-office"}:${token}`).digest("hex");
}

/** Kept for callers that only know the admin code. */
export function operatorCookieValue(token: string): string {
  return sessionCookieValue("admin", token);
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Which role an access code opens, or null. The two codes must differ; if they don't, the code is admin. */
export function roleForToken(candidate: string | null | undefined): ConsoleRole | null {
  const { operatorToken, officeToken } = readEnv();
  if (!candidate) return null;
  if (operatorToken && safeEqual(sessionCookieValue("admin", candidate), sessionCookieValue("admin", operatorToken))) return "admin";
  if (officeToken && safeEqual(sessionCookieValue("office", candidate), sessionCookieValue("office", officeToken))) return "office";
  return null;
}

/** Kept for older callers: true when the code opens the console at all. */
export function tokenMatches(candidate: string | null | undefined): boolean {
  return roleForToken(candidate) !== null;
}

/** A name someone typed at sign-in: letters, spaces, hyphens and apostrophes, up to 30 characters. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\s+/g, " ").trim();
  return /^[\p{L}][\p{L} '’.-]{0,29}$/u.test(name) ? name : null;
}

export async function currentViewer(): Promise<Viewer | null> {
  const { operatorToken, officeToken } = readEnv();
  const jar = await cookies();
  const value = jar.get(OPERATOR_COOKIE)?.value;
  if (!value) return null;
  let role: ConsoleRole | null = null;
  if (operatorToken && safeEqual(value, sessionCookieValue("admin", operatorToken))) role = "admin";
  else if (officeToken && safeEqual(value, sessionCookieValue("office", officeToken))) role = "office";
  if (!role) return null; // fail closed: unconfigured, or a code that has since changed
  const name = cleanName(jar.get(WHO_COOKIE)?.value ? decodeURIComponent(jar.get(WHO_COOKIE)!.value) : null);
  // A session from before names were asked (2026-12-03) signs in once more, so every tap and note says who did it.
  if (!name) return null;
  return { role, name };
}

/** Signed in with either code. */
export async function isOperator(): Promise<boolean> {
  return (await currentViewer()) !== null;
}

/** Signed in with the admin code: allowed to change Settings and the live assistant. */
export async function isAdmin(): Promise<boolean> {
  return (await currentViewer())?.role === "admin";
}
