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
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Words that promise an outcome. Rupert never promises results, meetings,
 * replies or funding (Call Guide, "Not a fit"), so a point that does is
 * removed, whatever the prompt said.
 */
const PROMISE =
  /\bguarantee[sd]?\b|\bpromise[sd]?\b|\b(we|i|rupert)(['’]ll| will| can| are going to)\s+(get|land|secure|book|deliver|raise|close|find you)\b|\byou(['’]ll| will| are going to)\s+(get|raise|close|land|secure|have)\b[^.]*\b(meetings?|funding|money|round|investors?|term sheets?|replies)\b|\b(will|definitely|certainly)\s+(get|be) funded\b/i;

export function promisesOutcome(value: string): boolean {
  return PROMISE.test(value);
}

/** "$2.5 million" → "2.5m", "1,200" → "1200": numbers written one way, so the same figure matches. */
function numbersOnly(value: string) {
  return value
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/(\d)\s*(million|mm|mn)\b/g, "$1m")
    .replace(/(\d)\s*(billion|bn)\b/g, "$1b")
    .replace(/(\d)\s*(thousand)\b/g, "$1k")
    .replace(/(\d)\s*(percent)\b/g, "$1%");
}

const NUMBER = /(?<![a-z\d.])\d+(?:\.\d+)?(?:k|m|b|%|x)?(?![a-z\d])/g;

/**
 * Numbers in the text that the context does not hold, with their unit: "$2M"
 * passes only when "2M" (or "2 million") is in the stored data or the guide;
 * "40%" only when "40%" is. Written another way ($2,000,000) counts as not held.
 */
export function unsupportedNumbers(value: string, context: string): string[] {
  const haystack = numbersOnly(context);
  const out: string[] = [];
  for (const token of numbersOnly(value).match(NUMBER) ?? []) {
    const escaped = token.replace(/[.%]/g, (c: string) => `\\${c}`);
    if (new RegExp(`(?<![\\d.])${escaped}(?![\\d]|\\.\\d)`).test(haystack)) continue;
    if (!out.includes(token)) out.push(token);
  }
  return out;
}

/**
 * The AI's answer, checked: at most 2 remarks and 3 reasons; every reason must
 * rest on a stored item the AI was given (its data point is then shown from
 * the stored data, not from the AI); a point that promises an outcome or uses
 * a number not in the stored data or the guide is removed and counted;
 * based_on keeps only keys that exist. Never throws: a malformed answer gives
 * empty points.
 */
export function cleanCallPrep(input: unknown, ctx: { items: KnownItem[]; context: string; guideUsed: boolean }): CallPrep {
  const raw = isObj(input) ? input : {};
  const byKey = new Map(ctx.items.map((item) => [item.key, item]));
  const dropped: string[] = [];
  const honest = (value: string, what: string) => {
    if (promisesOutcome(value)) {
      dropped.push(`${what}: it promised an outcome`);
      return false;
    }
    const numbers = unsupportedNumbers(value, ctx.context);
    if (numbers.length) {
      dropped.push(`${what}: it used ${numbers.length === 1 ? "a number" : "numbers"} not in the stored data (${numbers.join(", ")})`);
      return false;
    }
    return true;
  };

  const industry = isObj(raw.industry) ? raw.industry : {};
  const remarks = list(industry.remarks)
    .map((r) => text(r, 500))
    .filter(Boolean)
    .slice(0, 2)
    .filter((r, i) => honest(r, `Remark ${i + 1}`));
  const note = text(industry.not_supported, 400);

  const reasons: PrepReason[] = [];
  list(raw.fit_reasons)
    .filter(isObj)
    .slice(0, 3)
    .forEach((entry, i) => {
      const say = text(entry.say, 600);
      const basis = byKey.get(text(entry.data_point_key, 80));
      if (!say) return;
      if (!basis) {
        dropped.push(`Reason ${i + 1}: it did not rest on a stored data point`);
        return;
      }
      const rupert = ctx.guideUsed ? text(entry.rupert_does, 400) : "";
      if (!honest(`${say} ${rupert}`, `Reason ${i + 1}`)) return;
      reasons.push({ say, rupert, basis });
    });

  const basedOn: { key: string; label: string }[] = [];
  const keys = [...list(raw.based_on).map((k) => text(k, 80)), ...reasons.map((r) => r.basis.key)];
  for (const key of keys) {
    const item = byKey.get(key);
    if (item && !basedOn.some((b) => b.key === key)) basedOn.push({ key, label: item.label });
  }

  return {
    remarks,
    remarksNote: remarks.length ? null : note || "The stored data does not support a specific remark about their space.",
    reasons,
    caution: text(raw.fit_caution, 600) || null,
    basedOn,
    guideUsed: ctx.guideUsed,
    dropped,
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
