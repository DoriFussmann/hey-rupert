// Call Guide → "For this call": the AI-written talking points for one company
// (managed prompt `call_prep`). Pure module, safe in the browser and in tests:
// the facts the AI is given, the check of its answer (with the honesty rules
// enforced in code, not only in the prompt), and when stored points are stale.
// The database side is in ./prep-server.ts; the table is supabase/call_prep.sql.

import type { KnownGroup, KnownItem } from "./company.ts";

export const CALL_PREP_MIGRATION =
  "Talking points are not set up in the database yet. Run portal/supabase/call_prep.sql in the Supabase SQL editor, then reload this page.";

export type PrepStatus = "none" | "running" | "done" | "failed";

/** A run that started this long ago and never finished is treated as failed: the request died. */
export const PREP_STALE_MS = 5 * 60_000;

export function prepStatusNow(status: PrepStatus, startedAt: string | null, nowMs: number = Date.now()): PrepStatus {
  if (status !== "running") return status;
  const started = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isNaN(started) || nowMs - started > PREP_STALE_MS ? "failed" : "running";
}

/**
 * What the page does with the talking points when a company is chosen
 * (CEO, 2026-12-16: written on choosing, never rewritten by themselves):
 *   start  none stored yet, or a run that failed (or died) longer ago than
 *          the stale limit: write them now, with no button press.
 *   wait   a run is going (this tab, another tab, a reload mid-run): show
 *          "Writing…" and check again until it ends.
 *   none   points are stored (even when the data has changed since: the words
 *          he is reading must not change under him mid-call), or a run failed
 *          recently (show the error and Try Again, no retry loop).
 */
export type AutoStart = "start" | "wait" | "none";

export function autoStart(row: { status: PrepStatus; startedAt: string | null; hasPoints: boolean } | null, nowMs: number = Date.now()): AutoStart {
  if (!row) return "start";
  if (row.hasPoints) return prepStatusNow(row.status, row.startedAt, nowMs) === "running" ? "wait" : "none";
  const status = prepStatusNow(row.status, row.startedAt, nowMs);
  if (status === "running") return "wait";
  if (status === "none") return "start";
  if (status === "failed") {
    const started = row.startedAt ? Date.parse(row.startedAt) : NaN;
    return Number.isNaN(started) || nowMs - started > PREP_STALE_MS ? "start" : "none";
  }
  return "none";
}

/** How often the page checks on a run that is going. */
export const PREP_POLL_MS = 5_000;

// ---------------------------------------------------------------------------
// What the AI is given

