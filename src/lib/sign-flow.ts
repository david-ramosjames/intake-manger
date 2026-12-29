/** Tell Sign Flow to stop reminder texts for a closed lead. No-op until the service is connected. */

function config() {
  const base = process.env.SIGNFLOW_BASE_URL?.replace(/\/$/, "");
  const token = process.env.SIGNFLOW_INTAKE_TOKEN;
  return { base, token };
}

/** Re-check Sign Flow after a late phone or email, so a signed contract can close the lead. */
export async function rematchSignFlowLead(input: {
  phone?: string | null;
  email?: string | null;
}): Promise<{ ok: boolean; matched?: number; reason?: string }> {
  const phone = input.phone?.trim() || "";
  const email = input.email?.trim() || "";
  if (!phone && !email.includes("@")) return { ok: false, reason: "missing_contact" };
  const { base, token } = config();
  if (!base || !token) return { ok: false, reason: "not_configured" };
  const response = await fetch(`${base}/api/intake/rematch-lead`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ phone: phone || null, email: email || null }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!response) return { ok: false, reason: "unreachable" };
  const data = (await response.json().catch(() => null)) as { ok?: boolean; matched?: number } | null;
  if (!response.ok || !data?.ok) return { ok: false, reason: "failed" };
  return { ok: true, matched: data.matched ?? 0 };
}

export async function stopSignFlowReminders(
  phone: string,
  actor: string,
): Promise<{ ok: boolean; reason?: string; stopped?: number }> {
  const { base, token } = config();
  if (!base || !token) return { ok: false, reason: "not_configured" };
  const response = await fetch(`${base}/api/intake/stop-reminders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ phone, actor }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!response) return { ok: false, reason: "unreachable" };
  const data = (await response.json().catch(() => null)) as { ok?: boolean; reason?: string; stopped?: number } | null;
  if (!data) return { ok: false, reason: "unreachable" };
  return { ok: Boolean(data.ok), reason: data.reason, stopped: data.stopped };
}
