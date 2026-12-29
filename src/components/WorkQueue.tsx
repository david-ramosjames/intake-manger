"use client";

import { createContext, memo, useActionState, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type MouseEvent, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { IdentityMark } from "@/components/IdentityMark";
import { CLOSE_SUGGESTION_LABEL } from "@/lib/funnel";
import { handlerChoices, heardClientName } from "@/lib/identity";
import { DATA_ERROR_CLASS, DATA_ERROR_TAG, EXCLUDED_CALLER_CLASSES, NON_LEAD_TAG } from "@/lib/caller-class";
import { SIZE_TAGS, declineOptions, selectedDecline, selectedOne } from "@/lib/tags";
import type { LeadEntry } from "@/lib/lead-entry";
import { canonicalLeadSource, caseTypeChoices, emailIsUnavailable, EMAIL_NOT_AVAILABLE, isSourceType, leadSourceFromText, nameIsUnavailable, officialCaseType, PI_CASE_TYPES, SOURCE_TYPE_OPTIONS, standardLeadEmail } from "@/lib/leads";
import {
  OTHER_LAW_FIRM,
  allowsOtherLawFirm,
  findSourceOption,
  getCategoriesForType,
  getLeadSourceChoices,
  getSourcesForCategory,
  isListedLeadSource,
  isSourceCategory,
  type SourceCategory,
  type SourceType,
} from "@/lib/source-options";
import { closeGaps, consultationIntakeError, gapsFromCloseMessage, lostCloseMessage, referralCloseMessage, type ClosePath } from "@/lib/close-ready";
import { callJobHeaderClass, callJobLabel } from "@/lib/call-grade";
import { LOST_LEAD_REASONS, isLostLeadReason, type LostLeadReason } from "@/lib/funnel";
import { classifyNonLead, confirmCloseSuggestion, confirmSigned, markPriority, markReferralAlreadySent, markReferralDeclined, reopenClosedLead, reviewPrioritySuggestion, resolveIdentity, saveLeadDetails, sendReferral, setLeadHandler, setNextAction, setPreferredLanguage, startTextSequence, stopTextSequence } from "@/lib/ops-actions";
import {
  firmsForReferralLanguage,
  isGuideReferral,
  PRACTICE_AREAS,
  referralFirms,
  renderPropertyDamageSms,
  renderReferralSms,
  type ReferralDestination,
} from "@/lib/referrals";
import type { NextActionLine } from "@/lib/next-action";
import { chicagoLocalInput, formatChicago } from "@/lib/time";
import { ButtonLabel } from "@/components/ButtonLabel";
import { buttonPrimary, buttonSecondary } from "@/lib/ui";
import { inArrivedRange, useWorkFilters } from "@/components/WorkFilters";
import { phoneMatches, phoneTail, toE164 } from "@/lib/phone";
import { DEFAULT_TEXT_SEQUENCE, matchesQueue, TEXT_SEQUENCES, textSequenceLabel } from "@/lib/queue";
import { DEFAULT_REFERRAL_FROM, REFERRAL_FROM_LINES, quoLineLabel } from "@/lib/quo-settings";
import { matchesPriorityFilter } from "@/lib/work-queue-options";

type DrawerNotice = { tone: "saving" | "saved" | "error"; text: string };
const DrawerNoticeContext = createContext<(notice: DrawerNotice | null) => void>(() => {});
const ConsultChoiceContext = createContext<"yes" | "no" | "">("");
const SetConsultChoiceContext = createContext<(value: "yes" | "no" | "") => void>(() => {});

const UNCONFIRMED_SAVE = "Could not confirm the save. Reload the lead and check your changes before trying again.";

function useNotedSubmit() {
  const notify = useContext(DrawerNoticeContext);
  const [pending, setPending] = useState(false);
  async function submit(task: () => Promise<void>) {
    setPending(true);
    notify({ tone: "saving", text: "Saving…" });
    try {
      await task();
      notify({ tone: "saved", text: "Saved" });
    } catch (err) {
      const text = err instanceof Error ? err.message : "Could not save.";
      notify({ tone: "error", text: text.includes("Server Components render") ? UNCONFIRMED_SAVE : text });
    } finally {
      setPending(false);
    }
  }
  return { pending, submit };
}

export type QueueRow = {
  id: string;
  title: string;
  samePhone: { id: string; title: string; label: string }[];
  closeSuggestion: "decline" | "not_interested" | "not_a_lead" | null;
  identityStatus: LeadIdentity | null;
  identityEvidence: string | null;
  suggestedName: string | null;
  accident: string;
  caseType: string;
  leadSource: string;
  sourceType: string;
  sourceCategory: string;
  when: string;
  openedLabel: string;
  openedKey: string;
  consulted: "yes" | "no" | "";
  signedDate: string;
  priority: string | null;
  prioritySuggestion: string | null;
  actionTitle: string | null;
  label: string;
  stageClassName: string;
  stageStripe: string;
  step: string;
  tags: string[];
  callrail: boolean;
  declineReason: string | null;
  qualifiedLabel: string;
  consultWhen: string;
  desired: string;
  desiredLocked: boolean;
  signed: boolean;
  lostReason: LostLeadReason | null;
  nonPi: boolean;
  practiceArea: string | null;
  referralSent: boolean;
  referralDeclined: boolean;
  referralFirm: string | null;
  callerClass: string | null;
  preferredLanguage: "en" | "es" | null;
  /** Landing page, form, tracker, or campaign already shows English or Spanish. */
  languageSignal: boolean;
  confirmSigned: boolean;
  lastLabel: string;
  lastDays: number | null;
  consultKey: string;
  waiting: boolean;
  automationLabel: string;
  automationBad: boolean;
  signingOn: boolean;
  canStartText: boolean;
  quoUrl: string | null;
  slackUrl: string | null;
  leadName: string;
  phone: string | null;
  email: string | null;
  caseNumber: string | null;
  summary: string | null;
  owner: string | null;
  grade: string | null;
  screenBy: string | null;
  intakeBy: string | null;
  textsLive: boolean;
  textNext: string | null;
  sequenceLabel: string;
  agreementStatus: string | null;
  agreementSent: string | null;
  signingUrl: string | null;
  intakeHref: string | null;
  caseHref: string | null;
  calls: number;
  texts: number;
  age: number | null;
  cycle: "contact" | "information" | "signing" | "signed" | "closed";
  attention: boolean;
  nextCallLabel: string;
  callJobId: string | null;
  callTag: string | null;
  textJobId: string | null;
  reminderAt: string | null;
  nextAction: NextActionLine[];
  nextActionAt: string | null;
  nextDayKey: string;
  nextDayLabel: string;
  entry: LeadEntry;
};

type LeadIdentity = "ok" | "needs_review" | "confirmed";

type Touch = {
  id: string;
  type: string | null;
  direction: string | null;
  content: string | null;
  occurred_at: string | null;
  actor?: string | null;
  grade?: string | null;
  gradeReason?: string | null;
  gradeHandler?: string | null;
  jobs?: string | null;
  screenHandler?: string | null;
  intakeHandler?: string | null;
  screenGrade?: string | null;
  intakeGrade?: string | null;
};

type Column = "type" | "stage" | "consult" | "qualified" | "desired" | "last" | "automation";
type SortColumn = Column | "opened";

const STAGE_COLUMN: { id: "stage"; label: string; width: string } = { id: "stage", label: "Stage", width: "8%" };

const COLUMNS: { id: Exclude<Column, "type" | "stage">; label: string; width: string }[] = [
  { id: "consult", label: "Consult", width: "8%" },
  { id: "qualified", label: "Qualified", width: "8%" },
  { id: "desired", label: "Desired", width: "8%" },
  { id: "last", label: "Last contacted", width: "9%" },
  { id: "automation", label: "Automation", width: "8%" },
];

function ActionLines({ lines, layout = "stack" }: { lines: NextActionLine[]; layout?: "stack" | "row" }) {
  const shown = lines.filter((line) => line.when !== "None");
  if (!shown.length) {
    return <p className="text-slate-400">None scheduled</p>;
  }
  return (
    <>
      {shown.map((line) => {
        if (layout === "row") {
          return (
            <div key={`${line.label}:${line.at ?? line.when}`} className="flex justify-between gap-3">
              <dt className="text-slate-500">{line.label}</dt>
              <dd>{line.when}</dd>
            </div>
          );
        }
        return (
          <p key={`${line.label}:${line.at ?? line.when}`} className="text-slate-600">
            <span className="text-slate-500">{line.label}</span> {line.when}
          </p>
        );
      })}
    </>
  );
}

function parkedNonLead(row: Pick<QueueRow, "callerClass">): boolean {
  return EXCLUDED_CALLER_CLASSES.some((item) => item === row.callerClass);
}

function typeLabel(row: Pick<QueueRow, "accident" | "caseType" | "callerClass">): string {
  if (parkedNonLead(row)) return "";
  const candidates = [row.caseType, row.accident].map((value) => (value || "").trim()).filter((value) => value && value !== "—");
  for (const text of candidates) {
    const official = officialCaseType(text);
    if (official && official !== "Unknown / No Response") return official;
  }
  return "Not set";
}

function gradeLabel(row: QueueRow): string {
  return row.grade?.trim() || "Not set";
}

function priorityLabel(row: QueueRow): string {
  return row.priority ?? "None";
}

function screenByLabel(row: QueueRow): string {
  return row.screenBy?.trim() || "Not set";
}

function intakeByLabel(row: QueueRow): string {
  return row.intakeBy?.trim() || "Not set";
}

function sourceTypeLabel(row: QueueRow): string {
  return row.sourceType?.trim() || "Not set";
}

function leadSourceLabel(row: QueueRow): string {
  return row.leadSource?.trim() || "Not set";
}

function columnValue(row: QueueRow, column: Column): string {
  if (column === "type") return typeLabel(row);
  if (column === "stage") return row.label;
  if (column === "consult") return row.consultWhen;
  if (column === "qualified") return decisionLabel(row.qualifiedLabel);
  if (column === "desired") return decisionLabel(row.desired);
  if (column === "last") return row.lastLabel;
  return row.automationLabel;
}

function compareRecent(a: QueueRow, b: QueueRow): number {
  const left = a.openedKey || "";
  const right = b.openedKey || "";
  if (left !== right) return right < left ? -1 : 1;
  return a.title.localeCompare(b.title);
}

function decisionLabel(value: string): string {
  if (value === "Yes" || value === "No") return value;
  return "Not yet";
}

function matchesSearch(row: QueueRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const text = [row.title, row.leadName, row.phone, row.email, row.caseNumber, ...row.samePhone.map((item) => item.title)];
  if (text.some((value) => (value || "").toLowerCase().includes(needle))) return true;
  return phoneMatches(row.phone, query);
}

function phoneLabel(phone: string | null): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (ten.length === 10) return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  return phone?.trim() || "—";
}

function sortValue(row: QueueRow, column: SortColumn): string | number {
  if (column === "opened") return row.openedKey || "";
  if (column === "last") return row.lastDays ?? 9999;
  if (column === "consult") return row.consultKey || "9999-99-99";
  return columnValue(row, column).toLowerCase();
}

