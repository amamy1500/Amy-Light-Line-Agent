import type { FollowUpAction } from "@/lib/db/follow-up";

/**
 * The words on Amy's follow-up buttons and in what she sees after a tap (docs/research/follow-up-console.md:
 * short, plain, one idea each; no "lead status" or "pipeline").
 */
export const BUTTON: Record<Exclude<FollowUpAction, "dialed" | "ack" | "now" | "back" | "reopened" | "sent_on" | "later">, string> = {
  talked: "Talked to them",
  no_answer: "No answer",
  voicemail: "Left voicemail",
  booked: "Booked",
  not_interested: "Not interested",
  spam: "Spam or wrong number",
  handled: "Already handled",
};

/** How a finished callback ended, as the Done tab and the timeline say it. */
export const DONE_LABEL: Record<string, string> = {
  talked: "Talked",
  booked: "Booked",
  not_interested: "Not interested",
  spam: "Spam",
  handled: "Handled",
};

/** What the console says after a tap: "Linda: no answer. Back at 2:15 PM." */
export function afterTap(action: FollowUpAction, name: string, extra: { backAt?: string; to?: string } = {}): string {
  switch (action) {
    case "talked":
      return `${name}: talked to them. Moved to Done.`;
    case "no_answer":
      return `${name}: no answer. Back on your list ${extra.backAt ?? "later"}.`;
    case "voicemail":
      return `${name}: left a voicemail. Back on your list ${extra.backAt ?? "later"}.`;
    case "later":
      return `${name} will come back ${extra.backAt ?? "later"}.`;
    case "now":
      return `${name} is back on your list.`;
    case "sent_on":
      return `${name} is waiting on ${extra.to ?? "Josh"}.`;
    case "back":
      return `${name} is back on your list.`;
    case "booked":
      return `${name}: booked. Nice work.`;
    case "not_interested":
      return `${name}: not interested. Moved to Done.`;
    case "spam":
      return `${name}: marked spam.`;
    case "handled":
      return `${name}: already handled. Moved to Done.`;
    case "reopened":
      return `${name} is back on your list.`;
    case "ack":
      return `You've got ${name}. The danger banner is off.`;
    case "dialed":
      return "";
  }
}

/** Only our own console pages are valid "back" targets after a form post. */
const BACK = /^\/(?:dashboard(?:\/next)?|overview|leads\/[0-9a-f-]{36})(?:\?[^#\s]*)?$/i;

export function safeBack(raw: unknown, fallback: string): string {
  return typeof raw === "string" && BACK.test(raw) ? raw : fallback;
}

/** The page to land on after a tap, with its message and Undo (and the "send to Josh" panel when asked). */
export function landing(base: string, back: string, params: Record<string, string | null>): URL {
  const url = new URL(back, base);
  for (const key of ["notice", "error", "undo", "sent"]) url.searchParams.delete(key);
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  return url;
}
