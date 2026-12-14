import type { SupabaseClient } from "@supabase/supabase-js";
import { callrailConfigured, canonicalCallrailId, listRecentInboundCalls, pushCallrailTags } from "./callrail";
import { DATA_ERROR_CLASS, DATA_ERROR_TAG, EXCLUDED_CALLER_CLASSES, NON_LEAD_TAG, type ExcludedCallerClass } from "./caller-class";
import { milestoneDesired, milestoneQualified, milestoneSigned } from "./desired";
import { isLostLeadReason, LOST_LEAD_REASONS } from "./funnel";
import { officialCaseType } from "./leads";
import { phoneTail } from "./phone";
import { isPracticeTestPhone } from "./test-phone";
import { chicagoParts } from "./time";
import {
  injuryTagForCaseType,
  MANAGED_CALLRAIL_TAGS,
  QUALIFIED_NO,
  QUALIFIED_YES,
  selectedDecline,
  selectedOne,
  SIZE_TAGS,
} from "./tags";

const RETURN_CALL_WINDOW_MS = 21 * 24 * 60 * 60 * 1000;
const SHARED_LINES = new Set([
  "+15125373369",
  "+19563137771",
  "+15126010647",
  "+15125005266",
  "+15126300907",
]);

export const LOST_CALLRAIL_TAGS = [
  "L: Signed elsewhere",
  "L: No longer interested",
  "L: Unresponsive",
] as const;

const MANAGED = [...MANAGED_CALLRAIL_TAGS, ...LOST_CALLRAIL_TAGS, DATA_ERROR_TAG];

