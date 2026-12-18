import { callerClassLabel, isWorkLead } from "./caller-class";
import { closeGaps, signedFileReady, type CloseReadyLead } from "./close-ready";
import { contractOutstanding, contractSent, milestoneSigned, signatureNeedsConfirm } from "./desired";
import { officialCaseType, type Lead } from "./leads";
import { phoneTail } from "./phone";

export type ClientTouch = {
  type: string | null;
  direction: string | null;
  content?: string | null;
  transcript?: string | null;
  /** Seconds, when known from Quo. */
  durationSeconds?: number | null;
};

/** Connected human conversation threshold for leaving Initial Contact. */
export const CONNECTED_CALL_SECONDS = 120;

const VOICEMAIL_TOUCH =
  /\b(voicemail|voice mail|left (a |your )?(message|voicemail)|after the (tone|beep)|mailbox is full|please leave (a |your )?message|no answer|not answered|didn'?t answer|did not answer|went to voicemail|was not answered|unable to reach|nobody answered|no one answered|forwarded to voicemail|not available)\b/i;

const NO_CONNECT_TOUCH =
  /\b(no connect|no actionable details|nothing to summarize|no details to summarize|no transcript received)\b/i;

function bareOptOutTouch(text: string): boolean {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z\s]/g, "")
    .replace(/\s+/g, " ");
  return ["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "no", "no thanks", "no thank you"].includes(cleaned);
}

/** True when this touch means we actually reached them (not a voicemail / short miss). */
export function touchReachedClient(touch: ClientTouch): boolean {
  const type = (touch.type || "").toLowerCase();
  const direction = (touch.direction || "").toLowerCase();
  const inbound = direction === "inbound" || direction === "incoming";
  if (type === "missed_call" || type === "voicemail") return false;
  // Sona answering is not a staff conversation — stay on Initial Contact.
  if (type === "sona_call") return false;
  if (type === "text" || type === "email") {
    if (!inbound) return false;
    const body = (touch.content || "").trim();
    if (body.length < 2 || bareOptOutTouch(body)) return false;
    return true;
  }
  if (type !== "call") return false;
  const text = `${touch.content || ""}\n${touch.transcript || ""}`.slice(0, 4000);
  if (VOICEMAIL_TOUCH.test(text) || NO_CONNECT_TOUCH.test(text)) return false;
  const seconds = touch.durationSeconds;
  if (seconds != null && Number.isFinite(seconds)) return seconds >= CONNECTED_CALL_SECONDS;
  // No duration on the row: inbound answered calls still count; outbound needs a real summary.
  if (inbound) return true;
  return text.trim().length >= 120;
}

export type LeadCycle = "contact" | "information" | "signing" | "signed" | "closed";

export const CYCLE_LABEL: Record<LeadCycle, string> = {
  contact: "Initial Contact",
  information: "Follow up Contact",
  signing: "Finish signing",
  signed: "Signed",
  closed: "Closed",
};

export function leadStatusLabel(
  lead: {
    close_reason?: string | null;
    signed_case?: boolean | null;
    lead_status?: string | null;
    agreement_status?: string | null;
  },
  cycle: LeadCycle,
): string {
  if (lead.signed_case || lead.lead_status === "Signed" || cycle === "signed" || lead.close_reason === "signed") return "Signed";
  if (signatureNeedsConfirm(lead)) return "Confirm signature";
  if (lead.close_reason === "declined") return "Declined";
  if (lead.close_reason === "referred" || lead.close_reason === "outside_practice") return "Referred";
  if (lead.close_reason === "signed_elsewhere") return "Signed elsewhere";
  if (lead.close_reason === "not_interested") return "Not interested";
  if (lead.close_reason === "no_response") return "No response";
  if (lead.close_reason === "not_a_lead") return "Not a lead";
  if (lead.close_reason === "data_error") return "Data error";
  return CYCLE_LABEL[cycle];
}

type StageLead = CloseReadyLead & {
  case_detail?: string | null;
  summary?: string | null;
  lead_status?: string | null;
  close_reason?: string | null;
  case_id?: string | null;
  referral_recorded?: boolean;
  referral_declined?: boolean;
};

