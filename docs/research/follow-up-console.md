# Amy's follow-up console: who to call next, reminders, and who can change what

Research for the 2026-12-03 console change (Pavan: "make it easy for Amy; reminders must be thoughtful, not a
flood of emails; only I should be able to change the live setup"). FACT = read in the source; INFERENCE = our call.

## What the console does now

| Need | Built |
|---|---|
| See who needs help, in order | "Needs you" tab: danger nobody has taken → other urgent → ready to talk → longest wait. Wait timer turns amber, then red. |
| Mark what happened, fast | One tap: Talked to them · No answer · Left voicemail · Booked · Not interested · Spam or wrong number. Every tap can be undone. |
| Try again later | "No answer" / "Left voicemail" bring the caller back 3 hours later inside callback hours, or next morning. "Remind me" (1 h / 3 h / tomorrow morning). |
| Hand to Josh | "Send to Josh" opens a ready-written text or email on Amy's own phone; the caller waits in "Waiting on Josh" until he's handled it. Nothing is sent from Lightline. |
| Notes | A note on any caller ("Already helped him"), signed with who wrote it; shows on the row; search finds it. |
| "Did you reach them?" | Tapping Call records it; the row then asks "How did it go?" until an outcome is logged. |
| Danger first | A red banner on every page until someone taps "I've got it". |
| Catch-up | Tick several callers → "Mark already handled" (each tap still undoable one by one). |
| Who can change what | Office code (Amy, Josh): calls, notes, outcomes, answers to approve; Settings read-only; no System health. Admin code (Pavan): everything. Sign-in asks for a first name, so every action shows who did it. |

## Reminders: email is the doorbell, the console reminds

- New-caller and danger emails stay as they were (one per call).
- Morning list (8 AM, only if someone is waiting, only on callback days) and an afternoon check (2 PM, only if a
  ready-to-talk or urgent caller is still untouched after 2 hours). Same subject per day, so Gmail threads them.
- One danger follow-up 20 minutes after a danger report nobody has taken. Never a second.
- The 30-minute per-lead "still waiting" email is retired.
- Summaries pause at 80 emails a day / 2,700 a month (Resend free plan: 100 a day, 3,000 a month); new-caller and
  danger emails always go out. System health shows the count.
- In the console: "(3) Lightline" in the browser tab, the "How did it go?" prompt, "Try again" callers back at the top.

## Findings behind it

1. **Follow-up queues in field-service tools.** ServiceTitan's Follow Up screen has Not Attempted / Unreachable /
   Contacted and a next follow-up date; skipping "Successfully reached the customer" marks it Unreachable (FACT,
   help.servicetitan.com/docs/use-the-follow-up-screen). Jobber users complain "New" becomes a graveyard without a
   "Contacted/Attempted" stage (FACT, community.getjobber.com). Housecall Pro keeps every lead Open until Won/Lost
   (FACT). CallRail asks "Was this a good lead?" after a call (FACT). → "No answer" as its own outcome that sets the
   next try; done = talked / booked / not interested / handled; done can be reopened (INFERENCE).
2. **Speed to lead.** Oldroyd/InsideSales: calling in 5 minutes vs 30 gave ~100× the odds of reaching the person
   and ~21× of qualifying (FACT, vendor data, not peer-reviewed). HBR 2011: 23% of companies never responded to web
   leads (FACT). → Amber/red wait timers by urgency; hours, not the call-center 5 minutes, because Amy has other work
   (INFERENCE).
3. **Alert fatigue.** Urgent alerts interrupt and escalate; low urgency goes to digest or in-app only; merge
   duplicates; remove alerts nobody acts on (FACT, PagerDuty, incident.io). → at most two summary emails a day plus
   one danger follow-up (INFERENCE).
4. **Calling hours.** Federal rules bar sales calls before 8 AM or after 9 PM local; some states stop at 8 PM (FACT,
   FDIC TCPA manual). → retries land inside the team's callback hours (Amy: weekdays 9–5) or the legal window.
5. **Danger.** ServiceTitan's AI agent escalates emergencies to a live person or the on-call tech (FACT). About a
   quarter of holiday fires involve electrical decorations (FACT, ESFI, older data). → banner until acknowledged,
   one follow-up email (INFERENCE).
6. **Roles.** Jobber: only admins change company settings (FACT). Housecall Pro: office staff change settings only
   with a permission (FACT). Twilio Studio: drafts, publish, history, revert (FACT). NN/g: prefer undo to
   confirmation; confirm only irreversible actions, naming them (FACT). → office/admin codes; Settings history and
   restore already exist; "Are you sure?" only for turning the assistant off and changing the ring phone.
7. **Plain language.** Short words, one idea per sentence, empty states that say what's next (FACT, digital.gov,
   NN/g). → "All caught up. New callers show up here…", no "pipeline" or "lead status".

## Sources

- https://help.servicetitan.com/docs/use-the-follow-up-screen
- https://community.getjobber.com/discussions/operations-forum/managing-requests/9984
- https://help.housecallpro.com/en/articles/9001031-how-to-create-and-manage-leads
- https://help.housecallpro.com/en/articles/1073431-employee-roles-permissions-explained
- https://help.getjobber.com/hc/en-us/articles/115009568687
- https://support.callrail.com/hc/en-us/articles/5711776551437
- https://www.podium.com/whats-new/mentions/
- https://scholarsarchive.byu.edu/facpub/9711
- https://pagerduty.com/resources/digital-operations/learn/alert-fatigue/
- https://incident.io/blog/alert-fatigue-escalation-policies
- https://www.fdic.gov/consumer-compliance-examination-manual/viii-5-telephone-consumer-protection-act
- https://esfi.org/holiday-data-and-statistics-proven-need-for-holiday-safety-awareness
- https://support.twilio.com/hc/en-us/articles/52060935787291-Studio-Flow-Revisions-View-Revert-and-Publish-in-New-Twilio-Studio-Canvas
- https://www.nngroup.com/articles/confirmation-dialog/
- https://nngroup.com/articles/empty-state-interface-design
- https://digital.gov/guides/plain-language/principles/short-simple
