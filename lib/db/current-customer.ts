import type { Queryable } from "./migrate";

/**
 * A caller about lights we already put up (Pavan, 2026-11-16, after Matt's timer call on 11-11): they said
 * they're a past customer, or the job is a reinstall, a repair or a takedown. The team already knows the
 * home, so the assistant skips the Google Maps question, and the email says "Existing customer", not "New".
 * One definition, used by the agent's tools and by the alert emails.
 */
export const CURRENT_CUSTOMER_JOB_TYPES = ["reinstall_existing", "repair", "takedown"] as const;

/** SQL that is true when the lead whose id is `leadIdSql` is a current customer. */
export function currentCustomerSql(leadIdSql: string): string {
  const jobs = CURRENT_CUSTOMER_JOB_TYPES.map((j) => `'${j}'`).join(", ");
  return `exists (select 1 from public.lead_fact_current cf
                   where cf.lead_id = ${leadIdSql}
                     and ((cf.field = 'customer_type' and cf.value = 'returning')
                       or (cf.field = 'job_type' and cf.value in (${jobs}))))`;
}

export async function isCurrentCustomer(db: Queryable, leadId: string): Promise<boolean> {
  const { rows } = await db.query<{ current: boolean }>(`select ${currentCustomerSql("$1::uuid")} as current`, [leadId]);
  return rows[0]?.current === true;
}
