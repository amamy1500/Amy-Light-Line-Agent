import { NextResponse } from "next/server";
import { parseBusinessConfig } from "@/lib/business-rules/config";
import { nextMorning } from "@/lib/business-rules/follow-up-times";
import { primaryBusiness } from "@/lib/db/dashboard";
import { followUp, type FollowUpAction } from "@/lib/db/follow-up";
import { currentViewer } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { landing, safeBack } from "@/lib/server/follow-up-copy";
import { UUID } from "@/lib/server/forms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What catch-up can do to several ticked callers at once (Pavan, 2026-12-03: old callers stuck on the list). */
const BULK: Record<string, { action: FollowUpAction; done: string }> = {
  handled: { action: "handled", done: "marked already handled" },
  not_interested: { action: "not_interested", done: "marked not interested" },
  later: { action: "later", done: "moved to tomorrow morning" },
  spam: { action: "spam", done: "marked spam" },
};

/**
 * Catch-up: the ticked callers, one tap each (so each is recorded by name like any other), and one Undo that
 * puts all of them back. A caller someone else already took care of is skipped, not an error.
 */
export async function POST(req: Request): Promise<Response> {
  const viewer = await currentViewer();
  if (!viewer) return new Response("Unauthorized", { status: 401 });
  const env = readEnv();
  const form = await req.formData();
  const back = safeBack(form.get("back"), "/dashboard");
  const bulk = BULK[String(form.get("action") ?? "")];
  const ids = [...new Set(form.getAll("lead").map(String).filter((x) => UUID.test(x)))].slice(0, 100);
  if (!bulk || ids.length === 0) {
    return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "Tick at least one caller first." }), 303);
  }
  const db = await getDb();
  const business = await primaryBusiness(db);
  const until = bulk.action === "later" && business ? nextMorning(parseBusinessConfig(business.config), new Date()) : null;
  const events: number[] = [];
  let skipped = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      events.push(await followUp(db, { leadId: id, action: bulk.action, by: viewer.name, until }));
    } catch (error) {
      if (/nothing open/.test((error as Error).message)) skipped += 1; // someone else got there first
      else failed += 1;
    }
  }
  const people = (n: number) => `${n} ${n === 1 ? "caller" : "callers"}`;
  const notice =
    `${people(events.length)} ${bulk.done}.` +
    (skipped ? ` ${people(skipped)} already taken care of, so left alone.` : "") +
    (failed ? ` ${people(failed)} couldn't be saved; try those again.` : "");
  return NextResponse.redirect(landing(env.publicBaseUrl, back, { notice, undo: events.length ? events.join(",") : null }), 303);
}
