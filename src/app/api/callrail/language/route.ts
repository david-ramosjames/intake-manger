import { canonicalCallrailId, languageForCallerPhone, languageForCallrailId } from "@/lib/callrail";
import { rememberPreferredLanguage } from "@/lib/preferred-language-fill";
import { createSupabaseServiceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";

/** The text service asks this before the first missed-call text. CallRail credentials stay here. */
export async function POST(request: Request) {
  const token = process.env.INTAKE_ENROLL_TOKEN || process.env.SMS_FOLLOWUP_TOKEN || "";
  const header = request.headers.get("authorization") ?? "";
  if (!token || header !== `Bearer ${token}`) {
    return new Response("unauthorized", { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as { call_id?: unknown; phone?: unknown } | null;
  const callId = canonicalCallrailId(typeof body?.call_id === "string" ? body.call_id : "") ?? "";
  const phone = typeof body?.phone === "string" ? body.phone : "";
  const validCall = /^CAL[0-9a-f]+$/i.test(callId);
  let language = validCall ? await languageForCallrailId(callId) : null;
  let resolvedCallId = validCall ? callId : null;
  if (!language && phone.replace(/\D/g, "").length >= 10) {
    const found = await languageForCallerPhone(phone);
    language = found.language;
    resolvedCallId = found.callId || resolvedCallId;
  }
  if (language === "en" || language === "es") {
    try {
      await rememberPreferredLanguage(createSupabaseServiceClient(), {
        language,
        phone,
        callId: resolvedCallId,
      });
    } catch {
      // The text can still go out in this language. The queue fill retries on the cron.
    }
  }
  return Response.json({ language, call_id: resolvedCallId });
}