export function WorkQueue({
  rows: sourceRows,
  initialId,
  destinations,
  templates,
  propertyDamageGuides = { en: "", es: "" },
  staff,
  admin = false,
}: {
  rows: QueueRow[];
  initialId?: string;
  destinations: ReferralDestination[];
  templates: { en: string; es: string };
  propertyDamageGuides?: { en: string; es: string };
  staff: string[];
  admin?: boolean;
}) {
  const [liveText, setLiveText] = useState<{ ok: boolean; active: Record<string, { slug: string; nextAt: string | null }> } | null>(null);
  useEffect(() => {
    let cancel = false;
    async function pull() {
      const phones = [...new Set(sourceRows.map((row) => row.phone).filter(Boolean))];
      if (phones.length === 0) return;
      const response = await fetch("/api/text-sequences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phones }),
      }).catch(() => null);
      if (!response?.ok || cancel) return;
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        active?: Record<string, { slug: string; nextAt: string | null }>;
      } | null;
      if (!data || cancel) return;
      setLiveText({ ok: Boolean(data.ok), active: data.active ?? {} });
    }
    void pull();
    const timer = window.setInterval(() => void pull(), 20000);
    return () => {
      cancel = true;
      window.clearInterval(timer);
    };
  }, [sourceRows]);
  const rows = useMemo(() => {
    if (!liveText?.ok) return sourceRows;
    return sourceRows.map((row) => {
      // Closed / signed leads stay off — never re-show Stop SMS from a live poll lag.
      if (row.cycle === "closed" || row.cycle === "signed" || row.signed || row.lostReason) return row;
      const tail = phoneTail(row.phone);
      if (tail.length < 10) return row;
      const hit = liveText.active[tail];
      if (!hit) return row;
      const label = textSequenceLabel(hit.slug) ?? "Texts";
      if (row.textsLive && row.automationLabel === label) return row;
      return {
        ...row,
        textsLive: true,
        canStartText: false,
        textNext: hit.nextAt ?? row.textNext,
        automationLabel: label,
        automationBad: false,
      };
    });
  }, [liveText, sourceRows]);
  const { values } = useWorkFilters();
  const filtersNow = useDeferredValue(values);
  const router = useRouter();
  const lookedUp = useRef<string | null>(null);
  useEffect(() => {
    const query = values.q.trim();
    if (lookedUp.current === null) {
      lookedUp.current = query;
      return;
    }
    if (phoneTail(query).length < 7) return;
    if (rows.some((row) => phoneMatches(row.phone, query))) return;
    if (lookedUp.current === query) return;
    lookedUp.current = query;
    router.refresh();
  }, [values.q, rows, router]);
  const [selectedId, setSelectedId] = useState(initialId && rows.some((row) => row.id === initialId) ? initialId : "");
  const [shownId, setShownId] = useState(selectedId);
  const [, startOpening] = useTransition();
  const [referralOpenId, setReferralOpenId] = useState("");
  const [filters, setFilters] = useState<Partial<Record<Column, string>>>({});
  const [nextDay, setNextDay] = useState("");
  const [sort, setSort] = useState<{ column: SortColumn; dir: "asc" | "desc" } | null>({ column: "opened", dir: "desc" });
  const canLeave = useRef<() => boolean>(() => true);
  
  const pick = useCallback((id: string, { selected, displayed, referral }: RowSelection) => {
    if ((!selected || referral) && !canLeave.current()) return;
    setSelectedId(id);
    if (!displayed) startOpening(() => setShownId(id));
    if (referral) setReferralOpenId(id);
  }, [startOpening]);

  function closeDrawer() {
    if (!canLeave.current()) return;
    setSelectedId("");
    setShownId("");
  }

  const openRow = useRef<QueueRow | null>(null);
  const selectedFromList = rows.find((row) => row.id === selectedId) ?? null;
  if (selectedFromList) openRow.current = selectedFromList;
  const selected = selectedFromList ?? (selectedId && openRow.current?.id === selectedId ? openRow.current : null);
  const shown = useMemo(() => {
    const phoneSearch = phoneTail(filtersNow.q).length >= 7;
    return rows
      .filter((row) => phoneSearch || inArrivedRange(row.age, filtersNow.range))
      .filter((row) => phoneSearch || matchesQueue(filtersNow.queue, row.cycle, row.attention))
      .filter((row) => !nextDay || row.nextDayKey === nextDay)
      .filter((row) => matchesSearch(row, filtersNow.q))
      .filter((row) => !filtersNow.grade || gradeLabel(row) === filtersNow.grade)
      .filter((row) => matchesPriorityFilter(priorityLabel(row), filtersNow.priority))
      .filter((row) => !filtersNow.sourceType || sourceTypeLabel(row) === filtersNow.sourceType)
      .filter((row) => !filtersNow.leadSource || leadSourceLabel(row) === filtersNow.leadSource)
      .filter((row) => !filtersNow.screen || screenByLabel(row) === filtersNow.screen)
      .filter((row) => !filtersNow.intake || intakeByLabel(row) === filtersNow.intake)
      .filter((row) => !filters.type || columnValue(row, "type") === filters.type)
      .filter((row) => !filters.stage || columnValue(row, "stage") === filters.stage)
      .filter((row) => COLUMNS.every((column) => !filters[column.id] || columnValue(row, column.id) === filters[column.id]))
      .sort((a, b) => {
        if (!sort) return compareRecent(a, b);
        const left = sortValue(a, sort.column);
        const right = sortValue(b, sort.column);
        const compared = left < right ? -1 : left > right ? 1 : 0;
        return sort.dir === "asc" ? compared : -compared;
      });
  }, [rows, filtersNow, filters, nextDay, sort]);

  const opening = Boolean(selected && selected.id !== shownId);

  return (
    <div className={`mt-4 ${selected ? "xl:pr-[29rem]" : ""}`}>
      <div className="min-w-0 rounded-xl border border-slate-200 bg-white relative">
        <table className="w-full table-fixed text-left text-xs">
          <colgroup>
            <col style={{ width: "9%" }} />
            <col style={{ width: "15%" }} />
            <col style={{ width: STAGE_COLUMN.width }} />
            <col style={{ width: "12%" }} />
            <col style={{ width: "10%" }} />
            {COLUMNS.map((column) => (
              <col key={column.id} style={{ width: column.width }} />
            ))}
            <col style={{ width: "5%" }} />
          </colgroup>
          <thead className="text-slate-500">
            <tr>
              <th className="sticky top-16 z-20 border-b border-slate-200 bg-white px-2 py-2 text-left font-medium uppercase tracking-wide">
                <button
                  type="button"
                  onClick={() =>
                    setSort((current) =>
                      current?.column === "opened" && current.dir === "desc"
                        ? { column: "opened", dir: "asc" }
                        : { column: "opened", dir: "desc" },
                    )
                  }
                  className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1 py-1 text-[11px] uppercase leading-tight tracking-normal text-slate-600 hover:border-slate-300 hover:bg-white"
                >
                  Date
                  <span aria-hidden="true" className="text-[10px]">
                    {sort?.column === "opened" ? (sort.dir === "asc" ? "↑" : "↓") : sort ? "↕" : "↓"}
                  </span>
                </button>
              </th>
              <th className="sticky top-16 z-20 border-b border-slate-200 bg-white px-2 py-2 text-left font-medium uppercase tracking-wide">Lead</th>
              <HeadSort
                label={STAGE_COLUMN.label}
                column={STAGE_COLUMN.id}
                align="start"
                rows={rows}
                filter={filters.stage ?? ""}
                sort={sort}
                onChange={(value) => {
                  if (value === "sort:asc" || value === "sort:desc") {
                    setSort({ column: "stage", dir: value === "sort:asc" ? "asc" : "desc" });
                    return;
                  }
                  if (!value) setSort((current) => (current?.column === "stage" ? null : current));
                  setFilters((current) => ({ ...current, stage: value }));
                }}
              />
              <NextDayHead rows={rows} day={nextDay} onChange={setNextDay} />
              <HeadSort
                label="Type"
                column="type"
                align="start"
                rows={rows}
                filter={filters.type ?? ""}
                sort={sort}
                onChange={(value) => {
                  if (value === "sort:asc" || value === "sort:desc") {
                    setSort({ column: "type", dir: value === "sort:asc" ? "asc" : "desc" });
                    return;
                  }
                  if (!value) setSort((current) => (current?.column === "type" ? null : current));
                  setFilters((current) => ({ ...current, type: value }));
                }}
              />
              {COLUMNS.map((column, index) => (
                <HeadSort
                  key={column.id}
                  label={column.label}
                  column={column.id}
                  align={index >= COLUMNS.length - 2 ? "end" : "start"}
                  rows={rows}
                  filter={filters[column.id] ?? ""}
                  sort={sort}
                  onChange={(value) => {
                    if (value === "sort:asc" || value === "sort:desc") {
                      setSort({ column: column.id, dir: value === "sort:asc" ? "asc" : "desc" });
                      return;
                    }
                    if (!value) setSort((current) => (current?.column === column.id ? null : current));
                    setFilters((current) => ({ ...current, [column.id]: value }));
                  }}
                />
              ))}
              <th className="sticky top-16 z-20 border-b border-slate-200 bg-white px-2 py-2 text-center font-medium uppercase tracking-wide">Links</th>
            </tr>
          </thead>
          <tbody className="[&_td]:align-top">
            {shown.map((row) => (
              <WorkTableRow
                key={row.id}
                row={row}
                selected={row.id === selectedId}
                displayed={row.id === shownId}
                onPick={pick}
              />
            ))}
            {shown.length === 0 ? (
              <tr>
                <td colSpan={11} className="px-4 py-10 text-center text-slate-500">
                  Nothing in this queue.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {selected ? (
        <div className="fixed top-16 right-4 bottom-4 z-30 flex w-[min(28rem,calc(100vw-2rem))] flex-col">
          {opening ? (
            <DrawerSkeleton row={selected} onClose={closeDrawer} />
          ) : (
            <LeadDrawer
              key={selected.id}
              row={selected}
              destinations={destinations}
              templates={templates}
              propertyDamageGuides={propertyDamageGuides}
              staff={staff}
              admin={admin}
              startReferral={referralOpenId === selected.id}
              canLeave={canLeave}
              onClose={closeDrawer}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

type RowSelection = { selected: boolean; displayed: boolean; referral?: boolean };

// Keep every matching row mounted. Only the previous and next selections need to redraw on a drawer change.
const WorkTableRow = memo(function WorkTableRow({
  row,
  selected,
  displayed,
  onPick,
}: {
  row: QueueRow;
  selected: boolean;
  displayed: boolean;
  onPick: (id: string, selection: RowSelection) => void;
}) {
  function openFromRow(event: MouseEvent<HTMLTableRowElement>) {
    const target = event.target;
    if (target instanceof Element && target.closest("a, button, input, select, textarea, label")) return;
    onPick(row.id, { selected, displayed });
  }

  return (
    <tr
      onClick={openFromRow}
      aria-selected={selected}
      aria-busy={selected && !displayed}
      className={`cursor-pointer border-b border-slate-100 last:border-0 ${
        selected ? "bg-brand/10" : row.entry === "New" ? "bg-slate-100 hover:bg-slate-200/80" : "bg-white hover:bg-slate-50"
      } ${row.stageStripe}`}
    >
      <td className="px-2 py-2 whitespace-pre-line leading-tight text-slate-700">{row.openedLabel}</td>
      <td className="px-2 py-2">
        <div className="flex items-start gap-1.5">
          <LanguageFlag leadId={row.id} value={row.preferredLanguage} />
          <button
            type="button"
            onClick={() => onPick(row.id, { selected, displayed })}
            className="inline-flex min-w-0 items-center gap-1 text-left text-sm font-medium text-navy hover:underline"
          >
            {row.title}
            <IdentityMark status={row.identityStatus} />
          </button>
        </div>
        <p className="mt-0.5 text-slate-500">{phoneLabel(row.phone)}</p>
        {row.samePhone.length > 0 ? (
          <p className="mt-0.5 text-slate-500">{row.samePhone.length + 1} records, same phone</p>
        ) : null}
        {row.closeSuggestion && !parkedNonLead(row) && row.cycle !== "closed" ? (
          <p className="mt-0.5 font-medium text-orange-800">Suggested close: {CLOSE_SUGGESTION_LABEL[row.closeSuggestion]}</p>
        ) : null}
      </td>
      <td className="px-2 py-2 text-center">
        <span className={`inline-flex rounded-full px-2 py-0.5 font-medium leading-tight ${row.stageClassName}`}>
          {row.label}
        </span>
        {row.referralSent ? (
          <p className="mt-1 text-[11px] font-medium text-emerald-800">Referral sent</p>
        ) : row.referralDeclined ? null : row.label === "Declined" ? (
          <p className="mt-1 text-[11px] font-medium text-slate-500">Not referred</p>
        ) : !parkedNonLead(row) && row.cycle !== "closed" && (row.nonPi || row.tags.includes("DEC: Referred")) ? (
          <button
            type="button"
            onClick={() => onPick(row.id, { selected, displayed, referral: true })}
            className="mt-1 cursor-pointer rounded px-1 text-[11px] font-medium text-orange-800 underline transition-colors hover:bg-orange-100"
          >
            Send referral
          </button>
        ) : null}
      </td>
      <td className="px-2 py-2 text-slate-800">
        <ActionLines lines={row.nextAction} />
      </td>
      <td className="px-2 py-2">
        <TypeValue value={columnValue(row, "type")} />
      </td>
      <td className="px-2 py-2 text-center text-slate-700">{row.consultWhen}</td>
      <td className="px-1 py-2 text-center">
        <DecisionValue value={row.qualifiedLabel} />
      </td>
      <td className="px-1 py-2 text-center">
        <DecisionValue value={row.desired} />
      </td>
      <td className="px-2 py-2 text-center text-slate-700">{row.lastLabel}</td>
      <td className="px-1 py-2 text-center">
        <TextAutomation row={row} />
      </td>
      <td className="px-2 py-2 text-center">
        <RowLinks quoUrl={row.quoUrl} slackUrl={row.slackUrl} />
      </td>
    </tr>
  );
});

function NextDayHead({ rows, day, onChange }: { rows: QueueRow[]; day: string; onChange: (day: string) => void }) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => {
    const days = new Map<string, string>();
    for (const row of rows) {
      if (row.nextDayKey) days.set(row.nextDayKey, row.nextDayLabel);
    }
    return [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);
  const pick = (value: string) => {
    onChange(value);
    setOpen(false);
  };
  return (
    <th className={`sticky top-16 border-b border-slate-200 bg-white px-2 py-2 text-left font-medium ${open ? "z-30" : "z-20"}`}>
      <button
        type="button"
        aria-label="Filter next action by date"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`flex items-center gap-0.5 rounded-md border px-1 py-1 text-[11px] uppercase leading-tight tracking-normal ${
          day ? "border-sky-300 bg-sky-50 text-navy" : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-white"
        }`}
      >
        <span>Next action</span>
        <span aria-hidden="true" className="text-[10px]">↕</span>
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Close filter" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpen(false)} />
          <div className="absolute top-full left-0 z-20 mt-1 max-h-64 w-48 overflow-auto rounded-md border border-slate-200 bg-white py-1 text-left text-sm normal-case tracking-normal text-slate-700 shadow-lg">
            <MenuChoice current={!day} onPick={() => pick("")}>
              All dates
            </MenuChoice>
            {options.map(([key, label]) => (
              <MenuChoice key={key} current={day === key} onPick={() => pick(key)}>
                {label}
              </MenuChoice>
            ))}
          </div>
        </>
      ) : null}
    </th>
  );
}

function HeadSort({
  label,
  column,
  align,
  rows,
  filter,
  sort,
  onChange,
}: {
  label: string;
  column: Column;
  align: "start" | "end";
  rows: QueueRow[];
  filter: string;
  sort: { column: SortColumn; dir: "asc" | "desc" } | null;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const values = useMemo(() => {
    const present = rows.map((row) => columnValue(row, column)).filter((value) => value && value !== "—");
    return column === "type"
      ? [...new Set([...PI_CASE_TYPES, ...present])]
      : [...new Set(present)].sort();
  }, [rows, column]);
  const recent = column === "last" || column === "consult";
  const sortedHere = sort?.column === column;
  const pick = (value: string) => {
    onChange(value);
    setOpen(false);
  };
  return (
    <th className={`sticky top-16 border-b border-slate-200 bg-white px-1.5 py-2 font-medium ${open ? "z-30" : "z-20"}`}>
      <button
        type="button"
        aria-label={`Sort or filter ${label}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`flex w-full items-center justify-center gap-0.5 rounded-md border px-1 py-1 text-center text-[11px] uppercase leading-tight tracking-normal ${
          filter || sortedHere ? "border-sky-300 bg-sky-50 text-navy" : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-white"
        }`}
      >
        <span className="min-w-0">{label}</span>
        <span aria-hidden="true" className="shrink-0 text-[10px]">
          ↕
        </span>
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Close filter" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpen(false)} />
          <div className={`absolute top-full z-20 mt-1 max-h-64 w-48 overflow-auto rounded-md border border-slate-200 bg-white py-1 text-left text-sm normal-case tracking-normal text-slate-700 shadow-lg ${align === "end" ? "right-0" : "left-0"}`}>
            <MenuChoice current={!filter && !sortedHere} onPick={() => pick("")}>
              All
            </MenuChoice>
            <MenuChoice current={sortedHere && sort?.dir === "asc"} onPick={() => pick("sort:asc")}>
              {recent ? "Most recent" : "Sort A–Z"}
            </MenuChoice>
            <MenuChoice current={sortedHere && sort?.dir === "desc"} onPick={() => pick("sort:desc")}>
              {recent ? "Least recent" : "Sort Z–A"}
            </MenuChoice>
            {values.map((value) => (
              <MenuChoice key={value} current={filter === value} onPick={() => pick(value)}>
                {value}
              </MenuChoice>
            ))}
          </div>
        </>
      ) : null}
    </th>
  );
}

export function QueueFilter({
  label,
  value,
  options,
  onChange,
  pending = false,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !root.current) {
      setMenu(null);
      return;
    }
    const box = root.current.getBoundingClientRect();
    setMenu({ top: box.bottom + 4, left: box.left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: globalThis.MouseEvent) => {
      if (root.current?.contains(event.target as Node)) return;
      const panel = document.getElementById(`queue-filter-${label}`);
      if (panel?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, label]);

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        aria-label={`Filter ${label}`}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-sm whitespace-nowrap ${
          value ? "border-sky-300 bg-sky-50 text-navy" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"
        }`}
      >
        <span>{value ? `${label}: ${value}` : label}</span>
        {pending ? (
          <span aria-hidden="true" className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent" />
        ) : (
          <span aria-hidden="true" className="text-[10px] text-slate-400">
            ▾
          </span>
        )}
      </button>
      {open && menu ? (
        <div
          id={`queue-filter-${label}`}
          role="listbox"
          aria-label={label}
          className="fixed z-50 max-h-64 w-48 overflow-auto rounded-md border border-slate-200 bg-white py-1 text-left text-sm normal-case tracking-normal text-slate-700 shadow-lg"
          style={{ top: menu.top, left: menu.left }}
        >
          <MenuChoice current={!value} onPick={() => pick("")}>
            All
          </MenuChoice>
          {options.map((option) => (
            <MenuChoice key={option} current={value === option} onPick={() => pick(option)}>
              {option}
            </MenuChoice>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MenuChoice({ current, onPick, children }: { current: boolean; onPick: () => void; children: string }) {
  return (
    <button type="button" onClick={onPick} className={`block w-full px-3 py-1.5 text-left hover:bg-slate-50 ${current ? "font-medium text-navy" : ""}`}>
      {children}
    </button>
  );
}

function TextStartButtons({ leadId, compact = false }: { leadId: string; compact?: boolean }) {
  const [state, action, pending] = useActionState(startTextSequence, null);
  const notify = useContext(DrawerNoticeContext);
  const wasPending = useRef(false);
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      notify({ tone: "saving", text: "Saving…" });
      return;
    }
    if (!wasPending.current) return;
    wasPending.current = false;
    notify(state?.error ? { tone: "error", text: state.error } : { tone: "saved", text: "Saved" });
  }, [notify, pending, state]);
  const button = compact
    ? "w-full cursor-pointer rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-medium leading-tight text-slate-700 transition-colors hover:border-navy hover:bg-slate-100 hover:text-navy disabled:opacity-60"
    : buttonPrimary;
  const select = compact
    ? "h-6 w-full rounded-md border border-slate-300 bg-white px-1 text-center text-[11px] text-slate-800 [text-align-last:center]"
    : "h-9 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900";
  return (
    <form action={action} className={compact ? "mx-auto flex w-full max-w-[7.5rem] flex-col items-stretch gap-1" : "flex flex-wrap items-center gap-2"}>
      <input type="hidden" name="lead_id" value={leadId} />
      <select name="sequence" defaultValue={DEFAULT_TEXT_SEQUENCE} disabled={pending} aria-label="Text sequence" className={select}>
        {TEXT_SEQUENCES.map((item) => (
          <option key={item.slug} value={item.slug}>
            {item.label}
          </option>
        ))}
      </select>
      <button type="submit" disabled={pending} className={button}>
        Start SMS
      </button>
      {state?.error ? <p className="w-full text-[11px] font-medium text-red-700">{state.error}</p> : null}
    </form>
  );
}

function TextStopButton({ leadId, compact = false }: { leadId: string; compact?: boolean }) {
  const [state, action, pending] = useActionState(stopTextSequence, null);
  const notify = useContext(DrawerNoticeContext);
  const wasPending = useRef(false);
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      notify({ tone: "saving", text: "Saving…" });
      return;
    }
    if (!wasPending.current) return;
    wasPending.current = false;
    notify(state?.error ? { tone: "error", text: state.error } : { tone: "saved", text: "Texts stopped" });
  }, [notify, pending, state]);
  const button = compact
    ? "w-full cursor-pointer rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-medium leading-tight text-slate-700 transition-colors hover:border-navy hover:bg-slate-100 hover:text-navy disabled:opacity-60"
    : buttonSecondary;
  return (
    <form action={action} className={compact ? "w-full" : undefined}>
      <input type="hidden" name="lead_id" value={leadId} />
      <button type="submit" disabled={pending} className={button}>
        Stop SMS
      </button>
      {state?.error ? <p className="mt-1 w-full text-[11px] font-medium text-red-700">{state.error}</p> : null}
    </form>
  );
}

function SigningMark() {
  return <span className="text-center font-medium text-violet-800">Signing</span>;
}

function TextAutomation({ row }: { row: QueueRow }) {
  if (row.textsLive) {
    return (
      <span className="mx-auto flex w-full max-w-[7.5rem] flex-col items-stretch gap-1">
        {row.signingOn ? <SigningMark /> : null}
        <span className={`text-center ${row.automationBad ? "font-medium text-red-700" : "font-medium text-slate-800"}`}>{row.automationLabel}</span>
        <TextStopButton leadId={row.id} compact />
      </span>
    );
  }
  if (!row.canStartText) {
    return (
      <span className="mx-auto flex w-full max-w-[7.5rem] flex-col items-stretch gap-1">
        {row.signingOn ? <SigningMark /> : null}
        {row.signingOn && row.automationLabel === "—" ? null : (
          <span className={`block text-center ${row.automationBad ? "font-medium text-red-700" : "text-slate-400"}`}>{row.automationLabel}</span>
        )}
      </span>
    );
  }
  return (
    <span className="mx-auto flex w-full max-w-[7.5rem] flex-col items-stretch gap-1">
      {row.signingOn ? <SigningMark /> : null}
      <TextStartButtons leadId={row.id} compact />
    </span>
  );
}

function TbdMark() {
  return <span aria-hidden="true" className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />;
}

const TYPE_SHADE: Record<string, string> = {
  "Auto Accident": "bg-emerald-100 text-emerald-950",
  "Commercial / 18 Wheeler": "bg-green-100 text-green-950",
  "Non-PI Legal Matter": "bg-slate-200 text-slate-500",
  "Wrongful Death": "bg-rose-50 text-rose-900",
  "Work Injury": "bg-amber-50 text-amber-900",
  "Sexual Assault / Child Abuse": "bg-violet-50 text-violet-900",
  "Premises Liability": "bg-sky-50 text-sky-900",
  "Pedestrian / Bicycle / Scooter": "bg-cyan-50 text-cyan-900",
  "Other Injury": "bg-orange-50 text-orange-900",
  "Dog Bite": "bg-yellow-50 text-yellow-900",
  TBD: "bg-stone-50 text-stone-600",
  "Not set": "bg-stone-50 text-stone-600",
  Unknown: "bg-stone-50 text-stone-600",
};

function TypeValue({ value }: { value: string }) {
  if (!value) return null;
  const shade = TYPE_SHADE[value] ?? "bg-stone-50 text-stone-700";
  if (value === "TBD" || value === "Not set") {
    return (
      <span className={`inline-flex items-center gap-1 rounded px-1 py-0.5 ${shade}`} title="Not classified yet">
        <TbdMark />
        {value}
      </span>
    );
  }
  return <p className={`line-clamp-2 rounded px-1 py-0.5 ${shade}`}>{value}</p>;
}

function DecisionValue({ value }: { value: string }) {
  const label = decisionLabel(value);
  if (label === "Not yet") {
    return (
      <span className="inline-flex items-center justify-center gap-1 font-medium text-slate-500" title="Not filled in yet">
        <TbdMark />
        {label}
      </span>
    );
  }
  const tone = label === "Yes" ? "text-emerald-800" : "text-slate-900";
  return <span className={`font-medium ${tone}`}>{label}</span>;
}

function RowLinks({ quoUrl, slackUrl }: { quoUrl: string | null; slackUrl: string | null }) {
  if (!quoUrl && !slackUrl) return <span className="text-slate-400">—</span>;
  return (
    <span className="flex flex-col items-center gap-0.5">
      {quoUrl ? (
        <a href={quoUrl} className="font-medium text-slate-900 underline" target="_blank" rel="noreferrer">
          Quo
        </a>
      ) : null}
      {slackUrl ? (
        <a href={slackUrl} className="font-medium text-slate-900 underline" target="_blank" rel="noreferrer">
          Slack
        </a>
      ) : null}
    </span>
  );
}

function fieldClass(locked = false, invalid = false) {
  if (locked) {
    return "mt-1 block h-9 w-full cursor-not-allowed rounded-md border border-slate-200 bg-slate-100 px-2 py-0 text-sm font-normal normal-case tracking-normal text-slate-400";
  }
  return invalid
    ? "mt-1 block h-9 w-full rounded-md border border-red-500 bg-white px-2 py-0 text-sm font-normal normal-case tracking-normal text-slate-900 ring-1 ring-red-400"
    : "mt-1 block h-9 w-full rounded-md border border-slate-300 bg-white px-2 py-0 text-sm font-normal normal-case tracking-normal text-slate-900";
}

function gapFieldKey(gap: string): string | null {
  if (gap === "Lead name" || gap === "Confirm the client name") return "name";
  if (gap === "Phone") return "phone";
  if (gap === "Source type") return "source_type";
  if (gap === "Source category") return "source_category";
  if (gap === "Lead source") return "lead_source";
  if (gap === "Case type") return "case_type";
  if (gap === "Consultation" || gap === "Consultation date" || gap === "Consultation (Yes or No)") return "consultation";
  if (gap === "Qualified") return "qualified";
  if (gap === "Desired" || gap === "Desired has to be No") return "desired";
  if (gap === "Decline reason" || gap.startsWith("Decline reason")) return "decline";
  if (gap === "Size") return "size";
  if (gap === "Signed date") return "signed_date";
  if (gap === "Screening") return "screen";
  if (gap === "Intake") return "intake";
  if (gap === "Language") return "language";
  return null;
}

function PanelSection({ title, children, invalid = false }: { title: string; children: ReactNode; invalid?: boolean }) {
  return (
    <section className={`rounded-lg border px-3 py-3 ${invalid ? "border-red-400 bg-red-50" : "border-slate-200 bg-slate-50"}`}>
      <h3 className={`text-xs font-semibold uppercase tracking-wide ${invalid ? "text-red-700" : "text-slate-500"}`}>{title}</h3>
      <div className="mt-2 grid grid-cols-2 gap-3">{children}</div>
    </section>
  );
}

function FieldLabel({
  label,
  children,
  className = "",
  invalid = false,
  fieldKey,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  invalid?: boolean;
  fieldKey?: string;
}) {
  return (
    <label
      data-gap-field={fieldKey}
      className={`flex flex-col text-xs font-medium uppercase leading-4 tracking-wide ${invalid ? "text-red-700" : "text-slate-500"} ${className}`}
    >
      <span>{label}{invalid ? " · needed" : ""}</span>
      {children}
    </label>
  );
}

function ControlPair({
  control,
  label,
  field,
  note,
}: {
  control: ReactNode;
  label: string;
  field: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="col-span-2 grid grid-cols-2 grid-rows-[auto_2.25rem] gap-x-3 gap-y-1">
      <div className="col-start-2 row-start-1 self-end text-xs font-medium uppercase leading-4 tracking-wide text-slate-500">{label}</div>
      <div className="col-start-1 row-start-2 h-9">{control}</div>
      <div className="col-start-2 row-start-2 h-9 [&_input]:m-0 [&_input]:h-9 [&_select]:m-0 [&_select]:h-9">{field}</div>
      {note ? <div className="col-span-2 row-start-3">{note}</div> : null}
    </div>
  );
}

function notLeadReasonFor(row: QueueRow): string {
  if (row.callerClass === DATA_ERROR_CLASS || row.tags.includes(DATA_ERROR_TAG)) return DATA_ERROR_CLASS;
  const taggedSpam = row.tags.includes("NQ: Spam / Robo Call") || row.tags.includes("NL: Spam / Robo Call");
  return EXCLUDED_CALLER_CLASSES.find((item) => item === row.callerClass) ?? (taggedSpam ? "spam" : "");
}

function detailGap(input: {
  notALead: boolean;
  consulted: "yes" | "no" | "";
  consultDate: string;
  qualified: "yes" | "no" | "";
  desired: "yes" | "no" | "tbd" | "";
  size: string;
  decline: string;
  intake: string | null;
  signedChoice: "yes" | "no" | "";
  signedDate: string;
  lostChoice: "yes" | "no" | "";
  lostReason: string;
  admin: boolean;
}): string | null {
  if (input.notALead) return null;
  if (input.consulted === "yes" && !input.consultDate) return "Enter the consultation date before saving or closing.";
  const intakeMessage = consultationIntakeError(input.consulted, input.intake);
  if (intakeMessage) return intakeMessage;
  if (input.qualified === "no" && input.desired === "yes") return "A lead that is not qualified is not desired.";
  if (input.desired === "yes" && !input.size) return "Choose a size before saving or closing.";
  // Lost closes (e.g. Unresponsive) need Qualified + Desired, not a firm decline reason.
  if (input.desired === "no" && !input.decline && input.lostChoice !== "yes") {
    return "Choose a decline reason before saving or closing.";
  }
  if (input.admin && input.signedChoice === "yes" && !input.signedDate) return "Enter the signed date before saving or closing.";
  if (input.signedChoice === "yes" && input.lostChoice === "yes") return "A lead cannot be both signed and lost.";
  if (input.lostChoice === "yes") {
    if (!input.consulted) return "Choose Consultation (Yes or No) before closing as lost.";
    if (input.consulted === "yes" && !input.consultDate) return "Enter the consultation date before closing as lost.";
    if (!input.qualified) return "Choose Qualified (Yes or No) before closing as lost.";
    if (!input.desired || input.desired === "tbd") return "Choose Desired (Yes or No) before closing as lost.";
    if (!isLostLeadReason(input.lostReason)) return "Choose why the lead was lost before saving.";
  }
  return null;
}

function chosenSourceType(value: string): string {
  return isSourceType(value) && value !== "Unknown" ? value : "";
}

function cascadeType(value: string): SourceType | "" {
  return value === "Marketing" || value === "Referral" || value === "Repeat" ? value : "";
}

function marketingFromRow(row: { sourceType: string; sourceCategory?: string; leadSource: string; summary?: string | null }): {
  type: SourceType | "";
  category: SourceCategory | "";
  source: string;
} {
  const named = findSourceOption(row.leadSource)?.source || canonicalLeadSource(row.leadSource).source || row.leadSource;
  let match = findSourceOption(named);
  let type: SourceType | "" = cascadeType(chosenSourceType(row.sourceType)) || match?.type || "";
  if (match && type && match.type !== type) match = null;
  let category: SourceCategory | "" =
    type && isSourceCategory(row.sourceCategory) && getCategoriesForType(type).includes(row.sourceCategory) ? row.sourceCategory : "";
  if (match && !category) category = match.category;
  if (match && category && match.category !== category) match = null;
  let source = match?.source ?? "";
  if (!type || !category || !source) {
    const guessed = leadSourceFromText(row.summary);
    const guessedMatch = guessed ? findSourceOption(guessed.source) : null;
    if (guessedMatch && (!type || guessedMatch.type === type)) {
      type = type || guessedMatch.type;
      if (!category) category = guessedMatch.category;
      if (!source && category === guessedMatch.category) source = guessedMatch.source;
    }
  }
  // Typed Law Office firm from Other — keep the stored name even though it is not on the list.
  const stored = (row.leadSource ?? "").trim();
  if (!source && stored && allowsOtherLawFirm(type, category) && !isListedLeadSource(type, category, stored)) {
    source = stored;
  }
  return { type, category, source };
}

function contactNameFromRow(row: { leadName: string; title: string }): string {
  // Use the stored lead name only. Title can still show N/A / Not captured, and
  // must not refill the edit field after staff cleared a bad form answer.
  return row.leadName || "";
}

function shownCaseType(value: string): string {
  const official = officialCaseType(value);
  if (!official || official === "Unknown / No Response") return "";
  return official;
}

function LeadFacts({
  row,
  admin,
  canLeave,
  destinations,
  templates,
  propertyDamageGuides = { en: "", es: "" },
  startReferral = false,
  screenBy,
  intakeBy,
  preferredLanguage,
  onPreferredLanguage,
  onIntakeChange,
}: {
  row: QueueRow;
  admin: boolean;
  canLeave: RefObject<() => boolean>;
  destinations: ReferralDestination[];
  templates: { en: string; es: string };
  propertyDamageGuides?: { en: string; es: string };
  startReferral?: boolean;
  screenBy?: string | null;
  intakeBy?: string | null;
  preferredLanguage: "en" | "es" | null;
  onPreferredLanguage: (next: "en" | "es" | null) => void;
  onIntakeChange?: (name: string | null) => void;
}) {
  const notify = useContext(DrawerNoticeContext);
  const setConsultChoice = useContext(SetConsultChoiceContext);
  const formScrollRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [missingGaps, setMissingGaps] = useState<string[]>([]);
  const [dirty, setDirty] = useState({ consult: false, qualified: false, desired: false, signed: false, lost: false });
  const [consulted, setConsulted] = useState<"yes" | "no" | "">(row.consulted);
  const [consultDate, setConsultDate] = useState(row.consultKey.slice(0, 10));
  const [qualified, setQualifiedChoice] = useState<"yes" | "no" | "">(row.qualifiedLabel === "Yes" ? "yes" : row.qualifiedLabel === "No" ? "no" : "");
  const [notLeadReason, setNotLeadReason] = useState(() => notLeadReasonFor(row));
  const [desired, setDesiredChoice] = useState<"yes" | "no" | "tbd" | "">(row.desired === "Yes" ? "yes" : row.desired === "No" ? "no" : "tbd");
  const [size, setSize] = useState(selectedOne(row.tags, SIZE_TAGS));
  const [sourceType, setSourceType] = useState(() => marketingFromRow(row).type);
  const [sourceCategory, setSourceCategory] = useState(() => marketingFromRow(row).category);
  const [leadSource, setLeadSource] = useState(() => marketingFromRow(row).source);
  const [otherLawFirm, setOtherLawFirm] = useState(() => {
    const marketing = marketingFromRow(row);
    return (
      allowsOtherLawFirm(marketing.type, marketing.category) &&
      Boolean(marketing.source) &&
      !isListedLeadSource(marketing.type, marketing.category, marketing.source)
    );
  });
  const [caseType, setCaseType] = useState(() => shownCaseType(row.caseType));
  const [email, setEmail] = useState(() => standardLeadEmail(row.email) ?? "");
  const [contactName, setContactName] = useState(() => contactNameFromRow(row));
  const [decline, setDecline] = useState(selectedDecline(row.tags));
  const [signedChoice, setSignedChoice] = useState<"yes" | "no" | "">(() => (row.signed || row.confirmSigned ? "yes" : ""));
  const [signedDate, setSignedDate] = useState(row.signedDate);
  const [lostChoice, setLostChoice] = useState<"yes" | "no" | "">(row.lostReason ? "yes" : "");
  const [lostReason, setLostReason] = useState<string>(row.lostReason ?? "");
  useEffect(() => {
    const marketing = marketingFromRow(row);
    setSourceType(marketing.type);
    setSourceCategory(marketing.category);
    setLeadSource(marketing.source);
    const nextType = shownCaseType(row.caseType);
    const nextQualified = nextType === "Non-PI Legal Matter" ? "no" : row.qualifiedLabel === "Yes" ? "yes" : row.qualifiedLabel === "No" ? "no" : "";
    const nextDesired = nextType === "Non-PI Legal Matter" || nextQualified === "no" ? "no" : row.desired === "Yes" ? "yes" : row.desired === "No" ? "no" : "tbd";
    const nextConsulted = nextType === "Non-PI Legal Matter" ? "no" : row.consulted;
    setCaseType(nextType);
    setConsulted(nextConsulted);
    setConsultDate(nextConsulted === "yes" ? row.consultKey.slice(0, 10) : "");
    setQualifiedChoice(nextQualified);
    setDesiredChoice(nextDesired);
    setSize(nextDesired === "yes" ? selectedOne(row.tags, SIZE_TAGS) : "");
    setDecline(nextType === "Non-PI Legal Matter" ? "DEC: Non-PI Legal Matter" : selectedDecline(row.tags));
    setEmail(standardLeadEmail(row.email) ?? "");
    setContactName(contactNameFromRow(row));
    setNotLeadReason(notLeadReasonFor(row));
    setSignedChoice(row.signed || row.confirmSigned ? "yes" : "");
    setSignedDate(row.signedDate);
    setLostChoice(nextType === "Non-PI Legal Matter" ? "no" : row.lostReason ? "yes" : "");
    setLostReason(nextType === "Non-PI Legal Matter" ? "" : (row.lostReason ?? ""));
    setDirty({ consult: false, qualified: false, desired: false, signed: false, lost: false });
  }, [row.id]);
  useEffect(() => {
    setContactName(contactNameFromRow(row));
  }, [row.id, row.leadName, row.title]);
  const nonPi = caseType === "Non-PI Legal Matter";
  const consultedValue = nonPi ? "no" : consulted;
  useEffect(() => {
    setConsultChoice(consultedValue);
  }, [consultedValue, setConsultChoice]);
  const qualifiedValue = nonPi ? "no" : qualified;
  const desiredValue = nonPi || qualifiedValue === "no" ? "no" : row.signed || signedChoice === "yes" ? "yes" : desired;
  const lostValue = nonPi ? "no" : lostChoice;
  // Lost close skips firm decline tags; Non-PI still uses the Non-PI decline tag.
  const declineValue =
    nonPi ? "DEC: Non-PI Legal Matter" : lostValue === "yes" ? "" : desiredValue === "no" ? decline : "";
  const sizeValue = desiredValue === "yes" ? size : "";
  const consultDateValue = consultedValue === "yes" ? consultDate : "";
  const contractLocked = row.desiredLocked && qualifiedValue !== "no";
  const consultLocked = nonPi;
  const qualifiedLocked = nonPi;
  const desiredLocked = contractLocked || nonPi || qualifiedValue === "no";
  const lostLocked = row.signed || signedChoice === "yes" || nonPi;
  const declineLocked = desiredValue !== "no" || nonPi || lostValue === "yes";
  const { pending: confirming, submit: confirmSubmit } = useNotedSubmit();
  const missingKeys = new Set(missingGaps.map(gapFieldKey).filter(Boolean) as string[]);
  const fieldMissing = (key: string) => missingKeys.has(key);

  function liveCloseLead(closingAs?: string | null) {
    return {
      lead_name: contactName,
      phone: row.phone,
      email,
      identity_status: row.identityStatus,
      owner_name: row.owner,
      qualified: qualifiedValue === "yes" ? true : qualifiedValue === "no" ? false : null,
      callrail_tags: [
        ...row.tags.filter((tag) => !tag.startsWith("DEC:") && !SIZE_TAGS.includes(tag as (typeof SIZE_TAGS)[number])),
        ...(sizeValue ? [sizeValue] : []),
        ...(declineValue ? [declineValue] : []),
      ],
      desired_case: desiredValue === "yes" ? true : desiredValue === "no" ? false : null,
      signed_case: row.signed,
      date_signed: signedDate,
      caller_class: row.callerClass,
      case_type: caseType,
      lead_source: leadSource,
      source_type: sourceType,
      source_category: sourceCategory,
      consultation: consultedValue === "yes" ? "staff" : consultedValue === "no" ? "no" : null,
      consultation_date: consultDateValue,
      screen_by: screenBy ?? row.screenBy,
      intake_by: consultedValue === "no" ? null : (intakeBy ?? row.intakeBy),
      age_days: row.age,
      closing_as: closingAs ?? null,
      preferred_language: preferredLanguage,
      language_signal: row.languageSignal,
    };
  }

  function liveReferralGaps() {
    return closeGaps(liveCloseLead(), "declined");
  }

  function showMissingGaps(gaps: string[], message?: string) {
    setMissingGaps(gaps);
    const text = message || referralCloseMessage(gaps);
    setError(text);
    notify({ tone: "error", text });
    window.requestAnimationFrame(() => {
      const root = formScrollRef.current;
      if (!root) return;
      const key = gaps.map(gapFieldKey).find(Boolean);
      const scope = root.closest("aside") ?? root;
      const target = key ? scope.querySelector(`[data-gap-field="${key}"]`) : null;
      (target as HTMLElement | null)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }

  const notALead = Boolean(notLeadReason);
  // Auto-fill can leave an intake name before Consultation is marked. Only No clears it.
  const intakeForConsult = consultedValue === "no" ? null : (intakeBy ?? null);

  function gap() {
    return detailGap({
      notALead,
      consulted: consultedValue,
      consultDate: consultDateValue,
      qualified: qualifiedValue,
      desired: desiredValue,
      size: sizeValue,
      decline: declineValue,
      intake: intakeForConsult,
      signedChoice,
      signedDate,
      lostChoice: lostValue,
      lostReason: lostValue === "yes" ? lostReason : "",
      admin,
    });
  }

  function exitGap() {
    if (notALead) return null;
    if (otherLawFirm && !leadSource.trim()) return "Type the law firm name.";
    if (dirty.consult && consultedValue === "yes" && !consultDateValue) return "Enter the consultation date before saving or closing.";
    const pairChanged = consultedValue !== row.consulted || (intakeForConsult ?? "") !== (row.intakeBy ?? "");
    if (pairChanged) {
      const intakeMessage = consultationIntakeError(consultedValue, intakeForConsult);
      if (intakeMessage) return intakeMessage;
    }
    if (dirty.desired && desiredValue === "yes" && !sizeValue) return "Choose a size before saving or closing.";
    if (dirty.desired && desiredValue === "no" && !declineValue && lostValue !== "yes") {
      return "Choose a decline reason before saving or closing.";
    }
    if (dirty.signed && admin && signedChoice === "yes" && !signedDate) return "Enter the signed date before saving or closing.";
    if (dirty.lost && lostValue === "yes") {
      if (!consultedValue) return "Choose Consultation (Yes or No) before closing as lost.";
      if (consultedValue === "yes" && !consultDateValue) return "Enter the consultation date before closing as lost.";
      if (!qualifiedValue) return "Choose Qualified (Yes or No) before closing as lost.";
      if (!desiredValue || desiredValue === "tbd") return "Choose Desired (Yes or No) before closing as lost.";
      if (!isLostLeadReason(lostReason)) return "Choose why the lead was lost before saving or closing.";
      if (signedChoice === "yes") return "A lead cannot be both signed and lost.";
    }
    return null;
  }

  canLeave.current = () => {
    const message = exitGap();
    if (!message) return true;
    notify({ tone: "error", text: message });
    return false;
  };

  function mark(key: "consult" | "qualified" | "desired" | "signed" | "lost") {
    setDirty((current) => ({ ...current, [key]: true }));
    setSaved(false);
  }

  async function onSubmit(formData: FormData) {
    const message = gap();
    if (message) {
      setError(message);
      notify({ tone: "error", text: message });
      return;
    }
    const markLost = lostValue === "yes" && isLostLeadReason(lostReason);
    if (markLost) {
      const gaps = closeGaps(liveCloseLead(lostReason), "lost");
      if (gaps.length) {
        showMissingGaps(gaps, lostCloseMessage(gaps));
        return;
      }
    }
    setPending(true);
    setSaved(false);
    setError(null);
    notify({ tone: "saving", text: "Saving…" });
    try {
      const saved = await persistDetails(formData);
      if (markLost && !saved?.closed) {
        const gaps = closeGaps(liveCloseLead(lostReason), "lost");
        if (gaps.length) {
          showMissingGaps(gaps, lostCloseMessage(gaps));
          return;
        }
        throw new Error("Could not close as lost. Try Save again.");
      }
      setSaved(true);
      setDirty({ consult: false, qualified: false, desired: false, signed: false, lost: false });
      setError(null);
      setMissingGaps([]);
      notify({ tone: "saved", text: saved?.closed ? "Saved and closed" : "Saved" });
      if (saved?.closed) {
        window.setTimeout(() => window.location.assign("/work"), 400);
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : "Could not save";
      const fromServer = gapsFromCloseMessage(text);
      if (fromServer) {
        showMissingGaps(fromServer, markLost ? lostCloseMessage(fromServer) : text);
      } else if (markLost && text.includes("Could not close as lost")) {
        const gaps = closeGaps(liveCloseLead(lostReason), "lost");
        if (gaps.length) showMissingGaps(gaps, lostCloseMessage(gaps));
        else {
          notify({ tone: "error", text });
          setError(text);
        }
      } else {
        notify({ tone: "error", text });
        setError(text);
      }
    } finally {
      setPending(false);
    }
  }

  async function persistDetails(formData?: FormData) {
    const data = formData ?? new FormData(document.getElementById(formId) as HTMLFormElement);
    data.set("qualified_decision", qualifiedValue);
    data.set("desired_decision", desiredValue);
    data.set("decline_tag", declineValue);
    data.set("size_tag", sizeValue);
    // Keep an existing international / odd phone when the field was not edited into
    // a new invalid value — otherwise Save silently fails and referral close still
    // sees blank marketing fields on the lead.
    const typedPhone = String(data.get("phone") ?? "").trim();
    const storedPhone = (row.phone ?? "").trim();
    if (typedPhone && typedPhone === storedPhone && !toE164(typedPhone) && storedPhone) {
      data.set("keep_phone", "1");
    }
    if (lostValue === "yes" && isLostLeadReason(lostReason)) {
      data.set("lost_decision", "yes");
      data.set("lost_reason", lostReason);
    } else if (lostValue === "no" && row.lostReason) {
      data.set("lost_decision", "no");
    }
    try {
      return await saveLeadDetails(data);
    } catch (err) {
      const text = err instanceof Error ? err.message : "Could not save";
      if (!text.includes("Server Components render")) throw err;
      // A status check can confirm closure, but cannot confirm the other edits.
      if (!(lostValue === "yes" && isLostLeadReason(lostReason))) throw new Error(UNCONFIRMED_SAVE);
      const check = await fetch(`/api/leads/${row.id}/status`, { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null);
      if (check?.lead_status === "Lost") {
        throw new Error("The lead is closed as lost. Reload to verify the other changes.");
      }
      throw new Error(UNCONFIRMED_SAVE);
    }
  }
  const caseOptions = caseTypeChoices(row.caseType);
  const formId = `lead-details-${row.id}`;
  const canReopen = !row.signed && (Boolean(row.lostReason) || row.cycle === "closed");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={formScrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {missingGaps.length ? (
          <div className="rounded-lg border border-red-300 bg-red-600 px-3 py-2 text-sm text-white">
            {error || referralCloseMessage(missingGaps)}
          </div>
        ) : null}
        {canReopen ? (
          <NotedForm
            action={reopenClosedLead}
            className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-950"
            idleLabel="Reopen lead"
          >
            <input type="hidden" name="lead_id" value={row.id} />
            <p className="font-medium">This lead is closed.</p>
            <p className="mt-1 text-amber-900/80">Reopen it to put it back on the open queue, restart call reminders, and keep working the file.</p>
          </NotedForm>
        ) : null}
        <form
          id={formId}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit(new FormData(event.currentTarget));
          }}
        >
          <input type="hidden" name="lead_id" value={row.id} />
          {lostValue === "yes" && isLostLeadReason(lostReason) ? (
            <>
              <input type="hidden" name="lost_decision" value="yes" />
              <input type="hidden" name="lost_reason" value={lostReason} />
            </>
          ) : null}
          {row.signed ? null : (
            <NonLeadChoice row={row} reason={notLeadReason} onReason={setNotLeadReason} />
          )}
          <PanelSection title="Contact" invalid={fieldMissing("name") || fieldMissing("phone")}>
            <FieldLabel label="Name" className="col-span-2" fieldKey="name" invalid={fieldMissing("name")}>
              <input
                name="lead_name"
                value={contactName}
                onChange={(event) => {
                  setContactName(event.target.value);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "name"));
                }}
                className={fieldClass(false, fieldMissing("name"))}
              />
              {nameIsUnavailable(contactName) ? null : (
                <button type="button" onClick={() => setContactName(EMAIL_NOT_AVAILABLE)} className="mt-1 text-[11px] font-medium text-navy underline">
                  N/A
                </button>
              )}
            </FieldLabel>
            <FieldLabel label="Phone" fieldKey="phone" invalid={fieldMissing("phone")}>
              <input
                name="phone"
                defaultValue={row.phone ?? ""}
                onChange={() => setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "phone"))}
                className={fieldClass(false, fieldMissing("phone"))}
              />
            </FieldLabel>
            <FieldLabel label="Email" invalid={fieldMissing("phone") && !(row.phone ?? "").trim()}>
              <input
                name="email"
                value={email}
                autoComplete="off"
                onChange={(event) => {
                  setEmail(event.target.value);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "phone"));
                }}
                placeholder="Optional"
                className={fieldClass(false, fieldMissing("phone") && !(row.phone ?? "").trim())}
              />
              {emailIsUnavailable(email) ? null : (
                <button type="button" onClick={() => setEmail(EMAIL_NOT_AVAILABLE)} className="mt-1 text-[11px] font-medium text-navy underline">
                  N/A
                </button>
              )}
            </FieldLabel>
            <FieldLabel label="Language" className="col-span-2" fieldKey="language" invalid={fieldMissing("language")}>
              <input type="hidden" name="preferred_language" value={preferredLanguage ?? ""} />
              <div className="mt-1 flex items-center gap-2">
                <LanguageFlag
                  leadId={row.id}
                  value={preferredLanguage}
                  onChanged={onPreferredLanguage}
                />
                <select
                  value={preferredLanguage ?? ""}
                  onChange={(event) => {
                    const next = event.target.value;
                    const language = next === "en" || next === "es" ? next : null;
                    onPreferredLanguage(language);
                    setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "language"));
                    notify({ tone: "saving", text: "Saving…" });
                    void setPreferredLanguage(row.id, language)
                      .then(() => notify({ tone: "saved", text: language === "es" ? "Spanish" : language === "en" ? "English" : "Language cleared" }))
                      .catch((err: unknown) => notify({ tone: "error", text: err instanceof Error ? err.message : "Could not save" }));
                  }}
                  className={fieldClass(false, fieldMissing("language"))}
                >
                  <option value="">Not set</option>
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                </select>
              </div>
            </FieldLabel>
          </PanelSection>
          <input type="hidden" name="consulted" value={consultedValue} />
          <input type="hidden" name="intake_by" value={consultedValue === "no" ? "" : (intakeBy ?? "")} />
          {admin ? <input type="hidden" name="signed_decision" value={signedChoice} /> : null}
          <PanelSection title="Marketing" invalid={fieldMissing("source_type") || fieldMissing("source_category") || fieldMissing("lead_source")}>
            <FieldLabel label="Source type" fieldKey="source_type" invalid={fieldMissing("source_type")}>
              <input type="hidden" name="source_type" value={sourceType} />
              <select
                value={sourceType}
                autoComplete="off"
                onChange={(event) => {
                  const next = cascadeType(event.target.value);
                  const category = next && isSourceCategory(sourceCategory) && getCategoriesForType(next).includes(sourceCategory) ? sourceCategory : "";
                  setSourceType(next);
                  setSourceCategory(category);
                  const keep = next && category && getSourcesForCategory(next, category).includes(leadSource) ? leadSource : "";
                  setLeadSource(keep);
                  setOtherLawFirm(false);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "source_type"));
                }}
                className={fieldClass(false, fieldMissing("source_type"))}
              >
                <option value="">Not set</option>
                {SOURCE_TYPE_OPTIONS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </FieldLabel>
            <FieldLabel label="Source category" fieldKey="source_category" invalid={fieldMissing("source_category")}>
              <input type="hidden" name="source_category" value={sourceCategory} />
              <select
                value={sourceCategory}
                autoComplete="off"
                disabled={!sourceType}
                onChange={(event) => {
                  const next = isSourceCategory(event.target.value) ? event.target.value : "";
                  setSourceCategory(next);
                  const keep = sourceType && next && getSourcesForCategory(sourceType, next).includes(leadSource) ? leadSource : "";
                  setLeadSource(keep);
                  setOtherLawFirm(false);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "source_category"));
                }}
                className={fieldClass(!sourceType, fieldMissing("source_category"))}
              >
                <option value="">{sourceType ? "Not set" : "Pick source type first"}</option>
                {sourceType
                  ? getCategoriesForType(sourceType).map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))
                  : null}
              </select>
            </FieldLabel>
            <FieldLabel label="Lead source" className="col-span-2" fieldKey="lead_source" invalid={fieldMissing("lead_source")}>
              <input type="hidden" name="lead_source" value={leadSource} />
              <select
                value={otherLawFirm ? OTHER_LAW_FIRM : leadSource}
                autoComplete="off"
                disabled={!sourceCategory}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next === OTHER_LAW_FIRM) {
                    setOtherLawFirm(true);
                    setLeadSource("");
                  } else {
                    setOtherLawFirm(false);
                    setLeadSource(next);
                  }
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "lead_source"));
                }}
                className={fieldClass(!sourceCategory, fieldMissing("lead_source") && !otherLawFirm)}
              >
                <option value="">{sourceCategory ? "Not set" : "Pick category first"}</option>
                {sourceType && sourceCategory
                  ? getLeadSourceChoices(sourceType, sourceCategory).map((item) => (
                      <option key={item} value={item}>
                        {item === OTHER_LAW_FIRM ? "Other" : item}
                      </option>
                    ))
                  : null}
              </select>
              {otherLawFirm ? (
                <input
                  value={leadSource}
                  autoComplete="off"
                  placeholder="Type the law firm name"
                  onChange={(event) => {
                    setLeadSource(event.target.value);
                    setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "lead_source"));
                  }}
                  className={`mt-2 ${fieldClass(false, fieldMissing("lead_source"))}`}
                />
              ) : null}
            </FieldLabel>
          </PanelSection>
          <PanelSection title={fieldMissing("case_type") ? "Case type · needed" : "Case type"} invalid={fieldMissing("case_type")}>
            <div className="col-span-2" data-gap-field="case_type">
              <select
                name="case_type"
                value={caseOptions.includes(caseType) ? caseType : caseType || ""}
                onChange={(event) => {
                  const next = event.target.value;
                  setCaseType(next);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "case_type"));
                  if (next !== "Non-PI Legal Matter") return;
                  mark("consult");
                  setConsulted("no");
                  setConsultDate("");
                  mark("qualified");
                  setQualifiedChoice("no");
                  mark("desired");
                  setDesiredChoice("no");
                  setSize("");
                  setDecline("DEC: Non-PI Legal Matter");
                  mark("lost");
                  setLostChoice("no");
                  setLostReason("");
                }}
                className={fieldClass(false, fieldMissing("case_type"))}
              >
                <option value="">Not set</option>
                {[...caseOptions].map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
                {caseType && !caseOptions.includes(caseType) ? (
                  <option key={caseType} value={caseType}>
                    {caseType}
                  </option>
                ) : null}
              </select>
              {fieldMissing("case_type") ? <p className="mt-1 text-xs text-red-700">Choose a case type.</p> : null}
            </div>
          </PanelSection>
          <PanelSection title="Consultation" invalid={fieldMissing("consultation")}>
            <div data-gap-field="consultation" className="col-span-2 space-y-2">
              <ControlPair
                label={missingGaps.includes("Consultation date") ? "Consultation date · needed" : "Consultation date"}
                control={
                  <div className={fieldMissing("consultation") ? "rounded-lg ring-2 ring-red-400" : undefined}>
                    <ChoiceToggle
                      label="Consultation"
                      value={consultedValue}
                      disabled={consultLocked}
                      onChange={(value) => {
                        mark("consult");
                        setConsulted(value);
                        if (value === "no") {
                          setConsultDate("");
                          onIntakeChange?.(null);
                        }
                        setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "consultation"));
                      }}
                    />
                  </div>
                }
                field={
                  <input
                    type="date"
                    name="consultation_date"
                    value={consultDateValue}
                    disabled={consultedValue !== "yes"}
                    onChange={(event) => {
                      mark("consult");
                      setConsultDate(event.target.value);
                      setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "consultation"));
                    }}
                    className={fieldClass(consultedValue !== "yes", fieldMissing("consultation") && consultedValue === "yes")}
                  />
                }
              />
              {consultLocked ? <p className="text-xs text-slate-500">Non-PI legal matters are not consulted.</p> : null}
              {fieldMissing("consultation") ? (
                <p className="text-xs text-red-700">
                  {missingGaps.includes("Consultation date")
                    ? "Enter the consultation date."
                    : "Choose Yes or No for consultation."}
                </p>
              ) : null}
            </div>
          </PanelSection>
          <PanelSection title="Qualified" invalid={fieldMissing("qualified")}>
            <div data-gap-field="qualified" className="col-span-2">
              <ChoiceToggle
                label="Qualified"
                value={qualifiedValue}
                disabled={qualifiedLocked}
                onChange={(value) => {
                  mark("qualified");
                  setQualifiedChoice(value);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "qualified"));
                  if (value === "no") {
                    mark("desired");
                    setDesiredChoice("no");
                    setSize("");
                    setDecline("");
                  }
                }}
              />
            </div>
            {qualifiedLocked ? <p className="col-span-2 text-xs text-slate-500">Non-PI legal matters are not qualified.</p> : null}
          </PanelSection>
          <PanelSection title="Desired" invalid={fieldMissing("desired")}>
            <div data-gap-field="desired" className="col-span-2 max-w-[18rem]">
              <ChoiceToggle
                label="Desired"
                value={desiredValue}
                disabled={desiredLocked}
                allowTbd
                onChange={(value) => {
                  mark("desired");
                  setDesiredChoice(value);
                  setMissingGaps((gaps) => gaps.filter((gap) => gapFieldKey(gap) !== "desired"));
                  if (value === "yes") setDecline("");
                  if (value === "no") setSize("");
                }}
                onTbd={() => {
                  mark("desired");
                  setDesiredChoice("tbd");
                  setDecline("");
                  setSize("");
                }}
              />
            </div>
            {desiredLocked && qualifiedValue === "no" ? (
              <p className="col-span-2 text-xs text-slate-500">Not desired when the lead is not qualified.</p>
            ) : desiredValue === "yes" && (row.signed || signedChoice === "yes") ? (
              <p className="col-span-2 text-xs text-slate-500">A signed contract is a desired case.</p>
            ) : null}
            <FieldLabel label="Size">
              <select
                value={sizeValue}
                disabled={desiredValue !== "yes"}
                onChange={(event) => {
                  mark("desired");
                  setSize(event.target.value);
                }}
                className={fieldClass(desiredValue !== "yes")}
              >
                <option value="">{desiredValue === "yes" ? "Choose a size" : "Locked"}</option>
                {SIZE_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag.slice("S: ".length)}
                  </option>
                ))}
              </select>
            </FieldLabel>
            <FieldLabel label="Decline reason">
              <select
                value={declineValue}
                disabled={declineLocked}
                onChange={(event) => {
                  mark("desired");
                  setDecline(event.target.value);
                }}
                className={fieldClass(declineLocked)}
              >
                <option value="">
                  {lostValue === "yes" ? "Not needed for lost" : desiredValue === "no" ? "Choose a reason" : "Locked"}
                </option>
                {declineOptions(declineValue).map((tag) => (
                  <option key={tag} value={tag}>
                    {tag.slice("DEC: ".length)}
                  </option>
                ))}
              </select>
            </FieldLabel>
          </PanelSection>
          <PanelSection title="Signed">
            <ControlPair
              label="Signed date"
              control={
                <ChoiceToggle
                  label="Signed"
                  value={signedChoice}
                  disabled={!admin}
                  onChange={(value) => {
                    mark("signed");
                    setSignedChoice(value);
                    if (value === "no") setSignedDate("");
                    if (value === "yes") {
                      setLostChoice("no");
                      setLostReason("");
                      mark("lost");
                    }
                  }}
                />
              }
              field={
                <input
                  type="date"
                  name="date_signed"
                  value={signedDate}
                  disabled={!admin}
                  onChange={(event) => {
                    mark("signed");
                    setSignedDate(event.target.value);
                  }}
                  className={fieldClass(!admin)}
                />
              }
              note={
                admin ? null : (
                  <p className="text-xs normal-case tracking-normal text-slate-500">
                    {row.confirmSigned || row.signed ? "Filled from the signing flow. Only an admin can change it." : "Locked until an admin changes it."}
                  </p>
                )
              }
            />
            {row.confirmSigned ? (
              <button
                type="button"
                disabled={confirming}
                onClick={() => {
                  const data = new FormData();
                  data.set("lead_id", row.id);
                  void confirmSubmit(() => confirmSigned(data));
                }}
                className="col-span-2 w-fit cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium normal-case tracking-normal text-white hover:bg-[#16366e] disabled:cursor-default disabled:opacity-60"
              >
                {confirming ? "Saving…" : "Confirm signed"}
              </button>
            ) : null}
          </PanelSection>
          <PanelSection title="Referral">
            <div className="col-span-2">
              <QueueReferral
                row={row}
                destinations={destinations}
                templates={templates}
                propertyDamageGuides={propertyDamageGuides}
                startOpen={startReferral}
                desiredNo={desiredValue === "no"}
                declineTag={declineValue}
                prepare={async () => {
                  const gaps = liveReferralGaps();
                  if (gaps.length) {
                    showMissingGaps(gaps);
                    throw new Error(referralCloseMessage(gaps));
                  }
                  await persistDetails();
                }}
                onGaps={(gaps, message) => showMissingGaps(gaps, message)}
              />
            </div>
          </PanelSection>
          <PanelSection title="Lost lead">
            <ControlPair
              label="Lost reason"
              control={
                <ChoiceToggle
                  label="Lost lead"
                  value={lostValue}
                  disabled={lostLocked}
                  onChange={(value) => {
                    mark("lost");
                    setLostChoice(value);
                    if (value === "no") setLostReason("");
                    if (value === "yes") {
                      setDecline("");
                      if (signedChoice === "yes") {
                        setSignedChoice("no");
                        setSignedDate("");
                        mark("signed");
                      }
                    }
                  }}
                />
              }
              field={
                <select
                  value={lostValue === "yes" ? lostReason : ""}
                  disabled={lostLocked || lostValue !== "yes"}
                  onChange={(event) => {
                    mark("lost");
                    setLostReason(event.target.value);
                  }}
                  className={fieldClass(lostLocked || lostValue !== "yes")}
                >
                  <option value="">{lostValue === "yes" ? "Choose a reason" : "Locked"}</option>
                  {(Object.entries(LOST_LEAD_REASONS) as [LostLeadReason, string][]).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              }
              note={
                lostLocked ? (
                  <p className="text-xs normal-case tracking-normal text-slate-500">
                    {row.signed || signedChoice === "yes"
                      ? "Unavailable once the lead is signed."
                      : "Non-PI legal matters move to non-leads instead of lost."}
                  </p>
                ) : null
              }
            />
          </PanelSection>
        </form>
      </div>
      <div className="border-t border-slate-200 bg-white px-4 py-3">
        {error ? <p className="mb-2 text-sm text-red-700">{error}</p> : null}
        <button
          type="submit"
          form={formId}
          disabled={pending}
          className={`${buttonPrimary} w-full ${saved && !pending ? "!bg-emerald-600 hover:!bg-emerald-700" : ""}`}
        >
          <ButtonLabel value={pending ? "Saving…" : saved ? "✓ Saved" : "Save"} reserve={["Saving…", "✓ Saved", "Save"]} />
        </button>
      </div>
    </div>
  );
}

