import Link from "next/link";
import { backAtLabel, type RemindOption } from "@/lib/business-rules/follow-up-times";
import type { LeadCard } from "@/lib/db/dashboard";
import { BUTTON, DONE_LABEL } from "@/lib/server/follow-up-copy";
import { bucketOf, waitBadge } from "@/lib/server/follow-up-view";
import { cityOf, initials, relativeWhen } from "@/lib/server/inbox-labels";
import { CHANNEL_LABEL, INTENT_LABEL } from "@/lib/server/labels";
import { formatUsPhone } from "@/lib/telephony/phone";
import { CallButton } from "./client";
import { displayName } from "./lead-card";
import { Icon } from "./ui";

/** Where a caller is, from their card alone (so "All calls" rows behave like the tab they belong to). */
export type RowPlace = "needs_you" | "waiting_on" | "later" | "done" | "noise";

export function placeOf(card: LeadCard, now: Date): RowPlace {
  if (card.openTaskId) {
    if (card.waitingOn) return "waiting_on";
    if (card.nextTryAt && new Date(card.nextTryAt) > now) return "later";
    return "needs_you";
  }
  if (card.state === "spam" || card.state === "duplicate" || (card.state === "new" && (card.intent === "not_a_lead" || card.intent === "unknown"))) return "noise";
  return "done";
}

const INTENT_TONE: Record<LeadCard["intent"], string> = { hot: "hot", warm: "warm", cold: "", not_a_lead: "", unknown: "" };

/** The few tags that change what Amy does, most important first. */
function tags(card: LeadCard, place: RowPlace, calling: string | null = null): Array<{ text: string; tone: string }> {
  const out: Array<{ text: string; tone: string }> = [];
  const bucket = bucketOf(card);
  if (bucket === "danger") out.push({ text: "Danger", tone: "bad" });
  else if (card.urgentKind) out.push({ text: "Urgent", tone: "bad" });
  if (place === "needs_you" || place === "later") {
    if (card.intent === "hot") out.push({ text: INTENT_LABEL.hot, tone: "hot" });
    if (calling) out.push({ text: `${calling} is calling`, tone: "info" });
    if (card.tries > 0) out.push({ text: `Tried ${card.tries}×`, tone: "" });
    if (card.calledAgainAt) out.push({ text: "Called again", tone: "hot" });
  }
  if (card.doNotContact) out.push({ text: "Asked not to be contacted", tone: "bad" });
  if (card.needsReview) out.push({ text: "Check what was said", tone: "bad" });
  if (card.compliance.summary?.messageTaken) out.push({ text: "Left a message", tone: "" });
  if (card.mapsVisible === "no") out.push({ text: "Site visit", tone: "info" });
  if (card.compliance.summary?.priceAsked) out.push({ text: "Asked price", tone: "" });
  if (card.customerType === "returning") out.push({ text: "Returning", tone: "" });
  if (card.propertyType === "commercial") out.push({ text: "Business", tone: "" });
  return out.slice(0, 4);
}

export interface RowProps {
  card: LeadCard;
  now: Date;
  timeZone: string;
  showCompany: boolean;
  /** This page's address, so each tap lands back here. */
  back: string;
  remind: RemindOption[];
  /** "Josh": who "Send to" hands a caller to. */
  sendTo: string;
  /** Catch-up mode: a tick box instead of buttons. */
  select?: boolean;
  /** The group the row is shown in ("stale"), for "tick all in this group". */
  group?: string;
  /** Who's signed in: "How did it go?" asks only the person who tapped Call. */
  viewerName?: string;
  /** Outside calling hours: the Call button asks first. */
  callWarn?: string | null;
}

/** The outcome buttons, as one form: each button is one tap. */
function Outcomes({ id, back, only }: { id: string; back: string; only?: Array<keyof typeof BUTTON> }) {
  const keys = only ?? (["talked", "no_answer", "voicemail", "booked", "not_interested", "spam"] as Array<keyof typeof BUTTON>);
  return (
    <form method="post" action={`/api/leads/${id}/follow-up`} className="outcome-row">
      <input type="hidden" name="back" value={back} />
      {keys.map((k) => (
        <button key={k} type="submit" name="action" value={k} className={`btn sm${k === "talked" || k === "booked" ? " good" : ""}`}>
          {BUTTON[k]}
        </button>
      ))}
    </form>
  );
}

