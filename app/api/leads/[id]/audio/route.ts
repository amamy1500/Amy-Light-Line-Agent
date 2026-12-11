import { getConversationAudio } from "@/lib/elevenlabs/conversations";
import { isOperator } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { readEnv } from "@/lib/server/env";
import { UUID } from "@/lib/server/forms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The caller's latest conversation with the assistant, as audio, for a signed-in user (Pavan, 2026-12-11: Amy
 * hears their exact words in the console instead of hunting for the email). Fetched from the voice vendor on
 * demand and never cached; a caller who declined recording has none (the vendor copy was purged).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!(await isOperator())) return new Response("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  const env = readEnv();
  if (!env.elevenLabsApiKey) return new Response("Playback isn't set up here", { status: 503 });

  const { rows } = await (await getDb()).query<{ conversation_id: string | null; declined: boolean }>(
    `select s.conversation_id, coalesce((l.compliance ->> 'recordingDeclined')::boolean, false) as declined
       from public.agent_session s join public.lead l on l.id = s.lead_id
      where s.lead_id = $1 and s.provider = 'elevenlabs' and s.conversation_id is not null
      order by s.started_at desc limit 1`,
    [id],
  );
  const session = rows[0];
  if (!session?.conversation_id || session.declined) return new Response("No recording", { status: 404 });
  try {
    const audio = await getConversationAudio({ apiKey: env.elevenLabsApiKey, baseUrl: env.elevenLabsApiBase, conversationId: session.conversation_id, timeoutMs: 20_000 });
    if (!audio) return new Response("No recording", { status: 404 });
    return new Response(new Blob([new Uint8Array(audio)], { type: "audio/mpeg" }), { headers: { "content-type": "audio/mpeg", "cache-control": "private, no-store" } });
  } catch {
    return new Response("Recording unavailable right now", { status: 502 });
  }
}
