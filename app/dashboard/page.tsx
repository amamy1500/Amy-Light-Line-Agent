import Link from "next/link";
import { redirect } from "next/navigation";
import { LiveRefresh, SearchHotkey, TickAll, UndoBar } from "@/app/_components/client";
import { HandOffPanel } from "@/app/_components/handoff";
import { LeadRow } from "@/app/_components/lead-row";
import { orbState, Shell } from "@/app/_components/shell";
import { Icon, Orb } from "@/app/_components/ui";
import { parseBusinessConfig } from "@/lib/business-rules/config";
import { remindOptions } from "@/lib/business-rules/follow-up-times";
import { callbackWindow } from "@/lib/business-rules/quiet-hours";
import { closureOn } from "@/lib/business-rules/routing";
import {
  inbox,
  INBOX_FILTERS,
  INBOX_SORTS,
  INBOX_VIEWS,
  LEGACY_VIEWS,
  leadCard,
  primaryBusiness,
  type InboxFilter,
  type InboxSort,
  type InboxView,
  type LeadCard,
} from "@/lib/db/dashboard";
import { recentInboundSms } from "@/lib/db/screening";
import { isOperator } from "@/lib/server/auth";
import { AI_MODE_COPY, consoleChrome } from "@/lib/server/console";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { bucketOf, BUCKET_LABEL, type Bucket } from "@/lib/server/follow-up-view";
import { UUID } from "@/lib/server/forms";
import { dayLabel } from "@/lib/server/inbox-labels";
import { formatUsPhone } from "@/lib/telephony/phone";

export const dynamic = "force-dynamic";

const FILTER_LABEL: Record<InboxFilter, string> = {
  urgent: "Urgent",
  hot: "Ready to talk",
  site_visit: "Site visit",
  price: "Asked about price",
  business: "Business",
  returning: "Returning",
  review: "Check what was said",
};

const SORT_LABEL: Record<InboxSort, string> = { priority: "Who first", newest: "Newest", oldest: "Oldest" };

/** Tabs whose natural order is "who to call first" rather than newest first. */
const WORK_VIEWS: InboxView[] = ["needs_you", "waiting_on", "later"];

interface InboxParams {
  view: InboxView;
  q: string;
  f: InboxFilter[];
  sort: InboxSort;
  company: string | null;
  select: boolean;
}

/** The inbox's state lives in the address, so a filtered list can be bookmarked, shared, or reloaded. */
function readParams(raw: Record<string, string | undefined>, companyIds: string[]): InboxParams {
  const asked = raw.view ? (LEGACY_VIEWS[raw.view] ?? raw.view) : "needs_you";
  const view = INBOX_VIEWS.includes(asked as InboxView) ? (asked as InboxView) : "needs_you";
  const f = (raw.f ?? "").split(",").filter((x): x is InboxFilter => INBOX_FILTERS.includes(x as InboxFilter));
  // Old links to the won tab keep working as a filter-free Done list.
  const sort = INBOX_SORTS.includes(raw.sort as InboxSort) ? (raw.sort as InboxSort) : WORK_VIEWS.includes(view) ? "priority" : "newest";
  const company = raw.company && UUID.test(raw.company) && companyIds.includes(raw.company) ? raw.company : null;
  return { view, q: (raw.q ?? "").slice(0, 100), f: [...new Set(f)], sort, company, select: raw.select === "1" && WORK_VIEWS.includes(view) };
}

function href(p: InboxParams, change: Partial<InboxParams>): string {
  const next = { ...p, ...change };
  const qs = new URLSearchParams();
  if (next.view !== "needs_you") qs.set("view", next.view);
  if (next.q) qs.set("q", next.q);
  if (next.f.length) qs.set("f", next.f.join(","));
  const defaultSort = WORK_VIEWS.includes(next.view) ? "priority" : "newest";
  if (next.sort !== defaultSort) qs.set("sort", next.sort);
  if (next.company) qs.set("company", next.company);
  if (next.select) qs.set("select", "1");
  const s = qs.toString();
  return s ? `/dashboard?${s}` : "/dashboard";
}

