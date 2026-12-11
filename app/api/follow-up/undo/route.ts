import { NextResponse } from "next/server";
import { ownRecentTaps, undoFollowUp } from "@/lib/db/follow-up";
import { currentViewer } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { landing, safeBack } from "@/lib/server/follow-up-copy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Undo the last tap on a caller, or a whole catch-up at once (a list of taps): puts back exactly what each changed,
 * newest first, skipping any caller someone has done something newer to since.
 */
export async function POST(req: Request): Promise<Response> {
  const viewer = await currentViewer();
  if (!viewer) return new Response("Unauthorized", { status: 401 });
  const env = readEnv();
  const form = await req.formData();
  const back = safeBack(form.get("back"), "/dashboard");
  const events = String(form.get("event") ?? "")
    .split(",")
    .map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .slice(0, 100);
  if (events.length === 0) {
    return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "Nothing to undo." }), 303);
  }
  const db = await getDb();
  // Only your own taps from the last two hours: a link someone sends you can't undo another person's work.
  const allowed = await ownRecentTaps(db, events, viewer.name);
  let undone = 0;
  for (const event of [...allowed].sort((a, b) => b - a)) {
    if (await undoFollowUp(db, event, viewer.name)) undone += 1;
  }
  const missed = events.length - undone;
  if (undone === 0) {
    return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "That can't be undone any more: something newer was done since." }), 303);
  }
  const notice =
    events.length === 1
      ? "Undone. It's back the way it was."
      : `Undone for ${undone} ${undone === 1 ? "caller" : "callers"}.${missed ? ` ${missed} had something newer done since, so they were left as they are.` : ""}`;
  return NextResponse.redirect(landing(env.publicBaseUrl, back, { notice }), 303);
}