export type TagLead = {
  id: string;
  phone?: string | null;
  phone_e164?: string | null;
  callrail_call_id?: string | null;
  qualified?: boolean | null;
  desired_case?: boolean | null;
  desired_source?: string | null;
  signed_case?: boolean | null;
  lead_status?: string | null;
  close_reason?: string | null;
  caller_class?: string | null;
  case_type?: string | null;
  decline_reason?: string | null;
  callrail_tags?: string[] | null;
  agreement_status?: string | null;
  agreement_sent_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

const LEAD_COLUMNS =
  "id, phone, phone_e164, callrail_call_id, qualified, desired_case, desired_source, signed_case, lead_status, close_reason, caller_class, case_type, decline_reason, callrail_tags, agreement_status, agreement_sent_at, created_at, updated_at";

function fingerprint(tags: string[]): string {
  return [...new Set(tags)].sort().join("|");
}

function lostTag(reason: string): string | null {
  if (!isLostLeadReason(reason)) return null;
  return `L: ${LOST_LEAD_REASONS[reason]}`;
}

function declineTag(lead: TagLead): string | null {
  const nonPi = officialCaseType(lead.case_type) === "Non-PI Legal Matter" || lead.caller_class === "non_pi";
  if (nonPi) return "DEC: Non-PI Legal Matter";
  if (lead.desired_case !== false && !lead.decline_reason) return null;
  const selected = selectedDecline(lead.callrail_tags ?? []);
  if (selected) return selected;
  const reason = lead.decline_reason?.trim();
  if (!reason) return null;
  return reason.startsWith("DEC:") ? reason : `DEC: ${reason}`;
}

/** Tags for the original call, from the lead as it stands now. Consultation does not add a tag. */
export function tagsForLead(lead: TagLead): string[] {
  const tags: string[] = [];
  const notALead = lead.close_reason === "not_a_lead" || EXCLUDED_CALLER_CLASSES.includes(lead.caller_class as ExcludedCallerClass);
  const dataError = lead.close_reason === DATA_ERROR_CLASS || lead.caller_class === DATA_ERROR_CLASS;

  if (notALead) {
    tags.push(QUALIFIED_NO);
    const reason = NON_LEAD_TAG[lead.caller_class as ExcludedCallerClass];
    if (reason) tags.push(reason);
  } else if (dataError) {
    tags.push(QUALIFIED_NO, DATA_ERROR_TAG);
  } else {
    const qualified = milestoneQualified(lead);
    if (qualified === true) tags.push(QUALIFIED_YES);
    if (qualified === false) tags.push(QUALIFIED_NO);
  }

  const caseType = officialCaseType(lead.case_type) ?? lead.case_type;
  if (caseType === "Non-PI Legal Matter" || lead.caller_class === "non_pi") {
    if (!tags.includes("DEC: Non-PI Legal Matter")) tags.push("DEC: Non-PI Legal Matter");
  } else {
    const typeTag = injuryTagForCaseType(lead.case_type);
    if (typeTag && typeTag !== "T: Non-PI Legal Matter") tags.push(typeTag);
  }

  if (!notALead && !dataError) {
    const decline = declineTag(lead);
    if (decline && !tags.includes(decline)) tags.push(decline);
    if (milestoneDesired(lead) === true) tags.push("CVR DESIRED");
    const size = selectedOne(lead.callrail_tags ?? [], SIZE_TAGS);
    if (size) tags.push(size);
    if (milestoneSigned(lead)) tags.push("CVR SIGNED");
    if (lead.lead_status === "Lost" && lead.close_reason) {
      const lost = lostTag(lead.close_reason);
      if (lost) tags.push(lost);
    }
    if ((lead.callrail_tags ?? []).includes("NQ: Unresponsive") && !tags.includes(QUALIFIED_YES)) {
      tags.push("NQ: Unresponsive");
    }
  }

  return [...new Set(tags)];
}

export function returnCallTags(): string[] {
  return [QUALIFIED_NO, "NL: Return Call"];
}

function sharedPhone(lead: { phone?: string | null; phone_e164?: string | null }): boolean {
  const phone = lead.phone_e164 || lead.phone || "";
  return SHARED_LINES.has(phone) || isPracticeTestPhone(phone);
}

async function earlierLead(
  supabase: SupabaseClient,
  lead: { id: string; phone_e164?: string | null; phone?: string | null; created_at?: string | null; callrail_call_id?: string | null },
): Promise<{ created_at: string; callrail_call_id: string | null } | null> {
  if (!lead.phone_e164 || sharedPhone(lead) || !lead.created_at) return null;
  const { data, error } = await supabase
    .from("leads")
    .select("id, created_at, callrail_call_id")
    .eq("phone_e164", lead.phone_e164)
    .neq("id", lead.id)
    .lt("created_at", lead.created_at)
    .order("created_at", { ascending: true })
    .limit(8);
  if (error) throw new Error(error.message);
  const created = new Date(lead.created_at).getTime();
  for (const row of data ?? []) {
    const earlierAt = new Date(String(row.created_at)).getTime();
    if (!Number.isFinite(earlierAt) || created - earlierAt > RETURN_CALL_WINDOW_MS) continue;
    const earlierCall = canonicalCallrailId(row.callrail_call_id as string | null);
    const thisCall = canonicalCallrailId(lead.callrail_call_id);
    if (earlierCall && thisCall && earlierCall === thisCall) continue;
    return { created_at: String(row.created_at), callrail_call_id: earlierCall };
  }
  return null;
}

async function alreadySynced(supabase: SupabaseClient, callId: string, tags: string[]): Promise<boolean> {
  const { data, error } = await supabase.from("callrail_tag_sync").select("fingerprint").eq("call_id", callId).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.fingerprint === fingerprint(tags);
}

async function remember(supabase: SupabaseClient, callId: string, leadId: string | null, tags: string[], kind: "lead" | "return") {
  const { error } = await supabase.from("callrail_tag_sync").upsert({
    call_id: callId,
    lead_id: leadId,
    tags,
    fingerprint: fingerprint(tags),
    kind,
    synced_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

async function writeCall(supabase: SupabaseClient, callId: string, leadId: string | null, tags: string[], kind: "lead" | "return"): Promise<boolean> {
  const id = canonicalCallrailId(callId);
  if (!id) return false;
  if (await alreadySynced(supabase, id, tags)) return false;
  await pushCallrailTags(id, tags, MANAGED);
  await remember(supabase, id, leadId, tags, kind);
  return true;
}

/** 10:30 PM through 11:50 PM Chicago, so the day's edits are in before tags are written. */
export function inCallrailTagWindow(now = new Date()): boolean {
  const parts = chicagoParts(now);
  const minute = parts.hour * 60 + parts.minute;
  return minute >= 22 * 60 + 30 && minute < 23 * 60 + 50;
}

async function takeLock(supabase: SupabaseClient): Promise<boolean> {
  const now = new Date();
  const until = new Date(now.getTime() + 4 * 60_000).toISOString();
  const { data, error } = await supabase
    .from("callrail_tag_state")
    .update({ locked_until: until })
    .eq("id", "nightly")
    .or(`locked_until.is.null,locked_until.lt.${now.toISOString()}`)
    .select("id");
  if (error) throw new Error(error.message);
  return Boolean(data?.length);
}

async function releaseLock(supabase: SupabaseClient) {
  await supabase.from("callrail_tag_state").update({ locked_until: null }).eq("id", "nightly");
}

async function syncLeadCalls(supabase: SupabaseClient, limit: number): Promise<{ checked: number; written: number; failed: number }> {
  let checked = 0;
  let written = 0;
  let failed = 0;
  for (let offset = 0; offset < 4000 && written < limit; offset += 200) {
    const { data, error } = await supabase
      .from("leads")
      .select(LEAD_COLUMNS)
      .not("callrail_call_id", "is", null)
      .order("updated_at", { ascending: false })
      .range(offset, offset + 199);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as TagLead[];
    if (!rows.length) break;
    for (const lead of rows) {
      if (written >= limit) break;
      const callId = canonicalCallrailId(lead.callrail_call_id);
      if (!callId) continue;
      checked += 1;
      try {
        const returning = await earlierLead(supabase, lead);
        const tags = returning ? returnCallTags() : tagsForLead(lead);
        if (await writeCall(supabase, callId, lead.id, tags, returning ? "return" : "lead")) written += 1;
      } catch (err) {
        failed += 1;
        console.error("CallRail tags were not updated", lead.id, err instanceof Error ? err.message : err);
      }
    }
    if (rows.length < 200) break;
  }
  return { checked, written, failed };
}

async function syncReturnCalls(supabase: SupabaseClient, limit: number): Promise<{ checked: number; written: number; failed: number }> {
  const calls = await listRecentInboundCalls(2);
  let checked = 0;
  let written = 0;
  let failed = 0;
  for (const call of calls) {
    if (written >= limit) break;
    const tail = phoneTail(call.phone);
    if (tail.length < 10 || SHARED_LINES.has(call.phone) || isPracticeTestPhone(call.phone)) continue;
    const { data, error } = await supabase
      .from("leads")
      .select(LEAD_COLUMNS)
      .eq("phone_e164", call.phone.startsWith("+") ? call.phone : `+1${tail}`)
      .order("created_at", { ascending: true })
      .limit(20);
    if (error) throw new Error(error.message);
    const leads = (data ?? []) as TagLead[];
    if (!leads.length) continue;
    const started = new Date(call.startedAt).getTime();
    if (!Number.isFinite(started)) continue;
    const first = leads[0];
    const firstAt = new Date(String(first.created_at ?? "")).getTime();
    const firstCall = canonicalCallrailId(first.callrail_call_id);
    const isOriginal = firstCall === call.id
      || (firstCall == null && Number.isFinite(firstAt) && Math.abs(started - firstAt) <= 15 * 60_000);
    checked += 1;
    try {
      if (
        !isOriginal &&
        Number.isFinite(firstAt) &&
        started >= firstAt - 15 * 60_000 &&
        started - firstAt <= RETURN_CALL_WINDOW_MS
      ) {
        if (await writeCall(supabase, call.id, first.id, returnCallTags(), "return")) written += 1;
        continue;
      }
      if (isOriginal) continue;
      const owner =
        leads.find((lead) => canonicalCallrailId(lead.callrail_call_id) === call.id) ??
        [...leads].reverse().find((lead) => {
          const created = new Date(String(lead.created_at ?? "")).getTime();
          return Number.isFinite(created) && created <= started + 15 * 60_000;
        });
      if (!owner || (await earlierLead(supabase, owner))) continue;
      if (await writeCall(supabase, call.id, owner.id, tagsForLead(owner), "lead")) written += 1;
    } catch (err) {
      failed += 1;
      console.error("CallRail return-call tags were not updated", call.id, err instanceof Error ? err.message : err);
    }
  }
  return { checked, written, failed };
}

export async function syncCallrailTagsNightly(supabase: SupabaseClient): Promise<{
  skipped?: string;
  leads?: { checked: number; written: number; failed: number };
  returns?: { checked: number; written: number; failed: number };
}> {
  if (!callrailConfigured()) return { skipped: "CallRail is not configured." };
  if (!inCallrailTagWindow()) return { skipped: "Outside the evening tag window." };
  if (!(await takeLock(supabase))) return { skipped: "Another tag sync is running." };
  try {
    const leads = await syncLeadCalls(supabase, 30);
    const returns = await syncReturnCalls(supabase, 20);
    return { leads, returns };
  } finally {
    await releaseLock(supabase);
  }
}