function referralChecklist(lead: StageLead): CloseReadyLead {
  const nonPi = lead.caller_class === "non_pi" || officialCaseType(lead.case_type) === "Non-PI Legal Matter";
  if (!nonPi) return lead;
  const tags = [...(lead.callrail_tags ?? [])];
  if (!tags.some((tag) => tag.startsWith("DEC:"))) tags.push("DEC: Non-PI Legal Matter");
  return { ...lead, desired_case: false, callrail_tags: tags };
}

const REFERRAL_HOLD_TAGS = ["DEC: Outside Service Area", "DEC: Referred", "DEC: Non-PI Legal Matter"];
const REFERRAL_STATUS_EVENTS = ["referral_declined", "declined", "referred", "lost_lead_reopened"] as const;

/** Leads whose latest close event is Referral Declined, so a later reopen or plain decline does not stick. */
export async function loadReferralDeclinedIds(
  supabase: import("@supabase/supabase-js").SupabaseClient,
  leadIds: string[],
): Promise<Set<string>> {
  const declined = new Set<string>();
  if (!leadIds.length) return declined;
  const latest = new Map<string, string>();
  for (let index = 0; index < leadIds.length; index += 100) {
    const slice = leadIds.slice(index, index + 100);
    const { data, error } = await supabase
      .from("lead_events")
      .select("lead_id, event_type, created_at")
      .in("lead_id", slice)
      .in("event_type", [...REFERRAL_STATUS_EVENTS])
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      if (!latest.has(row.lead_id)) latest.set(row.lead_id, row.event_type);
    }
  }
  for (const [id, type] of latest) {
    if (type === "referral_declined") declined.add(id);
  }
  return declined;
}

function referralMatter(lead: {
  caller_class?: string | null;
  case_type?: string | null;
  callrail_tags?: string[] | null;
}): boolean {
  if (lead.caller_class === "non_pi" || officialCaseType(lead.case_type) === "Non-PI Legal Matter") return true;
  return (lead.callrail_tags ?? []).some((tag) => REFERRAL_HOLD_TAGS.includes(tag));
}

/** The file is ready, but the referral itself has not been recorded yet. */
export function referralAwaitingSend(lead: {
  caller_class?: string | null;
  case_type?: string | null;
  callrail_tags?: string[] | null;
  lead_status?: string | null;
  close_reason?: string | null;
  referral_recorded?: boolean;
}): boolean {
  if (
    lead.referral_recorded ||
    lead.lead_status === "Referred" ||
    lead.lead_status === "Lost" ||
    lead.lead_status === "Signed" ||
    lead.lead_status === "Promoted" ||
    lead.close_reason === "referred" ||
    lead.close_reason === "declined"
  ) {
    return false;
  }
  return referralMatter(lead);
}

export function queueStageLabel(lead: StageLead, fallback: string): string {
  // A referral the client turned down is its own stage, including PI cases.
  if (lead.close_reason === "declined" && (lead.referral_declined || referralMatter(lead))) return "Referral Declined";
  if (referralAwaitingSend(lead) && closeGaps(referralChecklist(lead), "declined").length === 0) return "Send Referral";
  if (lead.caller_class === "non_pi") return fallback;
  return callerClassLabel(lead.caller_class) ?? fallback;
}

/** A non-PI matter stays on the open queue until the file is complete and the referral is recorded. */
export function nonPiHoldOpen(lead: StageLead, referralRecorded = false): boolean {
  if (lead.caller_class !== "non_pi" && !isWorkLead(lead)) return false;
  const nonPi = lead.caller_class === "non_pi" || officialCaseType(lead.case_type) === "Non-PI Legal Matter";
  if (!nonPi) return false;
  if (lead.signed_case || lead.lead_status === "Signed" || lead.lead_status === "Promoted" || lead.case_id) return false;
  const gaps = closeGaps(referralChecklist({ ...lead, referral_recorded: referralRecorded }), "declined");
  if (lead.close_reason === "declined" && gaps.length === 0) return false;
  const recorded = referralRecorded || lead.lead_status === "Referred" || lead.close_reason === "referred";
  return !recorded || gaps.length > 0;
}

type CycleLead = {
  signed_case?: boolean | null;
  lead_status?: string | null;
  agreement_status?: string | null;
  agreement_sent_at?: string | null;
  agreement_reminder_count?: number | null;
  agreement_next_reminder_at?: string | null;
  arrival?: string | null;
  grade?: string | null;
  case_type?: string | null;
  case_detail?: string | null;
  close_reason?: string | null;
};