/** Every stored item, one line each, with its key: "[brief.company] What the company does: …". */
export function prepFactLines(groups: KnownGroup[]): string {
  return groups
    .map((group) => [`### ${group.title}`, ...group.items.map((item) => `[${item.key}] ${item.label}: ${item.value}`)].join("\n"))
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// The answer, checked

export type PrepReason = {
  /** One or two spoken sentences. */
  say: string;
  /** What Rupert does that meets it, taken from the Call Guide. Empty when the guide was not available. */
  rupert: string;
  /** The stored data point it rests on, copied from the stored data (never the AI's wording). */
  basis: KnownItem;
};

export type CallPrep = {
  /** "Show you know their space": one or two short remarks. */
  remarks: string[];
  /** Why there is no specific remark, when the stored data does not support one. */
  remarksNote: string | null;
  /** "Why Rupert fits them": up to 3, best first. */
  reasons: PrepReason[];
  /** A weak fit or a "Not a fit" sign from the guide, said plainly. */
  caution: string | null;
  /** The stored items the points were built on. */
  basedOn: { key: string; label: string }[];
  /** Whether the Call Guide was given (Rupert's capabilities and limits come only from it). */
  guideUsed: boolean;
  /** Points the code removed: a promise, or a number not in the stored data. */
  dropped: string[];
  /** How many remarks the AI wrote that the checks removed. */
  remarksRemoved: number;
  /** How many reasons the AI wrote that the checks removed. */
  reasonsRemoved: number;
  /** True when the AI wrote a caution that broke the rules: the page says so instead of showing it. */
  cautionRemoved: boolean;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---------------------------------------------------------------------------
// Promises
//
// Rupert never promises results, meetings, replies, introductions or funding
// (Call Guide, "Not a fit"), so a point that does is removed, whatever the
// prompt said. Checked sentence by sentence; a sentence that negates it ("We
// don't guarantee meetings", "No promises on outcomes") is the honest
// disclaimer the guide asks for, not a promise.

const NEGATION = /\b(no|not|never|nobody|cannot|without)\b|\bno one\b|n['’]t\b/i;
/**
 * Assurance words: a promise on their own when Rupert's side gives them ("we
 * guarantee", "guaranteed", "I promise you"), not when they describe what a
 * founder asked for ("they want a guarantee of meetings").
 */
const ASSURE =
  /\b(we|i|rupert|our team|our clients|you)\b[^.!?;]*\b(guarantee[sd]?|guaranteeing|promise[sd]?|promising)\b|\bguaranteed\b|\b(guarantee|promise)\s+(you|meetings?|replies|funding|results?)\b/i;
/** Words that turn an outcome into a commitment: will, 'll, going to, can expect, ensure, always… */
const COMMIT = /\b(will|going to|gonna|can expect|should expect|expect to|ensures?|ensured|always|definitely|certainly|sure to|assured?)\b|['’]ll\b/i;
/** Rupert, we or "our clients" doing the outcome, in the present tense: "Rupert lines up investor calls". */
const AGENT = /\b(rupert|we|our team|our clients|clients)\s+(always\s+)?(lines?|books?|lands?|secures?|gets?|introduces?|delivers?|raises?|closes?|brings?|arranges?)\b/i;
/** The outcomes Rupert never promises. */
const OUTCOME =
  /\b(meetings?|investor calls?|calls with investors|intros?|introductions?|introduc(e|es|ed|ing)|term ?sheets?|funding|funded|commitments?|lined up|lines? up|line up)\b|\b(get|gets|getting|receive|receives|land|lands)\s+(\w+\s+){0,3}(replies|responses)\b|\braise[sd]?\s+(your|the|their|a|this|its)?\s*(round|seed|series|money|capital|funds?)\b|\braise[sd]?\s+(it\s+)?(fast|quickly|soon)\b|\bclose[sd]?\s+(your|the|their|a|this)\s+round\b|\b(land|lands|secure|secures)\s+(a\s+)?(meetings?|investors?|lead|funding|checks?)\b/i;

const sentences = (value: string) => value.split(/(?<=[.!?;])\s+/).filter(Boolean);

function promiseSentence(sentence: string): boolean {
  if (NEGATION.test(sentence)) return false;
  if (ASSURE.test(sentence)) return true;
  if (!OUTCOME.test(sentence)) return false;
  return COMMIT.test(sentence) || AGENT.test(sentence);
}

export function promisesOutcome(value: string): boolean {
  return sentences(value).some(promiseSentence);
}

// ---------------------------------------------------------------------------
// Numbers
//
// Every quantity, in digits or words, is read as a number ("$2.5M",
// "$2,500,000" and "2.5 million" are all 2,500,000) and allowed only when the
// same number is in the stored data or the guide. Years, "24/7", ordinals and
// names like "Series A" or "B2B" are not quantities. Vague amounts ("several
// hundred", "dozens of") are allowed only when the same words are stored.

const SMALL: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const MULTIPLIER: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const VAGUE = /\b(several|a few|few)\s+(dozen|hundred|thousand|million|billion)s?\b|\b(dozens|hundreds|thousands|millions|billions)\s+of\b/g;

export type Quantity = { value: number; percent: boolean; shown: string };

/** Every quantity in a text, in digits or in words. */
export function quantities(value: string): { numbers: Quantity[]; vague: string[] } {
  let rest = ` ${value.toLowerCase().replace(/[’]/g, "'")} `;
  rest = rest.replace(/\b24\/7\b/g, " ");
  const vague = Array.from(rest.matchAll(VAGUE), (m) => m[0].replace(/\s+/g, " "));
  rest = rest.replace(VAGUE, " ");
  const numbers: Quantity[] = [];

  // Digits, with a unit: "$2.5M", "2,500,000", "2.5 million", "$500K", "40%".
  const DIGITS = /(?<![a-z\d.,])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(k|mm|mn|m|bn|b|thousand|million|billion|%|percent)?(?![a-z\d])/g;
  rest = rest.replace(DIGITS, (whole, int: string, dec: string | undefined, unit: string | undefined) => {
    const base = Number(`${int.replace(/,/g, "")}${dec ?? ""}`);
    const isYear = !unit && !dec && !int.includes(",") && base >= 1900 && base <= 2100;
    if (!isYear && Number.isFinite(base)) {
      const percent = unit === "%" || unit === "percent";
      numbers.push({ value: percent || !unit ? base : base * UNIT[unit], percent, shown: whole.trim() });
    }
    return " ";
  });

  // Words: "two million", "twenty-five", "two hundred and fifty", "a dozen", "a couple of".
  const words = rest.replace(/-/g, " ").split(/[^a-z%']+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const startAt = i;
    let total = 0;
    let current = 0;
    let used = 0;
    let hasMultiplier = false;
    const leadA = (words[i] === "a" || words[i] === "an") && ["hundred", "thousand", "million", "billion", "dozen", "couple"].includes(words[i + 1] ?? "");
    if (leadA) i++;
    for (; i < words.length; i++) {
      const w = words[i];
      if (w in SMALL) current += SMALL[w];
      else if (w === "hundred") { current = (current || 1) * 100; hasMultiplier = true; }
      else if (w in MULTIPLIER) { total += (current || 1) * MULTIPLIER[w]; current = 0; hasMultiplier = true; }
      else if (w === "dozen") { current = (current || 1) * 12; hasMultiplier = true; }
      else if (w === "couple" && leadA && used === 0) { current = 2; hasMultiplier = true; }
      else if (w === "and" && used > 0 && (words[i + 1] ?? "") in SMALL) continue;
      else break;
      used++;
    }
    if (used === 0) { i = startAt; continue; }
    const amount = total + current;
    const percent = words[i] === "percent" || words[i] === "%";
    // "One" alone is too common to be a claim ("one thing", "one of the").
    if (amount === 1 && !hasMultiplier && !percent) { i--; continue; }
    numbers.push({ value: amount, percent, shown: words.slice(startAt, i + (percent ? 1 : 0)).join(" ") });
    i--;
  }
  return { numbers, vague };
}

const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9;

/** The quantities in the text that the context does not hold, as written in the text. */
export function unsupportedNumbers(value: string, context: string): string[] {
  const held = quantities(context);
  const said = quantities(value);
  const out: string[] = [];
  for (const q of said.numbers) {
    if (held.numbers.some((h) => h.percent === q.percent && same(h.value, q.value))) continue;
    if (!out.includes(q.shown)) out.push(q.shown);
  }
  for (const phrase of said.vague) if (!held.vague.includes(phrase) && !out.includes(phrase)) out.push(phrase);
  return out;
}

/** Why a text breaks the rules, or null when it doesn't. */
export function ruleBreak(value: string, context: string): string | null {
  if (promisesOutcome(value)) return "it promised an outcome";
  const numbers = unsupportedNumbers(value, context);
  if (numbers.length) return `it used ${numbers.length === 1 ? "a number" : "numbers"} not in the stored data (${numbers.join(", ")})`;
  return null;
}

/**
 * The AI's answer, checked: at most 2 remarks and 3 reasons; every reason must
 * rest on a stored item the AI was given (its data point is then shown from
 * the stored data, not from the AI); every text shown (remarks, reasons, the
 * note on why there are no remarks, the caution) that promises an outcome or
 * uses a number not in the stored data or the guide is removed and listed;
 * based_on keeps only keys that exist. Never throws: a malformed answer gives
 * empty points.
 */
export function cleanCallPrep(input: unknown, ctx: { items: KnownItem[]; context: string; guideUsed: boolean }): CallPrep {
  const raw = isObj(input) ? input : {};
  const byKey = new Map(ctx.items.map((item) => [item.key, item]));
  const dropped: string[] = [];
  const honest = (value: string, what: string) => {
    const why = ruleBreak(value, ctx.context);
    if (why) dropped.push(`${what}: ${why}`);
    return !why;
  };

  const industry = isObj(raw.industry) ? raw.industry : {};
  const written = list(industry.remarks)
    .map((r) => text(r, 500))
    .filter(Boolean)
    .slice(0, 2);
  const remarks = written.filter((r, i) => honest(r, `Remark ${i + 1}`));
  const remarksRemoved = written.length - remarks.length;
  let note = text(industry.not_supported, 400);
  if (note && !remarks.length && !remarksRemoved && !honest(note, "Note on the remarks")) note = "";

  const reasons: PrepReason[] = [];
  let reasonsRemoved = 0;
  list(raw.fit_reasons)
    .filter(isObj)
    .slice(0, 3)
    .forEach((entry, i) => {
      const say = text(entry.say, 600);
      const basis = byKey.get(text(entry.data_point_key, 80));
      if (!say) return;
      if (!basis) {
        dropped.push(`Reason ${i + 1}: it did not rest on a stored data point`);
        reasonsRemoved++;
        return;
      }
      const rupert = ctx.guideUsed ? text(entry.rupert_does, 400) : "";
      if (!honest(`${say} ${rupert}`, `Reason ${i + 1}`)) {
        reasonsRemoved++;
        return;
      }
      reasons.push({ say, rupert, basis });
    });

  const cautionText = text(raw.fit_caution, 600);
  const cautionRemoved = Boolean(cautionText) && !honest(cautionText, "Fit caution");

  const basedOn: { key: string; label: string }[] = [];
  const keys = [...list(raw.based_on).map((k) => text(k, 80)), ...reasons.map((r) => r.basis.key)];
  for (const key of keys) {
    const item = byKey.get(key);
    if (item && !basedOn.some((b) => b.key === key)) basedOn.push({ key, label: item.label });
  }

  return {
    remarks,
    remarksNote: remarks.length || remarksRemoved ? null : note || "The stored data does not support a specific remark about their space.",
    reasons,
    caution: cautionText && !cautionRemoved ? cautionText : null,
    basedOn,
    guideUsed: ctx.guideUsed,
    dropped,
    remarksRemoved,
    reasonsRemoved,
    cautionRemoved,
  };
}

/** Stored points read back: anything that isn't one is null, so an old or broken row never breaks the page. */
export function storedPrep(value: unknown): CallPrep | null {
  if (!isObj(value) || !Array.isArray(value.remarks) || !Array.isArray(value.reasons)) return null;
  const reasons = value.reasons.filter((r): r is PrepReason => isObj(r) && typeof r.say === "string" && isObj(r.basis));
  return {
    remarks: value.remarks.filter((r): r is string => typeof r === "string"),
    remarksNote: typeof value.remarksNote === "string" ? value.remarksNote : null,
    reasons,
    caution: typeof value.caution === "string" ? value.caution : null,
    basedOn: Array.isArray(value.basedOn) ? value.basedOn.filter((b): b is { key: string; label: string } => isObj(b) && typeof b.key === "string") : [],
    guideUsed: value.guideUsed === true,
    dropped: Array.isArray(value.dropped) ? value.dropped.filter((d): d is string => typeof d === "string") : [],
    remarksRemoved: typeof value.remarksRemoved === "number" ? value.remarksRemoved : 0,
    reasonsRemoved: typeof value.reasonsRemoved === "number" ? value.reasonsRemoved : 0,
    cautionRemoved: value.cautionRemoved === true,
  };
}

// ---------------------------------------------------------------------------
// Stale points

/** What the points were written from, stored with them to tell when they may be out of date. */
export type PrepInputs = {
  briefAt: string | null;
  matchAt: string | null;
  /** The accepted facts from call reviews, as "field:value" keys, sorted. */
  facts: string[];
  /** The newest note or follow-up's time. */
  pipelineAt: string | null;
  /** The latest booking (a new or moved booking brings new answers). */
  callId: string | null;
  guideVersion: number | null;
};

/** What changed since the points were written, in plain words. Empty when nothing did. Unknown stored inputs say nothing. */
export function staleReasons(stored: unknown, current: PrepInputs): string[] {
  if (!isObj(stored)) return [];
  const was = stored as Partial<PrepInputs>;
  const out: string[] = [];
  if ((was.briefAt ?? null) !== current.briefAt) out.push("the brief was rewritten");
  if (Array.isArray(was.facts) && current.facts.some((key) => !was.facts!.includes(key))) out.push("new facts were accepted from a call review");
  if ((was.matchAt ?? null) !== current.matchAt) out.push("the fund estimate changed");
  if ((was.callId ?? null) !== current.callId) out.push("there is a new booking");
  if ((was.pipelineAt ?? null) !== current.pipelineAt) out.push("there are new notes or a new follow-up");
  if ((was.guideVersion ?? null) !== current.guideVersion) out.push("the Call Guide changed");
  return out;
}
