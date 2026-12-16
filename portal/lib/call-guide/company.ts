// Call Guide → the company on this call. Pure module, safe in the browser and
// in tests: the order of the company picker, and "What we know": the stored
// data points about a prospect, each labelled, and the discovery items of the
// guide's "Must know before pitching" checklist that nothing stored answers
// yet. Built ONLY from stored data; nothing here is invented or guessed. The
// database side is in ./prep-server.ts.

import { FACT_LABEL, type FactField } from "../prospects/call-review.ts";
import {
  answerText,
  estimateReady,
  filtersLine,
  type FormAnswer,
  type MatchEstimate,
  type ProspectBrief,
} from "../prospects/core.ts";

// ---------------------------------------------------------------------------
// The picker

export type PickerInput = {
  id: string;
  name: string | null;
  email: string;
  companyName: string | null;
  status: string;
  archived: boolean;
  /** Set once the onboarding link went out. */
  converted: boolean;
  createdAt: string;
  /** The next call still to come (or under way), from prospect_calls. */
  nextCall: { start: string | null; end: string | null } | null;
  /** The latest call that is not a reschedule, whatever its status. */
  lastCall: { start: string | null; end: string | null; status: string } | null;
};

export type PickerOption = {
  id: string;
  /** "Jane Doe · Acme" */
  label: string;
  /** "Today" (a call today or still to come) or "Other". */
  group: "soon" | "other";
  /** The call time in the admin time zone, when there is one to show. */
  callLabel: string | null;
};

/** A prospect's status that takes them out of the picker. */
const OUT = new Set(["not_a_fit"]);

/**
 * The picker, in the order the admin needs it during a day of calls: a call
 * today or still to come first (soonest first), then the other open prospects
 * (newest call or record first). Archived and Not a Fit are left out; a
 * converted prospect only shows while a call is still to come.
 */
export function pickerOptions(rows: PickerInput[], ctx: { nowMs: number; today: string; dayOf: (iso: string) => string; when: (iso: string) => string }): PickerOption[] {
  const soon: { option: PickerOption; at: number }[] = [];
  const other: { option: PickerOption; at: number }[] = [];
  for (const row of rows) {
    if (row.archived || OUT.has(row.status)) continue;
    const next = row.nextCall?.start && Date.parse(row.nextCall.end ?? row.nextCall.start) > ctx.nowMs ? row.nextCall : null;
    if (row.converted && !next) continue;
    const label = [row.name?.trim() || row.email, row.companyName?.trim()].filter(Boolean).join(" · ");
    const last = row.lastCall?.start && row.lastCall.status === "ACCEPTED" ? row.lastCall : null;
    const today = last?.start && ctx.dayOf(last.start) === ctx.today ? last : null;
    const call = next ?? today;
    if (call?.start) {
      soon.push({ option: { id: row.id, label, group: "soon", callLabel: ctx.when(call.start) }, at: Date.parse(call.start) });
    } else {
      const at = Date.parse(row.lastCall?.start ?? "") || Date.parse(row.createdAt) || 0;
      other.push({ option: { id: row.id, label, group: "other", callLabel: row.lastCall?.start ? ctx.when(row.lastCall.start) : null }, at });
    }
  }
  soon.sort((a, b) => a.at - b.at);
  other.sort((a, b) => b.at - a.at);
  return [...soon, ...other].map((entry) => entry.option);
}

/**
 * Formatters for a list: each Intl.DateTimeFormat is built once (building one
 * per row is slow; see STATUS "Speed"). `when` gives the same text as
 * formatWhen(start, null, timeZone); `dayOf` gives "YYYY-MM-DD".
 */
export function listFormatters(timeZone: string) {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone });
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "short", timeZone });
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return {
    when: (iso: string) => {
      const date = new Date(iso);
      const name = zone.formatToParts(date).find((p) => p.type === "timeZoneName")?.value ?? "";
      return `${day.format(date)}, ${time.format(date)} ${name}`.trim();
    },
    dayOf: (iso: string) => ymd.format(new Date(iso)),
  };
}

// ---------------------------------------------------------------------------
// What we know

/** One stored data point. The key names it for the AI's based_on and for the reason it rests on. */
export type KnownItem = { key: string; label: string; value: string };
export type KnownGroup = { title: string; items: KnownItem[] };

