import type { SupabaseClient } from "@supabase/supabase-js";
import {
  callrailConfigured,
  callrailInteractionKind,
  callrailTagNameMap,
  canonicalCallrailId,
  ensureCallrailTags,
  fingerprintCallrailTags,
  listCallsForPhone,
  listFormSubmissionsForPhone,
  listRecentFormSubmissions,
  listRecentInboundCalls,
  clearCallrailQualification,
  pushCallrailTags,
  resolveExistingCallrailTags,
  setCallrailQualification,
  type CallrailQualification,
} from "./callrail";
import { DATA_ERROR_CLASS, DATA_ERROR_TAG, EXCLUDED_CALLER_CLASSES, NON_LEAD_TAG, type ExcludedCallerClass } from "./caller-class";
import { milestoneDesired, milestoneQualified, milestoneSigned } from "./desired";
import { isLostLeadReason, LOST_LEAD_REASONS } from "./funnel";
import { isPiCaseType, officialCaseType } from "./leads";
import { phoneTail, toE164 } from "./phone";
import { isPracticeTestPhone } from "./test-phone";
import { chicagoDay, chicagoParts } from "./time";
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
/** Intake Manager often creates the lead when the call ends. A long first call can start hours earlier. */
const ORIGINAL_CALL_LOOKBACK_MS = 6 * 60 * 60 * 1000;
const ORIGINAL_CALL_AFTER_MS = 15 * 60 * 1000;
/** A website form can sit in CallRail well before Slack creates the Intake Manager lead. */
const FORM_ORIGINAL_WINDOW_MS = 24 * 60 * 60 * 1000;
/** CallRail history before this Chicago day stays manual. The evening sync never rewrites it. */
export const CALLRAIL_SYNC_START_DAY = "2026-12-15";
const CALLRAIL_SYNC_START_ISO = "2026-12-15T06:00:00.000Z";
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
  email?: string | null;
  callrail_call_id?: string | null;
  qualified?: boolean | null;
  desired_case?: boolean | null;
  desired_source?: string | null;
  signed_case?: boolean | null;
  lead_status?: string | null;
  close_reason?: string | null;
  caller_class?: string | null;
  close_suggestion?: string | null;
  arrival?: string | null;
  priority?: boolean | null;
  case_type?: string | null;
  decline_reason?: string | null;
  callrail_tags?: string[] | null;
  agreement_status?: string | null;
  agreement_sent_at?: string | null;
  lead_date?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

const LEAD_COLUMNS =
  "id, phone, phone_e164, email, callrail_call_id, qualified, desired_case, desired_source, signed_case, lead_status, close_reason, caller_class, close_suggestion, arrival, priority, case_type, decline_reason, callrail_tags, agreement_status, agreement_sent_at, lead_date, created_at, updated_at";

/** Leads and CallRail interactions before 12/15/2026 are locked for automated tagging. */
export function callrailSyncEligibleDay(value: string | null | undefined): boolean {
  if (!value) return false;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim().slice(0, 10) : chicagoDay(value);
  return day >= CALLRAIL_SYNC_START_DAY;
}

function leadSyncEligible(lead: { lead_date?: string | null; created_at?: string | null }): boolean {
  if (lead.lead_date && /^\d{4}-\d{2}-\d{2}$/.test(lead.lead_date)) return callrailSyncEligibleDay(lead.lead_date);
  return callrailSyncEligibleDay(lead.created_at);
}

function lostTag(reason: string): string | null {
  if (!isLostLeadReason(reason)) return null;
  return `L: ${LOST_LEAD_REASONS[reason]}`;
}

/** True Non-PI matter — not a PI case that was only referred under a non-PI practice area. */
function isNonPiMatter(lead: TagLead): boolean {
  const caseType = officialCaseType(lead.case_type);
  if (caseType === "Non-PI Legal Matter") return true;
  if (isPiCaseType(lead.case_type)) return false;
  return lead.caller_class === "non_pi";
}

function declineTag(lead: TagLead): string | null {
  if (isNonPiMatter(lead)) return "DEC: Non-PI Legal Matter";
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
    // Non-leads are only Qualified NO + NL reason — never T:/DEC:/CVR even if case type was filled first.
    tags.push(QUALIFIED_NO);
    const reason = NON_LEAD_TAG[lead.caller_class as ExcludedCallerClass];
    if (reason) tags.push(reason);
    return [...new Set(tags)];
  }
  if (dataError) {
    tags.push(QUALIFIED_NO, DATA_ERROR_TAG);
    return [...new Set(tags)];
  }

  const qualified = milestoneQualified(lead);
  if (qualified === true) tags.push(QUALIFIED_YES);
  if (qualified === false) tags.push(QUALIFIED_NO);

  if (isNonPiMatter(lead)) {
    if (!tags.includes("DEC: Non-PI Legal Matter")) tags.push("DEC: Non-PI Legal Matter");
  } else {
    const typeTag = injuryTagForCaseType(lead.case_type);
    if (typeTag && typeTag !== "T: Non-PI Legal Matter") tags.push(typeTag);
  }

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

  return [...new Set(tags)];
}

export function returnCallTags(): string[] {
  return [QUALIFIED_NO, "NL: Return Call"];
}

export function existingClientTags(): string[] {
  return [QUALIFIED_NO, "NL: Existing Client"];
}

/** Signed, promoted, or explicitly parked as an existing client — callbacks get Existing Client tags. */
export function isExistingClientLead(lead: TagLead): boolean {
  if (lead.caller_class === "existing_client") return true;
  if (lead.signed_case) return true;
  const status = String(lead.lead_status ?? "");
  return status === "Signed" || status === "Promoted";
}