/** Headed groups: who to call first on "Needs you"; days when the list is in time order. */
function groupsFor(p: InboxParams, leads: LeadCard[], now: Date, timeZone: string): Array<{ key: string; label: string; tone: string; leads: LeadCard[] }> {
  const groups: Array<{ key: string; label: string; tone: string; leads: LeadCard[] }> = [];
  const push = (key: string, label: string, tone: string, lead: LeadCard) => {
    const last = groups.at(-1);
    if (last && last.key === key) last.leads.push(lead);
    else groups.push({ key, label, tone, leads: [lead] });
  };
  for (const lead of leads) {
    if (p.view === "needs_you" && p.sort === "priority") {
      const b: Bucket = bucketOf(lead, now);
      push(b, BUCKET_LABEL[b], b === "danger" || b === "urgent" ? "bad" : b === "hot" ? "hot" : "", lead);
    } else if (p.sort === "priority") {
      push("all", "", "", lead);
    } else {
      const label = dayLabel(new Date(lead.createdAt), now, timeZone);
      push(label, label, "", lead);
    }
  }
  return groups;
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (!(await isOperator())) redirect("/login");
  const raw = await searchParams;
  const db = await getDb();
  const [business, chrome] = await Promise.all([primaryBusiness(db), consoleChrome(db)]);
  if (!business || !chrome) {
    return (
      <main className="wrap">
        <p className="empty">No business is configured yet. Run the seed or the setup wizard.</p>
      </main>
    );
  }
  const config = parseBusinessConfig(business.config);
  const env = readEnv();
  const now = new Date();
  const { companies } = chrome;
  const p = readParams(raw, companies.map((c) => c.businessId));
  const sendTo = config.followUp.sendTo;
  const [list, texts, sent] = await Promise.all([
    inbox(db, { view: p.view, filters: p.f, search: p.q, sort: p.sort, businessId: p.company }),
    recentInboundSms(db),
    raw.sent && UUID.test(raw.sent) ? leadCard(db, raw.sent) : Promise.resolve(null),
  ]);
  const window = callbackWindow(now, config.timezone);
  const closed = closureOn(config, now);
  const mode = AI_MODE_COPY[config.ai.mode];
  const showCompany = companies.length > 1 && !p.company;
  const narrowed = Boolean(p.q || p.f.length);
  const back = href(p, { select: false });
  const remind = remindOptions(config, now);
  const groups = groupsFor(p, list.leads, now, config.timezone);

  const VIEW_LABEL: Record<InboxView, string> = {
    needs_you: "Needs you",
    waiting_on: `Waiting on ${sendTo}`,
    later: "Later",
    done: "Done",
    noise: "Spam",
    all: "All calls",
  };
  const EMPTY: Record<InboxView, { title: string; text: string }> = {
    needs_you: { title: "All caught up", text: "Nobody needs a call right now. New callers show up here about a minute after they hang up." },
    waiting_on: { title: `Nothing with ${sendTo}`, text: `Callers you send to ${sendTo} wait here until he's handled them.` },
    later: { title: "Nothing for later", text: "“No answer”, “Left voicemail” and “Remind me” park a caller here until it's time to try again." },
    done: { title: "Nothing done yet", text: "Callers you've talked to, booked or marked “not interested” show up here." },
    noise: { title: "No spam or hang-ups", text: "Robocalls and callers who hung up before saying anything land here, so a real customer is never lost in the list." },
    all: { title: "No calls yet", text: "Every call to your numbers shows up here." },
  };

  return (
    <Shell active="calls" chrome={chrome}>
      <LiveRefresh seconds={30} />
      <SearchHotkey inputId="inbox-search" />
      {raw.error && <UndoBar message={raw.error} eventId={null} back={back} tone="bad" />}
      {raw.notice && <UndoBar message={raw.notice} eventId={raw.undo && /^\d+(,\d+){0,99}$/.test(raw.undo) ? raw.undo : null} back={back} />}

      {sent && <HandOffPanel card={sent} followUp={config.followUp} from={chrome.viewer.name} baseUrl={env.publicBaseUrl} close={back} />}

      <div className="page-head">
        <div className="grow">
          <h1>Calls</h1>
          <p className="sub" style={{ marginTop: 6 }}>
            <span className="assistant-line">
              <Orb state={orbState(config.ai.mode)} size="sm" />
              <span>
                {mode.title}
                {config.ai.mode !== "off" ? (config.transfer.enabled ? " · callers can ask to be put through" : " · callbacks only, no transfers") : ""}
              </span>
              <span className="sep">·</span>
              <span className={`window ${window.ok ? "" : "closed"}`}>
                {closed ? `Closed today (${closed.label}). ` : ""}
                {window.label}
              </span>
            </span>
          </p>
        </div>
        {list.counts.needs_you > 0 && (
          <Link className="btn primary" href="/dashboard/next">
            <Icon name="phone" size={16} /> Start calling
          </Link>
        )}
        <a className="btn" href="/api/leads/export" download aria-label="Export all calls" title="Download all calls as a spreadsheet">
          <Icon name="download" size={16} /> <span className="hide-sm">Export</span>
        </a>
      </div>

      <section className="inbox" aria-label="Calls">
        <nav className="tabs" aria-label="Which calls">
          {INBOX_VIEWS.map((v) => (
            <Link
              key={v}
              href={href(p, { view: v, sort: WORK_VIEWS.includes(v) ? "priority" : "newest", select: false })}
              className={`tab${v === "needs_you" && list.counts.needs_you > 0 ? " urgent" : ""}`}
              aria-current={p.view === v ? "page" : undefined}
            >
              {VIEW_LABEL[v]}
              <span className="n">{list.counts[v]}</span>
            </Link>
          ))}
        </nav>

        <div className="toolbar">
          <form className="search" role="search" action="/dashboard" method="get">
            <Icon name="search" size={16} />
            <label className="sr-only" htmlFor="inbox-search">
              Search calls
            </label>
            <input id="inbox-search" type="search" name="q" defaultValue={p.q} placeholder="Search name, phone, address, notes…" autoComplete="off" />
            {p.view !== "needs_you" && <input type="hidden" name="view" value={p.view} />}
            {p.f.length > 0 && <input type="hidden" name="f" value={p.f.join(",")} />}
            {p.company && <input type="hidden" name="company" value={p.company} />}
            {p.q ? (
              <Link className="clear" href={href(p, { q: "" })} aria-label="Clear search">
                Clear
              </Link>
            ) : (
              <kbd aria-hidden="true">/</kbd>
            )}
          </form>

          <div className="chips" role="group" aria-label="Filters">
            {INBOX_FILTERS.map((f) => {
              const on = p.f.includes(f);
              return (
                <Link key={f} className="chip" aria-pressed={on} href={href(p, { f: on ? p.f.filter((x) => x !== f) : [...p.f, f] })}>
                  {FILTER_LABEL[f]}
                </Link>
              );
            })}
            {companies.length > 1 &&
              companies.map((c) => (
                <Link key={c.businessId} className="chip" aria-pressed={p.company === c.businessId} href={href(p, { company: p.company === c.businessId ? null : c.businessId })}>
                  {c.kind === "front_desk" ? "Company not given" : c.name}
                </Link>
              ))}
          </div>

          <div className="sort">
            {WORK_VIEWS.includes(p.view) && list.leads.length > 1 && (
              <Link className="btn sm ghost" href={href(p, { select: !p.select })} aria-pressed={p.select}>
                <Icon name="check" size={14} /> {p.select ? "Stop selecting" : "Catch up: tick several"}
              </Link>
            )}
            <span>Sort</span>
            <nav className="seg" aria-label="Sort">
              {INBOX_SORTS.map((s) => (
                <Link key={s} href={href(p, { sort: s })} aria-current={p.sort === s ? "true" : undefined}>
                  {SORT_LABEL[s]}
                </Link>
              ))}
            </nav>
          </div>
        </div>

        {p.select && (
          <form id="bulk" method="post" action="/api/follow-up/bulk" className="bulk-bar">
            <input type="hidden" name="back" value={back} />
            <span className="grow">Tick the callers you&apos;ve taken care of, then choose what happened. You can undo it.</span>
            <TickAll label="Tick all" />
            <button type="submit" name="action" value="handled" className="btn sm good">
              <Icon name="check" size={14} /> Already handled
            </button>
            <button type="submit" name="action" value="not_interested" className="btn sm">
              Not interested
            </button>
            <button type="submit" name="action" value="later" className="btn sm">
              <Icon name="snooze" size={14} /> Remind me tomorrow
            </button>
            <button type="submit" name="action" value="spam" className="btn sm">
              Spam
            </button>
          </form>
        )}

        {list.leads.length === 0 ? (
          <div className="empty">
            <Icon name={narrowed ? "search" : p.view === "needs_you" ? "check" : "inbox"} size={28} />
            {narrowed ? (
              <>
                <b>No calls match</b>
                {p.q ? `Nothing for “${p.q}”` : "Nothing with those filters"} in {VIEW_LABEL[p.view].toLowerCase()}.{" "}
                <Link href={href(p, { q: "", f: [] })}>Clear search and filters</Link>
                {p.view !== "all" && (
                  <>
                    {" "}
                    or <Link href={href(p, { view: "all", sort: "newest" })}>look in all calls</Link>
                  </>
                )}
                .
              </>
            ) : (
              <>
                <b>{EMPTY[p.view].title}</b>
                {EMPTY[p.view].text}
              </>
            )}
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.key}>
              {g.label && (
                <div className={`group-head ${g.tone}`}>
                  {g.label} <span className="n">{g.leads.length}</span>
                  {g.key === "stale" && (
                    <span className="group-hint">
                      Nobody has called, logged or heard from them in a week. Still need a call?
                      {p.select ? (
                        <TickAll group="stale" label="Tick all of these" />
                      ) : (
                        <Link href={href(p, { select: true })} className="btn sm">
                          Review and clear
                        </Link>
                      )}
                    </span>
                  )}
                </div>
              )}
              <ul className="lead-list">
                {g.leads.map((card) => (
                  <LeadRow
                    key={card.id}
                    card={card}
                    now={now}
                    timeZone={config.timezone}
                    showCompany={showCompany}
                    back={back}
                    remind={remind}
                    sendTo={sendTo}
                    select={p.select}
                    group={g.key}
                    viewerName={chrome.viewer.name}
                    callWarn={window.ok ? null : `${window.label}. Calling outside calling hours can break calling rules. Call anyway?`}
                  />
                ))}
              </ul>
            </div>
          ))
        )}
        {list.truncated && <p className="list-foot">Showing the first {list.leads.length}. Search or filter to find someone further back.</p>}
      </section>

      {texts.length > 0 && (
        <details className="panel" style={{ marginTop: 20 }}>
          <summary>
            <Icon name="message" size={16} /> Texts to your numbers ({texts.length})
          </summary>
          <p className="sub">Kept so a verification code (e.g. from Google) is never lost. Nobody replies to these.</p>
          <ul className="texts">
            {texts.map((t) => (
              <li key={t.id}>
                <span>{t.body || "(empty)"}</span>
                <small>
                  from {formatUsPhone(t.fromE164)} · to {formatUsPhone(t.lineE164)} · {new Date(t.receivedAt).toLocaleString("en-US", { timeZone: config.timezone })}
                </small>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Shell>
  );
}
