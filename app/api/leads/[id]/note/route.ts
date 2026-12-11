import { NextResponse } from "next/server";
import { addNote } from "@/lib/db/follow-up";
import { currentViewer } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { landing, safeBack } from "@/lib/server/follow-up-copy";
import { UUID } from "@/lib/server/forms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A note on a caller ("Already helped him"), signed with who wrote it. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const viewer = await currentViewer();
  if (!viewer) return new Response("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  const env = readEnv();
  const form = await req.formData();
  const back = safeBack(form.get("back"), `/leads/${id}`);
  const body = String(form.get("body") ?? "").replace(/\r\n/g, "\n").trim();
  if (!body) return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "Write something first." }), 303);
  if (body.length > 1000) return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "Keep a note under 1,000 characters." }), 303);
  try {
    await addNote(await getDb(), id, body, viewer.name);
    return NextResponse.redirect(landing(env.publicBaseUrl, back, { notice: "Note saved." }), 303);
  } catch {
    return NextResponse.redirect(landing(env.publicBaseUrl, back, { error: "That note couldn't be saved. Try again." }), 303);
  }
}
