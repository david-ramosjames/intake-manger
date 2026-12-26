import Link from "next/link";
import { CadenceEditor } from "@/components/CadenceEditor";
import { runCallrailTagSyncNow, saveCallrailTagSync, saveSequenceHours, syncCallrailCatalog } from "@/lib/ops-actions";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { loadStaff } from "@/lib/identity";
import {
  cadenceFromSteps,
  CALL_SEQUENCES,
  CALL_SEQUENCE_DETAIL,
  CALL_SEQUENCE_LABEL,
  isCallSequence,
  loadWorkHours,
  minutesToClock,
  type CallSequenceId,
  type WorkHours,
} from "@/lib/sequences";
import { requireAdmin } from "@/lib/session";
import { buttonQuiet } from "@/lib/ui";

export const maxDuration = 300;

type Step = {
  sequence: string;
  queue: string;
  position: number;
  delay_minutes: number;
  callback_window: string | null;
};

export default async function SequencesPage({
  searchParams,
}: {
  searchParams: Promise<{
    sequence?: string;
    saved?: string;
    callrail_sync?: string;
    checked?: string;
    written?: string;
    failed?: string;
  }>;
}) {
  const params = await searchParams;
  const sequence: CallSequenceId = isCallSequence(params.sequence) ? params.sequence : "first_talk";
  const { supabase } = await requireAdmin();
  const [{ data: steps, error }, { data: tags }, hours, staff, tagState] = await Promise.all([
    supabase.from("sequence_steps").select("sequence, queue, position, delay_minutes, callback_window").order("position"),
    supabase.from("callrail_tags").select("name").order("name"),
    loadWorkHours(supabase),
    loadStaff(supabase),
    createSupabaseServiceClient().from("callrail_tag_state").select("enabled").eq("id", "nightly").maybeSingle(),
  ]);
  const tagSyncOn = tagState.data?.enabled === true;
  const rows = ((steps ?? []) as Step[]).filter((step) => step.sequence === sequence);
  const staffNames = staff.map((person) => person.name);
  const syncNotice =
    params.callrail_sync === "done"
      ? `CallRail sync finished. Checked ${params.checked ?? "0"}, wrote ${params.written ?? "0"}, failed ${params.failed ?? "0"}.`
      : params.callrail_sync
        ? params.callrail_sync.toLowerCase().includes("permission") ||
            params.callrail_sync.toLowerCase().includes("forbidden") ||
            params.callrail_sync.toLowerCase().includes("failed")
          ? `CallRail sync failed: ${params.callrail_sync}`
          : `CallRail sync did not run: ${params.callrail_sync}`
        : null;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <h1 className="text-2xl font-semibold tracking-tight text-navy">Sequences</h1>
      <p className="mt-1 max-w-3xl text-sm text-slate-600">
        {CALL_SEQUENCE_LABEL[sequence]}. {CALL_SEQUENCE_DETAIL[sequence]} A lead can move to another sequence,
        and that sequence starts over at its own day 1. A callback stays inside the chosen window. Match last
        contact keeps that time when it was during business hours.
      </p>
      {error ? <p className="mt-3 text-sm text-red-700">{error.message}</p> : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {CALL_SEQUENCES.map((id) => (
          <Link
            key={id}
            href={`/sequences?sequence=${id}`}
            className={`rounded-full px-3 py-1.5 text-sm font-medium ${
              id === sequence ? "bg-navy text-white" : "border border-slate-300 bg-white text-slate-700"
            }`}
          >
            {CALL_SEQUENCE_LABEL[id]}
          </Link>
        ))}
      </div>

      <div className="mt-4">
        <CadenceEditor key={`${sequence}-${params.saved ?? "edit"}`} sequence={sequence} initial={cadenceFromSteps(rows)} saved={Boolean(params.saved)} />
      </div>

      <div className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-white px-5 py-4 text-sm">
        <form action={saveCallrailTagSync} className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-slate-700">
            <input type="checkbox" name="callrail_tag_sync" value="yes" defaultChecked={tagSyncOn} />
            Write CallRail tags and qualification at 2 PM and 10 PM
          </label>
          <button type="submit" className="rounded bg-brand px-2 py-1 text-xs font-medium text-navy">
            Save
          </button>
        </form>
        <form action={runCallrailTagSyncNow}>
          <button
            type="submit"
            disabled={!tagSyncOn}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Run CallRail sync now
          </button>
        </form>
        <p className="text-xs text-slate-500">
          {tagSyncOn
            ? "On. Tags and thumbs are written to calls and form submissions at 2 PM and 10 PM Central for leads from 12/15/2026 on. Older CallRail history stays manual. A change made in CallRail is left alone. Use Run now for a catch-up outside those times."
            : "Off. CallRail tags and qualification are not written. Turn the switch on before running a catch-up."}
        </p>
        {syncNotice ? <p className="text-xs text-slate-700">{syncNotice}</p> : null}
      </div>

      <details className="mt-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <summary className={`${buttonQuiet} w-fit cursor-pointer list-none`}>More options</summary>
        <p className="mt-2 text-xs text-slate-500">
          Slack call reminders post during these hours. Saturday and Sunday apply to every sequence. Uncheck Sat or Sun to pause weekend call tags.
          The callback itself is still placed in the morning, lunch, or afternoon window on open days.
          Saturday and Sunday callback windows start at 9:00 AM. Weekdays still start at 8:30 AM.
          Weekend call tag overrides the weekday sticky owner for reminders that fall on an open Saturday or Sunday.
        </p>
        <HoursForm sequence={sequence} hours={hours[sequence]} staffNames={staffNames} />
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold">CallRail tags</h2>
          <form action={syncCallrailCatalog}>
            <button type="submit" className="rounded border border-slate-300 px-2 py-1 text-xs">
              Pull from CallRail
            </button>
          </form>
        </div>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          {(tags ?? []).map((tag) => (tag as { name: string }).name).join(", ") || "No tags pulled yet."}
        </p>
      </details>
    </main>
  );
}

