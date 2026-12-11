import Link from "next/link";
import { redirect } from "next/navigation";
import { CallButton, LiveRefresh, UndoBar } from "@/app/_components/client";
import { HandOffPanel } from "@/app/_components/handoff";
import { displayName } from "@/app/_components/lead-card";
import { Shell } from "@/app/_components/shell";
import { Icon } from "@/app/_components/ui";
import { callbackBrief } from "@/lib/agents/callback-brief";
import { callbackCaller, parseBusinessConfig } from "@/lib/business-rules/config";
import { remindOptions } from "@/lib/business-rules/follow-up-times";
import { callbackWindow } from "@/lib/business-rules/quiet-hours";
import { localDate } from "@/lib/business-rules/routing";
import { businessById, callbackQueue, leadCard, leadDetail, primaryBusiness } from "@/lib/db/dashboard";
import { leadNotes, todayProgress } from "@/lib/db/follow-up";
import { attention } from "@/lib/db/overview";
import { isOperator } from "@/lib/server/auth";
import { consoleChrome } from "@/lib/server/console";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { BUTTON } from "@/lib/server/follow-up-copy";
import { BUCKET_LABEL, bucketOf, missedYouText, smsHref, voicemailScript, waitBadge } from "@/lib/server/follow-up-view";
import { UUID } from "@/lib/server/forms";
import { cityOf, relativeWhen } from "@/lib/server/inbox-labels";
import { formatUsPhone } from "@/lib/telephony/phone";
import { localTimeToUtc } from "@/lib/telephony/hours";

export const dynamic = "force-dynamic";

const TAPS = ["talked", "no_answer", "voicemail", "booked", "not_interested"] as const;

/**
 * "Start calling" (Pavan, 2026-12-11; docs/research/follow-up-console.md): one caller at a time, in Amy's order,
 * with what she needs to say and a big Call button. Each answer brings the next caller up; "Skip for now" moves
 * on without changing anything (only for this sitting).
 */
