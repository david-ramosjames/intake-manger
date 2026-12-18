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
  "id, phone, phone_e164, email, callrail_call_id, qualified, desired_case, desired_source, signed_case, lead_status, close_reason, caller_class, case_type, decline_reason, callrail_tags, agreement_status, agreement_sent_at, lead_date, created_at, updated_at";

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
};

async function loadSync(supabase: SupabaseClient, callId: string): Promise<SyncRow | null> {
  const { data, error } = await supabase
    .from("callrail_tag_sync")
    .select("tags, fingerprint, kind, qualification")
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
    if (at < started - 15 * 60_000) continue;
    if (at - started > RETURN_CALL_WINDOW_MS) continue;
    const id = canonicalCallrailId(item.id);
    if (!id) continue;
    const prior = await loadSync(supabase, id);
    if (prior?.kind === "user") continue;
    const lastQual =
      prior?.qualification === "good_lead" || prior?.qualification === "not_a_lead"
        ? prior.qualification
        : null;
    const result = await setCallrailQualification(id, qualification, lastQual);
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
  const lastQual =
    prior?.qualification === "good_lead" || prior?.qualification === "not_a_lead" ? prior.qualification : null;
  const sameTags = prior && fingerprintCallrailTags(prior.tags ?? []) === fingerprintCallrailTags(desired);
  const sameQual = (prior?.qualification ?? null) === qualification;
  if (prior && (prior.kind === "lead" || prior.kind === "return") && sameTags && sameQual) return false;

  // Only prior successful IM writes lock against CallRail edits. A prior "user"
  // skip (or no row) is a first-ownership write and may replace managed tags.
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
  } else {
    nextQual = lastQual;
  }

  await remember(supabase, id, leadId, desired, kind, nextQual);
  return tagResult === "written" || Boolean(qualification);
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

type TimedCall = { id: string; phone: string; startedAt: string };

function phoneKey(phone: string): string {
  const e164 = toE164(phone);
  if (e164) return e164;
  const tail = phoneTail(phone);
  return tail.length >= 10 ? `+1${tail}` : phone;
}

/**
 * First CallRail touch for this lead episode — including a 1-second hangup before the real talk.
 * Lead tags go on that earliest call; later calls in the window get NL: Return Call.
 */
function earliestCallInEpisode(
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
      if (at < created - 15 * 60_000) return false;
      if (at - created > RETURN_CALL_WINDOW_MS) return false;
      return true;
    })
    .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
  return siblings[0] ?? null;
}

async function earliestCallForLead(lead: TagLead): Promise<TimedCall | null> {
  const phone = lead.phone_e164 || lead.phone || "";
  const phoneE164 = toE164(phone) || (phoneTail(phone).length >= 10 ? `+1${phoneTail(phone)}` : "");
  if (!phoneE164 || !lead.created_at || sharedPhone(lead)) return null;
  const calls = await listCallsForPhone(phoneE164, dayOffset(lead.created_at, -1), dayOffset(lead.created_at, 22));
  return earliestCallInEpisode(calls, phoneE164, lead.created_at);
}

