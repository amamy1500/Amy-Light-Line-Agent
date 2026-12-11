import Link from "next/link";
import { redirect } from "next/navigation";
import { ColumnChart, Delta, Legend, MeterList, ScoreTile, Sparkline, SplitBar, type MeterRow } from "@/app/_components/charts";
import { CallButton, LiveRefresh } from "@/app/_components/client";
import { displayName } from "@/app/_components/lead-card";
import { orbState, Shell } from "@/app/_components/shell";
import { Icon, Orb } from "@/app/_components/ui";
import { parseBusinessConfig } from "@/lib/business-rules/config";
import { callbackWindow } from "@/lib/business-rules/quiet-hours";
import { callbackQueue, primaryBusiness, type QueueCard } from "@/lib/db/dashboard";
import {
  activity,
  assistantChecks,
  attention,
  callerMix,
  OVERVIEW_PERIODS,
  periodTotals,
  periodWindow,
  type OverviewPeriod,
} from "@/lib/db/overview";
import { unansweredQuestions } from "@/lib/db/system";
import { isOperator } from "@/lib/server/auth";
import { AI_MODE_COPY, consoleChrome } from "@/lib/server/console";
import { getDb } from "@/lib/server/db";
import { cityOf, initials, relativeWhen } from "@/lib/server/inbox-labels";
import { busiest, change, duration, greeting, money, share, waited } from "@/lib/server/overview-format";
import { systemStatus } from "@/lib/server/system-status";
import { formatUsPhone } from "@/lib/telephony/phone";

export const dynamic = "force-dynamic";

