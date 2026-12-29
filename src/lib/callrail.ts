import { resolveCallrailSource } from "@/lib/source-options";
import { languageFromCallrailCall, languageFromPageViews, type PreferredLanguage } from "@/lib/preferred-language";

export function callrailConfigured(): boolean {
  return Boolean(process.env.CALLRAIL_API_KEY && process.env.CALLRAIL_ACCOUNT_ID);
}

async function callrail(path: string, init?: RequestInit) {
  const account = process.env.CALLRAIL_ACCOUNT_ID;
  const key = process.env.CALLRAIL_API_KEY;
  if (!account || !key) throw new Error("CallRail is not configured.");
  const response = await fetch(`https://api.callrail.com/v3/a/${account}${path}`, {
    ...init,
    headers: {
      Authorization: `Token token=${key}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`CallRail returned ${response.status}: ${raw.slice(0, 240)}`);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

export async function fetchCallrailTags(): Promise<{ id: string; name: string }[]> {
  const tags: { id: string; name: string }[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const params = new URLSearchParams({
      per_page: "100",
      page: String(page),
    });
    const payload = await callrail(`/tags.json?${params.toString()}`);
    const list = Array.isArray(payload.tags) ? payload.tags : [];
    for (const tag of list) {
      const row = tag as { id?: string | number; name?: string };
      const name = String(row.name ?? "").trim();
      const id = String(row.id ?? "");
      if (name) tags.push({ id, name });
    }
    const total = Number(payload.total_pages ?? page);
    if (page >= total || list.length === 0) break;
  }
  return tags;
}

/** Exact CallRail tag names, keyed lowercase, so a push can reuse an existing tag instead of creating a duplicate. */
export async function callrailTagNameMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const tag of await fetchCallrailTags()) {
    const key = tag.name.toLowerCase();
    if (!map.has(key)) map.set(key, tag.name);
  }
  return map;
}

/**
 * Resolve managed tag names against what CallRail already has.
 * Account-level tag creates need an admin API key, so missing names are left out of writes instead of created here.
 */
export async function ensureCallrailTags(names: readonly string[]): Promise<Map<string, string>> {
  const map = await callrailTagNameMap();
  const missing = [...new Set(names.map((name) => name.trim()).filter(Boolean))].filter(
    (name) => !map.has(name.toLowerCase()),
  );
  if (missing.length) {
    console.warn(
      "CallRail is missing tags; add them in CallRail if they should sync:",
      missing.join(", "),
    );
  }
  return map;
}

/** Keep only tags CallRail already has, using the exact stored name. Unknown tags are dropped so a push does not try to create them. */
export function resolveExistingCallrailTags(desired: readonly string[], catalog: Map<string, string>): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const raw of desired) {
    const name = raw.trim();
    if (!name) continue;
    const exact = catalog.get(name.toLowerCase());
    if (!exact) continue;
    const key = exact.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(exact);
  }
  return next;
}

export function fingerprintCallrailTags(tags: readonly string[]): string {
  return [...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))].sort().join("|");
}

function managedTagsOnCall(current: readonly string[], managed: readonly string[]): string[] {
  const owned = new Set(managed.map((tag) => tag.trim().toLowerCase()).filter(Boolean));
  return current.filter((tag) => owned.has(tag.trim().toLowerCase()));
}

export type PushCallrailTagsResult = "written" | "unchanged" | "user_locked";

/**
 * lastWritten null means we have never written this call.
 * If CallRail already has managed tags we did not write, or those tags no longer match our last write,
 * a person changed CallRail and that stays the source of truth.
 */
export function callrailTagsUserLocked(
  currentManaged: readonly string[],
  lastWritten: readonly string[] | null,
): boolean {
  // No prior IM write: if CallRail already has managed tags, assume a person
  // (or another tool) set them — leave them alone.
  // After IM has written: only lock when CallRail diverges from what we last wrote
  // (a person changed CallRail). Matching lastWritten means we can update our own tags.
  if (lastWritten == null) return currentManaged.length > 0;
  return fingerprintCallrailTags(currentManaged) !== fingerprintCallrailTags(lastWritten);
}

/** CallRail accepts CAL/FRM/FOR plus lowercase hex. The same id in uppercase 404s. */
export function canonicalCallrailId(callId: string | null | undefined): string | null {
  const id = callId?.trim() ?? "";
  if (!id) return null;
  // Live form submissions use FRM. Older CallRail examples used FOR.
  const match = id.match(/^(CAL|FRM|FOR)([0-9a-f]+)$/i);
  if (!match) return id;
  return `${match[1].toUpperCase()}${match[2].toLowerCase()}`;
}

export function callrailInteractionKind(id: string | null | undefined): "call" | "form" | null {
  const value = canonicalCallrailId(id);
  if (!value) return null;
  if (value.startsWith("CAL")) return "call";
  if (value.startsWith("FRM") || value.startsWith("FOR")) return "form";
  // Some form-submission payloads use a bare numeric id instead of the FRM prefix.
  if (/^\d+$/.test(value)) return "form";
  return null;
}

function callrailInteractionPath(id: string): string {
  const kind = callrailInteractionKind(id);
  if (kind === "form") return `/form_submissions/${encodeURIComponent(id)}.json`;
  return `/calls/${encodeURIComponent(id)}.json`;
}

export function callrailCallId(text: string | null | undefined): string | null {
  const raw = text ?? "";
  return canonicalCallrailId(
    raw.match(/event_id=(CAL[0-9a-f]+)/i)?.[1] ?? raw.match(/\b(CAL[0-9a-f]{20,})\b/i)?.[1],
  );
}

export function callrailFormId(text: string | null | undefined): string | null {
  return canonicalCallrailId(text?.match(/event_id=((?:FRM|FOR)[0-9a-f]+)/i)?.[1]);
}

export type CallrailCallMeta = {
  id: string;
  source: string | null;
  trackingName: string | null;
  landingPageUrl: string | null;
  lastRequestedUrl: string | null;
  campaign: string | null;
  utmCampaign: string | null;
  milestones: unknown;
};

const CALL_LANGUAGE_FIELDS = [
  "source",
  "source_name",
  "landing_page_url",
  "last_requested_url",
  "milestones",
  "campaign",
  "utm_campaign",
].join(",");

function callMeta(row: {
  id?: string;
  source?: string | null;
  source_name?: string | null;
  tracking_number_name?: string | null;
  name?: string | null;
  landing_page_url?: string | null;
  last_requested_url?: string | null;
  campaign?: string | null;
  utm_campaign?: string | null;
  milestones?: unknown;
}, fallbackId: string): CallrailCallMeta {
  return {
    id: canonicalCallrailId(String(row.id || fallbackId)) ?? String(row.id || fallbackId),
    source: String(row.source ?? "").trim() || null,
    trackingName: String(row.source_name ?? row.tracking_number_name ?? row.name ?? "").trim() || null,
    landingPageUrl: String(row.landing_page_url ?? "").trim() || null,
    lastRequestedUrl: String(row.last_requested_url ?? "").trim() || null,
    campaign: String(row.campaign ?? "").trim() || null,
    utmCampaign: String(row.utm_campaign ?? "").trim() || null,
    milestones: row.milestones ?? null,
  };
}

/** One CallRail call — landing page and tracker name for language / source. */
export async function fetchCallrailCall(callId: string): Promise<CallrailCallMeta | null> {
  const id = canonicalCallrailId(callId);
  if (!id || callrailInteractionKind(id) !== "call" || !callrailConfigured()) return null;
  try {
    // landing_page_url and milestones are omitted unless requested. Website Pool
    // (Bing, ChatGPT, and other session calls) keeps lang= on those fields.
    const payload = await callrail(`/calls/${encodeURIComponent(id)}.json?fields=${CALL_LANGUAGE_FIELDS}`);
    return callMeta(payload, id);
  } catch {
    return null;
  }
}

type CallrailPageView = { page_url?: string | null; referrer_url?: string | null };

/** Newest page view first. Later pages hold the earlier landing page. */
async function pageViewsForId(id: string): Promise<CallrailPageView[] | null> {
  const first = await callrail(`/calls/${encodeURIComponent(id)}/page_views.json?per_page=100&page=1`);
  const newest = Array.isArray(first.page_views) ? (first.page_views as CallrailPageView[]) : [];
  const pages = Number(first.total_pages ?? 1);
  if (!Number.isFinite(pages) || pages <= 1) return newest;
  const last = await callrail(`/calls/${encodeURIComponent(id)}/page_views.json?per_page=100&page=${pages}`);
  const oldest = Array.isArray(last.page_views) ? (last.page_views as CallrailPageView[]) : [];
  return [...newest, ...oldest];
}

export async function fetchCallrailPageViews(callId: string): Promise<CallrailPageView[]> {
  const id = canonicalCallrailId(callId);
  if (!id || callrailInteractionKind(id) !== "call" || !callrailConfigured()) return [];
  try {
    return (await pageViewsForId(id)) ?? [];
  } catch {
    return [];
  }
}

/** Landing page, campaign, then the session page the caller opened before dialing. */
export async function languageForCallrailId(callId: string): Promise<PreferredLanguage | null> {
  const id = callId.trim();
  if (!id) return null;
  const meta = await fetchCallrailCall(id);
  const fromCall = meta ? languageFromCallrailCall(meta) : null;
  if (fromCall) return fromCall;
  return languageFromPageViews(await fetchCallrailPageViews(meta?.id || id));
}

/** Marketing source fields from one CallRail call. */
export async function marketingSourceForCallrailId(
  callId: string,
): Promise<{ source: string; type: string; category: string; callId: string } | null> {
  const id = canonicalCallrailId(callId);
  if (!id) return null;
  const meta = await fetchCallrailCall(id);
  const option = resolveCallrailSource(meta?.source);
  if (!option) return null;
  return { source: option.source, type: option.type, category: option.category, callId: id };
}

function isoDate(offsetDays: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function metaFromCall(row: Record<string, unknown>, fallbackId: string): CallrailCallMeta {
  return {
    id: canonicalCallrailId(String(row.id || fallbackId)) ?? String(row.id || fallbackId),
    source: String(row.source ?? "").trim() || null,
    trackingName: String(row.source_name ?? row.tracking_number_name ?? row.name ?? "").trim() || null,
    landingPageUrl: String(row.landing_page_url ?? "").trim() || null,
    lastRequestedUrl: String(row.last_requested_url ?? "").trim() || null,
    campaign: String(row.campaign ?? "").trim() || null,
    utmCampaign: String(row.utm_campaign ?? "").trim() || null,
    milestones: row.milestones ?? null,
  };
}

/**
 * The missed-call text has the caller's number and no CallRail id.
 * The newest call for that number already has the landing page.
 */
export async function languageForCallerPhone(
  phone: string,
): Promise<{ language: PreferredLanguage | null; callId: string | null }> {
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length < 10 || !callrailConfigured()) return { language: null, callId: null };
  try {
    const params = new URLSearchParams({
      search: digits,
      start_date: isoDate(-1),
      end_date: isoDate(1),
      per_page: "5",
    });
    const payload = await callrail(`/calls.json?${params.toString()}&fields=${CALL_LANGUAGE_FIELDS}`);
    const calls = (Array.isArray(payload.calls) ? payload.calls : [])
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
      .sort((a, b) => {
        const left = Date.parse(String(a.start_time ?? ""));
        const right = Date.parse(String(b.start_time ?? ""));
        return (Number.isFinite(right) ? right : 0) - (Number.isFinite(left) ? left : 0);
      });
    const newest = calls[0];
    if (!newest) return { language: null, callId: null };
    const callId = canonicalCallrailId(String(newest.id ?? ""));
    const fromCall = languageFromCallrailCall(metaFromCall(newest, callId ?? ""));
    if (fromCall) return { language: fromCall, callId };
    if (!callId) return { language: null, callId: null };
    return { language: languageFromPageViews(await fetchCallrailPageViews(callId)), callId };
  } catch {
    return { language: null, callId: null };
  }
}

export async function fetchCallrailSources(startDate: string, endDate: string): Promise<Map<string, string>> {
  const sources = new Map<string, string>();
  for (let page = 1; page <= 20; page += 1) {
    const params = new URLSearchParams({
      start_date: startDate,
      end_date: endDate,
      per_page: "250",
      page: String(page),
    });
    const payload = await callrail(`/calls.json?${params.toString()}`);
    const calls = Array.isArray(payload.calls) ? payload.calls : [];
    for (const call of calls) {
      const row = call as { id?: string; source?: string | null };
      const source = String(row.source ?? "").trim();
      const id = canonicalCallrailId(String(row.id ?? ""));
      if (id && source) sources.set(id, source);
    }
    const total = Number(payload.total_pages ?? page);
    if (page >= total || calls.length === 0) break;
  }
  return sources;
}

export async function attachCallrailSources<T extends {
  id: string;
  lead_source: string | null;
  source_type?: string | null;
  source_category?: string | null;
  lead_date: string | null;
  created_at: string;
  case_detail: string | null;
  callrail_call_id?: string | null;
}>(
  leads: T[],
  save: (id: string, source: string, type: string | null, category: string | null, callId: string | null) => Promise<void>,
): Promise<number> {
  if (!callrailConfigured()) return 0;
  const missing = leads.filter(
    (lead) =>
      (!lead.lead_source?.trim() || !lead.source_type || !lead.source_category) &&
      (Boolean(lead.callrail_call_id?.trim()) || /callrail\.com/i.test(lead.case_detail ?? "")),
  );
  if (!missing.length) return 0;
  const dates = missing.map((lead) => (lead.lead_date ?? lead.created_at).slice(0, 10)).sort();
  const start = new Date(`${dates[0]}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 1);
  const end = new Date(`${dates[dates.length - 1]}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 2);
  let sources = new Map<string, string>();
  try {
    sources = await fetchCallrailSources(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10));
  } catch {
    sources = new Map();
  }
  let filled = 0;
  for (const lead of missing) {
    const callId = canonicalCallrailId(lead.callrail_call_id?.trim() || callrailCallId(lead.case_detail) || "") ?? "";
    let raw = callId ? sources.get(callId) ?? null : null;
    if (!raw && callId) {
      const meta = await fetchCallrailCall(callId);
      raw = meta?.source ?? null;
    }
    if (!raw) continue;
    const option = resolveCallrailSource(raw);
    if (!option) continue;
    try {
      await save(lead.id, option.source, option.type, option.category, callId || null);
      lead.lead_source = option.source;
      lead.source_type = option.type;
      lead.source_category = option.category;
      if (callId && !lead.callrail_call_id) lead.callrail_call_id = callId;
      filled += 1;
    } catch {
      // Keep going. A later pass can retry this CallRail source.
    }
  }
  return filled;
}

export type CallrailInboundCall = {
  id: string;
  phone: string;
  startedAt: string;
  /** Call length in seconds. Used to tell a long intake call from a later callback. */
  durationSeconds: number | null;
};

function inboundCallFromRow(row: unknown): CallrailInboundCall | null {
  if (!row || typeof row !== "object") return null;
  const call = row as {
    id?: string;
    customer_phone_number?: string;
    start_time?: string;
    direction?: string;
    duration?: number | string | null;
  };
  const id = canonicalCallrailId(String(call.id ?? ""));
  const phone = String(call.customer_phone_number ?? "").trim();
  const startedAt = String(call.start_time ?? "");
  if (!id || !phone || !startedAt) return null;
  if (call.direction && call.direction !== "inbound") return null;
  const duration = Number(call.duration);
  return {
    id,
    phone,
    startedAt,
    durationSeconds: Number.isFinite(duration) && duration >= 0 ? duration : null,
  };
}

export type CallrailFormSubmission = {
  id: string;
  phone: string;
  email: string;
  startedAt: string;
};

function formField(data: unknown, keys: string[]): string {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "";
  const row = data as Record<string, unknown>;
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** External forms sometimes leave the top-level phone and email blank and keep them in form_data. */
function formSubmissionFromRow(row: unknown): CallrailFormSubmission | null {
  if (!row || typeof row !== "object") return null;
  const form = row as {
    id?: string;
    customer_phone_number?: string;
    customer_email?: string;
    submitted_at?: string;
    form_data?: unknown;
  };
  const id = canonicalCallrailId(String(form.id ?? ""));
  const startedAt = String(form.submitted_at ?? "");
  if (!id || !startedAt) return null;
  const phone =
    String(form.customer_phone_number ?? "").trim() ||
    formField(form.form_data, [
      "phone",
      "phone_number",
      "Phone Number",
      "phone number",
      "customer_phone_number",
      "Phone",
      "mobile",
      "tel",
    ]);
  const email = (
    String(form.customer_email ?? "").trim() ||
    formField(form.form_data, ["email", "customer_email", "Email"])
  ).toLowerCase();
  if (!phone && !email) return null;
  return { id, phone, email, startedAt };
}

/** Inbound calls from the last few days, used to tag return calls in the evening. */
export async function listRecentInboundCalls(days: number): Promise<CallrailInboundCall[]> {
  if (!callrailConfigured()) return [];
  const calls: CallrailInboundCall[] = [];
  const start = isoDate(-Math.max(1, days));
  const end = isoDate(1);
  for (let page = 1; page <= 8; page += 1) {
    const params = new URLSearchParams({
      start_date: start,
      end_date: end,
      direction: "inbound",
      per_page: "250",
      page: String(page),
    });
    const payload = await callrail(`/calls.json?${params.toString()}`);
    const list = Array.isArray(payload.calls) ? payload.calls : [];
    for (const row of list) {
      const call = inboundCallFromRow(row);
      if (call) calls.push(call);
    }
    const total = Number(payload.total_pages ?? page);
    if (page >= total || list.length === 0) break;
  }
  return calls;
}

export type CallrailSourcedCall = CallrailInboundCall & { source: string | null };

/** Every inbound call in a date range with its CallRail source. Throws when the list is incomplete. */
export async function listInboundCallSources(startDate: string, endDate: string, phone?: string): Promise<CallrailSourcedCall[]> {
  const calls: CallrailSourcedCall[] = [];
  const digits = phone ? phone.replace(/\D/g, "").slice(-10) : "";
  for (let page = 1; ; page += 1) {
    if (page > 12) throw new Error("CallRail call list was too long to read.");
    const params = new URLSearchParams({
      start_date: startDate,
      end_date: endDate,
      direction: "inbound",
      per_page: "250",
      page: String(page),
    });
    if (digits.length === 10) params.set("search", digits);
    const payload = await callrail(`/calls.json?${params.toString()}`);
    const list = Array.isArray(payload.calls) ? payload.calls : [];
    for (const row of list) {
      const call = inboundCallFromRow(row);
      if (!call) continue;
      const source = String((row as { source?: string | null }).source ?? "").trim() || null;
      calls.push({ ...call, source });
    }
    const total = Number(payload.total_pages ?? page);
    if (page >= total || list.length === 0) break;
  }
  return calls;
}

/** Form list date filters CallRail documents: date_range values, not calls-only start_date. */
function formDateRangesForStart(startDate: string): string[] {
  // recent is the previous 7 days including today. Stay one day inside that window.
  if (startDate >= isoDate(-6)) return ["recent"];
  const today = isoDate(0);
  if (startDate >= `${today.slice(0, 4)}-01-01`) return ["this_year"];
  // A lead from late last year is outside this_year. last_year does not include today.
  return ["this_year", "last_year"];
}

async function listFormSubmissions(dateRange: string, startDate?: string): Promise<CallrailFormSubmission[]> {
  const forms: CallrailFormSubmission[] = [];
  for (let page = 1; page <= 12; page += 1) {
    // Do not pass fields=. CallRail can return only the requested names and drop
    // the submission id, and then every form is skipped. The default payload
    // already has id, phone, email, submitted_at, and form_data.
    const params = new URLSearchParams({
      date_range: dateRange,
      sort: "submitted_at",
      order: "desc",
      time_zone: "America/Chicago",
      per_page: "250",
      page: String(page),
    });
    const payload = await callrail(`/form_submissions.json?${params.toString()}`);
    const list = Array.isArray(payload.form_submissions) ? payload.form_submissions : [];
    let oldest = "";
    for (const row of list) {
      const submitted = String((row as { submitted_at?: string } | null)?.submitted_at ?? "").slice(0, 10);
      if (submitted && (!oldest || submitted < oldest)) oldest = submitted;
      const form = formSubmissionFromRow(row);
      if (form) forms.push(form);
    }
    const total = Number(payload.total_pages ?? page);
    // Newest first, so a page that has already passed the start date means later pages are older.
    if (page >= total || list.length === 0 || (startDate && oldest && oldest < startDate)) break;
  }
  return forms;
}

async function listFormsSince(startDate: string): Promise<CallrailFormSubmission[]> {
  const forms: CallrailFormSubmission[] = [];
  const seen = new Set<string>();
  for (const dateRange of formDateRangesForStart(startDate)) {
    for (const form of await listFormSubmissions(dateRange, startDate)) {
      if (seen.has(form.id) || form.startedAt.slice(0, 10) < startDate) continue;
      seen.add(form.id);
      forms.push(form);
    }
  }
  return forms;
}

/** Form submissions from the last few days, used to tag forms in the evening. */
export async function listRecentFormSubmissions(days: number): Promise<CallrailFormSubmission[]> {
  if (!callrailConfigured()) return [];
  return listFormsSince(isoDate(-Math.max(1, days)));
}

/** Current tags on a call or form. Tags are omitted unless the request asks for them. */
export async function readCallrailTags(interactionId: string): Promise<string[]> {
  const id = canonicalCallrailId(interactionId);
  if (!id || !callrailInteractionKind(id)) return [];
  const path = callrailInteractionPath(id);
  const payload = await callrail(`${path}?fields=tags,lead_status`);
  if (!("tags" in payload)) throw new Error("CallRail did not return the tags.");
  return tagNames(payload.tags);
}

function tagNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((tag) => {
      if (typeof tag === "string") return tag.trim();
      if (tag && typeof tag === "object" && "name" in tag) return String((tag as { name?: string }).name ?? "").trim();
      return "";
    })
    .filter(Boolean);
}

/** Keep tags that are not part of this set, then apply the lead's current tags. Works for calls and form submissions. */
export async function pushCallrailTags(
  interactionId: string,
  tags: string[],
  managed: readonly string[],
  catalog?: Map<string, string>,
  lastWritten: readonly string[] | null = null,
): Promise<PushCallrailTagsResult> {
  const id = canonicalCallrailId(interactionId);
  if (!id || !callrailInteractionKind(id)) throw new Error("CallRail did not take the tags.");
  let names = catalog ?? (await ensureCallrailTags([...managed, ...tags]));
  let resolved = resolveExistingCallrailTags(tags, names);
  const missing = tags.filter((tag) => tag.trim() && !names.has(tag.trim().toLowerCase()));
  if (missing.length) {
    console.warn("CallRail is missing tags; those were not written", id, missing.join(", "));
  }
  const path = callrailInteractionPath(id);
  // CallRail omits tags unless they are requested. A call read without tags
  // looks untagged, so the next sync treats Intake Manager's own tags as a user edit.
  const payload = await callrail(`${path}?fields=tags,lead_status`);
  if (!("tags" in payload)) {
    throw new Error("CallRail did not return the tags.");
  }
  const current = tagNames(payload.tags);
  const currentManaged = managedTagsOnCall(current, managed);
  const lastResolved = lastWritten == null ? null : resolveExistingCallrailTags(lastWritten, names);
  if (callrailTagsUserLocked(currentManaged, lastResolved)) return "user_locked";
  const owned = new Set(managed.map((tag) => tag.toLowerCase()));
  const kept = current.filter((tag) => !owned.has(tag.toLowerCase()));
  const next = [...new Set([...kept, ...resolved])];
  if (fingerprintCallrailTags(current) === fingerprintCallrailTags(next)) return "unchanged";
  try {
    await callrail(path, {
      method: "PUT",
      body: JSON.stringify({ tags: next }),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!/already been taken/i.test(message)) throw err;
    // CallRail rejected a create from a casing mismatch. Refresh names and retry once with exact labels.
    names = await callrailTagNameMap();
    resolved = resolveExistingCallrailTags(tags, names);
    const retry = [...new Set([...kept, ...resolved])];
    await callrail(path, {
      method: "PUT",
      body: JSON.stringify({ tags: retry }),
    });
  }
  return "written";
}

export type CallrailQualification = "good_lead" | "not_a_lead";
export type SetCallrailQualificationResult = "written" | "unchanged" | "user_locked" | "preserved_up";

function qualificationMatches(current: string, status: CallrailQualification): boolean {
  // previously_marked_good_lead means an earlier call was scored. This call still
  // has no thumbs up until its own lead_status is good_lead.
  if (status === "good_lead") return current === "good_lead";
  return current === "not_a_lead";
}

function qualificationSet(current: string): boolean {
  return current === "good_lead" || current === "not_a_lead" || current === "previously_marked_good_lead";
}

/** Thumbs up is good_lead. Thumbs down is not_a_lead. A CallRail user change stays put. */
export async function setCallrailQualification(
  interactionId: string,
  status: CallrailQualification,
  lastWritten: CallrailQualification | null = null,
  options: { allowDowngrade?: boolean; correctOwnWrite?: boolean } = {},
): Promise<SetCallrailQualificationResult> {
  const id = canonicalCallrailId(interactionId);
  if (!id || !callrailInteractionKind(id)) return "unchanged";
  const path = callrailInteractionPath(id);
  const payload = await callrail(
    callrailInteractionKind(id) === "form" ? `${path}?fields=tags,lead_status` : `${path}?fields=lead_status`,
  );
  // lead_status is omitted from a form unless requested. A missing field is not an unscored form.
  if (callrailInteractionKind(id) === "form" && !("lead_status" in payload)) {
    throw new Error("CallRail did not return the form lead status.");
  }
  const current = String(payload.lead_status ?? "");
  if (qualificationMatches(current, status)) return "unchanged";
  // Thumbs are once per person. Later QUALIFIED NO tags must not flip a prior thumbs up — unless
  // this is an explicit existing-client callback that should be thumbs down.
  // The first call is different: if Intake Manager itself set thumbs up, a later Qualified No
  // on that same lead puts thumbs down, as long as CallRail still shows what Intake Manager wrote.
  const ownCorrection =
    options.correctOwnWrite === true &&
    status === "not_a_lead" &&
    lastWritten === "good_lead" &&
    current === "good_lead";
  if (
    !options.allowDowngrade &&
    !ownCorrection &&
    status === "not_a_lead" &&
    (current === "good_lead" || current === "previously_marked_good_lead")
  ) {
    return "preserved_up";
  }
  // An earlier interaction was scored good. That is not a person changing this call.
  const priorScoreOnly = status === "good_lead" && current === "previously_marked_good_lead";
  if (!priorScoreOnly && lastWritten == null) {
    if (qualificationSet(current) && !(options.allowDowngrade && status === "not_a_lead")) return "user_locked";
  } else if (!priorScoreOnly && lastWritten != null && qualificationSet(current) && !qualificationMatches(current, lastWritten)) {
    if (!(options.allowDowngrade && status === "not_a_lead")) return "user_locked";
  }
  try {
    await callrail(path, {
      method: "PUT",
      body: JSON.stringify({ lead_status: status }),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (status === "good_lead" && message.includes("400") && current === "previously_marked_good_lead") {
      // CallRail rejects good_lead on a previously marked call until that prior score is cleared.
      await callrail(path, { method: "PUT", body: JSON.stringify({ lead_status: null }) });
      await callrail(path, { method: "PUT", body: JSON.stringify({ lead_status: "good_lead" }) });
      return "written";
    }
    throw err;
  }
  return "written";
}

/** Clear thumbs Intake Manager set earlier. A person changing the score in CallRail stays put. */
export async function clearCallrailQualification(
  interactionId: string,
  lastWritten: CallrailQualification | null,
): Promise<SetCallrailQualificationResult> {
  const id = canonicalCallrailId(interactionId);
  if (!id || !callrailInteractionKind(id)) return "unchanged";
  const path = callrailInteractionPath(id);
  const payload = await callrail(
    callrailInteractionKind(id) === "form" ? `${path}?fields=tags,lead_status` : `${path}?fields=lead_status`,
  );
  if (callrailInteractionKind(id) === "form" && !("lead_status" in payload)) {
    throw new Error("CallRail did not return the form lead status.");
  }
  const current = String(payload.lead_status ?? "");
  if (!qualificationSet(current) || current === "previously_marked_good_lead") return "unchanged";
  if (lastWritten == null || !qualificationMatches(current, lastWritten)) return "user_locked";
  await callrail(path, {
    method: "PUT",
    body: JSON.stringify({ lead_status: null }),
  });
  return "written";
}

/** Inbound calls from one caller, used to put the same qualification on every call for that lead. */
export async function listCallsForPhone(phone: string, startDate: string, endDate: string): Promise<CallrailInboundCall[]> {
  if (!callrailConfigured()) return [];
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length < 10) return [];
  const calls: CallrailInboundCall[] = [];
  for (let page = 1; page <= 4; page += 1) {
    const params = new URLSearchParams({
      search: digits,
      start_date: startDate,
      end_date: endDate,
      direction: "inbound",
      per_page: "100",
      page: String(page),
    });
    const payload = await callrail(`/calls.json?${params.toString()}`);
    const list = Array.isArray(payload.calls) ? payload.calls : [];
    for (const row of list) {
      const call = inboundCallFromRow(row);
      if (!call) continue;
      if (call.phone.replace(/\D/g, "").slice(-10) !== digits) continue;
      calls.push(call);
    }
    const total = Number(payload.total_pages ?? page);
    if (page >= total || list.length === 0) break;
  }
  return calls;
}

/** Form submissions from one caller, used to put the same tags and qualification on every form for that lead. */
export async function listFormSubmissionsForPhone(phone: string, startDate: string, endDate: string): Promise<CallrailFormSubmission[]> {
  if (!callrailConfigured()) return [];
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length < 10) return [];
  // Form submissions document date_range, not search or start_date. Match the phone here.
  const listed = await listFormsSince(startDate);
  return listed.filter((form) => {
    if (!form.phone || form.phone.replace(/\D/g, "").slice(-10) !== digits) return false;
    return form.startedAt.slice(0, 10) <= endDate;
  });
}