async function syncLeadCalls(
  supabase: SupabaseClient,
  limit: number,
  catalog: Map<string, string>,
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
        // Hangup-then-callback: IM often stores the conversation call id. Lead tags still belong on the first touch.
        const earliest = interactionKind === "call" && !returning ? await earliestCallForLead(lead) : null;
        const callId = earliest?.id ?? linkedId;
        const tags = returning ? returnCallTags() : tagsForLead(lead);
        const qualification = returning ? qualificationForTags(tagsForLead(returning)) : qualificationForTags(tags);
        if (
          await writeInteraction(
            supabase,
            callId,
            lead.id,
            tags,
            returning ? "return" : "lead",
            qualification,
            returning ? null : lead,
            earliest?.startedAt ?? lead.created_at,
            catalog,
          )
        ) {
          written += 1;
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
  days = 2,
): Promise<{ checked: number; written: number; failed: number }> {
  let calls: Awaited<ReturnType<typeof listRecentInboundCalls>>;
  try {
    calls = await listRecentInboundCalls(days);
  } catch (err) {
    console.error("CallRail return-call list failed", err instanceof Error ? err.message : err);
    return { checked: 0, written: 0, failed: 1 };
  }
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
    if (!leads.length) continue;
    const started = new Date(call.startedAt).getTime();
    if (!Number.isFinite(started)) continue;
    const first = leads[0];
    const firstAt = new Date(String(first.created_at ?? "")).getTime();
    const firstCall = canonicalCallrailId(first.callrail_call_id);
    // Return vs original must use the lead's created_at — not "earliest in the recent
    // CallRail page". Older first calls fall outside the lookback, so a callback would
    // wrongly look like the original and then get skipped when the lead predates sync start.
    const returning =
      Number.isFinite(firstAt) &&
      started > firstAt + 15 * 60_000 &&
      started - firstAt <= RETURN_CALL_WINDOW_MS;
    const earliest = earliestCallInEpisode(calls, phoneE164, first.created_at);
    const isOriginal =
      !returning &&
      ((earliest != null && earliest.id === call.id) ||
        (earliest == null &&
          (firstCall === call.id ||
            (firstCall == null && Number.isFinite(firstAt) && Math.abs(started - firstAt) <= 15 * 60_000))));
    const existing = [...leads].reverse().find((lead) => isExistingClientLead(lead)) ?? null;
    checked += 1;
    try {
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
            qualificationForTags(tagsForLead(first)),
            null,
            call.startedAt,
            catalog,
          )
        ) {
          written += 1;
        }
        continue;
      }
      // Original = earliest touch (incl. 1s hangup). Lead tags from IM go here even if talk was later.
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
        .order("created_at", { ascending: true })
        .limit(20);
      if (error) throw new Error(error.message);
      leads = (data ?? []) as TagLead[];
    }
    if (!leads.length && formEmail) {
      const { data, error } = await supabase
        .from("leads")
        .select(LEAD_COLUMNS)
        .ilike("email", formEmail)
        .order("created_at", { ascending: true })
        .limit(20);
      if (error) throw new Error(error.message);
      leads = (data ?? []) as TagLead[];
    }
    if (!leads.length) continue;
    const started = new Date(form.startedAt).getTime();
    if (!Number.isFinite(started)) continue;
    const first = leads[0];
    const firstAt = new Date(String(first.created_at ?? "")).getTime();
    const existing = [...leads].reverse().find((lead) => isExistingClientLead(lead)) ?? null;
    const returning =
      Number.isFinite(firstAt) &&
      started > firstAt + 15 * 60_000 &&
      started - firstAt <= RETURN_CALL_WINDOW_MS;
    const nearOriginal =
      !returning && Number.isFinite(firstAt) && Math.abs(started - firstAt) <= 15 * 60_000 && leadSyncEligible(first);
    checked += 1;
    try {
      if (returning && existing) {
        if (
          await writeInteraction(
            supabase,
            form.id,
            existing.id,
            existingClientTags(),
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
        continue;
      }
      if (returning || nearOriginal) {
        const tags = nearOriginal ? tagsForLead(first) : returnCallTags();
        const qualification = nearOriginal
          ? qualificationForTags(tags)
          : qualificationForTags(tagsForLead(first));
        if (
          await writeInteraction(
            supabase,
            form.id,
            first.id,
            tags,
            nearOriginal ? "lead" : "return",
            qualification,
            nearOriginal ? first : null,
            form.startedAt,
            catalog,
          )
        ) {
          written += 1;
          if (nearOriginal && !first.callrail_call_id) {
            await supabase
              .from("leads")
              .update({ callrail_call_id: form.id })
              .eq("id", first.id)
              .is("callrail_call_id", null);
          }
        }
        continue;
      }
      const owner = [...leads].reverse().find((lead) => {
        const created = new Date(String(lead.created_at ?? "")).getTime();
        return Number.isFinite(created) && created <= started + 15 * 60_000;
      });
      if (!owner || !leadSyncEligible(owner) || (await earlierLead(supabase, owner))) continue;
      const ownerTags = tagsForLead(owner);
      if (
        await writeInteraction(
          supabase,
          form.id,
          owner.id,
          ownerTags,
          "lead",
          qualificationForTags(ownerTags),
          owner,
          form.startedAt,
          catalog,
        )
      ) {
        written += 1;
        if (!owner.callrail_call_id) {
          await supabase
            .from("leads")
            .update({ callrail_call_id: form.id })
            .eq("id", owner.id)
            .is("callrail_call_id", null);
        }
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
    if (!phone || sharedPhone(lead) || !lead.created_at) continue;
    checked += 1;
    try {
      const startDate = dayOffset(lead.created_at, -1);
      const endDate = dayOffset(lead.created_at, 2);
      const forms = await listFormSubmissionsForPhone(phone, startDate, endDate);
      const created = new Date(lead.created_at).getTime();
      // External forms can land a few minutes off Slack ingest; keep a wide window.
      const match = forms.find((form) => {
        const at = new Date(form.startedAt).getTime();
        return Number.isFinite(at) && Math.abs(at - created) <= 3 * 60 * 60_000;
      });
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
  if (!options.force && !inCallrailTagWindow()) return { skipped: "Outside the evening tag window." };
  if (!(await takeLock(supabase))) return { skipped: "Another tag sync is running." };
  try {
    let catalog: Map<string, string>;
    try {
      catalog = await ensureCallrailTags(MANAGED);
    } catch (err) {
      console.error("CallRail tag catalog ensure failed", err instanceof Error ? err.message : err);
      catalog = await callrailTagNameMap();
    }
    const leadLimit = options.force ? 50 : 30;
    const extraLimit = options.force ? 40 : 20;
    const lookbackDays = options.force ? 3 : 2;
    const leads = await syncLeadCalls(supabase, leadLimit, catalog);
    const returns = await syncReturnCalls(supabase, extraLimit, catalog, lookbackDays);
    const recentForms = await syncFormSubmissions(supabase, extraLimit, catalog, lookbackDays);
    const unlinked = await syncUnlinkedFormLeads(supabase, options.force ? 20 : 10, catalog);
    const forms = {
      checked: recentForms.checked + unlinked.checked,
      written: recentForms.written + unlinked.written,
      failed: recentForms.failed + unlinked.failed,
    };
    return { leads, returns, forms };
  } finally {
    await releaseLock(supabase);
  }
}
