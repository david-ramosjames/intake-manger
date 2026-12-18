import type { SupabaseClient } from "@supabase/supabase-js";
import { attachCallrailSources } from "@/lib/callrail";
import { isSourceType, leadSourceFromText } from "@/lib/leads";
import { findSourceOption, isSourceCategory, resolveCallrailSource, type SourceCategory } from "@/lib/source-options";

type SourceLead = {
  id: string;
  lead_source: string | null;
  source_type: string | null;
  source_category?: string | null;
  summary?: string | null;
  case_detail?: string | null;
  source_note?: string | null;
  lead_date?: string | null;
  created_at?: string;
  callrail_call_id?: string | null;
};

type SourcePatch = {
  source: string;
  type: string | null;
  category: SourceCategory | null;
};

/** Keep a staff-chosen type. Otherwise use the type that belongs to the source. */
function chosenType(lead: SourceLead, inferred: string): string | null {
  if (isSourceType(lead.source_type) && lead.source_type !== "Unknown") return lead.source_type;
  return inferred || null;
}

function patchFromKnown(raw: string | null | undefined, lead: SourceLead): SourcePatch | null {
  const option = findSourceOption(raw);
  if (!option) return null;
  return {
    source: option.source,
    type: chosenType(lead, option.type),
    category: isSourceCategory(lead.source_category) ? (lead.source_category as SourceCategory) : option.category,
  };
}

async function saveSource(supabase: SupabaseClient, lead: SourceLead, patch: SourcePatch): Promise<boolean> {
  const nextType = patch.type;
  const nextCategory = patch.category;
  if (
    lead.lead_source === patch.source &&
    lead.source_type === nextType &&
    (lead.source_category ?? null) === (nextCategory ?? null)
  ) {
    return false;
  }
  const { error } = await supabase
    .from("leads")
    .update({
      lead_source: patch.source,
      source_type: nextType,
      ...(nextCategory ? { source_category: nextCategory } : {}),
    })
    .eq("id", lead.id);
  if (error) return false;
  lead.lead_source = patch.source;
  lead.source_type = nextType;
  if (nextCategory) lead.source_category = nextCategory;
  return true;
}

function textCorpus(lead: SourceLead): string {
  return [lead.summary, lead.case_detail, lead.source_note].filter(Boolean).join("\n");
}

/** Meta Form / Website Slack headers beat guesses pulled from story text (friend, family, email). */
function preferCardSourceFromText(lead: SourceLead, current: SourcePatch | null): SourcePatch | null {
  const fromText = patchFromKnown(leadSourceFromText(textCorpus(lead))?.source ?? null, lead);
  if (!fromText) return current;
  if (fromText.source === "Meta Form") {
    if (!current?.source) return fromText;
    if (current.source === "Facebook" || current.source === "Meta" || current.source === "Meta Form") return fromText;
    return current;
  }
  if (fromText.source === "Website") {
    if (!current?.source) return fromText;
    // Narrative words like "family" or mailto lines must not keep a Referral/Email guess.
    if (
      current.source === "Website" ||
      current.source === "Email" ||
      current.source === "Friend" ||
      current.source === "Family" ||
      current.source === "Word of mouth" ||
      current.type === "Referral"
    ) {
      return fromText;
    }
    return current;
  }
  return current;
}

