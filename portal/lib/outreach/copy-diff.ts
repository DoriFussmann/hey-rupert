// The Copy step's comparison (CEO, 2026-12-06): Rupert's expected emails against Instantly's, email by
// email, with the kind of difference named ("Missing address", "Text differs", "Formatting differs"…),
// a line- then word-level diff for the side-by-side view, and a sanitiser to show both bodies as they
// look. Pure; read-only toward Instantly (nothing here writes anywhere).

import { copyLinks, copyWords, type CopyStep } from "./readiness.ts";
import { comparableEmailHtml, emailHtmlLoss } from "./email-html.ts";

// ---------------------------------------------------------------------------
// Reading an email body as text

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", mdash: "—", ndash: "–", bull: "•", middot: "·" };

const decode = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);

const BLOCK_TAGS = /<\/?(?:div|p|li|ul|ol|h[1-6]|tr|table|tbody|thead|blockquote|section|article|pre|hr)\b[^>]*>/gi;
const trimEnd = (l: string) => l.replace(/[ \t\u00a0]+$/g, "");

/**
 * An email body (Instantly's HTML, Rupert's HTML, or plain text) as readable text, line breaks kept:
 * every block (div, p, li…) is a line, an empty block ("<div><br /></div>") a blank line, a <br> a
 * line break, a list item starts with "• "; tags and entities out. Plain text stays as it is.
 */
