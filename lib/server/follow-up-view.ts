import { STALE_DAYS, type LeadCard } from "@/lib/db/dashboard";
import { formatUsPhone } from "@/lib/telephony/phone";

/**
 * How a caller reads on Amy's list (Pavan, 2026-12-03; docs/research/follow-up-console.md). Pure functions of the
 * card and the clock, shared by the Calls page, the overview and the emails.
 */

/** Where a caller sits in "Needs you": the same order as dashboard.ts NEEDS_YOU_ORDER. */
export type Bucket = "danger" | "urgent" | "hot" | "waiting" | "stale";

export const BUCKET_LABEL: Record<Bucket, string> = {
  danger: "Danger: call first",
  urgent: "Urgent",
  hot: "Ready to talk",
  waiting: "Waiting",
  stale: "Waiting over a week",
};

type StaleFields = Pick<LeadCard, "waitingSince" | "calledAgainAt" | "lastActionAt" | "createdAt">;

/** No call, no tap and no new call from them for STALE_DAYS (dashboard.ts staleSql, the same rule). */
export function isStale(card: StaleFields, now: Date): boolean {
  const times = [card.waitingSince ?? card.createdAt, card.calledAgainAt, card.lastActionAt].filter((d): d is Date => Boolean(d));
  const latest = Math.max(...times.map((d) => new Date(d).getTime()));
  return now.getTime() - latest > STALE_DAYS * 86_400_000;
}

/** With `now`, a caller untouched for a week is "stale", unless it's danger nobody has taken. */
/** Danger reported and not yet taken: "I've got it" covers reports up to when it was tapped (dashboard.ts DANGER_SQL). */
export function isDanger(card: Pick<LeadCard, "urgentKind" | "urgentAckAt"> & { urgentAt?: Date | null }): boolean {
  if (card.urgentKind !== "safety") return false;
  if (!card.urgentAckAt) return true;
  return Boolean(card.urgentAt && new Date(card.urgentAckAt).getTime() < new Date(card.urgentAt).getTime());
}

export function bucketOf(card: Pick<LeadCard, "urgentKind" | "urgentAckAt" | "intent"> & { urgentAt?: Date | null } & Partial<StaleFields>, now?: Date): Bucket {
  if (isDanger(card)) return "danger";
  if (now && card.createdAt && isStale(card as StaleFields, now)) return "stale";
  if (card.urgentKind) return "urgent";
  if (card.intent === "hot") return "hot";
  return "waiting";
}

/**
 * How long is too long, by bucket: amber, then red. Speed-to-lead studies say minutes matter most for hot
 * callers; Amy also has other work, so these are hours, not the call-center 5 minutes.
 */
const TARGET_MINUTES: Record<Bucket, [amber: number, red: number]> = {
  danger: [5, 15],
  urgent: [30, 120],
  hot: [60, 240],
  waiting: [240, 24 * 60],
  stale: [240, 24 * 60],
};

export interface WaitBadge {
  /** "Waiting 3 h", "Waiting 2 days". */
  label: string;
  tone: "" | "amber" | "red";
}

export function waitText(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.floor(hours)} h`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** How long a caller on "Needs you" has waited, coloured against the target for their bucket. */
export function waitBadge(card: Pick<LeadCard, "urgentKind" | "urgentAckAt" | "intent" | "waitingSince" | "createdAt"> & { urgentAt?: Date | null }, now: Date): WaitBadge {
  const since = new Date(card.waitingSince ?? card.createdAt);
  const minutes = Math.max(0, (now.getTime() - since.getTime()) / 60_000);
  const [amber, red] = TARGET_MINUTES[bucketOf(card)];
  return { label: `Waiting ${waitText(minutes)}`, tone: minutes >= red ? "red" : minutes >= amber ? "amber" : "" };
}

/**
 * The ready-written message Amy sends Josh from her own phone ("Send to Josh"): who, how to reach them, what
 * they want, and where, so he can call without opening anything.
 */
export function handOffMessage(
  card: Pick<LeadCard, "id" | "contactName" | "contactPhone" | "serviceWanted" | "summary" | "address" | "callbackWindow" | "taskWindow" | "noteBody">,
  input: { to: string; from: string; baseUrl: string },
): string {
  const who = card.contactName ?? "A caller";
  const phone = card.contactPhone ? ` at ${formatUsPhone(card.contactPhone)}` : "";
  const lines = [
    `Hi ${input.to}, can you call ${who}${phone}?`,
    card.serviceWanted ?? card.summary ? `Wants: ${card.serviceWanted ?? card.summary}` : null,
    card.address ? `Where: ${card.address}` : null,
    (card.taskWindow ?? card.callbackWindow) ? `Best time: ${card.taskWindow ?? card.callbackWindow}` : null,
    card.noteBody ? `Note: ${card.noteBody}` : null,
    `Details: ${new URL(`/leads/${card.id}`, input.baseUrl).toString()}`,
    `– ${input.from}`,
  ];
  return lines.filter(Boolean).join("\n");
}

/** A text on Amy's phone, to Josh if his number is set (otherwise she picks him). Works on iPhone and Android. */
export function smsHref(phone: string | null | undefined, body: string): string {
  return `sms:${phone ?? ""}?&body=${encodeURIComponent(body)}`;
}

export function mailtoHref(email: string | null | undefined, subject: string, body: string): string {
  return `mailto:${email ?? ""}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * What to say if Amy gets their voicemail (research: a script on screen at the voicemail moment). Promises no
 * time and reads no number out: the number she calls from shows on their phone.
 */
export function voicemailScript(first: string | null, from: string, company: string): string {
  return `Hi${first ? ` ${first}` : ""}, this is ${from} with ${company}, returning your call about holiday lights. Give us a call back when you get a chance, or I'll try you again soon. Thanks!`;
}

/** A short "sorry I missed you" text Amy sends from her own phone after no answer; she can change it before sending. */
export function missedYouText(first: string | null, from: string, company: string): string {
  return `Hi${first ? ` ${first}` : ""}, this is ${from} with ${company}, returning your call about holiday lights. Sorry I missed you! When's a good time to reach you?`;
}