/** Fill a blank lead source from the Slack post or the Quo transcript, and set the matching bucket. */
export async function fillLeadSources(supabase: SupabaseClient, leads: SourceLead[]): Promise<number> {
  const needText: SourceLead[] = [];
  let filled = 0;
  for (const lead of leads) {
    const current = preferCardSourceFromText(lead, patchFromKnown(lead.lead_source, lead));
    if (current?.source) {
      // Normalize a known source and fill blank type/category. Do not overwrite a staff type.
      if (await saveSource(supabase, lead, current)) filled += 1;
      continue;
    }
    const local = leadSourceFromText(textCorpus(lead));
    const fromText = patchFromKnown(local?.source ?? null, lead);
    if (fromText?.source) {
      if (await saveSource(supabase, lead, fromText)) filled += 1;
      continue;
    }
    if (!lead.lead_source?.trim()) needText.push(lead);
  }
  const lookup = needText.slice(0, 80);
  if (lookup.length) {
    const ids = lookup.map((lead) => lead.id);
    const first = await supabase
      .from("intake_interactions")
      .select("lead_id, content, transcript")
      .in("lead_id", ids)
      .order("occurred_at", { ascending: false })
      .limit(400);
    const touches = first.error
      ? (
          await supabase
            .from("intake_interactions")
            .select("lead_id, content")
            .in("lead_id", ids)
            .order("occurred_at", { ascending: false })
            .limit(400)
        ).data
      : first.data;
    const textByLead = new Map<string, string[]>();
    for (const touch of (touches ?? []) as { lead_id: string | null; content?: string | null; transcript?: string | null }[]) {
      if (!touch.lead_id) continue;
      const list = textByLead.get(touch.lead_id) ?? [];
      if (touch.content) list.push(touch.content);
      if (touch.transcript) list.push(touch.transcript);
      textByLead.set(touch.lead_id, list);
    }
    for (const lead of lookup) {
      const found = leadSourceFromText((textByLead.get(lead.id) ?? []).join("\n"));
      const fromText = patchFromKnown(found?.source ?? null, lead);
      if (!fromText?.source) continue;
      if (await saveSource(supabase, lead, fromText)) filled += 1;
    }
  }

  const stillNeedCallrail = leads.filter(
    (lead) =>
      (!lead.lead_source?.trim() || !lead.source_type || !lead.source_category) &&
      (Boolean(lead.callrail_call_id?.trim()) || /callrail\.com/i.test(lead.case_detail ?? "")),
  );
  if (stillNeedCallrail.length) {
    filled += await attachCallrailSources(
      stillNeedCallrail.map((lead) => ({
        id: lead.id,
        lead_source: lead.lead_source,
        source_type: lead.source_type,
        source_category: lead.source_category ?? null,
        lead_date: lead.lead_date ?? null,
        created_at: lead.created_at ?? new Date().toISOString(),
        case_detail: lead.case_detail ?? null,
        callrail_call_id: lead.callrail_call_id ?? null,
      })),
      async (id, source, type, category, callId) => {
        const lead = stillNeedCallrail.find((row) => row.id === id);
        if (!lead) return;
        const option = resolveCallrailSource(source);
        await saveSource(supabase, lead, {
          source: option?.source ?? source,
          type: chosenType(lead, option?.type || type || "Marketing"),
          category: isSourceCategory(lead.source_category)
            ? (lead.source_category as SourceCategory)
            : option?.category ?? (isSourceCategory(category) ? category : null),
        });
        if (callId && !lead.callrail_call_id) {
          const { error } = await supabase.from("leads").update({ callrail_call_id: callId }).eq("id", id).is("callrail_call_id", null);
          if (!error) lead.callrail_call_id = callId;
        }
      },
    );
  }
  return filled;
}

/** Look through recent leads that still have no source, or a source with no type/category. */
export async function fillOutstandingLeadSources(supabase: SupabaseClient): Promise<number> {
  const columns = "id, lead_source, source_type, source_category, summary, case_detail, source_note, lead_date, created_at, callrail_call_id";
  const [{ data: blank }, { data: messy }, { data: typeless }, { data: uncategorized }, { data: callrail }] = await Promise.all([
    supabase.from("leads").select(columns).eq("test", false).is("lead_source", null).order("lead_date", { ascending: false, nullsFirst: false }).limit(80),
    supabase.from("leads").select(columns).eq("test", false).ilike("lead_source", "%/%").limit(40),
    supabase
      .from("leads")
      .select(columns)
      .eq("test", false)
      .not("lead_source", "is", null)
      .is("source_type", null)
      .order("lead_date", { ascending: false, nullsFirst: false })
      .limit(80),
    supabase
      .from("leads")
      .select(columns)
      .eq("test", false)
      .not("lead_source", "is", null)
      .is("source_category", null)
      .order("lead_date", { ascending: false, nullsFirst: false })
      .limit(80),
    supabase
      .from("leads")
      .select(columns)
      .eq("test", false)
      .or("lead_source.is.null,source_type.is.null,source_category.is.null")
      .or("callrail_call_id.not.is.null,case_detail.ilike.%callrail.com%")
      .order("lead_date", { ascending: false, nullsFirst: false })
      .limit(60),
  ]);
  const seen = new Set<string>();
  const leads = [
    ...((blank ?? []) as SourceLead[]),
    ...((messy ?? []) as SourceLead[]),
    ...((typeless ?? []) as SourceLead[]),
    ...((uncategorized ?? []) as SourceLead[]),
    ...((callrail ?? []) as SourceLead[]),
  ].filter((lead) => {
    if (seen.has(lead.id)) return false;
    seen.add(lead.id);
    return true;
  });
  return fillLeadSources(supabase, leads);
}