/** A classified non-lead keeps its own CallRail reason on later calls. Return-call and existing-client classes stay on their own paths. */
function classifiedNonLead(lead: TagLead): boolean {
  if (isExistingClientLead(lead)) return false;
  if (lead.caller_class === "return_call" || lead.caller_class === "existing_client") return false;
  if (lead.close_reason === "not_a_lead") return true;
  return EXCLUDED_CALLER_CLASSES.includes(lead.caller_class as ExcludedCallerClass);
}

/** A newer intake lead keeps its own call. A classified non-lead does not count as that intake. */
function newerIntakeOwnsCall(leads: readonly TagLead[], call: TimedCall, started: number): boolean {
  return leads.some((lead) => {
    if (classifiedNonLead(lead) || isExistingClientLead(lead) || suggestedNonLead(lead)) return false;
    if (canonicalCallrailId(lead.callrail_call_id) === call.id) return true;
    const created = new Date(String(lead.created_at ?? "")).getTime();
    if (!Number.isFinite(created)) return false;
    return started >= created - ORIGINAL_CALL_LOOKBACK_MS && started - created <= RETURN_CALL_WINDOW_MS;
  });
}

/** An untouched lead Quo Router suggested closing as not a lead. Any staff decision takes it out. */
function suggestedNonLead(lead: TagLead): boolean {
  if (lead.close_suggestion !== "not_a_lead" || lead.caller_class) return false;
  if (lead.lead_status !== "New" || lead.arrival === "manual" || lead.priority) return false;
  if (isExistingClientLead(lead) || lead.agreement_sent_at) return false;
  return tagsForLead(lead).length === 0;
}

const CALL_CLASSES = new Set<string>(["insurance", "vendor", "spam", "employment", "other_law_office", "wrong_number"]);

type ClassifiedCall = { phone: string; at: number; exact: boolean; callerClass: ExcludedCallerClass };