function contractIsOut(lead: CycleLead): boolean {
  return contractOutstanding(lead);
}

function reachedClient(_lead: CycleLead, touches: ClientTouch[]): boolean {
  // Stay on Initial Contact until a real reply or a connected call (2+ minutes).
  // Arrival channel alone (Sona / missed / form) must not advance the stage.
  return talkedWithClient(touches);
}

export function leadCycle(lead: CycleLead & CloseReadyLead, touches: ClientTouch[] = []): LeadCycle {
  if (contractOutstanding(lead)) return "signing";
  if ((lead.signed_case || lead.lead_status === "Signed") && signedFileReady(lead)) return "signed";
  if (lead.lead_status === "Lost" || lead.lead_status === "Referred" || lead.lead_status === "Promoted") return "closed";
  if (contractIsOut(lead) || signatureNeedsConfirm(lead)) return "signing";
  if (!reachedClient(lead, touches)) return "contact";
  return "information";
}

function injuryStrength(lead: CycleLead): "strong" | "possible" | "weak" {
  if (lead.grade === "A") return "strong";
  if (lead.grade === "B") return "possible";
  if (lead.grade === "C") return "weak";
  const text = `${lead.case_type ?? ""} ${lead.case_detail ?? ""}`;
  if (/\b(car|truck|motor|motorcycle|pedestrian|rideshare|18-wheeler|auto)\b/i.test(text)) return "strong";
  if (/\b(assault|dog|slip|work|premises|bicycle)\b/i.test(text)) return "possible";
  return "weak";
}

export type PriorityPlace = "contract" | "flagged" | "suggested";

export const PRIORITY_PLACE_LABEL: Record<PriorityPlace, string> = {
  contract: "Contract out",
  flagged: "Flagged",
  suggested: "Suggested",
};

/** Badge count for the header — keep the select lean; signed-sibling filter still applies. */
export async function countCurrentPriority(
  supabase: import("@supabase/supabase-js").SupabaseClient,
): Promise<number> {
  const { data, error } = await supabase
    .from("leads")
    .select(
      "id, phone, signed_case, lead_status, agreement_status, agreement_sent_at, agreement_reminder_count, agreement_next_reminder_at, case_id, priority, priority_suggestion",
    )
    .eq("signed_case", false)
    .eq("test", false)
    .not("lead_status", "in", "(Lost,Referred)")
    .or("and(case_id.is.null,lead_status.not.in.(Promoted,Signed)),agreement_status.in.(sent,viewed,signed,completed)")
    .order("lead_date", { ascending: false, nullsFirst: false })
    .limit(200);
  if (error) return 0;
  const placed = (data ?? []).filter((lead) => priorityPlace(lead));
  const phones = [...new Set(placed.map((lead) => lead.phone).filter((phone): phone is string => Boolean(phone)))];
  if (phones.length === 0) return placed.length;
  const { data: signedSiblings } = await supabase
    .from("leads")
    .select("phone, phone_e164")
    .eq("signed_case", true)
    .in("phone", phones.slice(0, 100));
  const signedPhones = new Set<string>();
  for (const row of signedSiblings ?? []) {
    const key = phoneTail(row.phone) || phoneTail(row.phone_e164);
    if (key.length >= 10) signedPhones.add(key);
  }
  return placed.filter((lead) => phoneTail(lead.phone).length < 10 || !signedPhones.has(phoneTail(lead.phone))).length;
}

export function priorityPlace(lead: {
  signed_case?: boolean | null;
  lead_status?: string | null;
  agreement_status?: string | null;
  agreement_sent_at?: string | null;
  agreement_reminder_count?: number | null;
  agreement_next_reminder_at?: string | null;
  case_id?: string | null;
  priority?: boolean | null;
  priority_suggestion?: string | null;
}): PriorityPlace | null {
  if (contractOutstanding(lead)) return "contract";
  if (lead.case_id || lead.lead_status === "Promoted") return null;
  if (milestoneSigned(lead) || lead.lead_status === "Lost" || lead.lead_status === "Referred") return null;
  if (signatureNeedsConfirm(lead)) return "contract";
  if (lead.priority) return "flagged";
  if (lead.priority_suggestion) return "suggested";
  return null;
}

