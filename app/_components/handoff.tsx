import Link from "next/link";
import type { FollowUpSettings } from "@/lib/business-rules/config";
import type { LeadCard } from "@/lib/db/dashboard";
import { handOffMessage, mailtoHref, smsHref } from "@/lib/server/follow-up-view";
import { CopyButton } from "./client";
import { displayName } from "./lead-card";
import { Icon } from "./ui";

/**
 * After "Send to Josh": the ready-written message, sent the way Amy already reaches him (a text or an email from her
 * own phone). Nothing is sent from Lightline, so no email allowance is used (Pavan, 2026-12-03).
 */
export function HandOffPanel({ card, followUp, from, baseUrl, close }: { card: LeadCard; followUp: FollowUpSettings; from: string; baseUrl: string; close: string }) {
  const to = followUp.sendTo;
  const message = handOffMessage(card, { to, from, baseUrl });
  return (
    <section className="handoff" aria-label={`Message for ${to}`}>
      <h2>
        <Icon name="send" size={16} /> Send this to {to}
      </h2>
      <p className="sub">
        {displayName(card)} is now waiting on {to}. Send it the way you usually reach him; nothing goes out from here.
      </p>
      <pre className="handoff-text">{message}</pre>
      <div className="handoff-actions">
        <a className="btn primary" href={smsHref(followUp.sendToPhone, message)}>
          <Icon name="message" size={16} /> Text {to}
        </a>
        <a className="btn" href={mailtoHref(followUp.sendToEmail, `Please call ${displayName(card)}`, message)}>
          <Icon name="mail" size={16} /> Email {to}
        </a>
        <CopyButton text={message} label="Copy message" />
        <Link className="btn ghost" href={close}>
          Done
        </Link>
      </div>
    </section>
  );
}