/** Everything else, one tap away: outcomes, send to Josh, remind me, a note. */
function MoreMenu({ card, back, remind, sendTo, place }: { card: LeadCard; back: string; remind: RemindOption[]; sendTo: string; place: RowPlace }) {
  const id = card.id;
  return (
    <details className="menu">
      <summary className="btn sm" aria-label={`${place === "needs_you" ? "Log it" : "More"} for ${displayName(card)}`}>
        {place === "needs_you" ? "Log it" : "More"} <Icon name="chevron" size={14} />
      </summary>
      <div className="menu-body">
        {(place === "needs_you" || place === "later" || place === "waiting_on") && (
          <>
            <p className="menu-head">What happened?</p>
            <Outcomes id={id} back={back} />
          </>
        )}
        {(place === "needs_you" || place === "later") && (
          <form method="post" action={`/api/leads/${id}/follow-up`} className="menu-line">
            <input type="hidden" name="back" value={back} />
            <button type="submit" name="action" value="sent_on" className="btn sm">
              <Icon name="send" size={14} /> Send to {sendTo}
            </button>
          </form>
        )}
        {(place === "needs_you" || place === "later") && (
          <form method="post" action={`/api/leads/${id}/follow-up`} className="menu-line">
            <input type="hidden" name="back" value={back} />
            <input type="hidden" name="action" value="later" />
            <span className="menu-head inline">
              <Icon name="snooze" size={14} /> Remind me
            </span>
            {remind.map((o) => (
              <button key={o.key} type="submit" name="remind" value={o.key} className="btn sm">
                {o.label}
              </button>
            ))}
          </form>
        )}
        {place === "waiting_on" && (
          <form method="post" action={`/api/leads/${id}/follow-up`} className="menu-line">
            <input type="hidden" name="back" value={back} />
            <button type="submit" name="action" value="back" className="btn sm">
              Back to my list
            </button>
          </form>
        )}
        <form method="post" action={`/api/leads/${id}/note`} className="note-form">
          <input type="hidden" name="back" value={back} />
          <label className="menu-head" htmlFor={`note-${id}`}>
            <Icon name="note" size={14} /> Add a note
          </label>
          <textarea id={`note-${id}`} name="body" rows={2} maxLength={1000} placeholder="e.g. Already helped him, wants a call Friday" required />
          <button type="submit" className="btn sm">
            Save note
          </button>
        </form>
      </div>
    </details>
  );
}