export function readableText(body: string) {
  if (!/<[a-z!/]/i.test(body)) return decode(body).replace(/\r/g, "").split("\n").map(trimEnd).join("\n").replace(/^\n+|\n+$/g, "");
  const BOUND = "\u0003";
  const BLANK = "\u0001";
  const t = body
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    // An empty block is a blank line.
    .replace(/<(div|p)\b[^>]*>\s*(?:<br\s*\/?>)?\s*<\/\1>/gi, `${BOUND}${BLANK}${BOUND}`)
    .replace(/<li\b[^>]*>/gi, `${BOUND}• `)
    // A <br> just before a block's end adds nothing (the block ends the line anyway).
    .replace(/<br\s*\/?>\s*(?=<\/(?:div|p|li)\b)/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(BLOCK_TAGS, BOUND)
    .replace(/<[^>]*>/g, "");
  return decode(t)
    .replace(/\r/g, "")
    .replace(/[ \t]*\u0003(?:\s*\u0003)*[ \t]*/g, "\n")
    .split("\n")
    .map((l) => (l === BLANK ? "" : trimEnd(l.replace(/\u0001/g, ""))))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

/** The {{variables}} a text uses, names trimmed, sorted and unique. */
export function copyVariables(text: string) {
  return Array.from(new Set(Array.from(text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)).map((m) => m[1]))).sort();
}

// ---------------------------------------------------------------------------
// What differs

export const COPY_LABELS = [
  "Missing in Instantly",
  "Extra in Instantly",
  "Subject differs",
  "Missing address",
  "Missing footer line",
  "Variable differs",
  "Link differs",
  "Text differs",
  "Formatting differs",
  "Matches",
] as const;
export type CopyLabel = (typeof COPY_LABELS)[number];

/**
 * Labels that are information only. Since 2026-12-22 (CEO: the portal controls Instantly's copy,
 * formatting included) only an identical email is: "Formatting differs" is a difference like any other.
 */
export const INFO_LABELS: readonly CopyLabel[] = ["Matches"];
export const isWarning = (l: CopyLabel) => !INFO_LABELS.includes(l);

/** The footer Rupert appends (group-campaign.ts groupSequenceSteps): the opt-out line, and the postal address under email 1. */
export type CopyFooter = { optOutLine: string; postalAddress: string };

/** Whether two bodies are the same email, formatting and spacing included, whatever wrote the HTML. */
export const sameEmailBody = (a: string, b: string) =>
  // A body with something the comparison can't see (an image, a heading, colours) is never called identical.
  a === b || (emailHtmlLoss(a).length === 0 && emailHtmlLoss(b).length === 0 && comparableEmailHtml(a) === comparableEmailHtml(b));

/** Words without the variables and without any web address (those are compared on their own). */
const plainWords = (text: string) => copyWords(text.replace(/\{\{[^{}]*\}\}/g, " ").replace(/https?:\/\/[^\s<>"']+/gi, " ").replace(/\bhref\s*=\s*("[^"]*"|'[^']*')/gi, ""));

/** Removes the first occurrence of `piece` from `words` (both already reduced by copyWords). */
const without = (words: string, piece: string) => {
  const i = piece ? words.indexOf(piece) : -1;
  return i >= 0 ? words.slice(0, i) + words.slice(i + piece.length) : words;
};

/** One Instantly variant against Rupert's email. Most specific first; several can apply. */
function classifyVariant(mine: CopyStep, theirs: CopyStep, footer: CopyFooter): CopyLabel[] {
  const labels: CopyLabel[] = [];
  // Exactly: a missing space or a changed capital in a subject is a difference.
  if (mine.subject.trim() !== theirs.subject.trim()) labels.push("Subject differs");
  let rw = plainWords(mine.body);
  let iw = plainWords(theirs.body);
  // The footer pieces Rupert writes: missing from Instantly's body is named, then left out of the text comparison.
  const pieces: [CopyLabel, string][] = [
    ["Missing address", plainWords(footer.postalAddress)],
    ["Missing footer line", plainWords(footer.optOutLine)],
  ];
  for (const [label, piece] of pieces) {
    if (!piece || !rw.includes(piece)) continue;
    if (!iw.includes(piece)) labels.push(label);
    else iw = without(iw, piece);
    rw = without(rw, piece);
  }
  if (copyVariables(mine.body).join("|") !== copyVariables(theirs.body).join("|")) labels.push("Variable differs");
  if (copyLinks(mine.body).join("\n") !== copyLinks(theirs.body).join("\n")) labels.push("Link differs");
  if (rw !== iw) labels.push("Text differs");
  if (labels.length) return labels;
  // Identical = the same lines, lists, emphasis and links once both are written one way (email-html.ts).
  return [sameEmailBody(mine.body, theirs.body) ? "Matches" : "Formatting differs"];
}

export type EmailCompare = {
  /** 1-based. */
  n: number;
  labels: CopyLabel[];
  rupert: { subject: string; body: string; text: string } | null;
  /** Instantly's first active variant (shown); `variants`: how many are active. */
  instantly: { subject: string; body: string; text: string; variants: number } | null;
};

/**
 * Every email of one campaign compared: an email only Rupert has is "Missing in Instantly", only
 * Instantly "Extra in Instantly"; otherwise every active variant is compared and their labels joined.
 */
export function compareCampaignCopy(rupert: CopyStep[], instantly: { variants: CopyStep[] }[], footer: CopyFooter): EmailCompare[] {
  const out: EmailCompare[] = [];
  for (let i = 0; i < Math.max(rupert.length, instantly.length); i += 1) {
    const mine = rupert[i];
    const theirs = instantly[i]?.variants ?? [];
    const r = mine ? { subject: mine.subject, body: mine.body, text: readableText(mine.body) } : null;
    const v = theirs[0];
    const ins = v ? { subject: v.subject, body: v.body, text: readableText(v.body), variants: theirs.length } : null;
    if (!mine) {
      out.push({ n: i + 1, labels: ["Extra in Instantly"], rupert: null, instantly: ins });
      continue;
    }
    if (!v) {
      out.push({ n: i + 1, labels: ["Missing in Instantly"], rupert: r, instantly: null });
      continue;
    }
    const all = new Set<CopyLabel>();
    for (const variant of theirs) for (const l of classifyVariant(mine, variant, footer)) all.add(l);
    // "Matches" only when every variant matches; a variant that differs wins.
    if (all.size > 1) all.delete("Matches");
    // With a named difference, "Formatting differs" adds nothing.
    if (Array.from(all).some((l) => isWarning(l) && l !== "Formatting differs")) all.delete("Formatting differs");
    out.push({ n: i + 1, labels: COPY_LABELS.filter((l) => all.has(l)), rupert: r, instantly: ins });
  }
  return out;
}

/** The emails with a difference (anything but Matches). */
export const warningEmails = (emails: EmailCompare[]) => emails.filter((e) => e.labels.some(isWarning));

/** A client's state for the copy: ok when every email is identical; else a watch. Never red. */
export function copyClientState(emails: EmailCompare[]): "ok" | "watch" {
  return warningEmails(emails).length ? "watch" : "ok";
}

/**
 * The panel title's summary: "2 emails differ: Missing address (2)", "Formatting differs only (3)",
 * "Matches". Counts are emails (across the client's campaigns).
 */
export function copySummary(emails: EmailCompare[]) {
  const warn = warningEmails(emails);
  if (warn.length) {
    const counts = new Map<CopyLabel, number>();
    for (const e of warn) for (const l of e.labels.filter(isWarning)) counts.set(l, (counts.get(l) ?? 0) + 1);
    const parts = COPY_LABELS.filter((l) => counts.has(l)).map((l) => `${l} (${counts.get(l)})`);
    return `${warn.length} ${warn.length === 1 ? "email differs" : "emails differ"}: ${parts.join(", ")}`;
  }
  const formatting = emails.filter((e) => e.labels.includes("Formatting differs")).length;
  if (formatting) return `Formatting differs only (${formatting})`;
  return emails.length ? "Matches" : "Nothing compared";
}

// ---------------------------------------------------------------------------
// The side-by-side diff

export type Segment = { text: string; changed: boolean };
export type DiffLine = Segment[];

/** Longest common subsequence pairs (indexes) of two lists, compared with `eq`. */
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/** Two lines word by word: the words only on the left are changed there, those only on the right changed there. */
function wordDiff(left: string, right: string): [DiffLine, DiffLine] {
  const tok = (s: string) => s.split(/(\s+)/).filter((t) => t !== "");
  const a = tok(left);
  const b = tok(right);
  const words = (t: string[]) => t.map((x, i) => ({ x, i })).filter((w) => !/^\s+$/.test(w.x));
  const wa = words(a);
  const wb = words(b);
  const pairs = lcs(wa, wb, (p, q) => p.x === q.x);
  const keepA = new Set(pairs.map(([i]) => wa[i].i));
  const keepB = new Set(pairs.map(([, j]) => wb[j].i));
  const seg = (t: string[], keep: Set<number>): DiffLine => {
    const out: DiffLine = [];
    t.forEach((x, i) => {
      const changed = !/^\s+$/.test(x) && !keep.has(i);
      const last = out[out.length - 1];
      if (last && last.changed === changed) last.text += x;
      else out.push({ text: x, changed });
    });
    return out;
  };
  return [seg(a, keepA), seg(b, keepB)];
}

/**
 * A line- then word-level diff of two readable texts: lines on both sides kept in step; a line only on
 * the left is wholly changed there (removed), only on the right wholly changed there (added); a
 * changed line paired with one on the other side is compared word by word. Whitespace inside a line
 * doesn't count as a change.
 */
export function copyDiff(left: string, right: string): { left: DiffLine[]; right: DiffLine[] } {
  const a = left.split("\n");
  const b = right.split("\n");
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const pairs = lcs(a, b, (x, y) => norm(x) === norm(y));
  const L: DiffLine[] = [];
  const R: DiffLine[] = [];
  let i = 0;
  let j = 0;
  const flush = (ti: number, tj: number) => {
    const da = a.slice(i, ti);
    const db = b.slice(j, tj);
    for (let k = 0; k < Math.max(da.length, db.length); k += 1) {
      if (k < da.length && k < db.length) {
        const [l, r] = wordDiff(da[k], db[k]);
        L.push(l);
        R.push(r);
      } else if (k < da.length) L.push([{ text: da[k], changed: da[k].trim() !== "" }]);
      else R.push([{ text: db[k], changed: db[k].trim() !== "" }]);
    }
    i = ti;
    j = tj;
  };
  for (const [pi, pj] of pairs) {
    flush(pi, pj);
    L.push([{ text: a[pi], changed: false }]);
    R.push([{ text: b[pj], changed: false }]);
    i = pi + 1;
    j = pj + 1;
  }
  flush(a.length, b.length);
  return { left: L, right: R };
}

// ---------------------------------------------------------------------------
// Showing a body as it looks

const ALLOWED = new Set(["div", "p", "br", "ul", "ol", "li", "b", "strong", "i", "em", "u", "a", "span"]);

/**
 * An email body as safe HTML to show how it looks: scripts, styles and comments out, only basic
 * formatting tags kept (div, p, br, lists, bold, italic, underline, span, links), every attribute
 * dropped except an http(s) link's href. Plain text is escaped, its line breaks as <br>.
 */
export function sanitizeEmailHtml(body: string) {
  if (!/<[a-z!/]/i.test(body)) return body.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!).replace(/\n/g, "<br />");
  const cleaned = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|iframe|object|embed|template)\b[^>]*\/?>/gi, "");
  return cleaned.replace(/<\s*(\/?)\s*([a-z0-9]+)\b([^>]*)>/gi, (_, close: string, name: string, attrs: string) => {
    const tag = name.toLowerCase();
    if (!ALLOWED.has(tag)) return "";
    if (close) return tag === "br" ? "" : `</${tag}>`;
    if (tag === "br") return "<br />";
    if (tag === "a") {
      const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      const url = href ? (href[1] ?? href[2] ?? "").trim() : "";
      return /^https?:\/\//i.test(url) ? `<a href="${url.replace(/"/g, "&quot;")}" rel="noopener noreferrer" target="_blank">` : "<a>";
    }
    return `<${tag}>`;
  });
}
