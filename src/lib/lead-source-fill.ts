import type { SupabaseClient } from "@supabase/supabase-js";
import { isWorkLead } from "@/lib/caller-class";
import { attachCallrailSources, callrailCallId, callrailConfigured, listInboundCallSources, type CallrailSourcedCall } from "@/lib/callrail";
import { isSourceType, leadSourceFromText } from "@/lib/leads";
import { phoneTail } from "@/lib/phone";
import { isPracticeTestPhone } from "@/lib/test-phone";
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
  source_channel?: string | null;
  arrival?: string | null;
  phone?: string | null;
  phone_e164?: string | null;
  lead_status?: string | null;
  caller_class?: string | null;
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

const DIRECT_CALL_EVENT = "lead_source_default";
const DIRECT_CALL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const CALLRAIL_LOOKBACK_MS = 6 * 60 * 60 * 1000;
const CALLRAIL_AFTER_MS = 15 * 60 * 1000;
const PHONE_ARRIVALS = new Set(["missed", "sona", "human_call", "qualified_call"]);
const CLOSED_STATUSES = new Set(["Signed", "Promoted", "Lost", "Referred"]);

/** Leads holding an automatic Direct > Call that no staff member has saved yet. */
const provisional = new WeakSet<SourceLead>();

function isPhoneLead(lead: SourceLead): boolean {
  if (lead.arrival === "form" || lead.arrival === "manual") return false;
  if (lead.source_channel) return lead.source_channel === "Call";
  return PHONE_ARRIVALS.has(lead.arrival ?? "");
}

function recentOpenPhoneLead(lead: SourceLead): boolean {
  if (!isPhoneLead(lead) || CLOSED_STATUSES.has(lead.lead_status ?? "") || !isWorkLead(lead)) return false;
  const created = Date.parse(lead.created_at ?? "");
  return Number.isFinite(created) && Date.now() - created <= DIRECT_CALL_WINDOW_MS;
}