const PERIOD_LABEL: Record<OverviewPeriod, string> = { today: "Today", "7d": "7 days", "30d": "30 days", season: "Season" };
const AGAINST: Record<OverviewPeriod, string | null> = {
  today: "yesterday by now",
  "7d": "prior 7 days",
  "30d": "prior 30 days",
  season: null,
};
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOUR_LABEL = (h: number) => (h === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`);

/** Who to call next, the way Amy would pick: urgent, then ready to talk, then whoever has waited longest. */
function QueueRow({ card, now, timeZone }: { card: QueueCard; now: Date; timeZone: string }) {
  const name = displayName(card);
  const since = new Date(card.waitingSince);
  const overADay = now.getTime() - since.getTime() > 24 * 3600_000;
  const what = [card.serviceWanted ?? card.summary ?? "No details given", cityOf(card.address)].filter(Boolean).join(" · ");
  const asked = card.taskWindow ?? card.callbackWindow;
  return (
    <li className={`qrow${card.urgent ? " urgent" : card.intent === "hot" ? " hot" : ""}`}>
      <Link href={`/leads/${card.id}`} className="q-main" aria-label={`Open ${name}`}>
        <span className="avatar" aria-hidden="true">
          {initials(card.contactName)}
        </span>
        <span className="q-who">
          <span className="q-name">
            <b>{name}</b>
            {card.urgent && (
              <span className="badge bad">
                <Icon name={card.urgentKind === "safety" ? "alert" : "bell"} size={12} /> {card.urgentKind === "safety" ? "Danger" : "Urgent"}
              </span>
            )}
            {card.tries > 0 && <span className="badge">Tried {card.tries}×</span>}
            {!card.urgent && card.intent === "hot" && (
              <span className="badge hot">
                <Icon name="flame" size={12} /> Ready to talk
              </span>
            )}
            {card.customerType === "returning" && <span className="badge">Existing customer</span>}
          </span>
          <span className="q-what">{what}</span>
        </span>
        <span className="q-when">
          <span className={`badge ${overADay ? "bad" : "warm"}`}>
            <Icon name="clock" size={12} /> Waiting {waited(since, now)}
          </span>
          <small>{asked ? `Asked for: ${asked}` : "Any time works"}</small>
        </span>
      </Link>
      {card.contactPhone && !card.doNotContact && (
        <span className="q-call">
          <CallButton leadId={card.id} phone={card.contactPhone} label="Call" />
        </span>
      )}
    </li>
  );
}

export default async function Overview({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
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
  const admin = chrome.viewer.role === "admin";
  const tz = config.timezone;
  const now = new Date();
  const period: OverviewPeriod = OVERVIEW_PERIODS.includes(raw.range as OverviewPeriod) ? (raw.range as OverviewPeriod) : "7d";
  const win = periodWindow(period, now, tz);
  const [needs, queue, status, totals, before, calls, mix, checks, questions] = await Promise.all([
    attention(db, now),
    callbackQueue(db, 5, now),
    systemStatus(db, config),
    periodTotals(db, win.from, win.to),
    win.previous ? periodTotals(db, win.previous.from, win.previous.to) : Promise.resolve(null),
    activity(db, win, config),
    callerMix(db, win.from, win.to),
    assistantChecks(db, win.from, win.to),
    unansweredQuestions(db, 30, 25),
  ]);

  const mode = AI_MODE_COPY[config.ai.mode];
  const window = callbackWindow(now, tz);
  const against = AGAINST[period];
  const trend = period !== "today";
  // Trend lines leave out the day (or week) still in progress, so a morning never reads as a drop.
  const settled = calls.perBucket.slice(0, -1);
  const systemIssues = status.missing.length + status.problems;
  const moreWaiting = needs.waiting - queue.length;
  const caughtUp = needs.waiting === 0 && chrome.approvalsWaiting === 0 && needs.needsReview === 0;
  const range = (p: OverviewPeriod) => (p === "7d" ? "/overview" : `/overview?range=${p}`);
  const busy = busiest(calls.byWeekday, calls.byHour);
  const weakest = checks.checks.filter((c) => c.failed > 0).slice(0, 3);
  const graded = checks.checks.length > 0;

  const funnel: MeterRow[] = [
    { label: "Calls", value: totals.calls, of: Math.max(totals.calls, totals.leads), figure: totals.calls.toLocaleString("en-US"), href: "/dashboard?view=all&sort=newest" },
    { label: "Real customers", value: totals.leads, of: Math.max(totals.calls, totals.leads), figure: totals.leads.toLocaleString("en-US"), detail: `${totals.noise} spam & hang-ups filtered out`, href: "/dashboard?view=all&sort=newest" },
    { label: "Called back", value: totals.calledBack, of: Math.max(totals.calls, totals.leads), figure: totals.calledBack.toLocaleString("en-US"), detail: totals.leads ? `${share(totals.calledBack, totals.leads)} of real customers` : undefined, href: "/dashboard?view=done" },
    { label: "Won", value: totals.won, of: Math.max(totals.calls, totals.leads), figure: totals.won.toLocaleString("en-US"), detail: totals.wonCents ? `${money(totals.wonCents)} in jobs` : undefined, href: "/dashboard?view=done" },
  ];

  return (
    <Shell active="overview" chrome={chrome}>
      <LiveRefresh seconds={60} />

      <div className="page-head">
        <div className="grow">
          <h1>{greeting(now, tz, config.brand.ownerFirstName)}</h1>
          <p className="sub status-line">
            <Orb state={orbState(config.ai.mode)} size="sm" />
            <span>{mode.title}</span>
            <span className="sep">·</span>
            <span>{needs.lastCallAt ? `Last call ${relativeWhen(needs.lastCallAt, now, tz)}` : "No calls yet"}</span>
            <span className="sep">·</span>
            <span className={`window ${window.ok ? "" : "closed"}`}>{window.label}</span>
            <span className="sep">·</span>
            {admin ? (
              <Link href="/system" className={`sys ${systemIssues ? "bad" : "ok"}`}>
                <span className={`live-dot${systemIssues ? " off" : ""}`} aria-hidden="true" />
                {systemIssues ? `${systemIssues} ${systemIssues === 1 ? "thing needs" : "things need"} a look` : "All systems normal"}
              </Link>
            ) : (
              <span className={`sys ${systemIssues ? "bad" : "ok"}`}>
                <span className={`live-dot${systemIssues ? " off" : ""}`} aria-hidden="true" />
                {systemIssues ? "Pavan is looking after the setup" : "All systems normal"}
              </span>
            )}
          </p>
        </div>
      </div>

      {status.missing.length > 0 && (
        <p className="notice" role="alert">
          <Icon name="shield" size={16} />
          <span>
            {admin ? (
              <>
                {status.missing.map((c) => c.label).join(", ")} {status.missing.length === 1 ? "isn't" : "aren't"} set up, so real calls may fail.{" "}
                <Link href="/system">Open System health</Link>
              </>
            ) : (
              "Part of the phone setup isn't finished, so some calls may not reach the assistant. Let Pavan know if you see this."
            )}
          </span>
        </p>
      )}

      {/* ---------------------------------------------------------------- needs you now (not scoped by the period) */}
      <section className="panel-card needs" aria-labelledby="h-needs">
        <header className="card-head">
          <h2 id="h-needs">Needs you now</h2>
          {needs.waiting > 0 && (
            <Link href="/dashboard/next" className="btn primary sm">
              <Icon name="phone" size={14} /> Start calling
            </Link>
          )}
          {needs.waiting > 0 && (
            <span className="badge hot">
              {needs.waiting} waiting
            </span>
          )}
          <span className="grow" />
          <Link href="/dashboard" className="more">
            All calls <Icon name="arrow" size={14} />
          </Link>
        </header>

        {caughtUp ? (
          <div className="caught-up">
            <Icon name="check" size={22} />
            <div>
              <b>You&apos;re all caught up</b>
              <span>Nobody is waiting for a callback. New calls show up here about a minute after the caller hangs up.</span>
            </div>
          </div>
        ) : (
          <>
            {queue.length > 0 && (
              <ul className="queue-list">
                {queue.map((card) => (
                  <QueueRow key={card.id} card={card} now={now} timeZone={tz} />
                ))}
              </ul>
            )}
            <div className="needs-foot">
              {moreWaiting > 0 && (
                <Link href="/dashboard" className="chip">
                  {moreWaiting} more waiting <Icon name="arrow" size={13} />
                </Link>
              )}
              {needs.stale > 0 ? (
                <Link href="/dashboard?select=1" className="chip warn">
                  <Icon name="clock" size={13} /> {needs.stale} waiting over a week: review and clear
                </Link>
              ) : (
                needs.waitingOverADay > 0 && (
                  <Link href="/dashboard?sort=oldest" className="chip warn">
                    <Icon name="clock" size={13} /> {needs.waitingOverADay} waiting over a day
                  </Link>
                )
              )}
              {needs.withOthers > 0 && (
                <Link href="/dashboard?view=waiting_on" className="chip">
                  <Icon name="send" size={13} /> {needs.withOthers} with {config.followUp.sendTo}
                </Link>
              )}
              {needs.later > 0 && (
                <Link href="/dashboard?view=later" className="chip">
                  <Icon name="snooze" size={13} /> {needs.later} coming back later
                </Link>
              )}
              {chrome.approvalsWaiting > 0 && (
                <Link href="/approvals" className="chip">
                  <Icon name="approvals" size={13} /> {chrome.approvalsWaiting} {chrome.approvalsWaiting === 1 ? "answer" : "answers"} to approve
                </Link>
              )}
              {needs.needsReview > 0 && (
                <Link href="/dashboard?view=all&sort=newest&f=review" className="chip warn">
                  <Icon name="shield" size={13} /> {needs.needsReview} {needs.needsReview === 1 ? "call" : "calls"} to check what was said
                </Link>
              )}
            </div>
          </>
        )}
      </section>

      {/* ---------------------------------------------------------------- results over the chosen period */}
      <div className="results-head">
        <h2 id="h-results">How it&apos;s going</h2>
        <nav className="seg" aria-label="Period">
          {OVERVIEW_PERIODS.map((p) => (
            <Link key={p} href={range(p)} aria-current={p === period ? "true" : undefined}>
              {PERIOD_LABEL[p]}
            </Link>
          ))}
        </nav>
      </div>

      <section className="scorecard" aria-labelledby="h-results">
        <ScoreTile
          label="New customers"
          value={totals.leads.toLocaleString("en-US")}
          href="/dashboard?view=all&sort=newest"
          delta={before && against ? <Delta {...change(totals.leads, before.leads, against)} goodWhenUp /> : undefined}
          foot={`${totals.hotLeads} ready to talk · ${totals.noise} spam filtered`}
          spark={trend ? <Sparkline values={settled.map((b) => b.leads)} label="New customers per day, trend" /> : undefined}
        />
        <ScoreTile
          label="Typical time to call back"
          value={totals.medianMinutesToCallback !== null ? duration(totals.medianMinutesToCallback) : "–"}
          href="/dashboard?view=done"
          delta={
            before && against && totals.medianMinutesToCallback !== null && before.medianMinutesToCallback !== null ? (
              <Delta {...change(totals.medianMinutesToCallback, before.medianMinutesToCallback, against, "minutes")} goodWhenUp={false} />
            ) : undefined
          }
          foot={
            totals.leads === 0
              ? "No new customers in this period"
              : totals.calledBack === 0
                ? `None of ${totals.leads} called back yet`
                : `Called back ${totals.calledBack} of ${totals.leads}`
          }
          tone={totals.leads > 0 && totals.calledBack === 0 ? "hot" : undefined}
        />
        <ScoreTile
          label="Won"
          value={money(totals.wonCents)}
          href="/dashboard?view=done"
          delta={before && against ? <Delta {...change(totals.wonCents, before.wonCents, against, "cents")} goodWhenUp /> : undefined}
          foot={`${totals.won} ${totals.won === 1 ? "job" : "jobs"} · ${totals.lost} not going ahead`}
        />
        <ScoreTile
          label="After-hours calls"
          value={calls.outsideHours.toLocaleString("en-US")}
          foot={calls.calls ? `${share(calls.outsideHours, calls.calls)} of calls came outside office hours` : "No calls in this period"}
          spark={trend ? <Sparkline values={settled.map((b) => b.outside)} label="After-hours calls, trend" /> : undefined}
        />
      </section>

      <div className="ov-grid">
        <section className="panel-card ov-card" aria-labelledby="h-calls">
          <header className="card-head">
            <h3 id="h-calls">Calls {win.bucket === "hour" ? "by hour today" : win.bucket === "day" ? "by day" : "by week"}</h3>
            <span className="grow" />
            <Legend
              items={[
                { label: "Real customers", tone: "accent" },
                { label: "Spam & hang-ups", tone: "muted" },
              ]}
            />
          </header>
          <ColumnChart
            label={`Calls ${win.bucket === "hour" ? "by hour today" : win.bucket === "day" ? "by day" : "by week"}: real customers and spam`}
            unit="calls"
            series={[
              { name: "Real customers", tone: "accent" },
              { name: "Spam & hang-ups", tone: "muted" },
            ]}
            columns={win.buckets.map((b, i) => ({ label: b.label, parts: [calls.perBucket[i]!.leads, calls.perBucket[i]!.calls - calls.perBucket[i]!.leads] }))}
            tickEvery={win.bucket === "hour" ? 3 : win.buckets.length > 14 ? 5 : win.bucket === "week" ? 2 : 1}
          />
        </section>

        <section className="panel-card ov-card" aria-labelledby="h-funnel">
          <header className="card-head">
            <h3 id="h-funnel">From call to job</h3>
          </header>
          <MeterList label="From call to job" rows={funnel} />
          <p className="card-note">
            {totals.stillOpen} still to call back · {totals.lost} not going ahead
            {totals.stillOpen > 0 && (
              <>
                {" "}
                · <Link href="/dashboard">See who&apos;s waiting</Link>
              </>
            )}
          </p>
        </section>

        <section className="panel-card ov-card" aria-labelledby="h-when">
          <header className="card-head">
            <h3 id="h-when">When people call</h3>
          </header>
          <ColumnChart
            label="Calls by hour of day"
            unit="calls"
            series={[{ name: "Calls", tone: "accent" }]}
            columns={calls.byHour.map((n, h) => ({ label: HOUR_LABEL(h), parts: [n] }))}
            tickEvery={6}
            labelLast={false}
            height={110}
          />
          <ColumnChart
            label="Calls by day of the week"
            unit="calls"
            series={[{ name: "Calls", tone: "accent" }]}
            columns={calls.byWeekday.map((n, d) => ({ label: WEEKDAY_SHORT[d]!, parts: [n] }))}
            height={80}
          />
          <p className="card-note">{calls.calls === 0 ? "No calls in this period." : (busy ?? "Not enough calls yet to show a busy time.")}</p>
        </section>

        <section className="panel-card ov-card" aria-labelledby="h-mix">
          <header className="card-head">
            <h3 id="h-mix">What they want</h3>
          </header>
          {mix.total === 0 ? (
            <p className="card-empty">No real customers in this period yet.</p>
          ) : (
            <>
              <MeterList
                label="Jobs asked for"
                rows={mix.jobs.map((j) => ({
                  label: j.label,
                  value: j.count,
                  of: mix.jobs[0]!.count,
                  figure: j.count.toLocaleString("en-US"),
                  detail: j.won ? `${j.won} won · ${money(j.wonCents)}` : undefined,
                  tone: j.key === "unknown" ? "muted" : "accent",
                }))}
              />
              <SplitBar
                label="New and existing customers"
                parts={[
                  { label: "New customers", value: mix.fresh, tone: "accent" },
                  { label: "Lights we put up before", value: mix.existing, tone: "alt" },
                ]}
              />
              <SplitBar
                label="Homes and businesses"
                parts={[
                  { label: "Homes", value: mix.residential, tone: "accent" },
                  { label: "Businesses", value: mix.commercial, tone: "alt" },
                ]}
              />
            </>
          )}
        </section>

        <section className="panel-card ov-card" aria-labelledby="h-checks">
          <header className="card-head">
            <h3 id="h-checks">How the assistant did</h3>
            <span className="grow" />
            {graded && <span className="meta">{checks.graded} calls graded</span>}
          </header>
          {!graded ? (
            <p className="card-empty">No graded calls in this period. The voice service grades each call a few minutes after it ends.</p>
          ) : weakest.length === 0 ? (
            <p className="all-pass">
              <Icon name="check" size={16} /> Passed every check on all {checks.graded} graded calls.
            </p>
          ) : (
            <MeterList
              label="Checks it missed most"
              rows={weakest.map((c) => ({
                label: c.name,
                value: c.passed,
                of: c.passed + c.failed,
                figure: `${c.passed} of ${c.passed + c.failed}`,
                detail: `Missed on ${c.failed} ${c.failed === 1 ? "call" : "calls"}`,
                tone: "warn",
              }))}
            />
          )}
          <dl className="facts-list">
            <div>
              <dt>Spam & hang-ups filtered</dt>
              <dd className="num">{totals.noise}</dd>
            </div>
            <div>
              <dt>Flagged urgent</dt>
              <dd className="num">{totals.urgent ? <Link href="/dashboard?view=all&sort=newest&f=urgent">{totals.urgent}</Link> : 0}</dd>
            </div>
            <div>
              <dt>Alert emails sent</dt>
              <dd className="num">
                {totals.alertsSent}
                {totals.alertsFailed > 0 && <span className="badge bad">{totals.alertsFailed} failed</span>}
              </dd>
            </div>
            <div>
              <dt>Questions it couldn&apos;t answer (30 days)</dt>
              <dd className="num">{questions.length ? <Link href="/system#questions">{questions.length >= 25 ? "25+" : questions.length}</Link> : 0}</dd>
            </div>
          </dl>
        </section>

        <section className="panel-card ov-card" aria-labelledby="h-system">
          <header className="card-head">
            <h3 id="h-system">Systems</h3>
            <span className="grow" />
            {admin && (
              <Link href="/system" className="more">
                System health <Icon name="arrow" size={14} />
              </Link>
            )}
          </header>
          <ul className="sys-list">
            <li>
              <span className={`badge ${status.missing.length ? "bad" : status.toCheck.length ? "warm" : "ok"}`}>
                <Icon name={status.missing.length ? "shield" : "check"} size={12} />
                {status.missing.length ? "Not ready" : status.toCheck.length ? "Check" : "Ready"}
              </span>
              <span>
                {status.missing.length
                  ? `${status.missing.length} ${status.missing.length === 1 ? "part blocks" : "parts block"} real calls`
                  : status.toCheck.length
                    ? `Ready for calls; ${status.toCheck.length} ${status.toCheck.length === 1 ? "thing" : "things"} worth checking`
                    : "Phone line, assistant and alerts are set up"}
              </span>
            </li>
            <li>
              <span className={`badge ${status.problems ? "bad" : "ok"}`}>
                <Icon name={status.problems ? "shield" : "check"} size={12} />
                {status.problems ? "Problems" : "No failures"}
              </span>
              <span>{status.problems ? `${status.problems} in the last 7 days` : "Nothing failed in the last 7 days"}</span>
            </li>
            <li>
              <span className={`badge ${status.env.alertMode === "live" ? "ok" : "warm"}`}>
                <Icon name="mail" size={12} />
                {status.env.alertMode === "live" ? "Live" : "Practice"}
              </span>
              <span>{status.env.alertMode === "live" ? "Alert emails go out for real" : "Alerts are recorded here, not sent"}</span>
            </li>
            <li>
              <span className="badge">
                <Icon name="phone" size={12} />
                Last call
              </span>
              <span>{needs.lastCallAt ? relativeWhen(needs.lastCallAt, now, tz) : "None yet"}</span>
            </li>
          </ul>
        </section>
      </div>
    </Shell>
  );
}