export default async function NextCaller({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (!(await isOperator())) redirect("/login");
  const raw = await searchParams;
  const skip = [...new Set((raw.skip ?? "").split(",").filter((x) => UUID.test(x)))].slice(0, 50);
  const db = await getDb();
  const [office, chrome] = await Promise.all([primaryBusiness(db), consoleChrome(db)]);
  if (!office || !chrome) redirect("/dashboard");
  const officeConfig = parseBusinessConfig(office.config);
  const tz = officeConfig.timezone;
  const now = new Date();
  const env = readEnv();
  const here = skip.length ? `/dashboard/next?skip=${skip.join(",")}` : "/dashboard/next";

  const [queue, needs, today, sent] = await Promise.all([
    callbackQueue(db, skip.length + 1, now),
    attention(db, now),
    todayProgress(db, localTimeToUtc(localDate(now, tz), "00:00", tz)),
    raw.sent && UUID.test(raw.sent) ? leadCard(db, raw.sent) : Promise.resolve(null),
  ]);
  const card = queue.find((c) => !skip.includes(c.id)) ?? null;
  const progress = `Today: ${today.logged} logged${today.booked ? ` · ${today.booked} booked` : ""}`;
  const banner = (
    <>
      {raw.error && <UndoBar message={raw.error} eventId={null} back={here} tone="bad" />}
      {raw.notice && <UndoBar message={raw.notice} eventId={raw.undo && /^\d+(,\d+){0,99}$/.test(raw.undo) ? raw.undo : null} back={here} />}
      {sent && <HandOffPanel card={sent} followUp={officeConfig.followUp} from={chrome.viewer.name} baseUrl={env.publicBaseUrl} close={here} />}
    </>
  );

  if (!card) {
    return (
      <Shell active="calls" chrome={chrome}>
        <LiveRefresh seconds={30} />
        {banner}
        <section className="focus-done">
          <Icon name="check" size={36} />
          <h1>{skip.length ? "That's everyone for now" : "All caught up"}</h1>
          <p className="sub">
            {skip.length
              ? `You skipped ${skip.length} ${skip.length === 1 ? "caller" : "callers"}. They're still on your list.`
              : "Nobody needs a call right now. New callers show up here about a minute after they hang up."}
          </p>
          <p className="meta">{progress}</p>
          <div className="focus-actions">
            {skip.length > 0 && (
              <Link className="btn primary" href="/dashboard/next">
                Go through the skipped ones
              </Link>
            )}
            <Link className="btn" href="/dashboard">
              Back to Calls
            </Link>
          </div>
        </section>
      </Shell>
    );
  }

  const [detail, notes, business] = await Promise.all([leadDetail(db, card.id), leadNotes(db, card.id), businessById(db, card.businessId)]);
  const config = business ? parseBusinessConfig(business.config) : officeConfig;
  const brief = detail ? callbackBrief(detail, config.brand.ownerFirstName, config.brand.spokenName, { callback: callbackCaller(config), propertyLines: config.intake.includes("maps_visible") }) : null;
  const name = displayName(card);
  const first = card.contactName?.split(/\s+/)[0];
  const bucket = bucketOf(card, now);
  const wait = waitBadge(card, now);
  const window = callbackWindow(now, tz);
  const remind = remindOptions(config, now);
  const left = Math.max(needs.waiting - skip.length, 1);
  const skipHref = `/dashboard/next?skip=${[...skip, card.id].join(",")}`;
  const canCall = Boolean(card.contactPhone) && !card.doNotContact;
  const hasConversation = Boolean(detail?.sessions.some((s) => s.transcript?.length)) && !card.compliance.recordingDeclined;

  return (
    <Shell active="calls" chrome={chrome} className="has-call-bar">
      <LiveRefresh seconds={60} />
      {banner}
      <div className="focus-top">
        <Link href="/dashboard" className="eyebrow">
          <Icon name="back" size={15} /> Calls
        </Link>
        <span className="grow" />
        <span className="meta">
          {left} to call · {progress}
        </span>
      </div>

      <article className={`focus-card ${bucket}`} aria-labelledby="focus-name">
        <header>
          <span className={`badge ${bucket === "danger" || bucket === "urgent" ? "bad" : bucket === "hot" ? "hot" : ""}`}>{BUCKET_LABEL[bucket]}</span>
          <span className={`wait ${wait.tone}`}>
            <Icon name="clock" size={14} /> {wait.label}
          </span>
          {card.tries > 0 && <span className="badge">Tried {card.tries}×</span>}
          {card.calledAgainAt && <span className="badge hot">Called again</span>}
          {card.dialedBy && card.dialedAt && card.dialedBy.toLowerCase() !== chrome.viewer.name.toLowerCase() &&
            now.getTime() - new Date(card.dialedAt).getTime() < 30 * 60_000 && (
              <span className="badge info">{card.dialedBy} tapped Call {relativeWhen(new Date(card.dialedAt), now, tz)}</span>
            )}
        </header>
        <h1 id="focus-name">{name}</h1>
        <p className="focus-what">
          {card.serviceWanted ?? card.summary ?? "No details given"}
          {cityOf(card.address) ? ` · ${cityOf(card.address)}` : ""}
        </p>
        <p className="focus-meta">
          {card.contactPhone ? formatUsPhone(card.contactPhone) : "No number: listen to the message"}
          {(card.taskWindow ?? card.callbackWindow) ? ` · Asked for: ${card.taskWindow ?? card.callbackWindow}` : ""}
        </p>

        {brief?.opener && (
          <p className="bubble agent opener">
            <small>Try opening with</small>
            {brief.opener}
          </p>
        )}
        {brief && brief.careful.length > 0 && (
          <ul className="focus-careful">
            {brief.careful.slice(0, 3).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {notes.length > 0 && (
          <ul className="notes compact">
            {notes.slice(0, 2).map((n) => (
              <li key={n.id}>
                <p>{n.body}</p>
                <small>
                  {n.author} · {relativeWhen(new Date(n.createdAt), now, tz)}
                </small>
              </li>
            ))}
          </ul>
        )}
        {hasConversation && (
          <div className="listen">
            <span className="meta">
              <Icon name="message" size={14} /> Listen to their call
            </span>
            <audio controls preload="none" src={`/api/leads/${card.id}/audio`}>
              Your browser can&apos;t play this recording.
            </audio>
          </div>
        )}

        <div className="focus-call">
          {canCall ? (
            <CallButton
              leadId={card.id}
              phone={card.contactPhone!}
              label={`Call ${first ?? formatUsPhone(card.contactPhone)}`}
              ariaLabel={`Call ${name}`}
              warn={window.ok ? null : `${window.label}. Calling outside calling hours can break calling rules. Call anyway?`}
            />
          ) : (
            <Link className="btn primary" href={`/leads/${card.id}`}>
              Open {first ?? "their"} page
            </Link>
          )}
          {!window.ok && <span className="window closed">{window.label}</span>}
        </div>

        {canCall && (
          <details className="focus-script">
            <summary>
              <Icon name="message" size={14} /> Got their voicemail? What to say, or text them instead
            </summary>
            <p className="bubble agent">{voicemailScript(first ?? null, chrome.viewer.name, config.brand.spokenName)}</p>
            <a className="btn sm" href={smsHref(card.contactPhone, missedYouText(first ?? null, chrome.viewer.name, config.brand.spokenName))}>
              <Icon name="message" size={14} /> Text {first ?? "them"} from my phone
            </a>
            <p className="meta">The text opens on your phone ready to send, and you can change it first. Then tap “Left voicemail” below.</p>
          </details>
        )}

        <form method="post" action={`/api/leads/${card.id}/follow-up`} className="focus-outcomes">
          <input type="hidden" name="back" value={here} />
          <p className="menu-head">How did it go?</p>
          <div className="outcome-grid">
            {TAPS.map((k) => (
              <button key={k} type="submit" name="action" value={k} className={k === "talked" || k === "booked" ? "good" : undefined}>
                {BUTTON[k]}
              </button>
            ))}
          </div>
        </form>

        <div className="focus-more">
          <form method="post" action={`/api/leads/${card.id}/follow-up`}>
            <input type="hidden" name="back" value={here} />
            <button type="submit" name="action" value="sent_on" className="btn sm">
              <Icon name="send" size={14} /> Send to {config.followUp.sendTo}
            </button>
          </form>
          <form method="post" action={`/api/leads/${card.id}/follow-up`} className="menu-line">
            <input type="hidden" name="back" value={here} />
            <input type="hidden" name="action" value="later" />
            {remind.map((o) => (
              <button key={o.key} type="submit" name="remind" value={o.key} className="btn sm">
                <Icon name="snooze" size={14} /> {o.label}
              </button>
            ))}
          </form>
          <Link className="btn sm ghost" href={skipHref}>
            Skip for now <Icon name="arrow" size={14} />
          </Link>
          <Link className="btn sm ghost" href={`/leads/${card.id}`}>
            Full page
          </Link>
        </div>

        <form method="post" action={`/api/leads/${card.id}/note`} className="note-form">
          <input type="hidden" name="back" value={here} />
          <label className="menu-head" htmlFor="focus-note">
            <Icon name="note" size={14} /> Add a note
          </label>
          <textarea id="focus-note" name="body" rows={2} maxLength={1000} placeholder="e.g. Wants a call back after 5" required />
          <button type="submit" className="btn sm">
            Save note
          </button>
        </form>
      </article>

      {canCall && (
        <div className="call-bar">
          <CallButton leadId={card.id} phone={card.contactPhone!} label={`Call ${first ?? "them"}`} warn={window.ok ? null : `${window.label}. Call anyway?`} />
        </div>
      )}
    </Shell>
  );
}
