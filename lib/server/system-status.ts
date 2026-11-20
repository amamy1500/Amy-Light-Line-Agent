import type { BusinessConfig } from "@/lib/business-rules/config";
import type { Queryable } from "@/lib/db/migrate";
import { alertRecipients, openIncidents, stuckAlerts, stuckJobs, systemLines, toolErrors } from "@/lib/db/system";
import { readEnv } from "./env";
import { readinessChecks, type ReadinessCheck } from "./readiness";

/**
 * Is every part a call needs set up, and did anything fail in the last 7 days? One read shared by System health
 * (which lists it all) and the overview (which shows one line, and a banner when something needs a look).
 */
export async function systemStatus(db: Queryable, config: Pick<BusinessConfig, "ai">) {
  const [lines, recipients, incidents, alerts, jobs, tools] = await Promise.all([
    systemLines(db),
    alertRecipients(db),
    openIncidents(db),
    stuckAlerts(db),
    stuckJobs(db),
    toolErrors(db),
  ]);
  const env = readEnv();
  const checks: ReadinessCheck[] = readinessChecks({
    env,
    twilioFallbackUrl: process.env.TWILIO_FALLBACK_URL?.trim() || undefined,
    lines: lines.map((l) => ({ e164: l.e164, ownerRingE164: l.ownerRingE164, ringOwner: l.ringOwner })),
    aiMode: config.ai.mode,
    agentId: config.ai.agentId,
    alertContacts: {
      sms: [...new Set(recipients.filter((r) => r.channel === "sms").map((r) => r.address))],
      email: [...new Set(recipients.filter((r) => r.channel === "email").map((r) => r.address))],
    },
  });
  return {
    env,
    lines,
    recipients,
    checks,
    incidents,
    alerts,
    jobs,
    tools,
    missing: checks.filter((c) => c.state === "missing"),
    toCheck: checks.filter((c) => c.state === "warn"),
    /** Failures in the last 7 days: dropped assistant calls, alerts not delivered, background work stuck, tool errors. */
    problems: incidents.length + alerts.length + jobs.length + tools.length,
  };
}