/** Non-lead classes Quo Router saved on each inbound call. */
async function loadClassifiedCalls(supabase: SupabaseClient, calls: readonly TimedCall[]): Promise<ClassifiedCall[]> {
  const times = calls.map((call) => Date.parse(call.startedAt)).filter(Number.isFinite);
  if (!times.length) return [];
  const since = new Date(Math.min(...times) - 60 * 60_000).toISOString();
  const found: ClassifiedCall[] = [];
  for (let offset = 0; offset < 5000; offset += 1000) {
    const { data, error } = await supabase
      .from("intake_interactions")
      .select("phone_e164, occurred_at, data")
      .in("type", ["call", "sona_call"])
      .eq("direction", "inbound")
      .gte("occurred_at", since)
      .not("data->>caller_class", "is", null)
      .order("occurred_at", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { phone_e164: string | null; occurred_at: string; data: Record<string, unknown> | null }[];
    for (const row of rows) {
      const callerClass = String(row.data?.caller_class ?? "");
      if (!row.phone_e164 || !CALL_CLASSES.has(callerClass)) continue;
      const started = Date.parse(String(row.data?.started_at ?? ""));
      const seconds = Number(row.data?.duration_seconds ?? 0) || 0;
      const exact = Number.isFinite(started);
      const at = exact ? started : Date.parse(row.occurred_at) - seconds * 1000;
      if (Number.isFinite(at)) found.push({ phone: row.phone_e164, at, exact, callerClass: callerClass as ExcludedCallerClass });
    }
    if (rows.length < 1000) break;
  }
  return found;
}

/** The class of the Quo call that is this same CallRail call. */
export function classForCall(call: TimedCall, phoneE164: string, calls: readonly TimedCall[], classified: readonly ClassifiedCall[]): ExcludedCallerClass | null {
  const started = Date.parse(call.startedAt);
  const siblings = calls.filter((other) => phoneKey(other.phone) === phoneE164).map((other) => Date.parse(other.startedAt));
  let best: ClassifiedCall | null = null;
  for (const item of classified) {
    if (item.phone !== phoneE164) continue;
    const gap = item.at - started;
    const fits = item.exact ? Math.abs(gap) <= 5 * 60_000 : gap >= -5 * 60_000 && gap <= 15 * 60_000;
    if (!fits) continue;
    // A redial a few minutes later must not borrow this call's class.
    if (siblings.some((other) => Math.abs(item.at - other) < Math.abs(gap))) continue;
    if (!best || Math.abs(gap) < Math.abs(best.at - started)) best = item;
  }
  return best?.callerClass ?? null;
}

/** Staff's own non-lead choice wins over the class Quo Router gave this call. */
async function tagsForNonLeadCall(supabase: SupabaseClient, lead: TagLead, ownClass: ExcludedCallerClass | null): Promise<string[]> {
  if (!ownClass) return tagsForLead(lead);
  if (!classifiedNonLead(lead) || lead.caller_class === ownClass) return classTags(ownClass);
  const { data, error } = await supabase
    .from("lead_events")
    .select("actor, payload")
    .eq("lead_id", lead.id)
    .eq("event_type", "not_a_lead")
    .like("actor", "%@%")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const chosen = (data?.[0]?.payload as { caller_class?: string } | null)?.caller_class;
  if (chosen && chosen === lead.caller_class) return tagsForLead(lead);
  return classTags(ownClass);
}

function classTags(callerClass: ExcludedCallerClass): string[] {
  return [QUALIFIED_NO, NON_LEAD_TAG[callerClass]];
}

/** Qualified Yes is thumbs up. Qualified No is thumbs down. */
export function qualificationForTags(tags: string[]): CallrailQualification | null {
  if (tags.includes(QUALIFIED_YES)) return "good_lead";
  if (tags.includes(QUALIFIED_NO)) return "not_a_lead";
  return null;
}

function sharedPhone(lead: { phone?: string | null; phone_e164?: string | null }): boolean {
  const phone = lead.phone_e164 || lead.phone || "";
  return SHARED_LINES.has(phone) || isPracticeTestPhone(phone);
}

async function earlierLead(
  supabase: SupabaseClient,
  lead: { id: string; phone_e164?: string | null; phone?: string | null; created_at?: string | null; callrail_call_id?: string | null },
): Promise<TagLead | null> {
  if (!lead.phone_e164 || sharedPhone(lead) || !lead.created_at) return null;
  const { data, error } = await supabase
    .from("leads")
    .select(LEAD_COLUMNS)
    .eq("phone_e164", lead.phone_e164)
    .neq("id", lead.id)
    .lt("created_at", lead.created_at)
    .order("created_at", { ascending: true })
    .limit(8);
  if (error) throw new Error(error.message);
  const created = new Date(lead.created_at).getTime();
  for (const row of data ?? []) {
    const earlier = row as TagLead;
    const earlierAt = new Date(String(earlier.created_at)).getTime();
    if (!Number.isFinite(earlierAt) || created - earlierAt > RETURN_CALL_WINDOW_MS) continue;
    const earlierCall = canonicalCallrailId(earlier.callrail_call_id);
    const thisCall = canonicalCallrailId(lead.callrail_call_id);
    if (earlierCall && thisCall && earlierCall === thisCall) continue;
    return earlier;
  }
  return null;
}

type SyncRow = {
  tags: string[] | null;
  fingerprint: string | null;
  kind: string | null;
  qualification: string | null;
  synced_at: string | null;
};

async function loadSync(supabase: SupabaseClient, callId: string): Promise<SyncRow | null> {
  const { data, error } = await supabase
    .from("callrail_tag_sync")
    .select("tags, fingerprint, kind, qualification, synced_at")
    .eq("call_id", callId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SyncRow | null) ?? null;
}

async function remember(
  supabase: SupabaseClient,
  callId: string,
  leadId: string | null,
  tags: string[],
  kind: "lead" | "return" | "user",
  qualification: CallrailQualification | null,
) {
  const { error } = await supabase.from("callrail_tag_sync").upsert({
    call_id: callId,
    lead_id: leadId,
    tags,
    fingerprint: fingerprintCallrailTags(tags),
    kind,
    qualification,
    synced_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

function dayOffset(iso: string, days: number): string {
  const date = new Date(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The same thumbs go on every call and form for this lead, including later ones in the return window. */
async function applyQualificationToLeadInteractions(
  supabase: SupabaseClient,
  lead: { phone?: string | null; phone_e164?: string | null; created_at?: string | null },
  leadId: string | null,
  qualification: CallrailQualification,
  catalog: Map<string, string>,
) {
  const phone = lead.phone_e164 || lead.phone || "";
  if (!phone || !lead.created_at || sharedPhone(lead)) return;
  const started = new Date(lead.created_at).getTime();
  if (!Number.isFinite(started)) return;
  const startDate = dayOffset(lead.created_at, -1);
  const endDate = dayOffset(lead.created_at, 22);
  const [calls, forms] = await Promise.all([
    listCallsForPhone(phone, startDate, endDate),
    listFormSubmissionsForPhone(phone, startDate, endDate),
  ]);
  let applied = 0;
  for (const item of [...calls, ...forms]) {
    if (applied >= 30) break;
    if (!callrailSyncEligibleDay(item.startedAt)) continue;
    const at = new Date(item.startedAt).getTime();
    if (!Number.isFinite(at)) continue;
    if (at < started - ORIGINAL_CALL_LOOKBACK_MS) continue;
    if (at - started > RETURN_CALL_WINDOW_MS) continue;
    const id = canonicalCallrailId(item.id);
    if (!id) continue;
    const prior = await loadSync(supabase, id);
    if (prior?.kind === "user" || prior?.kind === "return") continue;
    const lastQual =
      prior?.qualification === "good_lead" || prior?.qualification === "not_a_lead"
        ? prior.qualification
        : null;
    const result = await setCallrailQualification(id, qualification, lastQual, {
      correctOwnWrite: qualification === "not_a_lead",
    });
    if (result === "user_locked") {
      await remember(supabase, id, leadId, prior?.tags ?? [], "user", null);
      continue;
    }
    if (result === "written") {
      const tags = resolveExistingCallrailTags(prior?.tags ?? [], catalog);
      await remember(supabase, id, leadId, tags, prior?.kind === "return" ? "return" : "lead", qualification);
      applied += 1;
    }
  }
}

async function writeInteraction(
  supabase: SupabaseClient,
  interactionId: string,
  leadId: string | null,
  tags: string[],
  kind: "lead" | "return",
  qualification: CallrailQualification | null,
  fanout?: { phone?: string | null; phone_e164?: string | null; created_at?: string | null } | null,
  startedAt?: string | null,
  catalog?: Map<string, string>,
  options: { allowQualDowngrade?: boolean } = {},
): Promise<boolean> {
  const id = canonicalCallrailId(interactionId);
  if (!id || !callrailInteractionKind(id)) return false;
  if (startedAt && !callrailSyncEligibleDay(startedAt)) return false;
  const names = catalog ?? (await ensureCallrailTags(MANAGED));
  const desired = resolveExistingCallrailTags(tags, names);
  const prior = await loadSync(supabase, id);
  // A person changing tags in CallRail stays the source of truth.
  if (prior?.kind === "user") return false;
  const lastQual =
    prior?.qualification === "good_lead" || prior?.qualification === "not_a_lead" ? prior.qualification : null;
  const sameTags = prior && fingerprintCallrailTags(prior.tags ?? []) === fingerprintCallrailTags(desired);
  const sameQual = (prior?.qualification ?? null) === qualification;
  // Calls synced before this fix could be stored as thumbs up while CallRail still
  // showed previously_marked_good_lead, which has no thumbs on that call.
  const recheckThumbs =
    qualification === "good_lead" &&
    Boolean(prior?.synced_at) &&
    String(prior?.synced_at) < "2026-12-19T16:00:00.000Z";
  if (prior && (prior.kind === "lead" || prior.kind === "return") && sameTags && sameQual && !recheckThumbs) return false;

  const lastWritten = prior && (prior.kind === "lead" || prior.kind === "return") ? (prior.tags ?? []) : null;
  const tagResult = await pushCallrailTags(id, tags, MANAGED, names, lastWritten);
  if (tagResult === "user_locked") {
    await remember(supabase, id, leadId, desired, "user", null);
    return false;
  }

  let nextQual = qualification;
  if (qualification) {
    const qualResult = await setCallrailQualification(id, qualification, lastQual, {
      allowDowngrade: options.allowQualDowngrade,
      correctOwnWrite: kind === "lead" && qualification === "not_a_lead",
    });
    if (qualResult === "user_locked") {
      await remember(supabase, id, leadId, desired, "user", null);
      return false;
    }
    if (qualResult === "preserved_up") nextQual = "good_lead";
    const fanoutQual = nextQual ?? qualification;
    if (fanout && fanoutQual) {
      await applyQualificationToLeadInteractions(supabase, fanout, leadId, fanoutQual, names);
    }
  } else if (lastQual) {
    const cleared = await clearCallrailQualification(id, lastQual);
    if (cleared === "user_locked") {
      await remember(supabase, id, leadId, desired, "user", null);
      return false;
    }
    nextQual = cleared === "written" || cleared === "unchanged" ? null : lastQual;
  } else {
    nextQual = null;
  }

  await remember(supabase, id, leadId, desired, kind, nextQual);
  return tagResult === "written" || Boolean(qualification);
}

/** 2:00 PM and 10:00 PM Chicago, with the same 80-minute catch-up the evening run used. */
export function inCallrailTagWindow(now = new Date()): boolean {
  const parts = chicagoParts(now);
  const minute = parts.hour * 60 + parts.minute;
  const afternoon = minute >= 14 * 60 && minute < 15 * 60 + 20;
  const night = minute >= 22 * 60 && minute < 23 * 60 + 20;
  return afternoon || night;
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

type TimedCall = { id: string; phone: string; startedAt: string; durationSeconds?: number | null };

function phoneKey(phone: string): string {
  const e164 = toE164(phone);
  if (e164) return e164;
  const tail = phoneTail(phone);
  return tail.length >= 10 ? `+1${tail}` : phone;
}

/**
 * The intake call for this lead is the first call in the episode. A burst of short
 * redials can all end before the lead row exists, so the last hangup is a return,
 * not the original. A later callback stays outside the short window after creation.
 */
function originalCallInEpisode(
  calls: readonly TimedCall[],
  phoneE164: string,
  leadCreatedAt: string | null | undefined,
): TimedCall | null {
  if (!leadCreatedAt) return null;
  const created = new Date(leadCreatedAt).getTime();
  if (!Number.isFinite(created)) return null;
  const siblings = calls
    .filter((call) => phoneKey(call.phone) === phoneE164)
    .filter((call) => callrailSyncEligibleDay(call.startedAt))
    .filter((call) => {
      const at = new Date(call.startedAt).getTime();
      if (!Number.isFinite(at)) return false;
      if (at < created - ORIGINAL_CALL_LOOKBACK_MS) return false;
      if (at > created + ORIGINAL_CALL_AFTER_MS) return false;
      return true;
    })
    .sort((a, b) => {
      const left = new Date(a.startedAt).getTime();
      const right = new Date(b.startedAt).getTime();
      if (left !== right) return left - right;
      return a.id.localeCompare(b.id);
    });
  return siblings[0] ?? null;
}

/** A later open lead owns this call when the call falls in that lead's intake window. */
function callBelongsToOpenLead(leads: readonly TagLead[], call: TimedCall, started: number): boolean {
  return leads.some((lead) => {
    if (isExistingClientLead(lead)) return false;
    if (canonicalCallrailId(lead.callrail_call_id) === call.id) return true;
    const created = new Date(String(lead.created_at ?? "")).getTime();
    if (!Number.isFinite(created)) return false;
    return started >= created - ORIGINAL_CALL_LOOKBACK_MS && started - created <= RETURN_CALL_WINDOW_MS;
  });
}

function isOriginalCallOf(lead: TagLead, call: TimedCall, calls: readonly TimedCall[], phoneE164: string): boolean {
  const original = originalCallInEpisode(calls, phoneE164, lead.created_at);
  if (original?.id === call.id) return true;
  return canonicalCallrailId(lead.callrail_call_id) === call.id;
}

function callStartedAfterLead(call: TimedCall | undefined, leadCreatedAt: string | null | undefined): boolean {
  if (!call || !leadCreatedAt) return false;
  const started = new Date(call.startedAt).getTime();
  const created = new Date(leadCreatedAt).getTime();
  return Number.isFinite(started) && Number.isFinite(created) && started > created + ORIGINAL_CALL_AFTER_MS;
}

async function linkOriginalCall(supabase: SupabaseClient, lead: TagLead, callId: string) {
  const current = canonicalCallrailId(lead.callrail_call_id);
  if (!callId || current === callId) return;
  const { error } = await supabase.from("leads").update({ callrail_call_id: callId }).eq("id", lead.id);
  if (!error) lead.callrail_call_id = callId;
}

async function resolveOriginalCall(
  lead: TagLead,
  recentCalls: readonly TimedCall[],
): Promise<TimedCall | null> {
  const phone = lead.phone_e164 || lead.phone || "";
  const key = phoneKey(phone);
  if (!phone || !key || sharedPhone(lead)) return null;
  const fromRecent = originalCallInEpisode(recentCalls, key, lead.created_at);
  if (fromRecent) return fromRecent;
  const linkedId = canonicalCallrailId(lead.callrail_call_id);
  const linked = recentCalls.find((call) => call.id === linkedId);
  if (!callStartedAfterLead(linked, lead.created_at) || !lead.created_at) return null;
  const around = await listCallsForPhone(phone, dayOffset(lead.created_at, -1), dayOffset(lead.created_at, 2));
  return originalCallInEpisode(around, key, lead.created_at);
}

async function syncLeadCalls(
  supabase: SupabaseClient,
  limit: number,
  catalog: Map<string, string>,
  recentCalls: readonly TimedCall[],
  classified: readonly ClassifiedCall[] = [],
): Promise<{ checked: number; written: number; failed: number }> {
  let checked = 0;
  let written = 0;
  let failed = 0;
  for (let offset = 0; offset < 4000 && written < limit; offset += 200) {
    const { data, error } = await supabase
      .from("leads")
      .select(LEAD_COLUMNS)
      .not("callrail_call_id", "is", null)
      .gte("created_at", CALLRAIL_SYNC_START_ISO)
      .order("updated_at", { ascending: false })
      .range(offset, offset + 199);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as TagLead[];
    if (!rows.length) break;
    for (const lead of rows) {
      if (written >= limit) break;
      if (!leadSyncEligible(lead)) continue;
      const linkedId = canonicalCallrailId(lead.callrail_call_id);
      const interactionKind = callrailInteractionKind(linkedId);
      if (!linkedId || !interactionKind) continue;
      checked += 1;
      try {
        const returning = await earlierLead(supabase, lead);
        const original = returning ? null : await resolveOriginalCall(lead, recentCalls);
        const targetId = original?.id ?? linkedId;
        if (original) await linkOriginalCall(supabase, lead, original.id);
        // Lead qualification tags stay on the intake call. A hangup or callback is a return.
        const ownClass = !returning && original && (classifiedNonLead(lead) || suggestedNonLead(lead))
          ? classForCall(original, phoneKey(original.phone), recentCalls, classified)
          : null;
        if (!returning && !ownClass && suggestedNonLead(lead)) {
          // Keep a class written while this call was still in the recent list.
          const prior = await loadSync(supabase, targetId);
          if (prior?.kind === "lead" && (prior.tags ?? []).some((tag) => Object.values(NON_LEAD_TAG).includes(tag))) continue;
        }
        const tags = returning ? returnCallTags() : await tagsForNonLeadCall(supabase, lead, ownClass);
        const qualification = returning ? "not_a_lead" : qualificationForTags(tags);
        if (
          await writeInteraction(
            supabase,
            targetId,
            lead.id,
            tags,
            returning ? "return" : "lead",
            qualification,
            returning || ownClass ? null : lead,
            original?.startedAt ?? lead.created_at,
            catalog,
            returning ? { allowQualDowngrade: true } : {},
          )
        ) {
          written += 1;
        }
        if (!returning && linkedId !== targetId && callrailInteractionKind(linkedId) === "call") {
          const linked = recentCalls.find((call) => call.id === linkedId);
          const followClass = linked && (classifiedNonLead(lead) || suggestedNonLead(lead))
            ? classForCall(linked, phoneKey(linked.phone), recentCalls, classified)
            : null;
          const followUp = isExistingClientLead(lead)
            ? existingClientTags()
            : followClass || classifiedNonLead(lead) ? await tagsForNonLeadCall(supabase, lead, followClass) : returnCallTags();
          if (
            await writeInteraction(
              supabase,
              linkedId,
              lead.id,
              followUp,
              "return",
              "not_a_lead",
              null,
              linked?.startedAt ?? lead.created_at,
              catalog,
              { allowQualDowngrade: true },
            )
          ) {
            written += 1;
          }
        }
      } catch (err) {
        failed += 1;
        console.error("CallRail tags were not updated", lead.id, err instanceof Error ? err.message : err);
      }
    }
    if (rows.length < 200) break;
  }
  return { checked, written, failed };
}

async function syncReturnCalls(
  supabase: SupabaseClient,
  limit: number,
  catalog: Map<string, string>,
  calls: readonly TimedCall[],
  classified: readonly ClassifiedCall[] = [],
): Promise<{ checked: number; written: number; failed: number }> {
  let checked = 0;
  let written = 0;
  let failed = 0;
  for (const call of calls) {
    if (written >= limit) break;
    if (!callrailSyncEligibleDay(call.startedAt)) continue;
    const tail = phoneTail(call.phone);
    const phoneE164 = toE164(call.phone) || (tail.length >= 10 ? `+1${tail}` : "");
    if (tail.length < 10 || !phoneE164 || SHARED_LINES.has(phoneE164) || isPracticeTestPhone(phoneE164)) continue;
    const { data, error } = await supabase
      .from("leads")
      .select(LEAD_COLUMNS)
      .eq("phone_e164", phoneE164)
      .order("created_at", { ascending: true })
      .limit(20);
    if (error) throw new Error(error.message);
    const leads = (data ?? []) as TagLead[];
    const ownClass = classForCall(call, phoneE164, calls, classified);
    if (!leads.length) {
      if (!ownClass) continue;
      checked += 1;
      try {
        if (await writeInteraction(supabase, call.id, null, classTags(ownClass), "return", "not_a_lead", null, call.startedAt, catalog, { allowQualDowngrade: true })) {
          written += 1;
        }
      } catch (err) {
        failed += 1;
        console.error("CallRail non-lead tags were not updated", call.id, err instanceof Error ? err.message : err);
      }
      continue;
    }
    const started = new Date(call.startedAt).getTime();
    if (!Number.isFinite(started)) continue;
    const first = leads[0];
    const firstAt = new Date(String(first.created_at ?? "")).getTime();
    const firstCall = canonicalCallrailId(first.callrail_call_id);
    const timedOriginal = originalCallInEpisode(calls, phoneE164, first.created_at);
    // The intake call is the first call in the episode. A stored id can point at a later
    // callback, and a long first call can start well before the lead row.
    const originalId =
      timedOriginal?.id ?? (firstCall && callrailInteractionKind(firstCall) === "call" ? firstCall : null);
    const inEpisode =
      Number.isFinite(firstAt) &&
      started >= firstAt - ORIGINAL_CALL_LOOKBACK_MS &&
      started - firstAt <= RETURN_CALL_WINDOW_MS;
    const isOriginal = originalId != null ? call.id === originalId : inEpisode && Math.abs(started - firstAt) <= 15 * 60_000;
    const returning = inEpisode && !isOriginal;
    const existing = [...leads].reverse().find((lead) => isExistingClientLead(lead)) ?? null;
    checked += 1;
    try {
      // A signed or promoted client can call months later. That callback still gets
      // NL: Existing Client. The 21-day return window and the old lead date do not apply.
      // The client's original intake call keeps the lead tags. A newer open lead keeps its own call.
      if (
        existing &&
        !isOriginalCallOf(existing, call, calls, phoneE164) &&
        !callBelongsToOpenLead(leads, call, started)
      ) {
        const existingAt = new Date(String(existing.created_at ?? "")).getTime();
        const afterExisting = !Number.isFinite(existingAt) || started >= existingAt - ORIGINAL_CALL_LOOKBACK_MS;
        if (afterExisting) {
          if (
            await writeInteraction(
              supabase,
              call.id,
              existing.id,
              existingClientTags(),
              "return",
              "not_a_lead",
              null,
              call.startedAt,
              catalog,
              { allowQualDowngrade: true },
            )
          ) {
            written += 1;
          }
          continue;
        }
      }
      // A provider, insurer, vendor, or other classified non-lead can call again
      // months later. That new call still gets Qualified NO and the lead's NL reason.
      // The old lead date does not lock a call that is itself on or after the sync start.
      const nonLead = [...leads].reverse().find((lead) => classifiedNonLead(lead)) ?? null;
      const suggested = ownClass ? [...leads].reverse().find((lead) => suggestedNonLead(lead)) ?? null : null;
      const parked = nonLead ?? suggested;
      if (parked && !newerIntakeOwnsCall(leads, call, started)) {
        const nonLeadAt = new Date(String(parked.created_at ?? "")).getTime();
        if (!Number.isFinite(nonLeadAt) || started >= nonLeadAt - ORIGINAL_CALL_LOOKBACK_MS) {
          const tags = await tagsForNonLeadCall(supabase, parked, ownClass);
          const ownOriginal = isOriginalCallOf(parked, call, calls, phoneE164) && leadSyncEligible(parked);
          if (ownOriginal && !parked.callrail_call_id) await linkOriginalCall(supabase, parked, call.id);
          if (
            tags.length &&
            (await writeInteraction(
              supabase,
              call.id,
              parked.id,
              tags,
              ownOriginal ? "lead" : "return",
              qualificationForTags(tags),
              null,
              call.startedAt,
              catalog,
              { allowQualDowngrade: true },
            ))
          ) {
            written += 1;
          }
          continue;
        }
      }
      // Signed/promoted/existing-client callbacks: no new IM row, but the CallRail call still needs
      // NL: Existing Client. Eligible by the call day, not the old lead's lead_date.
      if (returning && existing) {
        if (
          await writeInteraction(
            supabase,
            call.id,
            existing.id,
            existingClientTags(),
            "return",
            "not_a_lead",
            null,
            call.startedAt,
            catalog,
            { allowQualDowngrade: true },
          )
        ) {
          written += 1;
        }
        continue;
      }
      if (returning) {
        if (
          await writeInteraction(
            supabase,
            call.id,
            first.id,
            returnCallTags(),
            "return",
            "not_a_lead",
            null,
            call.startedAt,
            catalog,
            { allowQualDowngrade: true },
          )
        ) {
          written += 1;
        }
        continue;
      }
      // Only the original call gets the lead's qualification tags.
      if (isOriginal) {
        if (!leadSyncEligible(first)) continue;
        if (!firstCall) {
          const { error: linkError } = await supabase
            .from("leads")
            .update({ callrail_call_id: call.id })
            .eq("id", first.id)
            .is("callrail_call_id", null);
          if (!linkError) first.callrail_call_id = call.id;
        }
        const tags = tagsForLead(first);
        if (
          await writeInteraction(
            supabase,
            call.id,
            first.id,
            tags,
            "lead",
            qualificationForTags(tags),
            first,
            call.startedAt,
            catalog,
          )
        ) {
          written += 1;
        }
        continue;
      }
      const owner =
        leads.find((lead) => canonicalCallrailId(lead.callrail_call_id) === call.id) ??
        [...leads].reverse().find((lead) => {
          const created = new Date(String(lead.created_at ?? "")).getTime();
          return Number.isFinite(created) && created <= started + 15 * 60_000;
        });
      if (!owner || !leadSyncEligible(owner) || (await earlierLead(supabase, owner))) continue;
      const ownerTags = tagsForLead(owner);
      if (
        await writeInteraction(
          supabase,
          call.id,
          owner.id,
          ownerTags,
          "lead",
          qualificationForTags(ownerTags),
          owner,
          call.startedAt,
          catalog,
        )
      ) {
        written += 1;
      }
    } catch (err) {
      failed += 1;
      console.error("CallRail return-call tags were not updated", call.id, err instanceof Error ? err.message : err);
    }
  }
  return { checked, written, failed };
}

async function syncFormSubmissions(
  supabase: SupabaseClient,
  limit: number,
  catalog: Map<string, string>,
  days = 2,
): Promise<{ checked: number; written: number; failed: number }> {
  let forms: Awaited<ReturnType<typeof listRecentFormSubmissions>>;
  try {
    forms = await listRecentFormSubmissions(days);
  } catch (err) {
    // Form Tracking off or a key without form access returns 403 — do not abort call tagging.
    console.error("CallRail form list failed", err instanceof Error ? err.message : err);
    return { checked: 0, written: 0, failed: 1 };
  }
  let checked = 0;
  let written = 0;
  let failed = 0;
  for (const form of forms) {
    if (written >= limit) break;
    if (!callrailSyncEligibleDay(form.startedAt)) continue;
    const tail = phoneTail(form.phone);
    const phoneE164 = toE164(form.phone) || (tail.length >= 10 ? `+1${tail}` : "");
    const formEmail = (form.email || "").trim().toLowerCase();
    const phoneOk =
      Boolean(phoneE164) &&
      tail.length >= 10 &&
      !SHARED_LINES.has(phoneE164) &&
      !isPracticeTestPhone(phoneE164);
    if (!phoneOk && !formEmail) continue;
    let leads: TagLead[] = [];
    if (phoneOk) {
      const { data, error } = await supabase
        .from("leads")
        .select(LEAD_COLUMNS)
        .eq("phone_e164", phoneE164)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw new Error(error.message);
      leads = (data ?? []) as TagLead[];
    }
    if (!leads.length && formEmail) {
      const { data, error } = await supabase
        .from("leads")
        .select(LEAD_COLUMNS)
        .ilike("email", formEmail)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw new Error(error.message);
      leads = (data ?? []) as TagLead[];
    }
    if (!leads.length) continue;
    const started = new Date(form.startedAt).getTime();
    if (!Number.isFinite(started)) continue;
    const eligible = leads.filter((lead) => leadSyncEligible(lead));
    const creator =
      [...eligible]
        .filter((lead) => {
          const created = new Date(String(lead.created_at ?? "")).getTime();
          return Number.isFinite(created) && Math.abs(started - created) <= FORM_ORIGINAL_WINDOW_MS;
        })
        .sort((a, b) => {
          const left = Math.abs(started - new Date(String(a.created_at ?? "")).getTime());
          const right = Math.abs(started - new Date(String(b.created_at ?? "")).getTime());
          return left - right;
        })[0] ?? null;
    const prior =
      eligible.find((lead) => {
        const created = new Date(String(lead.created_at ?? "")).getTime();
        return Number.isFinite(created) && created <= started && started - created <= RETURN_CALL_WINDOW_MS;
      }) ?? null;
    const existing = leads.find((lead) => isExistingClientLead(lead)) ?? null;
    const original = Boolean(creator && started <= new Date(String(creator.created_at ?? "")).getTime() + 3 * 60 * 60_000);
    checked += 1;
    try {
      if (original && creator) {
        const tags = tagsForLead(creator);
        if (
          await writeInteraction(
            supabase,
            form.id,
            creator.id,
            tags,
            "lead",
            qualificationForTags(tags),
            creator,
            form.startedAt,
            catalog,
          )
        ) {
          written += 1;
          if (!creator.callrail_call_id) {
            await supabase
              .from("leads")
              .update({ callrail_call_id: form.id })
              .eq("id", creator.id)
              .is("callrail_call_id", null);
          }
        }
        continue;
      }
      const owner = prior ?? creator;
      if (!owner) continue;
      const followUp = existing && isExistingClientLead(existing) ? existing : null;
      const tags = followUp ? existingClientTags() : returnCallTags();
      if (
        await writeInteraction(
          supabase,
          form.id,
          (followUp ?? owner).id,
          tags,
          "return",
          "not_a_lead",
          null,
          form.startedAt,
          catalog,
          { allowQualDowngrade: true },
        )
      ) {
        written += 1;
      }
    } catch (err) {
      failed += 1;
      console.error("CallRail form tags were not updated", form.id, err instanceof Error ? err.message : err);
    }
  }
  return { checked, written, failed };
}

/** Form leads with no CallRail id yet — look up submissions by phone and write tags. */
async function syncUnlinkedFormLeads(
  supabase: SupabaseClient,
  limit: number,
  catalog: Map<string, string>,
): Promise<{ checked: number; written: number; failed: number }> {
  const { data, error } = await supabase
    .from("leads")
    .select(LEAD_COLUMNS)
    .eq("arrival", "form")
    .is("callrail_call_id", null)
    .gte("created_at", CALLRAIL_SYNC_START_ISO)
    .order("updated_at", { ascending: false })
    .limit(80);
  if (error) throw new Error(error.message);
  let checked = 0;
  let written = 0;
  let failed = 0;
  for (const lead of (data ?? []) as TagLead[]) {
    if (written >= limit) break;
    if (!leadSyncEligible(lead)) continue;
    const phone = lead.phone_e164 || lead.phone || "";
    const email = (lead.email || "").trim().toLowerCase();
    if ((!phone || sharedPhone(lead)) && !email) continue;
    if (!lead.created_at) continue;
    checked += 1;
    try {
      const startDate = dayOffset(lead.created_at, -1);
      const endDate = dayOffset(lead.created_at, 2);
      const forms = phone && !sharedPhone(lead) ? await listFormSubmissionsForPhone(phone, startDate, endDate) : [];
      const created = new Date(lead.created_at).getTime();
      // The CallRail form is often submitted hours before Slack creates the lead.
      let match = forms.find((form) => {
        const at = new Date(form.startedAt).getTime();
        return Number.isFinite(at) && Math.abs(at - created) <= FORM_ORIGINAL_WINDOW_MS;
      });
      if (!match && email && email !== "n/a") {
        const recent = await listRecentFormSubmissions(3);
        match = recent.find((form) => {
          const at = new Date(form.startedAt).getTime();
          return form.email === email && Number.isFinite(at) && Math.abs(at - created) <= FORM_ORIGINAL_WINDOW_MS;
        });
      }
      if (!match || !callrailSyncEligibleDay(match.startedAt)) continue;
      const tags = tagsForLead(lead);
      if (
        await writeInteraction(
          supabase,
          match.id,
          lead.id,
          tags,
          "lead",
          qualificationForTags(tags),
          lead,
          match.startedAt,
          catalog,
        )
      ) {
        written += 1;
        await supabase
          .from("leads")
          .update({ callrail_call_id: match.id })
          .eq("id", lead.id)
          .is("callrail_call_id", null);
      }
    } catch (err) {
      failed += 1;
      console.error("CallRail unlinked form tags were not updated", lead.id, err instanceof Error ? err.message : err);
    }
  }
  return { checked, written, failed };
}

export async function callrailTagSyncEnabled(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.from("callrail_tag_state").select("enabled").eq("id", "nightly").maybeSingle();
  if (error) throw new Error(error.message);
  return data?.enabled === true;
}

export async function syncCallrailTagsNightly(
  supabase: SupabaseClient,
  options: { force?: boolean } = {},
): Promise<{
  skipped?: string;
  leads?: { checked: number; written: number; failed: number };
  returns?: { checked: number; written: number; failed: number };
  forms?: { checked: number; written: number; failed: number };
}> {
  if (!callrailConfigured()) return { skipped: "CallRail is not configured." };
  if (!(await callrailTagSyncEnabled(supabase))) return { skipped: "Evening CallRail tags are turned off." };
  if (!options.force && !inCallrailTagWindow()) return { skipped: "Outside the 2 PM and 10 PM tag windows." };
  if (!(await takeLock(supabase))) return { skipped: "Another tag sync is running." };
  try {
    let catalog: Map<string, string>;
    try {
      // Retired names stay in MANAGED so a write can strip them. They are not tags we ask CallRail to add.
      catalog = await ensureCallrailTags(
        MANAGED.filter(
          (name) =>
            name !== "T: Non-PI Legal Matter" &&
            name !== "DEC: No Injury / Property Damage" &&
            name !== "NQ: Spam / Robo Call" &&
            name !== "NQ: Outside Service Area" &&
            name !== "NQ: Non-PI Legal Matter",
        ),
      );
    } catch (err) {
      console.error("CallRail tag catalog ensure failed", err instanceof Error ? err.message : err);
      catalog = await callrailTagNameMap();
    }
    const leadLimit = options.force ? 50 : 30;
    const extraLimit = options.force ? 40 : 20;
    const lookbackDays = options.force ? 3 : 2;
    // Form submissions are not stored on the lead the way calls are. Look back to the
    // sync start so a form older than the call window can still be tagged.
    const formLookbackDays = Math.max(
      lookbackDays,
      Math.ceil((Date.now() - Date.parse(CALLRAIL_SYNC_START_ISO)) / 86_400_000) + 1,
    );
    let recentCalls: TimedCall[] | null = null;
    try {
      recentCalls = await listRecentInboundCalls(lookbackDays);
    } catch (err) {
      console.error("CallRail return-call list failed", err instanceof Error ? err.message : err);
    }
    let classified: ClassifiedCall[] = [];
    try {
      classified = await loadClassifiedCalls(supabase, recentCalls ?? []);
    } catch (err) {
      console.error("CallRail call classes failed to load", err instanceof Error ? err.message : err);
    }
    const leads = await syncLeadCalls(supabase, leadLimit, catalog, recentCalls ?? [], classified);
    const returns = recentCalls
      ? await syncReturnCalls(supabase, extraLimit, catalog, recentCalls, classified)
      : { checked: 0, written: 0, failed: 1 };
    const recentForms = await syncFormSubmissions(supabase, extraLimit, catalog, formLookbackDays);
    const unlinked = await syncUnlinkedFormLeads(supabase, options.force ? 20 : 10, catalog);
    const forms = {
      checked: recentForms.checked + unlinked.checked,
      written: recentForms.written + unlinked.written,
      failed: recentForms.failed + unlinked.failed,
    };
    console.info("CallRail form tag sync", forms);
    return { leads, returns, forms };
  } finally {
    await releaseLock(supabase);
  }
}
