import { NextResponse } from "next/server";
import { displayName } from "@/app/_components/lead-card";
import { parseBusinessConfig } from "@/lib/business-rules/config";
import { backAtLabel, remindOptions, retryAt, type RemindKey } from "@/lib/business-rules/follow-up-times";
import { businessById, leadCard } from "@/lib/db/dashboard";
import { FOLLOW_UP_ACTIONS, followUp, type FollowUpAction } from "@/lib/db/follow-up";
import { currentViewer } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { afterTap, landing, safeBack } from "@/lib/server/follow-up-copy";
import { UUID } from "@/lib/server/forms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One tap on a caller (Pavan, 2026-12-03): what Amy did, by name, undoable. The Call button sends "dialed" as a
 * beacon while the phone app opens, so it answers 204 instead of a page.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const viewer = await currentViewer();
  if (!viewer) return new Response("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });

  const env = readEnv();
  const form = await req.formData();
  const action = String(form.get("action") ?? "") as FollowUpAction;
  const back = safeBack(form.get("back"), `/leads/${id}`);
  if (!FOLLOW_UP_ACTIONS.includes(action)) {
    return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "That button didn't do anything. Try again." }), 303);
  }

  const db = await getDb();
  const card = await leadCard(db, id);
  if (!card) return new Response("Not found", { status: 404 });
  const business = await businessById(db, card.businessId);
  const config = parseBusinessConfig(business!.config);
  const now = new Date();

  let until: Date | null = null;
  if (action === "no_answer" || action === "voicemail") until = retryAt(config, now);
  if (action === "later") {
    const key = String(form.get("remind") ?? "") as RemindKey;
    until = remindOptions(config, now).find((o) => o.key === key)?.at ?? null;
    if (!until) {
      return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "Pick when to be reminded." }), 303);
    }
  }
  const to = action === "sent_on" ? config.followUp.sendTo : null;

  try {
    const event = await followUp(db, { leadId: id, action, by: viewer.name, until, to });
    if (action === "dialed") return new Response(null, { status: 204 });
    const notice = afterTap(action, displayName(card), { backAt: until ? backAtLabel(until, now, config.timezone) : undefined, to: to ?? undefined });
    return NextResponse.redirect(
      landing(env.publicBaseUrl, back, { notice, undo: String(event), sent: action === "sent_on" ? id : null }),
      303,
    );
  } catch (error) {
    if (action === "dialed") return new Response(null, { status: 204 });
    const message = (error as Error).message;
    return NextResponse.redirect(
      landing(env.publicBaseUrl, back, {
        error: /nothing open/.test(message) ? `${displayName(card)} is already off your list. Refresh to see the latest.` : "That couldn't be saved. Try again.",
      }),
      303,
    );
  }
}