function HoursForm({
  sequence,
  hours,
  staffNames,
}: {
  sequence: CallSequenceId;
  hours: WorkHours;
  staffNames: string[];
}) {
  const weekendCaller =
    hours.weekendCaller && staffNames.includes(hours.weekendCaller) ? hours.weekendCaller : hours.weekendCaller || "";
  return (
    <form action={saveSequenceHours} className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <input type="hidden" name="sequence" value={sequence} />
      <span className="text-slate-600">Mon–Fri</span>
      <TimeRange name="weekday" start={hours.weekdayStart} end={hours.weekdayEnd} />
      <DayToggle name="saturday" label="Sat" start={hours.saturdayStart} end={hours.saturdayEnd} />
      <DayToggle name="sunday" label="Sun" start={hours.sundayStart} end={hours.sundayEnd} />
      <label className="inline-flex items-center gap-1 text-slate-600">
        Weekend call tag
        <select name="weekend_caller" defaultValue={weekendCaller} className="rounded border border-slate-300 px-1 py-0.5">
          <option value="">Weekday owner</option>
          {hours.weekendCaller && !staffNames.includes(hours.weekendCaller) ? (
            <option value={hours.weekendCaller}>{hours.weekendCaller}</option>
          ) : null}
          {staffNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="rounded bg-brand px-2 py-1 text-xs font-medium text-navy">
        Save hours
      </button>
    </form>
  );
}

function TimeRange({ name, start, end }: { name: string; start: number; end: number }) {
  return (
    <span className="inline-flex items-center gap-1">
      <input name={`${name}_start`} type="time" required defaultValue={minutesToClock(start)} className="rounded border border-slate-300 px-1 py-0.5" />
      <span className="text-slate-400">–</span>
      <input name={`${name}_end`} type="time" required defaultValue={minutesToClock(end)} className="rounded border border-slate-300 px-1 py-0.5" />
    </span>
  );
}

function DayToggle({
  name,
  label,
  start,
  end,
}: {
  name: string;
  label: string;
  start: number | null;
  end: number | null;
}) {
  const open = start != null && end != null;
  return (
    <span className="inline-flex items-center gap-1">
      <label className="inline-flex items-center gap-1 text-slate-600">
        <input type="checkbox" name={`${name}_open`} value="yes" defaultChecked={open} />
        {label}
      </label>
      <TimeRange name={name} start={start ?? 9 * 60} end={end ?? 18 * 60} />
    </span>
  );
}