export function openLeadAction(
  lead: CloseReadyLead & { next_action?: string | null; agreement_status?: string | null; agreement_sent_at?: string | null; signed_case?: boolean | null; lead_status?: string | null; referral_opportunity?: boolean | null },
  cycle: LeadCycle,
  calls: number,
): string | null {
  if (lead.signed_case || lead.lead_status === "Signed") {
    const gaps = closeGaps(lead, "signed");
    if (gaps.length) return `Finish the file: ${gaps.join(", ")}`;
  }
  if (cycle === "signed" || cycle === "closed") return null;
  const note = lead.next_action?.trim();
  if (note) return note;
  if (lead.referral_opportunity) return "Send the referral text";
  if (signatureNeedsConfirm(lead)) return "Confirm the signature";
  if (contractSent(lead) || cycle === "signing") return "Follow up on the signature";
  return nextCallPurpose(cycle, calls);
}

export function leadPriority(lead: CycleLead, cycle: LeadCycle): "High" | "Medium" | "Low" | null {
  if (cycle === "signed" || cycle === "closed") return null;
  if (cycle === "contact") return "High";
  const strength = injuryStrength(lead);
  if (strength === "strong") return "High";
  if (cycle === "signing") return strength === "weak" ? "Medium" : "High";
  if (strength === "possible") return "Medium";
  return "Low";
}

export function nextCallPurpose(cycle: LeadCycle, calls: number): string | null {
  if (cycle === "signed" || cycle === "closed") return null;
  if (cycle === "signing") return calls > 0 ? "Call again to establish the contract" : "Call to establish the contract";
  if (cycle === "information") return "Call again to gather more information";
  return calls > 0 ? "Call again to capture their details" : "Call to capture their details";
}

const NEXT_STEP_LABEL: Record<string, string> = {
  "Call to capture their details": "Capture details",
  "Call again to capture their details": "Capture details",
  "Call again to gather more information": "Gather information",
  "Call to establish the contract": "Establish contract",
  "Call again to establish the contract": "Establish contract",
};

export function queueStep(lead: CloseReadyLead & { signed_case?: boolean | null; lead_status?: string | null }, cycle: LeadCycle, calls: number): string {
  if ((lead.signed_case || lead.lead_status === "Signed") && !signedFileReady(lead)) return "Finish the file";
  return nextStepLabel(nextCallPurpose(cycle, calls));
}

export function nextStepLabel(purpose: string | null): string {
  if (!purpose) return "—";
  return NEXT_STEP_LABEL[purpose] ?? "—";
}

export function textSequenceLive(status: string | null | undefined): boolean {
  return (status || "").toLowerCase() === "active";
}

/** The contract reminder sequence is on while the contract is still out. SMS Follow-Up is a separate text sequence. */
export function outreachSequence(lead: {
  signed_case?: boolean | null;
  agreement_status?: string | null;
  agreement_sent_at?: string | null;
  agreement_via_sms?: boolean | null;
  agreement_via_email?: boolean | null;
  text_sequence_status?: string | null;
}): { label: string; on: boolean } {
  if (contractOutstanding(lead)) {
    const sms = lead.agreement_via_sms === true;
    const email = lead.agreement_via_email === true;
    if (sms && email) return { label: "Text and email", on: true };
    if (email) return { label: "Email", on: true };
    if (sms) return { label: "Text", on: true };
    return { label: "On", on: true };
  }
  if (textSequenceLive(lead.text_sequence_status)) return { label: "Text", on: true };
  return { label: "Off", on: false };
}

export function talkedWithClient(touches: ClientTouch[]): boolean {
  return touches.some((touch) => touchReachedClient(touch));
}

export function leadNeed(lead: Lead, touches: ClientTouch[]): { title: string; detail: string } | null {
  if (lead.case_id || lead.lead_status === "Promoted") return null;
  const cycle = leadCycle(lead, touches);
  if (cycle === "signed" || cycle === "closed") return null;
  if (cycle === "signing") {
    return {
      title: "Finish signing",
      detail: "The contract has been sent. The next step is the signature.",
    };
  }
  if (cycle === "contact") {
    return {
      title: "Initial Contact",
      detail: "Stay here until they reply by text or you connect on a call of two minutes or more. A voicemail or short miss does not count.",
    };
  }
  return {
    title: "Follow up Contact",
    detail: "There is a conversation, and this lead still needs more before a contract.",
  };
}
