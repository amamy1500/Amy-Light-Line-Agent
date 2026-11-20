# Overview dashboard for Lightline

As of **2026-11-20**. `ui-21st-dev.md` already settled the look: our own CSS, plus hand-built `StatTile`, `Segmented` and `LiveDot`. This note covers **what** the overview shows and **in what order**. **Weak** means marketing, a mock-up, or an untraced statistic. **Inference** means my judgment.

## 1. What leading products put on their home screen

| Product | Home / overview shows |
|---|---|
| [Jobber app](https://help.getjobber.com/en/articles/home-in-the-jobber-app/) | "Up next" visits. **"To do"** (new requests, past-due invoices), with urgent items at the top. "Business health": this week's job value and visits, each with a trend arrow. |
| [Jobber Insights](https://help.getjobber.com/en/articles/insights-dashboard/) | Lead funnel: new leads → quote sent → job. Lead-conversion time vs the previous 30 days. Compares with the same period last year. |
| [Housecall Pro](https://help.housecallpro.com/en/articles/6974306-homepage-overview-and-faq) | **Open items** first, as linked counts and $. Then stats (revenue, jobs, average job size, jobs booked). Ranges: Today, week, month or quarter to date, each vs the **same period last year** (green/red %). Then recent activity. |
| [ServiceTitan calls](https://help.servicetitan.com/residential-s-r/docs/dashboard-call-metrics) | Booking-rate chart with its counts. Right below it, a **chronological table of unbooked and abandoned calls**. |
| [ServiceTitan Voice Agent](https://help.servicetitan.com/docs/use-the-voice-agent-dashboard-in-contact-center-pro) | Booking rate: for the business, and for the AI alone (calls it could not have booked are excluded). Escalation rate. Calls handled. Revenue per booking. Unbooked reasons. Jobs by job type. A 1–12-month trend. |
| [CallRail](https://support.callrail.com/hc/en-us/articles/5711422972429-The-CallRail-Glossary) | Mobile "Recent activity". Alerts for missed calls and first-time callers. The web home page is not publicly documented. |
| [Smith.ai](https://docs.smith.ai/article/ghnmxlktbx-using-and-accessing-the-smith-ai-call-dashboard) | Stacked bars of calls by caller type (New Lead, Existing Client…). Filters for priority (incl. Urgent). A spam toggle. An "Actions taken" pie. A call log. |
| [Ruby](https://rubyhelpcenter.helpjuice.com/call-activity/activity-insights) | Calls by day. Clients vs new leads by day. Activity by weekday. |
| [ElevenLabs Reception AI](https://elevenlabs.io/docs/reception-ai/features/analytics.md) (our voice vendor) | Today / 7 / 30 / 90 days, default 7, each vs the previous equal period. $ booked (scheduled, not collected). Booking rate. % handled by the AI. Outcomes. Peak-hours heatmap. |
| [Goodcall](https://www.goodcall.com/), [Sameday](https://sameday.ai/) | Goodcall: "Booked", "New leads", "Handed to you". Sameday: Unreviewed filter, coaching score, approval queue. **Weak** (marketing mock-ups). |
| Rosie | No first-party docs. [Listings](https://www.toolmage.com/en/tool/heyrosie/) describe a call inbox. **Weak**. |

**Pattern** (Inference):
- The work list comes first. Stripe's Home also [surfaces items needing attention](https://docs.stripe.com/dashboard/basics).
- Then 4–7 KPIs, each with a comparison.
- Then outcome breakdowns and when calls arrive.

## 2. Metrics that matter, and the evidence

| Metric | Evidence | Strength |
|---|---|---|
| **Speed to callback** | [HBR 2011](https://hbr.org/2011/03/the-short-life-of-online-sales-leads) (paywalled; figures via secondary summaries) audited 2,241 firms. Firms replying within an hour were ~7× likelier to qualify the lead. 23% never replied. A 2007 InsideSales study found ~100× better odds of reaching the lead when calling within 5 minutes; its vendor [admits](https://www.insidesales.com/rethinking-our-lrm-study-about-lead-response-management/) it never measured closed sales. | HBR: medium. 2007: **Weak**. Both used web leads, not callers. |
| **Missed calls** | [CallRail 2025](https://www.businesswire.com/news/home/20250114793850/en/CallRail-Releases-Report-Benchmarking-Marketing-Efforts-for-Small-Businesses): home services miss 14% of calls. The popular "62% unanswered" comes from 85 businesses in 2016. | Vendor. 62%: **Weak** |
| **Booking rate** | [ServiceTitan 2022](https://www.servicetitan.com/blog/data-call-booking-rates), 3,000+ shops: 42% on average. Shops with fewer than 5 techs: 24%. | Vendor, large sample |
| **After-hours share** | Blog claims range from 25% to 73%. | **Weak**: measure our own |

Inference:
- Our AI answers every call. For us, "missed" means **not called back**, or not called **within the window the caller asked for**.
- ServiceTitan books on the call; Amy closes on the callback. Its booking rate is not our benchmark.

## 3. Layout rules

1. **Order by urgency:** status → action list → today → trends → breakdowns. This is like Linear's [Focus order](https://linear.app/docs/my-issues).
2. **Give every number a comparison.** Few's mistake #2 is "inadequate context" ([summary](https://www.thedataschool.co.uk/anh-vu/are-you-making-these-13-dashboard-design-mistakes/)).
3. **Compare seasonally.** "vs the previous 30 days" misleads in November. Compare with the previous period only for 7-day views; use the same period last season once that data exists. (Inference)
4. **Tile anatomy**, as in shadcn's [`section-cards`](https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/blocks/dashboard-01/components/section-cards.tsx): label, value, delta badge and a one-line footer. Tapping a tile opens the filtered list.
5. **Make deltas direction-aware**, as Tremor's [`isIncreasePositive`](https://npm.tremor.so/docs/ui/badges) does. Write "12 min faster".
6. **Write "4 waiting", not "Waiting: 4"** ([Refactoring UI](https://www.refactoringui.com/previews/labels-are-a-last-resort)).
7. **Use bars and lines.** Colour has no inherent order ([NN/g](https://www.nngroup.com/articles/dashboards-preattentive/)), so prefer bars to heatmaps on a phone. Use word-sized [sparklines](https://www.edwardtufte.com/notebook/sparkline-theory-and-practice-edward-tufte/) only for views of 7 days or more.
8. **Use one period switcher, kept in the URL** (`?range=7d`) ([Vercel](https://vercel.com/design/guidelines)). On mobile, shadcn's chart [defaults to 7 days](https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/blocks/dashboard-01/components/chart-area-interactive.tsx). The action list ignores the switcher.
9. **Format and sizing.** Use tabular numerals and whole dollars. Make touch targets at least 44 px. Every empty state offers a next step ([Vercel](https://vercel.com/design/guidelines)).
10. **Make the first phone screen complete.** Few's single-screen rule applies to the first viewport. (Inference)

## 4. Anti-patterns

- **Vanity numbers:** calls including spam, average call duration, one overall "AI score", "time saved".
- **Percentages on tiny bases:** show "1 of 2" when the base is under ~10. (Inference)
- **More than 4 tiles per group.** Few's mistake #1 is spilling past one screen.
- **Chart junk:** pies, gauges, 3D ([NN/g](https://www.nngroup.com/articles/dashboards-preattentive/)), excess precision ($1,234.56).
- **Colour-only status.** This breaks WCAG [1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html). Write "Urgent: safety" next to the colour.
- **Hover-only tooltips:** phones have no hover.

## 5. Recommended overview for Amy (phone, top to bottom)

| # | Section | Shows | Why |
|---|---|---|---|
| 1 | **Status line** | "Answering calls · last call 3:42 pm". If a health check fails, it becomes a worded banner linking to System health. | A dead line voids every number below. |
| 2 | **Needs you now** | Up to 5 rows, ordered: urgent → past the callback window they asked for → hot → oldest waiting. Each row: name, job type, what they want, a wait clock ("due in 20 min"), a `tel:` **Call** button. Add "3 answers to approve" when there are any. Empty: "All caught up." | Jobber To do; ServiceTitan unbooked table |
| 3 | **Today** (2×2, no deltas) | Calls (spam excluded, "+N spam blocked"). New leads (new · returning). Waiting (oldest age). Won ($ and jobs). These reuse the inbox's four tiles. | Daily counts are too small for %. |
| 4 | **Switcher** | Today · 7 days · 30 days · Season. Default 7 days. Controls sections 5–9. | Housecall Pro, ElevenLabs |
| 5 | **Scorecard** (4 tiles, deltas, sparklines) | Leads. Median time to callback, "N of M within their window". Won $, "won N of M decided". After-hours leads (N, %). | Speed to lead; the AI's after-hours value |
| 6 | **Funnel** | Bars: calls → real leads → called back → won, with counts and step %. Note: "Lost N · Still open N". | Jobber funnel. "Still open" keeps fresh leads from dragging the win rate down. |
| 7 | **When calls come in** | Bars by hour (after-hours marked), bars by weekday, and one line: "Busiest: Sat 10–12". | Ruby, ElevenLabs |
| 8 | **Job mix** | New install / reinstall / repair / takedown: leads, won, $. New vs returning. | ServiceTitan by job type |
| 9 | **Assistant check-up** | The 3 most-failed grading checks ("Asked for address: missed 4 of 31"), each linked to its calls. Spam blocked. Urgent flags. Alert emails sent and failed. | Fixes, not a vanity score |

**Needs data we don't have:**
- Business hours, for the after-hours share. Check whether Settings stores them.
- Season start date.
- Last season's data, for deltas on the Season range.
- Twilio call status, to catch calls dropped before capture (true "missed").
- Collected revenue. Until then, label "won" as the quoted amount.
- Lead source and transfers to a person. Both are left out.
