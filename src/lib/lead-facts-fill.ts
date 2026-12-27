import type { SupabaseClient } from "@supabase/supabase-js";
import { inferredCaseType, looksLikePersonName, nameIsUnavailable, officialCaseType } from "@/lib/leads";
import { nameFromSummary } from "@/lib/slack-lead";

type FactLead = {
  id: string;
  lead_name: string | null;
  case_type: string | null;
  summary?: string | null;
  case_detail?: string | null;
  lead_status?: string | null;
  signed_case?: boolean | null;
  case_id?: string | null;
};

function leadIsOpen(lead: FactLead): boolean {
  if (lead.signed_case || lead.case_id) return false;
  return lead.lead_status !== "Lost" && lead.lead_status !== "Referred" && lead.lead_status !== "Promoted" && lead.lead_status !== "Signed";
}

/** Leads whose case type the call model already chose. */
async function modelTypedLeads(supabase: SupabaseClient, leads: FactLead[]): Promise<Set<string>> {
  const ids = leads
    .filter((lead) => {
      if (!leadIsOpen(lead)) return false;
      const stored = officialCaseType(lead.case_type);
      return stored === "Other Injury" || stored === "TBD";
    })
    .map((lead) => lead.id);
  const typed = new Set<string>();
  for (let index = 0; index < ids.length; index += 80) {
    const { data, error } = await supabase
      .from("lead_events")
      .select("lead_id")
      .eq("event_type", "case_type")
      .eq("actor", "quo-router")
      .in("lead_id", ids.slice(index, index + 80));
    if (error) throw new Error(error.message);
    for (const row of data ?? []) typed.add(row.lead_id as string);
  }
  return typed;
}

/** Fill a missing name, and replace a stored Other Injury when the call notes describe a more specific case. */
export async function fillLeadFacts(supabase: SupabaseClient, leads: FactLead[]): Promise<void> {
  const modelTyped = await modelTypedLeads(supabase, leads);
  for (const lead of leads) {
    if (!leadIsOpen(lead)) continue;
    const patch: { lead_name?: string; case_type?: string } = {};
    if (!lead.lead_name || nameIsUnavailable(lead.lead_name)) {
      const heard = nameFromSummary(lead.summary) ?? nameFromSummary(lead.case_detail);
      if (heard && looksLikePersonName(heard)) patch.lead_name = heard;
    }
    const stored = officialCaseType(lead.case_type);
    const inferred = inferredCaseType(lead.summary, lead.case_detail);
    if (!modelTyped.has(lead.id) && inferred && inferred !== "Other Injury" && inferred !== "TBD" && (!stored || stored === "Other Injury" || stored === "TBD")) {
      patch.case_type = inferred;
    }
    if (!patch.lead_name && !patch.case_type) continue;
    const { error } = await supabase.from("leads").update(patch).eq("id", lead.id);
    if (error) throw new Error(error.message);
    if (patch.lead_name) lead.lead_name = patch.lead_name;
    if (patch.case_type) lead.case_type = patch.case_type;
  }
}