export type AcceptedFact = { field: FactField; value: string };

export type KnowInput = {
  prospect: {
    name: string | null;
    email: string;
    companyName: string | null;
    website: string | null;
    heardFrom: string | null;
    brief: ProspectBrief | null;
    match: MatchEstimate | null;
  };
  /** The latest booking's answers (the form on Cal.com) and its notes. */
  responses: Record<string, FormAnswer> | null;
  notes: string | null;
  /** Facts the admin accepted from earlier call reviews (call_transcripts.review). */
  facts: AcceptedFact[];
  /** The open follow-up, already formatted ("Mon, Dec 21"), and the latest notes (newest first). */
  followUp: { day: string; text: string } | null;
  latestNotes: string[];
  /** Formatted in the admin time zone. */
  nextCall: string | null;
  lastCall: string | null;
};

/** Booking answers the page already shows elsewhere, or that say nothing about the company. */
const SKIPPED_ANSWERS = new Set(["name", "email", "location", "title", "rescheduleReason", "attendeePhoneNumber", "guests", "notes"]);

const clip = (value: string, max = 600) => {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The booking answers worth showing, labelled as the form labels them. */
export function bookingAnswers(responses: Record<string, FormAnswer> | null | undefined): KnownItem[] {
  return Object.entries(responses ?? {})
    .filter(([name]) => !SKIPPED_ANSWERS.has(name))
    .map(([name, answer]) => ({ key: `answer:${name}`, label: answer.label || name, value: answerText(answer.value) ?? "" }))
    .filter((item) => item.value)
    .map((item) => ({ ...item, value: clip(item.value) }));
}

const roundLine = (r: ProspectBrief["company"]["rounds"][number]) => [r.round, r.amount, r.date].filter(Boolean).join(", ") + (r.investors ? `: ${r.investors}` : "");

/** Every stored data point about the company, grouped and labelled. Missing items are simply absent. */
export function whatWeKnow(input: KnowInput): KnownGroup[] {
  const p = input.prospect;
  const b = p.brief;
  const add = (items: KnownItem[], key: string, label: string, value: string | null | undefined, max?: number) => {
    const clean = value ? clip(value, max) : "";
    if (clean) items.push({ key, label, value: clean });
  };

  const who: KnownItem[] = [];
  add(who, "person", "Person", [p.name?.trim(), p.email].filter(Boolean).join(" · "));
  add(who, "company", "Company", p.companyName);
  add(who, "website", "Website", p.website || b?.company.website);
  add(who, "next_call", "Next call", input.nextCall);
  add(who, "last_call", "Last call", input.lastCall);
  add(who, "heard_from", "How they heard of Rupert", p.heardFrom);

  const told: KnownItem[] = [...bookingAnswers(input.responses)];
  add(told, "booking_notes", "Booking notes", input.notes);

  const brief: KnownItem[] = [];
  if (b) {
    add(brief, "brief.about", "About them", b.person.summary);
    add(brief, "brief.company", "What the company does", [b.company.oneLiner, b.company.what].filter(Boolean).join(" "));
    add(brief, "brief.place", "HQ and founded", [b.company.hqCountry, b.company.founded && `founded ${b.company.founded}`].filter(Boolean).join(", "));
    add(brief, "brief.raise", "Raising (from research)", [b.raise.stage, b.raise.amount].filter(Boolean).join(", "));
    add(brief, "brief.rounds", "Earlier rounds", b.company.rounds.map(roundLine).join("; "));
    b.signals.forEach((signal, i) => add(brief, `brief.signal.${i + 1}`, "Signal", signal));
    add(brief, "brief.fit", "Fit note", b.fit.note);
    b.watchOuts.forEach((watch, i) => add(brief, `brief.watch.${i + 1}`, "Watch out", watch));
  }
  if (estimateReady(p.match)) {
    add(brief, "match", "Matching funds (estimate)", `${p.match.count.toLocaleString("en-US")} of ${p.match.total.toLocaleString("en-US")} funds in the database fit ${filtersLine(p.match)}`);
  }

  const calls: KnownItem[] = [];
  input.facts.forEach((fact, i) => add(calls, `fact.${i + 1}`, FACT_LABEL[fact.field] ?? "Other", fact.value));

  const pipeline: KnownItem[] = [];
  if (input.followUp) add(pipeline, "follow_up", "Open follow-up", `${input.followUp.day}${input.followUp.text ? `: ${input.followUp.text}` : ""}`);
  input.latestNotes.slice(0, 2).forEach((note, i) => add(pipeline, `note.${i + 1}`, "Note", note, 400));

  return [
    { title: "Who", items: who },
    { title: "What they told us when booking", items: told },
    { title: "From the pre-call brief", items: brief },
    { title: "Accepted from earlier calls", items: calls },
    { title: "Notes and follow-up", items: pipeline },
  ].filter((group) => group.items.length > 0);
}

// ---------------------------------------------------------------------------
// Not known yet: the guide's "Must know before pitching" checklist

type Source = { facts?: FactField[]; text?: RegExp; answers?: RegExp };

/**
 * Where each discovery item can come from. A fact accepted from a call review
 * of the named field, or (for items with no field of their own) an accepted
 * fact whose words match; or a booking answer whose question matches. Only
 * what the founder said counts: the brief's researched raise is shown above
 * but still has to be confirmed on the call.
 */
const RAISE_PARTS: Record<"amount" | "round" | "timing", Source> = {
  amount: { facts: ["raise_amount"], answers: /amount|how much|raising|raise size|target/i },
  round: { facts: ["round"], answers: /round|stage/i },
  timing: { facts: ["raise_timing"], answers: /when|timing|timeline|close the round|deadline/i },
};

export const MUST_KNOW = [
  { key: "raise", label: "Amount, round and timing of the raise" },
  { key: "traction", label: "Traction", source: { facts: ["traction"], answers: /traction|revenue|\barr\b|\bmrr\b|users|customers|growth/i } },
  { key: "approached", label: "Who they approached already, and the result", source: { facts: ["investors_approached"], answers: /approached|spoken|talked|contacted|outreach so far/i } },
  { key: "materials", label: "Whether the deck and numbers are ready", source: { text: /\bdeck\b|data ?room|financial model|one[- ]pager|materials/i, answers: /deck|materials|data ?room/i } },
  { key: "decides", label: "Who else decides", source: { facts: ["decision_maker"], answers: /decide|decision|co-?founder|board/i } },
  { key: "time", label: "How much of their time the raise takes", source: { text: /\bhours?\b|\bfull[- ]time\b|of (my|his|her|their) time|time (on|for) the raise/i, answers: /how much time|hours/i } },
  { key: "why_now", label: "Why now", source: { text: /why now|runway/i, answers: /why now|why .*now/i } },
] as const satisfies readonly { key: string; label: string; source?: Source }[];

function known(source: Source, input: KnowInput): boolean {
  if (source.facts?.length && input.facts.some((f) => source.facts!.includes(f.field) && f.value.trim())) return true;
  if (source.text && input.facts.some((f) => source.text!.test(f.value))) return true;
  if (source.answers) {
    for (const [name, answer] of Object.entries(input.responses ?? {})) {
      if (SKIPPED_ANSWERS.has(name)) continue;
      if (source.answers.test(`${name} ${answer.label ?? ""}`) && answerText(answer.value)) return true;
    }
  }
  return false;
}

/** "Round and timing of the raise" when only the amount is known; the full line when none is. */
function raiseMissing(input: KnowInput): string | null {
  const missing = (["amount", "round", "timing"] as const).filter((part) => !known(RAISE_PARTS[part], input));
  if (missing.length === 0) return null;
  if (missing.length === 3) return MUST_KNOW[0].label;
  const words = missing.map((part, i) => (i === 0 ? part[0].toUpperCase() + part.slice(1) : part));
  return `${words.length === 2 ? words.join(" and ") : words[0]} of the raise`;
}

/** The checklist items nothing stored answers yet, in the guide's order: what to ask on the call. */
export function notKnownYet(input: KnowInput): string[] {
  const out: string[] = [];
  const raise = raiseMissing(input);
  if (raise) out.push(raise);
  for (const item of MUST_KNOW) {
    if (!("source" in item)) continue;
    if (!known(item.source, input)) out.push(item.label);
  }
  return out;
}
