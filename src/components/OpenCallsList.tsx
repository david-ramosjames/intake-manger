"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { OpenCallPlan } from "@/components/OpenCallPlan";
import { LeadDrawer, type QueueRow } from "@/components/WorkQueue";
import type { StaffPerson } from "@/lib/identity";
import type { ReferralDestination } from "@/lib/referrals";

export type OpenCallCard = {
  id: string;
  leadId: string;
  title: string;
  phone: string | null;
  sequenceLabel: string;
  dueLabel: string;
  dayLabel: string;
  overdue: boolean;
  placeLabel: string;
  placeHref: string | null;
  quoUrl: string | null;
  assignedName: string;
  consultName: string;
  consulted: boolean;
  tagName: string;
  dueAt: string;
};

function tagLabel(name: string): string {
  return name === "Outbound" ? "Slack Outbound" : name;
}

export function OpenCallsList({
  view,
  waitingCount,
  upcomingCount,
  jobs,
  destinations,
  templates,
  propertyDamageGuides = { en: "", es: "" },
  staff,
  staffNames,
  tagCounts,
  tag,
  completed,
  autoClosed,
  admin = false,
  initialRow,
}: {
  view: "waiting" | "upcoming";
  waitingCount: number;
  upcomingCount: number;
  jobs: OpenCallCard[];
  destinations: ReferralDestination[];
  templates: { en: string; es: string };
  propertyDamageGuides?: { en: string; es: string };
  staff: StaffPerson[];
  staffNames: string[];
  tagCounts: { name: string; count: number }[];
  tag: string;
  completed: number;
  autoClosed: number;
  admin?: boolean;
  initialRow?: QueueRow | null;
}) {
  const [selectedId, setSelectedId] = useState(initialRow?.id ?? "");
  const [row, setRow] = useState<QueueRow | null>(initialRow ?? null);

  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // A partial call card must never initialize the editable lead form.
  useEffect(() => {
    if (!selectedId || row?.id === selectedId) return;
    const controller = new AbortController();
    fetch(`/api/leads/${selectedId}/shelf`, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { row?: QueueRow } | null) => {
        if (controller.signal.aborted) return;
        const lead = payload?.row;
        if (lead?.id !== selectedId || lead.email === undefined || lead.caseType === undefined) {
          setLoadFailed(true);
          return;
        }
        setRow(lead);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [selectedId, row?.id, attempt]);

  function openLead(job: OpenCallCard) {
    setSelectedId(job.leadId);
    if (selectedId !== job.leadId) {
      setRow(null);
      setLoadFailed(false);
    }
    window.history.replaceState(null, "", callsHref(view, job.leadId, tag));
  }

  function closeLead() {
    setSelectedId("");
    setRow(null);
    window.history.replaceState(null, "", callsHref(view, "", tag));
  }

  const selected = row?.id === selectedId ? row : null;

  return (
    <>
      <div className="mt-6 flex flex-wrap items-center gap-2">
        <Link
          href={callsHref("waiting", selectedId, tag)}
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${
            view === "waiting" ? "bg-brand text-navy" : "bg-white text-slate-700 ring-1 ring-slate-200"
          }`}
        >
          Past due
          <span
            className={`inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
              view === "waiting" ? "bg-accent text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            {waitingCount}
          </span>
        </Link>
        <Link
          href={callsHref("upcoming", selectedId, tag)}
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${
            view === "upcoming" ? "bg-brand text-navy" : "bg-white text-slate-700 ring-1 ring-slate-200"
          }`}
        >
          Upcoming Calls
          <span
            className={`inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
              view === "upcoming" ? "bg-accent text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            {upcomingCount}
          </span>
        </Link>
        <p className="ml-auto text-sm text-slate-700">
          <span className="font-semibold text-navy">{completed}</span> completed
          <span className="mx-2 text-slate-300">·</span>
          <span className="font-semibold text-navy">{autoClosed}</span> auto-closed
        </p>
      </div>
      {tagCounts.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-sm text-slate-600">Tagged</span>
          <Link
            href={callsHref(view, selectedId, "")}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${
              !tag ? "bg-brand text-navy" : "bg-white text-slate-700 ring-1 ring-slate-200"
            }`}
          >
            Everyone
          </Link>
          {tagCounts.map((person) => {
            const active = tag === person.name;
            return (
              <Link
                key={person.name}
                href={callsHref(view, selectedId, person.name)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${
                  active ? "bg-brand text-navy" : "bg-white text-slate-700 ring-1 ring-slate-200"
                }`}
              >
                {tagLabel(person.name)}
                <span
                  className={`inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                    active ? "bg-accent text-white" : "bg-slate-100 text-slate-700"
                  }`}
                >
                  {person.count}
                </span>
              </Link>
            );
          })}
        </div>
      ) : null}

      <div className={`mt-6 grid items-start gap-4 ${selectedId ? "lg:grid-cols-[minmax(0,1fr)_28rem]" : ""}`}>
        <ul className="min-w-0 space-y-3">
          {jobs.map((job, index) => (
            <li key={job.id} className="space-y-3">
              {view === "upcoming" && job.dayLabel && jobs[index - 1]?.dayLabel !== job.dayLabel ? (
                <h2 className="pt-1 text-sm font-semibold text-navy">{job.dayLabel}</h2>
              ) : null}
            <div
              className={`rounded-lg border border-slate-200 bg-white p-4 text-sm ${
                job.leadId === selectedId ? "bg-brand/10" : ""
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <button
                    type="button"
                    onClick={() => openLead(job)}
                    className="text-left text-sm font-medium text-navy hover:underline"
                  >
                    {job.title}
                  </button>
                  {job.phone ? <span className="text-slate-500"> · {job.phone}</span> : null}
                  <p className="mt-1 font-medium text-slate-800">{job.sequenceLabel}</p>
                  <p className="mt-1 text-slate-700">
                    {job.overdue ? "Waiting since" : "Due"} {job.dueLabel}
                  </p>
                </div>
                <span className="flex flex-col items-end gap-0.5">
                  {job.quoUrl ? (
                    <a href={job.quoUrl} className="font-medium text-navy underline" target="_blank" rel="noreferrer">
                      Quo
                    </a>
                  ) : null}
                  {job.placeHref ? (
                    <a href={job.placeHref} className="font-medium text-navy underline" target="_blank" rel="noreferrer">
                      Slack
                    </a>
                  ) : (
                    <span className="text-slate-500">{job.placeLabel}</span>
                  )}
                </span>
              </div>
              <OpenCallPlan
                jobId={job.id}
                dueAt={job.dueAt}
                assignedName={job.assignedName}
                consultName={job.consultName}
                consulted={job.consulted}
                staff={staff}
              />
            </div>
            </li>
          ))}
          {jobs.length === 0 ? (
            <li className="text-sm text-slate-500">
              {tag
                ? "No calls for that person in this list."
                : view === "upcoming"
                  ? "No upcoming calls are scheduled."
                  : "Every due call has a return in the log."}
            </li>
          ) : null}
        </ul>
        {selected ? (
          <LeadDrawer
            key={selected.id}
            row={selected}
            destinations={destinations}
            templates={templates}
            propertyDamageGuides={propertyDamageGuides}
            staff={staffNames}
            admin={admin}
            onClose={closeLead}
          />
        ) : selectedId ? (
          <aside className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <p role={loadFailed ? "alert" : "status"}>
                {loadFailed ? "Could not load this lead." : "Loading lead details…"}
              </p>
              <button type="button" onClick={closeLead} className="text-navy underline">Close</button>
            </div>
            {loadFailed ? (
              <button
                type="button"
                className="mt-3 font-medium text-navy underline"
                onClick={() => {
                  setLoadFailed(false);
                  setAttempt((value) => value + 1);
                }}
              >
                Try again
              </button>
            ) : null}
          </aside>
        ) : null}
      </div>
    </>
  );
}

function callsHref(view: "waiting" | "upcoming", leadId?: string, tag?: string): string {
  const params = new URLSearchParams();
  if (view === "upcoming") params.set("view", "upcoming");
  if (leadId) params.set("lead", leadId);
  if (tag) params.set("tag", tag);
  const query = params.toString();
  return query ? `/open-calls?${query}` : "/open-calls";
}