function QueueReferral({
  row,
  destinations,
  templates,
  propertyDamageGuides = { en: "", es: "" },
  startOpen = false,
  desiredNo,
  declineTag,
  prepare,
  onGaps,
}: {
  row: QueueRow;
  destinations: ReferralDestination[];
  templates: { en: string; es: string };
  propertyDamageGuides?: { en: string; es: string };
  startOpen?: boolean;
  desiredNo: boolean;
  declineTag: string;
  prepare?: () => Promise<void>;
  onGaps?: (gaps: string[], message: string) => void;
}) {
  const firms = referralFirms(destinations);
  const types = PRACTICE_AREAS.filter(
    (area) =>
      area.id === "other" ||
      isGuideReferral(area.id) ||
      firms.some((firm) => firm.practice_areas.includes(area.id)),
  ).sort((a, b) => a.label.localeCompare(b.label));
  const sectionRef = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<"send" | "record" | null>(startOpen ? "send" : null);
  const [area, setArea] = useState(types.some((item) => item.id === row.practiceArea) ? (row.practiceArea ?? "") : "");
  const [firmId, setFirmId] = useState("");
  const [language, setLanguage] = useState<"en" | "es">("en");
  const [fromNumber, setFromNumber] = useState(DEFAULT_REFERRAL_FROM);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"send" | "already" | "declined" | null>(null);
  const [recorded, setRecorded] = useState<"sent" | "declined" | null>(row.referralDeclined ? "declined" : null);
  const [editingText, setEditingText] = useState(false);
  const [draft, setDraft] = useState("");
  const [attorneyName, setAttorneyName] = useState("");
  const [attorneyPhone, setAttorneyPhone] = useState("");
  const [textTouched, setTextTouched] = useState(false);
  const [recordedAttorney, setRecordedAttorney] = useState("");
  const [hideRecorded, setHideRecorded] = useState(false);
  const notify = useContext(DrawerNoticeContext);
  const guide = isGuideReferral(area);
  const inArea = area && !guide ? firms.filter((firm) => firm.practice_areas.includes(area)) : [];
  const partners = area && !guide ? firmsForReferralLanguage(firms, area, language) : [];
  const firm = partners.find((item) => item.id === firmId) ?? null;
  const handwritten = Boolean(area) && !guide && inArea.length === 0;
  const preview = !area
    ? ""
    : guide
      ? renderPropertyDamageSms({ language, leadName: row.leadName || null, guides: propertyDamageGuides })
      : firm || handwritten
        ? renderReferralSms({
            language,
            template: templates[language],
            leadName: row.leadName || null,
            area,
            destination: firm ?? {
              name: attorneyName.trim() || "{{attorney}}",
              phone: attorneyPhone.trim() || "{{phone}}",
              address: null,
              email: null,
              website: null,
            },
          })
        : "";
  useEffect(() => {
    setHideRecorded(false);
  }, [row.id]);
  useEffect(() => {
    if (!startOpen) return;
    setMode("send");
    sectionRef.current?.scrollIntoView({ block: "nearest" });
  }, [startOpen]);
  useEffect(() => {
    // Handwritten referrals stay in the editor. Do not force-close a manual edit
    // on firm referrals — that was clearing the box on the first keystroke.
    if (handwritten) setEditingText(true);
    if ((handwritten || editingText) && !textTouched) setDraft(preview);
  }, [handwritten, preview, textTouched, editingText]);

  function backToChoices() {
    setHideRecorded(true);
    setMode(null);
    setArea("");
    setFirmId("");
    setLanguage("en");
    setFromNumber(DEFAULT_REFERRAL_FROM);
    setError(null);
    setEditingText(false);
    setDraft("");
    setAttorneyName("");
    setAttorneyPhone("");
    setTextTouched(false);
    setRecorded(null);
    setRecordedAttorney("");
  }

  function referralFields() {
    const data = new FormData();
    data.set("desired_case", "no");
    data.set("practice_area", area);
    if (declineTag) data.set("decline_tag", declineTag);
    return data;
  }

  async function submit(kind: "send" | "already") {
    if (!area || (!guide && (handwritten ? !attorneyName.trim() : !firm))) {
      setError(handwritten ? "Enter the attorney." : "Choose a referral type and a partner.");
      return;
    }
    setPending(kind);
    setError(null);
    notify({ tone: "saving", text: "Saving…" });
    const data = referralFields();
    if (firm) data.set("destination_id", firm.id);
    if (handwritten) {
      data.set("attorney_name", attorneyName.trim());
      if (attorneyPhone.trim()) data.set("attorney_phone", attorneyPhone.trim());
    }
    if (kind === "send") {
      data.set("language", language);
      data.set("quo_from_number", fromNumber || DEFAULT_REFERRAL_FROM);
      const message = (editingText ? draft : preview).trim();
      if (!message || message.includes("{{")) {
        setPending(null);
        const missing = message.includes("{{")
          ? guide
            ? "Fill in the guide link in the text."
            : "Fill in the attorney and phone in the text."
          : "Write the text before sending.";
        setError(missing);
        notify({ tone: "error", text: missing });
        return;
      }
      data.set("message", message);
    }
    try {
      if (prepare) await prepare();
      const result = kind === "send" ? await sendReferral(row.id, data) : await markReferralAlreadySent(row.id, data);
      if (result.error) {
        if (result.gaps?.length) onGaps?.(result.gaps, result.error);
        else {
          notify({ tone: "error", text: result.error });
          setError(result.error);
        }
        return;
      }
      setRecordedAttorney(guide ? "Property damage guide" : handwritten ? attorneyName.trim() : firm?.name || "");
      setRecorded("sent");
      notify({ tone: "saved", text: "Referral sent" });
    } catch (err) {
      const text = err instanceof Error ? err.message : "Could not record the referral";
      // prepare() already surfaced close-ready gaps via onGaps / showMissingGaps.
      if (!text.startsWith("Still needed before the referral can close")) {
        notify({ tone: "error", text });
        setError(text);
      } else {
        setError(text);
      }
    } finally {
      setPending(null);
    }
  }

  async function recordDeclined() {
    setPending("declined");
    setError(null);
    notify({ tone: "saving", text: "Saving…" });
    try {
      if (prepare) await prepare();
      const result = await markReferralDeclined(row.id, referralFields());
      if (result.error) {
        if (result.gaps?.length) onGaps?.(result.gaps, result.error);
        else {
          notify({ tone: "error", text: result.error });
          setError(result.error);
        }
        return;
      }
      setRecorded("declined");
      notify({ tone: "saved", text: "Referral declined" });
    } catch (err) {
      const text = err instanceof Error ? err.message : "Could not record the referral";
      if (!text.startsWith("Still needed before the referral can close")) {
        notify({ tone: "error", text });
        setError(text);
      } else {
        setError(text);
      }
    } finally {
      setPending(null);
    }
  }

  const fieldClass = "mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal text-slate-900 disabled:cursor-default disabled:bg-slate-100 disabled:text-slate-400";
  const ready = desiredNo && Boolean(declineTag);
  const lockedButton = "cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-default disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:opacity-100";

  return (
    <section ref={sectionRef}>
      {!hideRecorded && (row.referralSent || recorded === "sent") ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-emerald-800">
            Referral sent{(recordedAttorney || row.referralFirm) ? ` · ${recordedAttorney || row.referralFirm}` : ""}
          </p>
          <button type="button" onClick={backToChoices} className="text-sm font-medium text-navy underline">
            Back
          </button>
        </div>
      ) : !hideRecorded && recorded === "declined" ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-slate-700">Referral declined</p>
          <button type="button" onClick={backToChoices} className="text-sm font-medium text-navy underline">
            Back
          </button>
        </div>
      ) : !mode || !ready ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {row.cycle === "closed" && !row.referralSent && !row.referralDeclined ? (
            <p className="w-full text-sm text-slate-600">Not referred.</p>
          ) : null}
          <button
            type="button"
            disabled={pending !== null || !ready}
            onClick={() => setMode("send")}
            className={`${lockedButton} border border-slate-300 bg-white text-slate-900 hover:border-navy hover:bg-slate-100 hover:text-navy`}
          >
            Referral Requested
          </button>
          <button
            type="button"
            disabled={pending !== null || !ready}
            onClick={() => void recordDeclined()}
            className={`${lockedButton} border border-slate-300 bg-white text-slate-900 hover:border-navy hover:bg-slate-100 hover:text-navy`}
          >
            {pending === "declined" ? "Saving…" : "Referral Declined"}
          </button>
          <button
            type="button"
            disabled={pending !== null || !ready}
            onClick={() => setMode("record")}
            className={`${lockedButton} border border-slate-300 bg-white text-slate-900 hover:border-navy hover:bg-slate-100 hover:text-navy`}
          >
            Referral Sent
          </button>
          {declineTag ? null : (
            <p className="w-full text-sm text-slate-600">
              {desiredNo ? "Choose a decline reason under Desired." : "Set Desired to No and choose a decline reason under Desired."}
            </p>
          )}
          {error ? <p className="w-full text-sm text-red-700">{error}</p> : null}
        </div>
      ) : firms.length === 0 && types.every((item) => !isGuideReferral(item.id) && item.id !== "other") ? (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-slate-600">Add a firm on the Referrals page first.</p>
          <button type="button" onClick={backToChoices} className="text-sm font-medium text-navy underline">
            Back
          </button>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
            Referral type
            <select
              value={area}
              onChange={(event) => {
                setArea(event.target.value);
                setFirmId("");
                setAttorneyName("");
                setAttorneyPhone("");
                setTextTouched(false);
              }}
              className={fieldClass}
            >
              <option value="">Choose the type</option>
              {types.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {guide ? (
            <p className="text-sm text-slate-600">
              Sends the English or Spanish property damage guide PDF link. No attorney contact is included.
            </p>
          ) : handwritten ? (
            <>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                Attorney
                <input
                  value={attorneyName}
                  onChange={(event) => setAttorneyName(event.target.value)}
                  placeholder="Name"
                  className={fieldClass}
                />
              </label>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                Phone
                <input
                  value={attorneyPhone}
                  onChange={(event) => setAttorneyPhone(event.target.value)}
                  placeholder="Phone"
                  className={fieldClass}
                />
              </label>
            </>
          ) : (
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
              Referral partner
              <select
                value={firm?.id ?? ""}
                disabled={!area || partners.length === 0}
                onChange={(event) => setFirmId(event.target.value)}
                className={fieldClass}
              >
                <option value="">
                  {!area ? "Choose a type first" : partners.length === 0 ? "No Spanish-speaking partner" : "Choose the partner"}
                </option>
                {partners.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.phone ? ` · ${item.phone}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {mode === "send" ? (
            <>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                Language
                <select
                  value={language}
                  onChange={(event) => {
                    const next = event.target.value === "es" ? "es" : "en";
                    setLanguage(next);
                    setTextTouched(false);
                    if (next === "es" && firm && !firm.spanish) setFirmId("");
                  }}
                  className={fieldClass}
                >
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                </select>
              </label>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                Send from
                <select
                  value={fromNumber}
                  onChange={(event) => setFromNumber(event.target.value)}
                  className={fieldClass}
                >
                  {REFERRAL_FROM_LINES.map((line) => (
                    <option key={line.number} value={line.number}>
                      {quoLineLabel(line)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
          {mode === "send" && preview ? (
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Text</span>
                <button
                  type="button"
                  onClick={() => {
                    if (editingText && !handwritten) {
                      setEditingText(false);
                      setDraft("");
                      return;
                    }
                    setTextTouched(false);
                    setDraft(preview);
                    setEditingText(true);
                  }}
                  className="text-xs font-medium text-navy hover:underline"
                >
                  {editingText ? "Use template" : "Edit"}
                </button>
              </div>
              {editingText ? (
                <textarea
                  value={draft}
                  onChange={(event) => {
                    setTextTouched(true);
                    setDraft(event.target.value);
                  }}
                  rows={8}
                  aria-label="Referral text"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                />
              ) : (
                <p className="mt-1 whitespace-pre-line rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-800">{preview}</p>
              )}
            </div>
          ) : null}
          {declineTag ? null : (
            <p className="text-sm text-slate-600">
              {desiredNo ? "Choose a decline reason under Desired." : "Set Desired to No and choose a decline reason under Desired."} Workers compensation, medical malpractice, and property damage fill that reason from the referral type.
            </p>
          )}
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={backToChoices} disabled={pending !== null} className="text-sm font-medium text-navy underline disabled:opacity-60">
              Back
            </button>
            {mode === "record" ? (
              <button
                type="button"
                disabled={pending !== null || !ready || !area || (!guide && (handwritten ? !attorneyName.trim() : !firm))}
                onClick={() => void submit("already")}
                className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e] disabled:cursor-default disabled:opacity-60"
              >
                {pending === "already" ? "Saving…" : "Already sent"}
              </button>
            ) : (
              <button
                type="button"
                disabled={pending !== null || !ready || !area || (!guide && (handwritten ? !attorneyName.trim() : !firm))}
                onClick={() => void submit("send")}
                className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e] disabled:cursor-default disabled:opacity-60"
              >
                {pending === "send" ? "Saving…" : "Send referral"}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function DrawerSkeleton({ row, onClose }: { row: QueueRow; onClose: () => void }) {
  return (
    <aside
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-navy">{row.title}</h2>
          <p className="mt-1 text-sm text-slate-500">Opening…</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        >
          Close
        </button>
      </div>
      <div className="flex gap-1 border-b border-slate-200 px-3">
        {["Details", "Activity", "Overview"].map((label) => (
          <span key={label} className="border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-300">
            {label}
          </span>
        ))}
      </div>
      <div className="min-h-0 flex-1 space-y-3 px-4 py-4">
        <div className="h-8 w-2/5 animate-pulse rounded-md bg-slate-100" />
        <div className="h-24 animate-pulse rounded-lg bg-slate-100" />
        <div className="h-16 animate-pulse rounded-lg bg-slate-100" />
        <div className="h-32 animate-pulse rounded-lg bg-slate-100" />
      </div>
    </aside>
  );
}

function nextPreferredLanguage(value: "en" | "es" | null): "en" | "es" | null {
  if (value === "en") return "es";
  if (value === "es") return null;
  return "en";
}

function languageFlagLabel(value: "en" | "es" | null): string {
  if (value === "en") return "English";
  if (value === "es") return "Spanish";
  return "Language not set";
}

function LanguageFlagIcon({ value, size = "sm" }: { value: "en" | "es" | null; size?: "sm" | "lg" }) {
  const box = size === "lg" ? "h-5 w-7" : "h-3.5 w-5";
  if (value === "en") {
    return (
      <svg aria-hidden="true" viewBox="0 0 19 10" className={`${box} rounded-[2px] shadow-sm ring-1 ring-black/10`}>
        <rect width="19" height="10" fill="#fff" />
        <rect y="0" width="19" height="0.77" fill="#B22234" />
        <rect y="1.54" width="19" height="0.77" fill="#B22234" />
        <rect y="3.08" width="19" height="0.77" fill="#B22234" />
        <rect y="4.62" width="19" height="0.77" fill="#B22234" />
        <rect y="6.15" width="19" height="0.77" fill="#B22234" />
        <rect y="7.69" width="19" height="0.77" fill="#B22234" />
        <rect y="9.23" width="19" height="0.77" fill="#B22234" />
        <rect width="7.6" height="5.38" fill="#3C3B6E" />
      </svg>
    );
  }
  if (value === "es") {
    return (
      <svg aria-hidden="true" viewBox="0 0 18 10" className={`${box} rounded-[2px] shadow-sm ring-1 ring-black/10`}>
        <rect width="6" height="10" fill="#006847" />
        <rect x="6" width="6" height="10" fill="#fff" />
        <rect x="12" width="6" height="10" fill="#CE1126" />
        <circle cx="9" cy="5" r="1.35" fill="#C4A35A" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 18 10" className={`${box} rounded-[2px] ring-1 ring-slate-300`}>
      <rect width="18" height="10" fill="#f8fafc" />
      <path d="M3 5h12" stroke="#94a3b8" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Click cycles not set → English → Spanish → not set, and saves right away. */
function LanguageFlag({
  leadId,
  value,
  size = "sm",
  onChanged,
}: {
  leadId: string;
  value: "en" | "es" | null;
  size?: "sm" | "lg";
  onChanged?: (next: "en" | "es" | null) => void;
}) {
  const notify = useContext(DrawerNoticeContext);
  const router = useRouter();
  const [current, setCurrent] = useState<"en" | "es" | null>(value);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    setCurrent(value);
  }, [leadId, value]);
  return (
    <button
      type="button"
      title={`${languageFlagLabel(current)}. Click to change.`}
      aria-label={`Preferred language: ${languageFlagLabel(current)}. Click to change.`}
      disabled={pending}
      onClick={(event) => {
        event.stopPropagation();
        const next = nextPreferredLanguage(current);
        const previous = current;
        setCurrent(next);
        onChanged?.(next);
        setPending(true);
        notify({ tone: "saving", text: "Saving…" });
        void setPreferredLanguage(leadId, next)
          .then(() => {
            notify({ tone: "saved", text: next === "es" ? "Spanish" : next === "en" ? "English" : "Language cleared" });
            router.refresh();
          })
          .catch((err: unknown) => {
            setCurrent(previous);
            onChanged?.(previous);
            notify({ tone: "error", text: err instanceof Error ? err.message : "Could not save" });
          })
          .finally(() => setPending(false));
      }}
      className={`inline-flex shrink-0 items-center justify-center rounded border border-transparent transition-colors hover:border-slate-300 hover:bg-white disabled:opacity-60 ${
        size === "lg" ? "h-8 w-9" : "h-6 w-7"
      } ${current ? "" : "opacity-55 hover:opacity-100"}`}
    >
      <LanguageFlagIcon value={current} size={size} />
    </button>
  );
}

function HandlerSelect({
  leadId,
  role,
  value,
  staff,
  onPicked,
  onGate,
  locked = false,
  lockTitle,
}: {
  leadId: string;
  role: "screen" | "intake";
  value: string | null;
  staff: string[];
  onPicked?: (name: string | null) => void;
  onGate?: (next: string | null) => "save" | "hold" | "stop";
  locked?: boolean;
  lockTitle?: string;
}) {
  const notify = useContext(DrawerNoticeContext);
  const router = useRouter();
  const [current, setCurrent] = useState(value?.trim() || "");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    setCurrent(value?.trim() || "");
  }, [leadId, value]);
  const selected = current.trim();
  const choices = handlerChoices(staff);
  const names = selected && !choices.includes(selected) ? [selected, ...choices] : choices;
  return (
    <label className="inline-flex items-center gap-1" data-gap-field={role} title={locked ? lockTitle : undefined}>
      <span className={role === "screen" ? "text-emerald-700" : "text-sky-700"}>{role === "screen" ? "Screening" : "Intake"}</span>
      <select
        aria-label={role === "screen" ? "Who screened" : "Who did the intake"}
        value={selected}
        disabled={pending || locked}
        onChange={(event) => {
          const next = event.target.value;
          const gate = onGate?.(next || null) ?? "save";
          if (gate === "stop") return;
          const previous = selected;
          setCurrent(next);
          onPicked?.(next || null);
          if (gate === "hold") return;
          setPending(true);
          notify({ tone: "saving", text: "Saving…" });
          void setLeadHandler(leadId, role, next || null)
            .then(() => {
              notify({ tone: "saved", text: "Saved" });
              router.refresh();
            })
            .catch((err: unknown) => {
              setCurrent(previous);
              onPicked?.(previous || null);
              notify({ tone: "error", text: err instanceof Error ? err.message : "Could not save" });
            })
            .finally(() => setPending(false));
        }}
        className="max-w-[12rem] cursor-pointer rounded border border-transparent bg-transparent py-0 pr-6 text-sm text-slate-800 hover:border-slate-300 hover:bg-white disabled:opacity-60"
      >
        <option value="">—</option>
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function LeadDrawer({
  row,
  destinations,
  templates,
  propertyDamageGuides = { en: "", es: "" },
  staff,
  admin = false,
  startReferral = false,
  canLeave,
  onClose,
}: {
  row: QueueRow;
  destinations: ReferralDestination[];
  templates: { en: string; es: string };
  propertyDamageGuides?: { en: string; es: string };
  staff: string[];
  admin?: boolean;
  startReferral?: boolean;
  canLeave?: RefObject<() => boolean>;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"overview" | "details" | "activity">("details");
  const [pickedHandlers, setPickedHandlers] = useState<{ leadId: string; screen: string | null; intake: string | null } | null>(null);
  const [consultChoice, setConsultChoice] = useState<"yes" | "no" | "">(row.consulted);
  const [language, setLanguage] = useState<"en" | "es" | null>(row.preferredLanguage);
  useEffect(() => {
    setLanguage(row.preferredLanguage);
    // The flag saves on its own. A refresh of the same lead must not put the old
    // language back over the one just chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id]);
  const handlers = pickedHandlers?.leadId === row.id ? pickedHandlers : null;
  const screenBy = handlers ? handlers.screen : row.screenBy;
  const intakeBy = handlers ? handlers.intake : row.intakeBy;
  useEffect(() => {
    setConsultChoice(row.consulted);
    setTab("details");
  }, [row.id, row.consulted, startReferral]);
  const [notice, setNotice] = useState<DrawerNotice | null>(null);
  const [activity, setActivity] = useState<{ id: string; touches: Touch[] | null } | null>(null);
  const [activityAttempt, setActivityAttempt] = useState(0);
  const history = activity?.id === row.id ? activity : null;
  useEffect(() => {
    setNotice(null);
  }, [row.id]);
  useEffect(() => {
    if (!notice || notice.tone === "saving") return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/leads/${row.id}/activity`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        if (!controller.signal.aborted) setActivity({ id: row.id, touches: Array.isArray(data) ? data : null });
      })
      .catch(() => {
        if (!controller.signal.aborted) setActivity({ id: row.id, touches: null });
      });
    return () => controller.abort();
  }, [row.id, activityAttempt]);

  const contract = contractLabel(row);

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <DrawerNoticeContext.Provider value={setNotice}>
      <ConsultChoiceContext.Provider value={consultChoice}>
      <SetConsultChoiceContext.Provider value={setConsultChoice}>
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-navy">
            <LanguageFlag leadId={row.id} value={language} size="lg" onChanged={setLanguage} />
            {row.title}
            <IdentityMark status={row.identityStatus} />
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-slate-500">
            <span>
              {typeLabel(row)}
              {typeLabel(row) && row.when ? " · " : ""}
              {row.when || ""}
            </span>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <HandlerSelect
              leadId={row.id}
              role="screen"
              value={screenBy}
              staff={staff}
              onPicked={(name) => setPickedHandlers({ leadId: row.id, screen: name, intake: intakeBy })}
            />
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <HandlerSelect
              leadId={row.id}
              role="intake"
              value={consultChoice === "no" ? null : intakeBy}
              staff={staff}
              locked={consultChoice === "no"}
              lockTitle="Consultation No clears the intake person."
              onPicked={(name) => setPickedHandlers({ leadId: row.id, screen: screenBy, intake: name })}
              onGate={(next) => {
                if (consultChoice !== "yes" && next) {
                  setNotice({ tone: "error", text: "Choose Consultation Yes before assigning an intake person." });
                  return "stop";
                }
                const message = consultationIntakeError(consultChoice, next);
                if (message) {
                  setNotice({ tone: "error", text: message });
                  return "stop";
                }
                if (consultationIntakeError(row.consulted, next)) {
                  setNotice({
                    tone: "saving",
                    text: next ? "Save the file to keep the intake person." : "Save the file to remove the intake person.",
                  });
                  return "hold";
                }
                return "save";
              }}
            />
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (canLeave && !canLeave.current()) return;
            onClose();
          }}
          className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        >
          Close
        </button>
      </div>
      <div className="flex gap-1 border-b border-slate-200 px-3">
        {(
          [
            ["details", "Details"],
            ["activity", "Activity"],
            ["overview", "Overview"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              if (tab === "details" && id !== "details" && canLeave && !canLeave.current()) return;
              setTab(id);
            }}
            className={`cursor-pointer border-b-2 px-3 py-2 text-sm font-medium ${
              tab === id ? "border-navy text-navy" : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {notice ? (
        <p
          role="status"
          className={`px-4 py-2.5 text-sm font-semibold text-white ${
            notice.tone === "saved" ? "bg-emerald-600" : notice.tone === "saving" ? "bg-navy" : "bg-red-700"
          }`}
        >
          {notice.text}
        </p>
      ) : null}
      {row.identityStatus === "needs_review" ? (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-3">
          <IdentityShelf row={row} />
        </div>
      ) : null}
      <div className={tab === "details" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <LeadFacts
          row={row}
          admin={admin}
          canLeave={canLeave ?? { current: () => true }}
          destinations={destinations}
          templates={templates}
          propertyDamageGuides={propertyDamageGuides}
          startReferral={startReferral}
          screenBy={screenBy}
          intakeBy={intakeBy}
          preferredLanguage={language}
          onPreferredLanguage={setLanguage}
          onIntakeChange={(name) => setPickedHandlers({ leadId: row.id, screen: screenBy, intake: name })}
        />
      </div>
      {tab === "activity" ? (
        history && history.touches === null ? (
          <div className="p-4 text-sm" role="alert">
            Could not load activity.{" "}
            <button
              type="button"
              className="font-medium text-navy underline"
              onClick={() => {
                setActivity(null);
                setActivityAttempt((value) => value + 1);
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <ActivityThread touches={history?.touches ?? null} row={row} staff={staff} />
        )
      ) : null}
      {tab === "overview" ? (
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        <div className="flex flex-wrap gap-3 text-sm">
          {row.quoUrl ? (
            <a href={row.quoUrl} className={buttonSecondary} target="_blank" rel="noreferrer">
              Open in Quo
            </a>
          ) : (
            <span className="text-slate-400">No Quo link</span>
          )}
          {row.slackUrl ? (
            <a href={row.slackUrl} className="rounded-md border border-slate-300 px-3 py-1.5 font-medium text-slate-900" target="_blank" rel="noreferrer">
              Open in Slack
            </a>
          ) : (
            <span className="text-slate-400">No Slack post</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${row.stageClassName}`}>{row.label}</span>
          <span className="text-sm text-slate-700">{row.step === "—" ? "No next step" : row.step}</span>
        </div>
        {row.samePhone.length > 0 ? (
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Same phone</h3>
            <ul className="mt-2 space-y-1 text-sm">
              {row.samePhone.map((other) => (
                <li key={other.id}>
                  <Link href={`/leads/${other.id}`} className="font-medium text-navy underline">
                    {other.title}
                  </Link>
                  <span className="text-slate-500"> · {other.label}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {row.closeSuggestion && !parkedNonLead(row) && row.cycle !== "closed" ? <CloseSuggestion row={row} /> : null}
        <PriorityPanel row={row} />
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Automation</h3>
          <ul className="mt-2 space-y-2 text-sm">
            <li className="flex justify-between gap-3">
              <span className="text-slate-500">Contract</span>
              <span className={contract.bad ? "font-medium text-red-700" : ""}>{contract.label}</span>
            </li>
          </ul>
          {row.signingUrl ? (
            <a href={row.signingUrl} className="mt-2 inline-block text-sm font-medium text-slate-900 underline" target="_blank" rel="noreferrer">
              Open the contract
            </a>
          ) : null}
        </section>
        <div className="flex flex-wrap gap-3 text-sm">
          <Link href={`/leads/${row.id}`} className="font-medium text-slate-900 underline">
            Open lead
          </Link>
          {row.intakeHref ? (
            <a href={row.intakeHref} className="font-medium text-slate-900 underline" target="_blank" rel="noreferrer">
              Docket intake
            </a>
          ) : null}
          {row.caseHref ? (
            <a href={row.caseHref} className="font-medium text-slate-900 underline" target="_blank" rel="noreferrer">
              Case
            </a>
          ) : null}
        </div>
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Summary</h3>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">{row.summary?.trim() || "No call summary yet."}</p>
        </section>
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Next</h3>
          <dl className="mt-2 space-y-1 text-sm text-slate-700">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Last contacted</dt>
              <dd>{row.lastLabel}</dd>
            </div>
            <ActionLines lines={row.nextAction.filter((line) => line.label !== "Call" && line.label !== "Text")} layout="row" />
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Calls / texts</dt>
              <dd>
                {row.calls} / {row.texts}
              </dd>
            </div>
          </dl>
          <NextActionEdit row={row} staff={staff} part="reminder" />
        </section>
      </div>
      ) : null}
      </SetConsultChoiceContext.Provider>
      </ConsultChoiceContext.Provider>
      </DrawerNoticeContext.Provider>
    </aside>
  );
}

function ActivityThread({ touches, row, staff }: { touches: Touch[] | null; row: QueueRow; staff: string[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const ordered = touches === null ? null : [...touches].sort((a, b) => String(a.occurred_at || "").localeCompare(String(b.occurred_at || "")));
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [touches, row.id]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap gap-x-3 gap-y-1 border-b border-slate-200 px-4 py-2 text-xs">
        {row.quoUrl ? (
          <a href={row.quoUrl} className="font-medium text-navy underline" target="_blank" rel="noreferrer">
            Open in Quo
          </a>
        ) : (
          <span className="text-slate-400">No Quo link</span>
        )}
        {row.slackUrl ? (
          <a href={row.slackUrl} className="font-medium text-navy underline" target="_blank" rel="noreferrer">
            Open in Slack
          </a>
        ) : (
          <span className="text-slate-400">No Slack post</span>
        )}
      </div>
      <div ref={scroller} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4">
        <div className="mt-auto">
          {ordered === null ? (
            <p className="text-sm text-slate-500">Loading activity…</p>
          ) : ordered.length === 0 ? (
            <p className="text-sm text-slate-500">No calls, texts, or Slack notes yet.</p>
          ) : (
            <ul className="space-y-3">
              {ordered.map((touch) => {
                const jobLabel = callJobLabel(touch.jobs);
                const headerClass = (touch.type || "").toLowerCase() === "call" || touch.jobs
                  ? callJobHeaderClass(touch.jobs)
                  : "text-slate-800";
                const timeClass = touch.jobs === "screen"
                  ? "text-emerald-600/80"
                  : touch.jobs === "intake"
                    ? "text-sky-600/80"
                    : touch.jobs === "both"
                      ? "text-pink-600/80"
                      : "text-slate-400";
                return (
                  <li key={touch.id} className="text-sm">
                    <p className={`font-medium ${headerClass}`}>
                      {touchLabel(touch)}
                      <span className={`ml-2 font-normal ${timeClass}`}>
                        {touch.occurred_at ? formatChicago(touch.occurred_at) : ""}
                      </span>
                      {jobLabel ? <span className="ml-2 text-xs font-semibold uppercase tracking-wide opacity-80">{jobLabel}</span> : null}
                    </p>
                    {touch.grade ? (
                      <p className="mt-1 text-sm text-slate-800">
                        <span className={`mr-2 inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${callGradeClass(touch.grade)}`}>
                          {touch.grade}
                        </span>
                        {touch.gradeHandler ? <span className="font-medium">{touch.gradeHandler}</span> : null}
                        {touch.gradeReason ? <span className="text-slate-600">{touch.gradeHandler ? " — " : ""}{touch.gradeReason}</span> : null}
                      </p>
                    ) : null}
                    {touch.content ? <p className="mt-0.5 whitespace-pre-wrap text-slate-600">{touch.content}</p> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      <div className="shrink-0 space-y-3 border-t border-slate-200 px-4 py-3">
        <NextCallDetails row={row} staff={staff} />
        <TextSequence row={row} />
      </div>
    </div>
  );
}

function NextCallDetails({ row, staff }: { row: QueueRow; staff: string[] }) {
  const call = row.nextAction.find((line) => line.label === "Call");
  const following = row.nextAction.find((line) => line.label === "Next call" && line.at);
  const canSchedule = !row.lostReason && !row.signed && row.cycle !== "closed" && row.cycle !== "signed";
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Next call</h3>
      <p className="mt-1 text-sm font-medium text-slate-900">{row.actionTitle ?? "No next call"}</p>
      <p className="mt-1 text-sm text-slate-700">
        <span className="text-slate-500">When </span>
        {call?.when && call.when !== "None" ? call.when : "Not scheduled"}
        {row.callTag ? <span className="text-slate-500"> · {row.callTag}</span> : null}
      </p>
      {following?.at ? (
        <p className="mt-1 text-sm text-slate-700">
          <span className="text-slate-500">Next call </span>
          {following.when}
        </p>
      ) : null}
      {row.lostReason ? (
        <p className="mt-2 text-sm text-slate-600">Turn Lost lead off and Save to schedule Slack call reminders.</p>
      ) : (
        <NextActionEdit row={row} staff={staff} part="call" canSchedule={canSchedule} />
      )}
    </section>
  );
}

function TextSequence({ row }: { row: QueueRow }) {
  return (
    <section className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Texts</h3>
      <p className="min-w-0 text-sm text-slate-700">
        {row.signingOn ? "Signing" : ""}
        {row.signingOn && row.textsLive ? " · " : ""}
        {row.textsLive ? row.automationLabel : row.signingOn ? "" : "Off"}
        {row.textsLive && row.textNext ? ` · Next ${formatChicago(row.textNext)}` : ""}
      </p>
      {row.textsLive ? (
        <div className="ml-auto shrink-0">
          <TextStopButton leadId={row.id} />
        </div>
      ) : row.canStartText ? (
        <div className="ml-auto shrink-0">
          <TextStartButtons leadId={row.id} />
        </div>
      ) : null}
    </section>
  );
}

function defaultCallLocalInput(): string {
  const soon = new Date(Date.now() + 2 * 60 * 60_000);
  return chicagoLocalInput(soon.toISOString()) || "";
}

function NextActionEdit({
  row,
  staff,
  part,
  canSchedule = false,
}: {
  row: QueueRow;
  staff: string[];
  part: "call" | "reminder";
  canSchedule?: boolean;
}) {
  const scheduledCall = row.nextAction.find((line) => line.label === "Call" && line.at);
  const call = scheduledCall ?? row.nextAction.find((line) => line.label === "Call");
  const reminder = row.nextAction.find((line) => line.label === "Reminder" && line.at);
  // Show editors when a time exists, or when staff can schedule the first Slack reminder from scratch.
  const showCall = part === "call" && (Boolean(scheduledCall?.at) || canSchedule);
  const showReminder = part === "reminder" && Boolean(reminder?.at);
  if (!showCall && !showReminder) return null;
  const extra = row.callTag && row.callTag !== "Outbound" && !staff.includes(row.callTag) ? [row.callTag] : [];
  const names = [...extra, ...staff];
  return (
    <NotedForm
      action={setNextAction}
      formKey={`${row.id}:${row.callJobId ?? ""}:${scheduledCall?.at ?? "new"}:${row.callTag ?? ""}:${reminder?.at ?? ""}`}
      className="mt-3 space-y-2 rounded-md bg-slate-50 px-3 py-2"
      idleLabel={scheduledCall?.at ? "Save next action" : "Schedule Slack reminder"}
    >
      <input type="hidden" name="lead_id" value={row.id} />
      {showCall ? (
        <>
          <input type="hidden" name="call_job_id" value={row.callJobId ?? ""} />
          <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
            Call time
            <input
              type="datetime-local"
              name="call_at"
              defaultValue={chicagoLocalInput(scheduledCall?.at ?? call?.at) || defaultCallLocalInput()}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-sm font-normal normal-case tracking-normal text-slate-900"
            />
          </label>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
            Slack tag
            <select
              name="tag"
              defaultValue={row.callTag || "Outbound"}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-sm font-normal normal-case tracking-normal text-slate-900"
            >
              <option value="Outbound">Slack Outbound</option>
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          </div>
        </>
      ) : null}
      {showReminder && reminder?.at ? (
        <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
          Reminder time
          <input
            type="datetime-local"
            name="reminder_at"
            defaultValue={chicagoLocalInput(reminder.at)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-sm font-normal normal-case tracking-normal text-slate-900"
          />
        </label>
      ) : null}
    </NotedForm>
  );
}

function rowCloseGaps(row: QueueRow, path: ClosePath = "base") {
  return closeGaps(
    {
      lead_name: row.leadName,
      phone: row.phone,
      email: row.email,
      identity_status: row.identityStatus,
      owner_name: row.owner,
      qualified: row.qualifiedLabel === "Yes" ? true : row.qualifiedLabel === "No" ? false : null,
      callrail_tags: row.tags,
      desired_case: row.desired === "Yes" ? true : row.desired === "No" ? false : null,
      signed_case: row.signed,
      date_signed: row.signedDate,
      caller_class: row.callerClass,
      case_type: row.caseType,
      lead_source: row.leadSource,
      source_type: row.sourceType,
      source_category: row.sourceCategory,
      consultation: row.consulted === "yes" ? "staff" : row.consulted === "no" ? "no" : null,
      consultation_date: row.consultKey,
      screen_by: row.screenBy,
      intake_by: row.intakeBy,
      age_days: row.age,
      preferred_language: row.preferredLanguage,
      language_signal: row.languageSignal,
      closing_as: path === "lost" && row.lostReason ? row.lostReason : null,
    },
    path,
  );
}

function IdentityShelf({ row }: { row: QueueRow }) {
  const currentName = contactNameFromRow(row);
  const heard = heardClientName(row.identityEvidence);
  return (
    <NotedForm action={resolveIdentity.bind(null, row.id)}>
      <p className="text-sm font-medium text-amber-950">{heard ? `Heard ${heard}` : "Check the name"}</p>
      <input
        name="client_name"
        aria-label="Client name"
        defaultValue={row.suggestedName || currentName}
        className="mt-2 w-full rounded-md border border-amber-300 bg-white px-2 py-1.5 text-sm text-slate-900"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        {currentName ? (
          <button name="decision" value="keep" className="cursor-pointer rounded-md border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-amber-950 transition-colors hover:border-amber-500 hover:bg-amber-100">
            Keep {currentName}
          </button>
        ) : null}
        <button name="decision" value="replace" className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e]">
          Save
        </button>
      </div>
    </NotedForm>
  );
}

function NotedForm({
  action,
  children,
  className,
  formKey,
  idleLabel,
}: {
  action: (formData: FormData) => Promise<void>;
  children: ReactNode;
  className?: string;
  formKey?: string;
  idleLabel?: string;
}) {
  const { pending, submit } = useNotedSubmit();
  return (
    <form
      key={formKey}
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        if (submitter instanceof HTMLButtonElement && submitter.name) data.set(submitter.name, submitter.value);
        void submit(() => action(data));
      }}
    >
      {children}
      {idleLabel ? (
        <div className="mt-3 flex justify-end">
          <button type="submit" disabled={pending} className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e] disabled:cursor-default disabled:opacity-60">
            <ButtonLabel value={pending ? "Saving…" : idleLabel} reserve={["Saving…", idleLabel]} />
          </button>
        </div>
      ) : null}
    </form>
  );
}

function FunnelMark({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 text-sm text-slate-900">{value}</dd>
    </div>
  );
}

function PriorityPanel({ row }: { row: QueueRow }) {
  if (row.priority === "Suggested") return <PrioritySuggestion row={row} />;
  if (!row.priority) {
    return (
      <NotedForm action={markPriority} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
        <input type="hidden" name="lead_id" value={row.id} />
        <p className="font-medium text-slate-900">Priority</p>
        <p className="mt-1 text-slate-600">Not flagged.</p>
        <button type="submit" className="mt-3 cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e]">
          Flag priority
        </button>
      </NotedForm>
    );
  }
  return (
    <section className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Priority</h3>
      <p className="mt-1 font-medium text-slate-900">{row.priority}</p>
    </section>
  );
}

function PrioritySuggestion({ row }: { row: QueueRow }) {
  return (
    <NotedForm action={reviewPrioritySuggestion} className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm">
      <input type="hidden" name="lead_id" value={row.id} />
      <p className="font-medium text-sky-950">Suggested priority</p>
      {row.prioritySuggestion ? <p className="mt-1 text-sky-900">{row.prioritySuggestion}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button name="decision" value="confirm" className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e]">
          Add to priority
        </button>
        <button name="decision" value="dismiss" className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm transition-colors hover:border-navy hover:bg-slate-100 hover:text-navy">
          Not a priority
        </button>
      </div>
    </NotedForm>
  );
}

function CloseSuggestion({ row }: { row: QueueRow }) {
  if (!row.closeSuggestion) return null;
  const suggestion = row.closeSuggestion;
  return (
    <NotedForm action={confirmCloseSuggestion} className="rounded-lg border border-orange-200 bg-orange-50 p-3 text-sm">
      <input type="hidden" name="lead_id" value={row.id} />
      <input type="hidden" name="suggestion" value={suggestion} />
      <p className="font-medium text-orange-950">Suggested close: {CLOSE_SUGGESTION_LABEL[suggestion]}</p>
      {row.nonPi && suggestion === "decline" ? (
        <p className="mt-2 text-orange-900">This stays open until the file is filled in and the referral is recorded.</p>
      ) : null}
      {rowCloseGaps(row, suggestion === "not_a_lead" ? "nonlead" : suggestion === "not_interested" ? "lost" : "declined").length ? (
        <p className="mt-2 text-orange-900">
          Closing needs: {rowCloseGaps(row, suggestion === "not_a_lead" ? "nonlead" : suggestion === "not_interested" ? "lost" : "declined").join(", ")}.
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {suggestion === "decline" && row.nonPi ? null : suggestion === "decline" ? (
          <>
            <button name="decision" value="decline" className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e]">
              Decline
            </button>
            <button name="decision" value="refer" className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e]">
              Refer
            </button>
          </>
        ) : (
          <button name="decision" value="confirm" className="cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#16366e]">
            Confirm close
          </button>
        )}
        <button name="decision" value="dismiss" className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm transition-colors hover:border-navy hover:bg-slate-100 hover:text-navy">
          Keep open
        </button>
      </div>
    </NotedForm>
  );
}

function NonLeadChoice({
  row,
  reason,
  onReason,
}: {
  row: QueueRow;
  reason: string;
  onReason: (reason: string) => void;
}) {
  const gaps = rowCloseGaps(row, "nonlead");
  const { pending, submit } = useNotedSubmit();
  return (
    <section className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-sm">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Not a lead</h3>
      {gaps.length ? <p className="mt-2 text-sm text-orange-800">Closing needs: {gaps.join(", ")}.</p> : null}
      <label className="mt-2 block text-xs font-medium uppercase tracking-wide text-slate-500">
        Reason
        <select
          value={reason}
          onChange={(event) => onReason(event.target.value)}
          className={fieldClass()}
        >
          <option value="">Choose a reason</option>
          {[
            ...EXCLUDED_CALLER_CLASSES.map((item) => ({ value: item, label: NON_LEAD_TAG[item] })),
            { value: DATA_ERROR_CLASS, label: DATA_ERROR_TAG },
          ]
            .sort((a, b) => a.label.localeCompare(b.label))
            .map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
        </select>
      </label>
      <button
        type="button"
        disabled={pending || !reason}
        onClick={() => {
          const data = new FormData();
          data.set("lead_id", row.id);
          data.set("caller_class", reason);
          void submit(() => classifyNonLead(data));
        }}
        className="mt-3 cursor-pointer rounded-md bg-navy px-3 py-1.5 text-sm font-medium normal-case tracking-normal text-white transition-colors hover:bg-[#16366e] disabled:cursor-default disabled:opacity-60"
      >
        <ButtonLabel
          value={pending ? "Saving…" : reason === DATA_ERROR_CLASS ? "Move out" : "Move to non-leads"}
          reserve={["Saving…", "Move to non-leads", "Move out"]}
        />
      </button>
    </section>
  );
}

function ChoiceToggle({
  label,
  value,
  disabled = false,
  allowTbd = false,
  onChange,
  onTbd,
}: {
  label: string;
  value: "yes" | "no" | "tbd" | "";
  disabled?: boolean;
  allowTbd?: boolean;
  onChange: (value: "yes" | "no") => void;
  onTbd?: () => void;
}) {
  const side =
    "flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center px-2 text-sm font-medium normal-case tracking-normal transition duration-150 hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent";
  return (
    <div className={`flex h-9 w-full overflow-hidden rounded-lg border border-slate-300 bg-white ${disabled ? "bg-slate-100" : ""}`} role="group" aria-label={label}>
      {allowTbd ? (
        <button
          type="button"
          aria-pressed={value === "tbd"}
          disabled={disabled}
          onClick={() => onTbd?.()}
          className={`${side} border-r border-slate-300 ${value === "tbd" ? "bg-amber-50 text-amber-950 hover:bg-amber-100" : "text-slate-600"}`}
        >
          {value === "tbd" ? "✓ TBD" : "TBD"}
        </button>
      ) : null}
      <button
        type="button"
        aria-pressed={value === "yes"}
        disabled={disabled}
        onClick={() => onChange("yes")}
        className={`${side} border-r border-slate-300 ${value === "yes" ? "bg-emerald-50 text-emerald-900 hover:bg-emerald-100" : "text-slate-600"}`}
      >
        {value === "yes" ? "✓ Yes" : "Yes"}
      </button>
      <button
        type="button"
        aria-pressed={value === "no"}
        disabled={disabled}
        onClick={() => onChange("no")}
        className={`${side} ${value === "no" ? "bg-slate-200 text-slate-900 hover:bg-slate-300" : "text-slate-600"}`}
      >
        {value === "no" ? "✓ No" : "No"}
      </button>
    </div>
  );
}

function contractLabel(row: QueueRow): { label: string; bad: boolean } {
  const status = (row.agreementStatus || "").toLowerCase();
  if (status === "failed") return { label: "Send failed", bad: true };
  if (status === "signed" || status === "completed") return { label: "Signed", bad: false };
  if (row.agreementSent) {
    const when = formatChicago(row.agreementSent);
    if (status === "cancelled") return { label: `Sent ${when}, then cancelled`, bad: false };
    if (status === "reopened") return { label: `Prior contract ended ${when} · lead reopened`, bad: false };
    return { label: `Sent ${when}`, bad: false };
  }
  return { label: "Not sent", bad: false };
}

function callGradeClass(letter: string): string {
  if (letter === "A") return "bg-emerald-50 text-emerald-800";
  if (letter === "B") return "bg-sky-50 text-sky-800";
  if (letter === "C") return "bg-amber-50 text-amber-900";
  if (letter === "D") return "bg-orange-50 text-orange-900";
  return "bg-red-50 text-red-800";
}

function touchLabel(touch: Touch): string {
  if ((touch.type || "").toLowerCase() === "slack") return touch.actor ? `Slack · ${touch.actor}` : "Slack";
  const type = (touch.type || "note").replaceAll("_", " ");
  const direction = (touch.direction || "").toLowerCase();
  if (direction === "inbound") return `Inbound ${type}`;
  if (direction === "outbound") return `Outbound ${type}`;
  return type.charAt(0).toUpperCase() + type.slice(1);
}