function leadPhone(lead: SourceLead): string {
  return lead.phone_e164 || lead.phone || "";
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
  const update = supabase
    .from("leads")
    .update({
      lead_source: patch.source,
      source_type: nextType,
      ...(nextCategory ? { source_category: nextCategory } : {}),
    })
    .eq("id", lead.id);
  if (provisional.has(lead)) {
    if (patch.source === "Call") return false;
    const { data, error } = await update.eq("lead_source", "Call").select("id");
    if (error || !data?.length) return false;
  } else {
    const { error } = await update;
    if (error) return false;
  }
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

type SourceEvent = { lead_id: string; event_type: string; payload: Record<string, unknown> | null; created_at: string };

async function sourceEvents(supabase: SupabaseClient, ids: string[]): Promise<SourceEvent[] | null> {
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from("lead_events")
    .select("lead_id, event_type, payload, created_at")
    .in("lead_id", ids)
    .in("event_type", [DIRECT_CALL_EVENT, "lead_details", "updated", "created"])
    .order("created_at", { ascending: true })
    .limit(2000);
  if (error) return null;
  return (data ?? []) as SourceEvent[];
}

function staffSourceEvent(event: SourceEvent): boolean {
  if (event.event_type === DIRECT_CALL_EVENT) return false;
  if (event.event_type === "created") return true;
  const payload = event.payload ?? {};
  if (event.event_type === "lead_details") return Boolean(payload.lead_source || payload.source_type);
  return ["lead_source", "source_type", "source_category"].some((key) => key in payload && payload[key] != null);
}

function holdsDirectCall(lead: SourceLead): boolean {
  return lead.lead_source === "Call" && lead.source_type === "Marketing" && lead.source_category === "Direct";
}

function canDefaultDirectCall(lead: SourceLead): boolean {
  if (lead.lead_source?.trim() || !recentOpenPhoneLead(lead)) return false;
  if (lead.callrail_call_id?.trim() || callrailCallId(lead.case_detail) || /callrail\.com/i.test(lead.case_detail ?? "")) return false;
  if (isSourceType(lead.source_type) && lead.source_type !== "Unknown" && lead.source_type !== "Marketing") return false;
  if (lead.source_category && lead.source_category !== "Direct") return false;
  const phone = leadPhone(lead);
  return phoneTail(phone).length === 10 && !isPracticeTestPhone(phone);
}

function dayAround(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function callrailCallFor(lead: SourceLead, calls: readonly CallrailSourcedCall[]): CallrailSourcedCall | null {
  const created = Date.parse(lead.created_at ?? "");
  const tail = phoneTail(leadPhone(lead));
  const matches = calls
    .filter((call) => {
      if (phoneTail(call.phone) !== tail) return false;
      const at = Date.parse(call.startedAt);
      return Number.isFinite(at) && at >= created - CALLRAIL_LOOKBACK_MS && at <= created + CALLRAIL_AFTER_MS;
    })
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  return matches[0] ?? null;
}

async function saveIfBlank(supabase: SupabaseClient, lead: SourceLead, patch: SourcePatch): Promise<boolean> {
  const update = supabase
    .from("leads")
    .update({
      lead_source: patch.source,
      source_type: patch.type,
      ...(patch.category ? { source_category: patch.category } : {}),
    })
    .eq("id", lead.id);
  const { data, error } = await (lead.lead_source == null ? update.is("lead_source", null) : update.eq("lead_source", lead.lead_source)).select("id");
  if (error || !data?.length) return false;
  lead.lead_source = patch.source;
  lead.source_type = patch.type;
  if (patch.category) lead.source_category = patch.category;
  return true;
}

/** A phone lead with no CallRail call and no named source came in as a direct call. */
async function fillDirectCalls(supabase: SupabaseClient, leads: SourceLead[], recheckTouches: boolean): Promise<number> {
  if (!callrailConfigured()) return 0;
  let candidates = leads.filter(canDefaultDirectCall).slice(0, 20);
  if (!candidates.length) return 0;
  if (recheckTouches) {
    const { data, error } = await supabase
      .from("intake_interactions")
      .select("lead_id, content, transcript")
      .in("lead_id", candidates.map((lead) => lead.id))
      .order("occurred_at", { ascending: false })
      .limit(400);
    if (error || (data?.length ?? 0) >= 400) return 0;
    const rows = (data ?? []) as { lead_id: string | null; content?: string | null; transcript?: string | null }[];
    candidates = candidates.filter((lead) => {
      const text = rows.filter((row) => row.lead_id === lead.id).flatMap((row) => [row.content, row.transcript]).filter(Boolean).join("\n");
      return !patchFromKnown(leadSourceFromText(text)?.source ?? null, lead);
    });
    if (!candidates.length) return 0;
  }
  const events = await sourceEvents(supabase, candidates.map((lead) => lead.id));
  if (!events) return 0;
  const touched = new Set(events.filter(staffSourceEvent).map((event) => event.lead_id));
  const open = candidates.filter((lead) => !touched.has(lead.id));
  if (!open.length) return 0;
  const dates = open.map((lead) => lead.created_at as string).sort();
  let calls: CallrailSourcedCall[];
  try {
    calls = await listInboundCallSources(
      dayAround(dates[0], -1),
      dayAround(dates[dates.length - 1], 1),
      open.length === 1 ? leadPhone(open[0]) : undefined,
    );
  } catch {
    return 0;
  }
  let filled = 0;
  for (const lead of open) {
    const call = callrailCallFor(lead, calls);
    if (call) {
      const { error } = await supabase.from("leads").update({ callrail_call_id: call.id }).eq("id", lead.id).is("callrail_call_id", null);
      if (!error) lead.callrail_call_id = call.id;
      const option = resolveCallrailSource(call.source);
      if (!option) continue;
      if (await saveIfBlank(supabase, lead, { source: option.source, type: option.type, category: option.category })) filled += 1;
      continue;
    }
    const patch = patchFromKnown("Call", lead);
    if (!patch || !(await saveIfBlank(supabase, lead, patch))) continue;
    await supabase.from("lead_events").insert({
      lead_id: lead.id,
      event_type: DIRECT_CALL_EVENT,
      actor: "intake-manager",
      payload: { lead_source: patch.source, source_type: patch.type, source_category: patch.category },
    });
    filled += 1;
  }
  return filled;
}

/** Fill a blank lead source from the Slack post or the Quo transcript, and set the matching bucket. */
export async function fillLeadSources(supabase: SupabaseClient, leads: SourceLead[]): Promise<number> {
  const held = leads.filter((lead) => holdsDirectCall(lead) && recentOpenPhoneLead(lead));
  const reopened: SourceLead[] = [];
  if (held.length) {
    const events = (await sourceEvents(supabase, held.map((lead) => lead.id))) ?? [];
    for (const lead of held) {
      const mine = events.filter((event) => event.lead_id === lead.id);
      const defaulted = mine.findLast((event) => event.event_type === DIRECT_CALL_EVENT);
      if (!defaulted) continue;
      const staffSaved = mine.some(
        (event) => event.event_type !== DIRECT_CALL_EVENT && event.created_at >= defaulted.created_at &&
          (event.event_type === "lead_details" || staffSourceEvent(event)),
      );
      if (staffSaved) continue;
      provisional.add(lead);
      lead.lead_source = null;
      lead.source_type = null;
      lead.source_category = null;
      reopened.push(lead);
    }
  }
  try {
    return await fillSources(supabase, leads);
  } finally {
    for (const lead of reopened) {
      provisional.delete(lead);
      if (lead.lead_source) continue;
      lead.lead_source = "Call";
      lead.source_type = "Marketing";
      lead.source_category = "Direct";
    }
  }
}

async function fillSources(supabase: SupabaseClient, leads: SourceLead[]): Promise<number> {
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
  const lookup = [...needText.filter((lead) => !provisional.has(lead)), ...needText.filter((lead) => provisional.has(lead))].slice(0, 80);
  let checked: SourceLead[] = [];
  let truncated = false;
  if (lookup.length) {
    const ids = lookup.map((lead) => lead.id);
    const first = await supabase
      .from("intake_interactions")
      .select("lead_id, content, transcript")
      .in("lead_id", ids)
      .order("occurred_at", { ascending: false })
      .limit(400);
    const found = first.error
      ? await supabase
          .from("intake_interactions")
          .select("lead_id, content")
          .in("lead_id", ids)
          .order("occurred_at", { ascending: false })
          .limit(400)
      : first;
    const touches = found.data;
    if (!found.error) checked = lookup;
    truncated = (touches?.length ?? 0) >= 400;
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
  filled += await fillDirectCalls(supabase, checked.filter((lead) => !provisional.has(lead)), truncated);
  return filled;
}

/** Look through recent leads that still have no source, or a source with no type/category. */
export async function fillOutstandingLeadSources(supabase: SupabaseClient): Promise<number> {
  const columns = "id, lead_source, source_type, source_category, source_channel, arrival, phone, phone_e164, lead_status, caller_class, summary, case_detail, source_note, lead_date, created_at, callrail_call_id";
  const [{ data: blank }, { data: messy }, { data: typeless }, { data: uncategorized }, { data: callrail }, { data: direct }] = await Promise.all([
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
    supabase
      .from("leads")
      .select(columns)
      .eq("test", false)
      .eq("lead_source", "Call")
      .eq("source_category", "Direct")
      .not("lead_status", "in", "(Signed,Promoted,Lost,Referred)")
      .gte("created_at", new Date(Date.now() - DIRECT_CALL_WINDOW_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(40),
  ]);
  const seen = new Set<string>();
  const leads = [
    ...((blank ?? []) as SourceLead[]),
    ...((messy ?? []) as SourceLead[]),
    ...((typeless ?? []) as SourceLead[]),
    ...((uncategorized ?? []) as SourceLead[]),
    ...((callrail ?? []) as SourceLead[]),
    ...((direct ?? []) as SourceLead[]),
  ].filter((lead) => {
    if (seen.has(lead.id)) return false;
    seen.add(lead.id);
    return true;
  });
  return fillLeadSources(supabase, leads);
}
