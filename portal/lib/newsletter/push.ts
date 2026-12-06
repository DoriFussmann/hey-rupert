// Push to Night Ventures: the handoff of a finished letter to TNV, the CMS
// that publishes heyrupert.com. The admin's click makes a single-use token
// valid for ten minutes and opens TNV's articles page with the export link;
// TNV's page, in the admin's browser, reads the letter once from
// GET /api/newsletter/export?t=<token> and saves it as a draft article.
// This file holds the fixed addresses, the token and origin rules, the
// response headers and the letter as TNV gets it. Pure module (relative
// imports only, nothing server-only), so tests load it directly and the
// issue page can use the fingerprint.
import { SITE_ORIGIN } from "./article-address.ts";
import { internalLinkSlug } from "./site-rules.ts";
import type { IssueArticle } from "./write.ts";

/** The only origin allowed to read the export (CORS). */
export const TNV_ORIGIN = "https://www.thenightventures.com";
/** Rupert's company in Night Ventures. */
export const TNV_COMPANY_ID = "6a4f2d8c-fee7-47e9-91d2-c7f2fcce0b3d";
export const TNV_ARTICLES_URL = `${TNV_ORIGIN}/company/${TNV_COMPANY_ID}/articles`;

export const EXPORT_PATH = "/api/newsletter/export";
/** TNV accepts exactly this address (or the bare domain) with `t` as the only parameter. */
export const EXPORT_URL = `${SITE_ORIGIN}${EXPORT_PATH}`;
export const EXPORT_TTL_MS = 10 * 60 * 1000;
/** The letter's date is today in Los Angeles, as the send schedule uses. */
export const EXPORT_TIME_ZONE = "America/Los_Angeles";
/** The one answer for an unknown, expired, used or refused link. Says nothing about whether an issue exists. */
export const EXPIRED_MESSAGE = "This link has expired or was already used.";

/** A token as the push makes it: 32 random bytes as 64 lowercase hex characters. Checked before any database call. */
export function isExportToken(raw: unknown): raw is string {
  return typeof raw === "string" && /^[0-9a-f]{64}$/.test(raw);
}

/** The export link TNV reads the letter from. */
export function exportUrl(token: string): string {
  return `${EXPORT_URL}?t=${token}`;
}

/** The page the push opens: TNV's articles page with the export link to import. */
export function nightVenturesImportUrl(token: string): string {
  return `${TNV_ARTICLES_URL}?import_letter=${encodeURIComponent(exportUrl(token))}`;
}

/**
 * Whether a request may read the export: its Origin header must be exactly
 * TNV's origin. TNV's page reads the export with a cross-origin fetch, which
 * always sends it. A missing header (curl, a server), an empty one, "null" or
 * any other origin is refused before the token is looked at, so it cannot use
 * the token up.
 */
export function originAllowed(origin: string | null | undefined): boolean {
  return origin === TNV_ORIGIN;
}

/** The answer to HEAD (and the header Next would give other methods): only GET reads, and only GET can use a token up. */
export const ALLOWED_METHODS = "GET, OPTIONS";

/** Headers on every answer of the export route (GET and OPTIONS, served or refused). No credentials are allowed. */
export function exportHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Access-Control-Allow-Origin": TNV_ORIGIN,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    Vary: "Origin",
  };
}

/** Today in Los Angeles as YYYY-MM-DD. */
export function exportDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: EXPORT_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The letter as TNV gets it (version 1 of the contract). */
export type ExportLetter = {
  title: string;
  description: string;
  slug: string;
  short_answer: string;
  body_md: string;
  key_takeaways: string[];
  where_things_stand: string;
  faqs: { question: string; answer: string }[];
  target_keyword: string;
  keywords: string[];
  tags: string[];
  internal_links: { url: string; anchor: string }[];
  external_links: { label: string; url: string }[];
  date: string;
  issue_id: string;
};
export type ExportPayload = { version: 1; letter: ExportLetter };

const s = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const strings = (value: unknown) => (Array.isArray(value) ? value.map(s).filter(Boolean) : []);

/** The article's fields as exported, without the date and issue id. Built from named fields only: nothing else on the issue can reach TNV. */
function letterFields(article: IssueArticle): Omit<ExportLetter, "date" | "issue_id"> {
  return {
    title: s(article.title),
    description: s(article.description),
    slug: s(article.slug),
    short_answer: s(article.short_answer),
    body_md: s(article.body_md),
    key_takeaways: strings(article.key_takeaways),
    where_things_stand: s(article.where_things_stand),
    faqs: (Array.isArray(article.faqs) ? article.faqs : []).map((f) => ({ question: s(f?.question), answer: s(f?.answer) })),
    target_keyword: s(article.target_keyword),
    keywords: strings(article.keywords),
    tags: strings(article.tags),
    internal_links: (Array.isArray(article.internal_links) ? article.internal_links : []).flatMap((l) => {
      const slug = internalLinkSlug(s(l?.url));
      return slug ? [{ url: `${SITE_ORIGIN}/articles/${slug}/`, anchor: s(l?.anchor) }] : [];
    }),
    external_links: (Array.isArray(article.external_links) ? article.external_links : []).map((l) => ({ label: s(l?.label), url: s(l?.url) })),
  };
}

/** The export response body for an article. Internal links are full https://www.heyrupert.com/articles/<slug>/ addresses. */
export function buildExportPayload(article: IssueArticle, issueId: string, now: Date): ExportPayload {
  return { version: 1, letter: { ...letterFields(article), date: exportDate(now), issue_id: issueId } };
}

/**
 * A fingerprint of what the export would hand TNV for this article (FNV-1a,
 * 32 bits: enough to notice an edit; nothing secret). Saved on the issue at
 * each push, so the page can say when the draft was edited since, and the
 * export serves the letter only while it is still the version pushed.
 */
export function articleFingerprint(article: IssueArticle | null | undefined): string {
  if (!article) return "";
  const text = JSON.stringify(letterFields(article));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