/** One caller: who, what they want, how long they've waited, and the one or two things to do next. */
export function LeadRow({ card, now, timeZone, showCompany, back, remind, sendTo, select, group, viewerName, callWarn }: RowProps) {
  const name = displayName(card);
  const place = placeOf(card, now);
  const bucket = bucketOf(card);
  const tone = place === "needs_you" ? (bucket === "danger" || bucket === "urgent" ? "danger" : INTENT_TONE[card.intent]) : "";
  const city = cityOf(card.address);
  const second = [
    city,
    showCompany ? (card.businessKind === "front_desk" ? "Company not given" : card.businessName) : null,
    card.channel ? CHANNEL_LABEL[card.channel] : null,
    card.callCount > 1 ? `${card.callCount} calls` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const callback = card.taskWindow ?? card.callbackWindow;
  const canCall = Boolean(card.contactPhone) && !card.doNotContact;
  // Tapped Call in the last 12 hours and nothing logged since: ask the person who tapped it, right on the row;
  // everyone else sees who is calling, so two people don't ring the same caller (review, 2026-12-11).
  const dialedRecently = place === "needs_you" && card.dialedAt && now.getTime() - new Date(card.dialedAt).getTime() < 12 * 3600_000;
  const mine = !viewerName || !card.dialedBy || card.dialedBy.toLowerCase() === viewerName.toLowerCase();
  const asking = Boolean(dialedRecently && mine);
  const someoneCalling = Boolean(dialedRecently && !mine && now.getTime() - new Date(card.dialedAt!).getTime() < 30 * 60_000);
  const wait = waitBadge(card, now);

  return (
    <li className={`lrow ${tone}${asking ? " asking" : ""}${select ? " picking" : ""}`}>
      {select && place !== "done" && place !== "noise" && (
        <label className="pick">
          <input type="checkbox" form="bulk" name="lead" value={card.id} data-group={group} aria-label={`Select ${name}`} />
        </label>
      )}
      <Link href={`/leads/${card.id}`} className="lrow-main" aria-label={`Open ${name}`}>
        <span className="avatar" aria-hidden="true">
          {initials(card.contactName)}
        </span>
        <span className="cell who-cell">
          <b>{name}</b>
          <small className="num">{card.contactPhone ? formatUsPhone(card.contactPhone) : "No number: open to listen"}</small>
        </span>
        <span className="cell what-cell">
          <span className="one">{card.serviceWanted ?? card.summary ?? "No details given"}</span>
          {second && <span className="two">{second}</span>}
          <span className="tags">
            {tags(card, place, someoneCalling ? card.dialedBy : null).map((t) => (
              <span key={t.text} className={`badge ${t.tone}`}>
                {t.text}
              </span>
            ))}
          </span>
          {card.noteBody && (
            <span className="note-line">
              <Icon name="note" size={13} /> <b>{card.noteAuthor}:</b> {card.noteBody}
              {card.noteAt ? <small> · {relativeWhen(new Date(card.noteAt), now, timeZone)}</small> : null}
            </span>
          )}
        </span>
        <span className="cell callback-cell">
          {place === "needs_you" && (
            <>
              <span className={`wait ${wait.tone}`}>
                <Icon name="clock" size={14} /> {wait.label}
              </span>
              {callback && <span className="callback">Asked for: {callback}</span>}
            </>
          )}
          {place === "later" && card.nextTryAt && (
            <span className="callback">
              <Icon name="snooze" size={14} /> Back {backAtLabel(new Date(card.nextTryAt), now, timeZone)}
            </span>
          )}
          {place === "waiting_on" && (
            <span className={`wait ${card.lastActionAt && now.getTime() - new Date(card.lastActionAt).getTime() > 24 * 3600_000 ? "amber" : ""}`}>
              <Icon name="send" size={14} /> With {card.waitingOn}
              {card.lastActionAt ? ` since ${relativeWhen(new Date(card.lastActionAt), now, timeZone)}` : ""}
            </span>
          )}
          {place === "done" && (
            <span className="callback none">
              {DONE_LABEL[card.doneOutcome ?? ""] ?? (card.state === "won" ? "Won" : card.state === "booked" ? "Booked" : "No callback needed")}
              {card.doneBy ? ` · ${card.doneBy}` : ""}
              {card.doneAt ? ` · ${relativeWhen(new Date(card.doneAt), now, timeZone)}` : ""}
            </span>
          )}
          {place === "noise" && <span className="callback none">{card.state === "spam" ? "Spam" : INTENT_LABEL[card.intent]}</span>}
        </span>
        <time className="when" dateTime={new Date(card.createdAt).toISOString()}>
          {relativeWhen(new Date(card.createdAt), now, timeZone)}
        </time>
      </Link>

      {!select && (
        <div className="lrow-actions">
          {place === "needs_you" && canCall && <CallButton leadId={card.id} phone={card.contactPhone!} label="Call" ariaLabel={`Call ${name}`} warn={callWarn} />}
          {place === "waiting_on" && (
            <form method="post" action={`/api/leads/${card.id}/follow-up`}>
              <input type="hidden" name="back" value={back} />
              <button type="submit" name="action" value="handled" className="btn sm good">
                <Icon name="check" size={14} /> {card.waitingOn} handled it
              </button>
            </form>
          )}
          {place === "later" && (
            <form method="post" action={`/api/leads/${card.id}/follow-up`}>
              <input type="hidden" name="back" value={back} />
              <button type="submit" name="action" value="now" className="btn sm">
                Bring back now
              </button>
            </form>
          )}
          {(place === "done" || place === "noise") && (
            <form method="post" action={`/api/leads/${card.id}/follow-up`}>
              <input type="hidden" name="back" value={back} />
              <button type="submit" name="action" value="reopened" className="btn sm">
                {place === "noise" ? "Not spam: put on my list" : "Put back on my list"}
              </button>
            </form>
          )}
          {place !== "noise" && <MoreMenu card={card} back={back} remind={remind} sendTo={sendTo} place={place} />}
        </div>
      )}

      {asking && !select && (
        <div className="lrow-ask">
          <span className="ask-q">
            <Icon name="phone" size={14} /> How did it go with {card.contactName?.split(/\s+/)[0] ?? "them"}?
          </span>
          <Outcomes id={card.id} back={back} only={["talked", "no_answer", "voicemail", "booked", "not_interested"]} />
        </div>
      )}
    </li>
  );
}
