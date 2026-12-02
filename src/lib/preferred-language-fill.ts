import type { SupabaseClient } from "@supabase/supabase-js";
import { callrailCallId, callrailConfigured, canonicalCallrailId, languageForCallerPhone, languageForCallrailId } from "@/lib/callrail";
import {
  inferPreferredLanguage,
  type PreferredLanguage,
} from "@/lib/preferred-language";

type LanguageLead = {
  id: string;
  preferred_language: string | null;
  summary?: string | null;
  case_detail?: string | null;
  callrail_call_id?: string | null;
  intake_call_id?: string | null;
  phone?: string | null;
  phone_e164?: string | null;
};

async function saveLanguage(supabase: SupabaseClient, lead: LanguageLead, language: PreferredLanguage): Promise<boolean> {
  if (lead.preferred_language === language) return false;
  const { data, error } = await supabase
    .from("leads")
    .update({ preferred_language: language })
    .eq("id", lead.id)
    .is("preferred_language", null)
    .select("id");
  if (error || !data?.length) return false;
  lead.preferred_language = language;
  await supabase.from("lead_events").insert({
    lead_id: lead.id,
    event_type: "preferred_language",
    actor: "callrail-landing",
    payload: { language },
  });
  return true;
}

/** The text lookup already knows the landing-page language. Put it on the open lead when that field is still blank. */
export async function rememberPreferredLanguage(
  supabase: SupabaseClient,
  input: { language: PreferredLanguage; phone?: string | null; callId?: string | null },
): Promise<boolean> {
  const digits = (input.phone ?? "").replace(/\D/g, "").slice(-10);
  const callId = canonicalCallrailId(input.callId) ?? "";
  if (digits.length < 10 && !callId) return false;
  const matchers = [
    callId ? `callrail_call_id.ilike.${callId}` : "",
    digits.length === 10 ? `phone_e164.ilike.%${digits}` : "",
    digits.length === 10 ? `phone.ilike.%${digits}` : "",
  ].filter(Boolean);
  const { data, error } = await supabase
    .from("leads")
    .select("id, preferred_language, callrail_call_id")
    .eq("test", false)
    .is("preferred_language", null)
    .not("lead_status", "in", "(Signed,Promoted,Lost,Referred)")
    .or(matchers.join(","))
    .order("created_at", { ascending: false })
    .limit(1);
  if (error || !data?.[0]) return false;
  const lead = data[0] as LanguageLead;
  const saved = await saveLanguage(supabase, lead, input.language);
  if (saved && callId && !lead.callrail_call_id) {
    await supabase.from("leads").update({ callrail_call_id: callId }).eq("id", lead.id).is("callrail_call_id", null);
  }
  return saved;
}

/** Fill blank preferred_language from Slack/form copy, Call Ads, Website Pool landing pages, or Quo text. */
export async function fillPreferredLanguages(supabase: SupabaseClient, leads: LanguageLead[]): Promise<number> {
  let filled = 0;
  const needCallrail: LanguageLead[] = [];

  for (const lead of leads) {
    if (lead.preferred_language === "en" || lead.preferred_language === "es") continue;
    const text = [lead.case_detail, lead.summary].filter(Boolean).join("\n");
    // Quo spoken language is set at call time with duration. Cron fill uses form / CallRail signals only.
    const inferred = inferPreferredLanguage({
      text,
      summary: lead.summary,
    });
    if (inferred) {
      if (await saveLanguage(supabase, lead, inferred)) filled += 1;
      continue;
    }
    const trackerHint = /website pool|call\s*ads?/i.test(text);
    if (trackerHint || lead.callrail_call_id || /callrail\.com/i.test(text)) needCallrail.push(lead);
  }

  if (!needCallrail.length || !callrailConfigured()) return filled;

  for (const lead of needCallrail.slice(0, 40)) {
    if (lead.preferred_language === "en" || lead.preferred_language === "es") continue;
    const callId = canonicalCallrailId(lead.callrail_call_id) || callrailCallId(lead.case_detail) || "";
    let language = callId ? await languageForCallrailId(callId) : null;
    let foundCallId = callId;
    if (!language) {
      const phone = lead.phone_e164 || lead.phone || "";
      const found = phone.replace(/\D/g, "").length >= 10 ? await languageForCallerPhone(phone) : null;
      language = found?.language ?? null;
      foundCallId = found?.callId || callId;
    }
    if (foundCallId && !lead.callrail_call_id) {
      const { error } = await supabase.from("leads").update({ callrail_call_id: foundCallId }).eq("id", lead.id).is("callrail_call_id", null);
      if (!error) lead.callrail_call_id = foundCallId;
    }
    if (!language) continue;
    if (await saveLanguage(supabase, lead, language)) filled += 1;
  }
  return filled;
}

export async function fillOutstandingPreferredLanguages(supabase: SupabaseClient): Promise<number> {
  const { data, error } = await supabase
    .from("leads")
    .select("id, preferred_language, summary, case_detail, callrail_call_id, intake_call_id, phone, phone_e164")
    .eq("test", false)
    .is("preferred_language", null)
    .not("lead_status", "in", "(Signed,Promoted,Lost,Referred)")
    .order("created_at", { ascending: false })
    .limit(120);
  if (error) throw new Error(error.message);
  return fillPreferredLanguages(supabase, (data ?? []) as LanguageLead[]);
}
