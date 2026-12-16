import { DEFAULT_WORK_HOURS, type WorkHours } from "@/lib/sequences";

const ZONE = "America/Chicago";

// Reuse the fixed locale and time zone options across rows. Only construct formatters this route uses.
function lazyFormatter(locale: string, options: Intl.DateTimeFormatOptions) {
  let instance: Intl.DateTimeFormat | undefined;
  return () => (instance ??= new Intl.DateTimeFormat(locale, options));
}

const getQueueDateFormatter = lazyFormatter("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const getQueueTimeFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const getChicagoTimeFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

const getShortCallDayFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
});

const getCallTimeFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  hour: "numeric",
  minute: "2-digit",
});

const getLongCallDayFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  weekday: "long",
  month: "short",
  day: "numeric",
});

const getChicagoDayFormatter = lazyFormatter("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const getLocalTimePartsFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

const getChicagoPartsFormatter = lazyFormatter("en-US", {
  timeZone: ZONE,
  hourCycle: "h23",
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Arrival stamp for the work-queue date column. A date-only value has no clock time. */
export function formatQueueStamp(value: string | null | undefined): { label: string; key: string } {
  if (!value) return { label: "—", key: "" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    const label = getQueueDateFormatter().format(new Date(Date.UTC(year, month - 1, day)));
    return { label, key: value };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { label: "—", key: "" };
  const parts = getQueueTimeFormatter().formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const label = `${pick("month")} ${pick("day")}, ${pick("year")}\n${pick("hour")}:${pick("minute")} ${pick("dayPeriod")}`.replace("  ", " ");
  return { label, key: date.toISOString() };
}

export function formatChicago(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return getChicagoTimeFormatter().format(date);
}

function callDayLabel(date: Date): string {
  const day = chicagoDay(date);
  const today = chicagoDay(new Date());
  if (day === today) return "Today";
  if (day === shiftDay(today, 1)) return "Tomorrow";
  const parts = getShortCallDayFormatter().formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("weekday")} ${pick("month")} ${pick("day")}`;
}

/** Morning, Lunch, or Afternoon. A time outside those blocks has no window name. */
export function callWindowName(value: string | Date): "Morning" | "Lunch" | "Afternoon" | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = chicagoParts(date);
  const minute = parts.hour * 60 + parts.minute;
  if (minute >= 8 * 60 + 30 && minute < 11 * 60 + 30) return "Morning";
  if (minute >= 11 * 60 + 30 && minute < 14 * 60 + 30) return "Lunch";
  if (minute >= 14 * 60 + 30 && minute < 17 * 60 + 30) return "Afternoon";
  return null;
}

export function formatCallWhen(value: string | null | undefined): string {
  if (!value) return "No call";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No call";
  const time = getCallTimeFormatter().format(date);
  return `${callDayLabel(date)} ${time}`;
}

/** The day and the call window. The minute inside the window stays off the label. */
export function formatCallWindow(value: string | null | undefined): string {
  if (!value) return "No call";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No call";
  const window = callWindowName(date);
  const day = callDayLabel(date);
  return window ? `${day} ${window}` : formatCallWhen(value);
}

/** Today, Tomorrow, or a full weekday and date. Used to group upcoming calls. */
export function formatCallDayHeading(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const relative = callDayLabel(date);
  if (relative === "Today" || relative === "Tomorrow") return relative;
  return getLongCallDayFormatter().format(date);
}

/** Calendar day for the next-action filter. Today and Tomorrow stay words. */
export function formatCallDay(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return callDayLabel(date);
}

function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + days));
  return next.toISOString().slice(0, 10);
}

export function chicagoDay(value: string | Date): string {
  return getChicagoDayFormatter().format(value instanceof Date ? value : new Date(value));
}

export function chicagoLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = chicagoParts(date);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

/** datetime-local values are Central wall time. The server clock is not. */
export function chicagoLocalToIso(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) throw new Error("Choose a callback date and time.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute);
  const parts = getLocalTimePartsFormatter().formatToParts(new Date(utcGuess));
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const shown = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"));
  return new Date(utcGuess - (shown - utcGuess)).toISOString();
}

export type ChicagoParts = { year: number; month: number; day: number; hour: number; minute: number; dow: number };

export function chicagoParts(date: Date): ChicagoParts {
  const parts = getChicagoPartsFormatter().formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const weekday = pick("weekday");
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday);
  const hour = Number(pick("hour"));
  return {
    year: Number(pick("year")),
    month: Number(pick("month")),
    day: Number(pick("day")),
    hour: hour === 24 ? 0 : hour,
    minute: Number(pick("minute")),
    dow,
  };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Callback sequences start at 9:00 AM on Saturday and Sunday. A later saved start stays later. */
const WEEKEND_CALLBACK_START = 9 * 60;

function weekendStart(start: number, end: number): number {
  if (start < WEEKEND_CALLBACK_START && WEEKEND_CALLBACK_START < end) return WEEKEND_CALLBACK_START;
  return start;
}

function windowFor(dow: number, hours: WorkHours): { start: number; end: number } | null {
  if (dow === 0) {
    if (hours.sundayStart == null || hours.sundayEnd == null) return null;
    return { start: weekendStart(hours.sundayStart, hours.sundayEnd), end: hours.sundayEnd };
  }
  if (dow === 6) {
    if (hours.saturdayStart == null || hours.saturdayEnd == null) return null;
    return { start: weekendStart(hours.saturdayStart, hours.saturdayEnd), end: hours.saturdayEnd };
  }
  return { start: hours.weekdayStart, end: hours.weekdayEnd };
}

function clock(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** True when this instant is inside the sequence's open window. */
export function withinWorkHours(date: Date, hours: WorkHours = DEFAULT_WORK_HOURS): boolean {
  const parts = chicagoParts(date);
  const window = windowFor(parts.dow, hours);
  if (!window) return false;
  const minute = parts.hour * 60 + parts.minute;
  return minute >= window.start && minute < window.end;
}

/** True when this Chicago calendar day has an open call window. */
export function callDayOpen(day: string, hours: WorkHours = DEFAULT_WORK_HOURS): boolean {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return windowFor(dow, hours) != null;
}

/**
 * Next time a call tag is allowed to post.
 * A clock time on a closed day (Saturday and Sunday while those are unchecked) moves to the next open day at the same minute.
 * A time already inside an open window stays put.
 */
export function nextOpenCallInstant(iso: string, hours: WorkHours = DEFAULT_WORK_HOURS): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  const parts = chicagoParts(instant);
  const minute = parts.hour * 60 + parts.minute;
  for (let add = 0; add < 10; add += 1) {
    const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + add));
    const window = windowFor(shifted.getUTCDay(), hours);
    if (!window) continue;
    if (add === 0 && minute >= window.end) continue;
    const use = minute >= window.start && minute < window.end ? minute : window.start;
    const day = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
    return chicagoLocalToIso(`${day}T${clock(use)}`);
  }
  return instant.toISOString();
}

/** Move a call to the next open minute for this sequence. Times already inside the window stay put. */
export function snapToWorkHours(iso: string, hours: WorkHours = DEFAULT_WORK_HOURS): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  const parts = chicagoParts(instant);
  const minute = parts.hour * 60 + parts.minute;
  for (let add = 0; add < 8; add += 1) {
    const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + add));
    const window = windowFor(shifted.getUTCDay(), hours);
    if (!window) continue;
    if (add === 0) {
      if (minute >= window.start && minute < window.end) return instant.toISOString();
      if (minute >= window.end) continue;
    }
    const day = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
    return chicagoLocalToIso(`${day}T${clock(window.start)}`);
  }
  return instant.toISOString();
}
