/** Who screened and who did the intake, from the people actually on the calls. */

export type HandlerLeg = {
  at: number;
  name: string;
  seconds: number;
};

const INTAKE_FIRST = /^(andrea|roman|valeria|claudia|liz)\b/i;

export function isSharedSeat(name: string | null | undefined): boolean {
  const value = String(name || "").replace(/\s+/g, " ").trim();
  if (!value) return false;
  return /^(legal assistant|paralegal(?:\s*\d+)?|intake specialist|attorney(?:\s*\d+)?|executive assistant)$/i.test(value)
    || /ramos james executive assistant/i.test(value);
}

export function isLegalAssistantSeat(name: string | null | undefined): boolean {
  return /^legal assistant$/i.test(String(name || "").replace(/\s+/g, " ").trim());
}

const LEGAL_ASSISTANT_FIRST = new Set(["jackie", "roman"]);

function firstName(name: string | null | undefined): string {
  return String(name || "").trim().split(/\s+/)[0] || "";
}

function introducedAs(transcript: string, label: string): boolean {
  const name = label.trim();
  if (!transcript || name.length < 3) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const intro = new RegExp(
    `(?:this is|i(?:'m| am)|my name is|speaking(?: with)?|hablas?\\s+con|le\\s+habla|mi\\s+nombre\\s+es|soy)\\s+${esc}\\b|\\b${esc}\\s+(?:speaking|here)`,
    "i",
  );
  return intro.test(transcript);
}

/** The Legal Assistant login is Jackie or Roman. Name them from the call intro. */
export function legalAssistantFromTranscript(
  transcript: string | null | undefined,
  staff: { name: string }[],
): string | null {
  const text = String(transcript || "");
  if (!text) return null;
  const people = staff.filter((person) => {
    const first = firstName(person.name).toLowerCase();
    if (!LEGAL_ASSISTANT_FIRST.has(first)) return false;
    return staff.filter((other) => firstName(other.name).toLowerCase() === first).length === 1;
  });
  const hits = people.filter(
    (person) => introducedAs(text, person.name) || introducedAs(text, firstName(person.name)),
  );
  return hits.length === 1 ? hits[0].name : null;
}

export function isIntakeRoster(name: string | null | undefined): boolean {
  return INTAKE_FIRST.test(String(name || "").trim());
}

/**
 * Screener is whoever answered or placed the call first.
 * A later person on the intake roster (Andrea, Roman, Valeria, Claudia, Liz) did the intake.
 * One person the whole time is also the intake once the lead is a consult or qualified.
 * When that is still unclear, the person who was on the phone much longer is the intake.
 */
export function handlersFromLegs(
  legs: HandlerLeg[],
  needsIntake: boolean,
): { screen: string | null; intake: string | null } {
  const ordered = legs.filter((leg) => leg.name && leg.at).sort((a, b) => a.at - b.at);
  if (!ordered.length) return { screen: null, intake: null };
  const screen = ordered[0].name;
  const seconds = new Map<string, number>();
  for (const leg of ordered) seconds.set(leg.name, (seconds.get(leg.name) || 0) + Math.max(0, leg.seconds));
  const names = [...seconds.keys()];
  if (names.length === 1) return { screen, intake: needsIntake ? screen : null };

  const received = [...ordered].reverse().find((leg) => leg.name !== screen && isIntakeRoster(leg.name));
  if (received) return { screen, intake: received.name };

  if (!needsIntake) return { screen, intake: null };
  const ranked = [...names].sort((a, b) => (seconds.get(b) || 0) - (seconds.get(a) || 0));
  const longer = ranked[0];
  const longSeconds = seconds.get(longer) || 0;
  const nextSeconds = seconds.get(ranked[1]) || 0;
  if (longSeconds >= 8 * 60 && longSeconds >= nextSeconds * 2) return { screen, intake: longer };
  return { screen, intake: null };
}
