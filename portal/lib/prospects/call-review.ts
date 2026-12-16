// Call transcripts and their AI review: after a sales call the admin pastes the
// transcript (later it may arrive from Google Meet), Claude reviews it with the
// managed prompt `call_review`, and the admin accepts facts into the prospect,
// turns the agreed next step into the pipeline follow-up and reads a scorecard.
// Pure module, safe in the browser and in tests: cleaning the transcript, who
// spoke how much, checking the AI's answer, the conflict rule for facts and
// the follow-up the next step becomes. The database side is in
// ./call-review-server.ts; the table is supabase/call_transcripts.sql.

import { cleanDay } from "../pipeline/core.ts";

// ---------------------------------------------------------------------------
// The transcript

/** Longest transcript kept: about 30,000 words, three times a long call. */
export const TRANSCRIPT_MAX_CHARS = 200_000;

export const TRANSCRIPT_SOURCES = ["paste", "google_meet"] as const;
export type TranscriptSource = (typeof TRANSCRIPT_SOURCES)[number];

export type AnalysisStatus = "none" | "running" | "done" | "failed";

/** A run that started this long ago and never finished is treated as failed: the request died. */
export const ANALYSIS_STALE_MS = 10 * 60_000;

export function analysisStatusNow(status: AnalysisStatus, startedAt: string | null, nowMs: number = Date.now()): AnalysisStatus {
  if (status !== "running") return status;
  const started = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isNaN(started) || nowMs - started > ANALYSIS_STALE_MS ? "failed" : "running";
}

/** The pasted text, tidied (line endings, trailing spaces, runs of blank lines), or why it can't be saved. */
export function cleanTranscript(raw: unknown): { ok: true; body: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Paste the transcript first." };
  const body = raw
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!body) return { ok: false, error: "Paste the transcript first." };
  if (body.length > TRANSCRIPT_MAX_CHARS) {
    return { ok: false, error: `That transcript is ${body.length.toLocaleString("en-US")} characters; the limit is ${TRANSCRIPT_MAX_CHARS.toLocaleString("en-US")}. Paste the call only.` };
  }
  if (wordCount(body) < 30) return { ok: false, error: "That is too short to be a call transcript." };
  return { ok: true, body };
}

export const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[0-9A-Za-z\u00C0-\u1FFF\u2070-\uFFFF]/.test(w)).length;

// ---------------------------------------------------------------------------
// Speakers

export type SpeakerStats = {
  /** True when most of the words sit under a speaker name ("Name: what they said"). */
  labeled: boolean;
  /** Each speaker and their word count, most words first. */
  speakers: { label: string; words: number }[];
  totalWords: number;
};

// "Jane Doe: text", "Speaker 1: text", "[Jane Doe] text"; 1 to 5 words, no clock times.
const LABEL_LINE = /^\s*(?:\[([^\]\n]{1,60})\]\s*:?|([^:\n]{1,60}?)\s*:)\s+(\S.*)$/;
const TIME_ONLY = /^\s*\(?\d{1,2}:\d{2}(?::\d{2})?\)?\s*$/;
// Words that start a sentence with a colon but are not a speaker.
const NOT_A_SPEAKER = /^(note|notes|summary|transcript|attendees|agenda|action items?|next steps?|http|https|re|subject|date|time|meeting)$/i;

function speakerLabel(raw: string): string | null {
  const label = raw.replace(/\s+/g, " ").trim();
  if (!label || label.split(" ").length > 5) return null;
  if (!/^[(\[A-Za-z\u00C0-\u1FFF\u2070-\uFFFF]/.test(label)) return null;
  if (/\d{1,2}:\d{2}/.test(label) || NOT_A_SPEAKER.test(label)) return null;
  return label;
}

/**
 * Who spoke how much, from the speaker names a Google Meet (or similar)
 * transcript puts before each line. A line with no name belongs to the last
 * speaker; clock-time lines are skipped. Unlabelled text counts as unlabelled.
 */
export function speakerStats(body: string): SpeakerStats {
  const counts = new Map<string, number>();
  let current: string | null = null;
  let labeledWords = 0;
  let totalWords = 0;
  for (const line of body.split("\n")) {
    if (!line.trim() || TIME_ONLY.test(line)) continue;
    const match = LABEL_LINE.exec(line);
    const label = match ? speakerLabel(match[1] ?? match[2] ?? "") : null;
    const text = label && match ? match[3] : line;
    if (label) current = label;
    const words = wordCount(text);
    totalWords += words;
    if (current) {
      counts.set(current, (counts.get(current) ?? 0) + words);
      labeledWords += words;
    }
  }
  const speakers = Array.from(counts, ([label, words]) => ({ label, words })).sort((a, b) => b.words - a.words);
  const labeled = speakers.length >= 2 && totalWords > 0 && labeledWords / totalWords >= 0.6;
  return { labeled, speakers: labeled ? speakers : [], totalWords };
}

const nameTokens = (name: string | null | undefined) =>
  (name ?? "")
    .toLowerCase()
    .split(/[^A-Za-z\u00C0-\u1FFF\u2070-\uFFFF]+/)
    .filter((t) => t.length >= 2);

/**
 * The host's speaker name: the one the AI named, when it is one of the names
 * in the transcript; otherwise the only speaker whose name doesn't share a
 * word with the founder's. Null when it can't be told.
 */
export function pickHost(stats: SpeakerStats, prospectName: string | null | undefined, aiHost: string | null | undefined): string | null {
  if (!stats.labeled) return null;
  const ai = (aiHost ?? "").trim().toLowerCase();
  const named = ai ? stats.speakers.find((s) => s.label.toLowerCase() === ai) : undefined;
  if (named) return named.label;
  const founder = new Set(nameTokens(prospectName));
  if (!founder.size) return null;
  const others = stats.speakers.filter((s) => !nameTokens(s.label).some((t) => founder.has(t)));
  return others.length === 1 && others.length < stats.speakers.length ? others[0].label : null;
}

/** The host's share of the words spoken, 0 to 1, or null when it can't be told. */
export function hostShare(stats: SpeakerStats, host: string | null): number | null {
  if (!stats.labeled || !host) return null;
  const spoken = stats.speakers.reduce((sum, s) => sum + s.words, 0);
  const mine = stats.speakers.find((s) => s.label === host)?.words ?? 0;
  return spoken > 0 ? mine / spoken : null;
}

/** On a discovery call the founder should do most of the talking: up to 45% for the host is a 5. */
export function talkRatioScore(share: number): number {
  if (share <= 0.45) return 5;
  if (share <= 0.55) return 4;
  if (share <= 0.65) return 3;
  if (share <= 0.75) return 2;
  return 1;
}

// ---------------------------------------------------------------------------
// Quotes

const squash = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^0-9A-Za-z\u00C0-\u1FFF\u2070-\uFFFF']+/g, " ")
    .trim();

/** Whether a quote is in the transcript, ignoring case, punctuation and spacing. */
export function quoteFound(body: string, quote: string): boolean {
  const q = squash(quote);
  return q.length >= 3 && squash(body).includes(q);
}

// ---------------------------------------------------------------------------
// The review the AI returns

export const FACT_FIELDS = [
  "raise_amount",
  "round",
  "raise_timing",
  "traction",
  "existing_investors",
  "investors_approached",
  "sector",
  "geography",
  "team",
  "budget",
  "decision_maker",
  "heard_from",
  "competitors",
  "other",
] as const;
export type FactField = (typeof FACT_FIELDS)[number];

export const FACT_LABEL: Record<FactField, string> = {
  raise_amount: "Raise Amount",
  round: "Round / Stage",
  raise_timing: "Timing of the Raise",
  traction: "Traction",
  existing_investors: "Existing Investors",
  investors_approached: "Investors Already Approached",
  sector: "Sector",
  geography: "Geography",
  team: "Team",
  budget: "Budget Signals",
  decision_maker: "Who Decides",
  heard_from: "How They Heard of Rupert",
  competitors: "Alternatives Considered",
  other: "Other",
};

/**
 * Facts that have a column on public.prospects. Everything else is kept as an
 * accepted fact on the transcript row. Only columns that clearly hold the
 * same thing: the brief's raise and the company profile are AI output, not
 * facts to overwrite.
 */
export const FACT_COLUMN: Partial<Record<FactField, "heard_from">> = {
  heard_from: "heard_from",
};

export const SCORE_CRITERIA = [
  { key: "opening", label: "Opening and Agenda" },
  { key: "discovery", label: "Discovery" },
  { key: "talk_ratio", label: "Talk Ratio" },
  { key: "offer", label: "Clarity of the Offer" },
  { key: "pricing", label: "Pricing" },
  { key: "objections", label: "Objections" },
  { key: "next_step", label: "Next Step" },
  { key: "close", label: "Close" },
] as const;
export type ScoreKey = (typeof SCORE_CRITERIA)[number]["key"];

export type Fact = { field: FactField; value: string; quote: string; quoteFound: boolean };
export type Quoted = { text: string; quote: string; quoteFound: boolean };
export type ScoreLine = { key: ScoreKey; label: string; score: number | null; evidence: string; advice: string };
export type Exchange = { quote: string; answer: string; quoteFound: boolean };

export type CallReview = {
  /** False when the transcript has no speaker names: who said what is unknown. */
  labeled: boolean;
  speakerNote: string;
  hostSpeaker: string | null;
  /** The host's share of the words, 0 to 1, counted by the code. */
  hostShare: number | null;
  facts: Fact[];
  nextStep: { text: string; dueOn: string | null; quote: string } | null;
  promises: Quoted[];
  scorecard: ScoreLine[];
  wentWell: Quoted[];
  doDifferently: Quoted[];
  objections: Exchange[];
  questions: Exchange[];
  /** Whether the call guide was given to grade against. */
  guideUsed: boolean;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const FACT_ALIASES: Record<string, FactField> = {
  amount: "raise_amount",
  raise: "raise_amount",
  stage: "round",
  timing: "raise_timing",
  investors: "existing_investors",
  approached: "investors_approached",
  heard_of_rupert: "heard_from",
  source: "heard_from",
  alternatives: "competitors",
  decision_makers: "decision_maker",
};

function factField(v: unknown): FactField {
  const key = text(v, 60).toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "");
  if ((FACT_FIELDS as readonly string[]).includes(key)) return key as FactField;
  return FACT_ALIASES[key] ?? "other";
}

function quoted(v: unknown, body: string, max = 3): Quoted[] {
  return list(v)
    .filter(isObj)
    .map((item) => {
      const quote = text(item.quote, 600);
      return { text: text(item.text, 400), quote, quoteFound: quote ? quoteFound(body, quote) : false };
    })
    .filter((item) => item.text)
    .slice(0, max);
}

function exchanges(v: unknown, body: string): Exchange[] {
  return list(v)
    .filter(isObj)
    .map((item) => {
      const quote = text(item.quote, 600);
      return { quote, answer: text(item.answer, 600), quoteFound: quote ? quoteFound(body, quote) : false };
    })
    .filter((item) => item.quote)
    .slice(0, 20);
}

/**
 * The AI's answer, checked: unknown fields become "other", empty items are
 * dropped, scores are whole numbers 1 to 5 (anything else is "not scored"),
 * every criterion is present once and in order, quotes are checked against
 * the transcript, and the talk ratio is counted here, not taken from the AI.
 * Never throws: a malformed answer gives an empty review.
 */
export function cleanCallReview(input: unknown, ctx: { body: string; prospectName?: string | null; guideUsed?: boolean; callDay?: string | null }): CallReview {
  const raw = isObj(input) ? input : {};
  const { body } = ctx;
  const stats = speakerStats(body);
  const host = pickHost(stats, ctx.prospectName, text(raw.host_speaker, 80));
  const share = hostShare(stats, host);

  const seen = new Set<string>();
  const facts: Fact[] = [];
  for (const item of list(raw.facts).filter(isObj)) {
    const value = text(item.value, 500);
    if (!value) continue;
    const field = factField(item.field);
    const key = factKey(field, value);
    if (seen.has(key)) continue;
    seen.add(key);
    const quote = text(item.quote, 600);
    facts.push({ field, value, quote, quoteFound: quote ? quoteFound(body, quote) : false });
    if (facts.length >= 30) break;
  }

  const ns = isObj(raw.next_step) ? raw.next_step : null;
  const nsText = ns ? text(ns.text, 500) : "";
  const nextStep = nsText ? { text: nsText, dueOn: cleanDay(ns?.due_on), quote: text(ns?.quote, 600) } : null;
  // A day before the call can't be the next step: the AI misread the date.
  if (nextStep?.dueOn && ctx.callDay && nextStep.dueOn < ctx.callDay) nextStep.dueOn = null;

  const scores = new Map<string, Obj>();
  for (const item of list(raw.scorecard).filter(isObj)) {
    const key = text(item.key, 40).toLowerCase();
    if (!scores.has(key)) scores.set(key, item);
  }
  const scorecard: ScoreLine[] = SCORE_CRITERIA.map(({ key, label }) => {
    const item = scores.get(key);
    const n = typeof item?.score === "number" ? item.score : typeof item?.score === "string" ? Number(item.score) : NaN;
    const line: ScoreLine = {
      key,
      label,
      score: Number.isInteger(n) && n >= 1 && n <= 5 ? n : null,
      evidence: text(item?.evidence, 600),
      advice: text(item?.advice, 300),
    };
    if (key === "talk_ratio") {
      if (share != null) {
        line.score = talkRatioScore(share);
        line.evidence = `${host} spoke about ${Math.round(share * 100)}% of the words (counted from the transcript).`;
      } else {
        line.score = null;
        line.evidence = stats.labeled ? "Not counted: the host's name could not be told from the transcript." : "Not counted: the transcript has no speaker names.";
      }
    }
    return line;
  });

  const speakerNote = stats.labeled
    ? text(raw.speaker_note, 300)
    : "The transcript has no speaker names, so who said what is not known. Facts and scores that depend on who spoke may be missing.";

  return {
    labeled: stats.labeled,
    speakerNote,
    hostSpeaker: host,
    hostShare: share,
    facts,
    nextStep,
    promises: quoted(raw.promises, body, 10),
    scorecard,
    wentWell: quoted(raw.went_well, body, 3),
    doDifferently: quoted(raw.do_differently, body, 3),
    objections: exchanges(raw.objections, body),
    questions: exchanges(raw.questions, body),
    guideUsed: Boolean(ctx.guideUsed),
  };
}

/** A stored review read back: anything that isn't one is null, so an old or broken row never breaks the page. */
export function storedReview(value: unknown): CallReview | null {
  if (!isObj(value) || !Array.isArray(value.facts) || !Array.isArray(value.scorecard)) return null;
  return value as CallReview;
}

// ---------------------------------------------------------------------------
// The call guide (Forms → Call Guide, form_templates slug "call_guide")

/** The guide's text, whether it is stored as plain text or JSON. Empty when there is none. */
export function callGuideText(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (/^[[{"]/.test(trimmed)) {
      try {
        return callGuideText(JSON.parse(trimmed) as unknown);
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  if (Array.isArray(content)) return content.map(callGuideText).filter(Boolean).join("\n\n").trim();
  if (isObj(content)) {
    for (const key of ["markdown", "text", "content"]) {
      const found = callGuideText(content[key]);
      if (found) return found;
    }
    return Object.values(content).map(callGuideText).filter(Boolean).join("\n\n").trim();
  }
  return "";
}

// ---------------------------------------------------------------------------
// The admin's review: what was accepted or dismissed

export type FactDecision = {
  key: string;
  field: FactField;
  value: string;
  quote: string;
  decision: "accepted" | "dismissed";
  /** The prospects column written, when one was. */
  wrote: "heard_from" | null;
  at: string;
  by: string | null;
};

export type ReviewState = {
  facts: FactDecision[];
  followUp: { text: string; dueOn: string; at: string; by: string | null } | null;
  promisesNoted: { at: string; by: string | null } | null;
};

export const EMPTY_REVIEW: ReviewState = { facts: [], followUp: null, promisesNoted: null };

/** The same fact, however the AI spelled it this time: re-running the review keeps earlier decisions. */
export function factKey(field: FactField, value: string) {
  return `${field}:${squash(value)}`;
}

/** A stored review state read back, keeping only well-formed entries. */
export function reviewState(value: unknown): ReviewState {
  if (!isObj(value)) return EMPTY_REVIEW;
  const facts = list(value.facts)
    .filter(isObj)
    .filter((f) => typeof f.key === "string" && (f.decision === "accepted" || f.decision === "dismissed"))
    .map(
      (f): FactDecision => ({
        key: String(f.key),
        field: factField(f.field),
        value: text(f.value, 500),
        quote: text(f.quote, 600),
        decision: f.decision as FactDecision["decision"],
        wrote: f.wrote === "heard_from" ? "heard_from" : null,
        at: text(f.at, 40),
        by: typeof f.by === "string" ? f.by : null,
      }),
    );
  const fu = isObj(value.followUp) && typeof value.followUp.dueOn === "string" ? value.followUp : null;
  const pn = isObj(value.promisesNoted) ? value.promisesNoted : null;
  return {
    facts,
    followUp: fu ? { text: text(fu.text, 500), dueOn: String(fu.dueOn), at: text(fu.at, 40), by: typeof fu.by === "string" ? fu.by : null } : null,
    promisesNoted: pn ? { at: text(pn.at, 40), by: typeof pn.by === "string" ? pn.by : null } : null,
  };
}

/** Records a decision on a fact; a later decision on the same fact replaces the earlier one. */
export function withDecision(state: ReviewState, decision: FactDecision): ReviewState {
  return { ...state, facts: [...state.facts.filter((f) => f.key !== decision.key), decision] };
}

/**
 * What accepting a fact does to the prospect. Never overwrites a value
 * silently: when the prospect already holds a different one, the admin
 * chooses (`keep` the current one, or `replace` it).
 *   record    nothing to write (no column, the same value, or keep chosen).
 *   write     write the value to the column.
 *   conflict  the column holds another value and no choice was made.
 */
export function factWrite(
  fact: { field: FactField; value: string },
  current: Partial<Record<"heard_from", string | null>>,
  choice?: "keep" | "replace" | null,
): { action: "record" } | { action: "write"; column: "heard_from" } | { action: "conflict"; column: "heard_from"; current: string } {
  const column = FACT_COLUMN[fact.field];
  if (!column) return { action: "record" };
  const now = (current[column] ?? "").trim();
  if (!now) return { action: "write", column };
  if (squash(now) === squash(fact.value)) return { action: "record" };
  if (choice === "replace") return { action: "write", column };
  if (choice === "keep") return { action: "record" };
  return { action: "conflict", column, current: now };
}

export type FactView = Fact & {
  key: string;
  status: "open" | "accepted" | "dismissed";
  /** Mapped facts: the prospect's current value when it differs (the admin chooses). */
  conflict: string | null;
  column: "heard_from" | null;
};

/** Each proposed fact with what was decided on it and whether it clashes with the prospect. */
export function factViews(review: CallReview, state: ReviewState, current: Partial<Record<"heard_from", string | null>>): FactView[] {
  const decided = new Map(state.facts.map((f) => [f.key, f.decision]));
  return review.facts.map((fact) => {
    const key = factKey(fact.field, fact.value);
    const write = factWrite(fact, current);
    return {
      ...fact,
      key,
      status: decided.get(key) ?? "open",
      conflict: write.action === "conflict" ? write.current : null,
      column: FACT_COLUMN[fact.field] ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Next step and promises → the pipeline

/**
 * The follow-up the agreed next step becomes: its text and the day agreed,
 * or the day the admin picked when none was agreed (the picked day wins).
 */
export function nextStepFollowUp(
  nextStep: { text: string; dueOn: string | null } | null,
  pickedDay: string | null | undefined,
  today: string,
): { ok: true; nextStep: string; dueOn: string } | { ok: false; error: string } {
  const step = (nextStep?.text ?? "").trim().slice(0, 500);
  if (!step) return { ok: false, error: "No next step was agreed on the call. Set one in Notes & Follow-Up." };
  const raw = (pickedDay ?? "").trim();
  const day = raw ? cleanDay(raw) : cleanDay(nextStep?.dueOn);
  if (raw && !day) return { ok: false, error: "Enter a valid day." };
  if (!day) return { ok: false, error: "No day was agreed. Pick the day to follow up." };
  if (day < today) return { ok: false, error: "That day has passed. Pick today or a later day." };
  return { ok: true, nextStep: step, dueOn: day };
}

/** The pipeline note listing what the admin promised on the call. */
export function promisesNote(promises: Quoted[], callWhen: string): string {
  const lines = promises.map((p) => `- ${p.text}`);
  return lines.length ? `Promised on the call (${callWhen}):\n${lines.join("\n")}`.slice(0, 8000) : "";
}
