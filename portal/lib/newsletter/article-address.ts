// Where a letter will live on heyrupert.com, and whether it is live yet.
// Pure module (relative imports only) so tests load it directly. The address
// is worked out from the draft's slug; the live check itself (the network
// read) is in send-server.ts and goes through the safe reader in fetch-page.ts.
import { SLUG_PATTERN } from "./write.ts";

export const SITE_ORIGIN = "https://www.heyrupert.com";

/** What the admin sees when sending is refused because the letter is not on the site. */
export const NOT_LIVE_REFUSAL = "The letter is not on the site yet, so the link in the email would be broken.";
export const NOT_LIVE_STATUS = "Not published yet. Publish the letter in Night Ventures, then check again.";
export const PUBLISHING_NOTE = "Publishing happens in Night Ventures: push the letter there in step 4, Publish, and come back once it is live.";
/** The first line of a test email while the letter is not live: the link in it does not open yet. */
export const TEST_NOT_LIVE_LINE = "Test note: the letter is not on the site yet, so the article link below will not open until it is published.";

/** The letter's address on the site, from its slug; null when the slug is empty or not a plain slug. */
export function articleAddressFor(slug: unknown): string | null {
  const s = typeof slug === "string" ? slug.trim() : "";
  if (!s || s.length > 80 || !SLUG_PATTERN.test(s)) return null;
  return `${SITE_ORIGIN}/articles/${s}/`;
}

export type ArticleAddress = { url: string; source: "saved" | "derived" };

/**
 * When a saved draft's slug changes, whether the saved `article_url` must be
 * cleared. Sending saves the address derived from the slug, and a saved
 * address wins over the slug's, so a stale one would point the email at the
 * old slug. With no column saying who set it: a saved address that equals the
 * one derived from the OLD slug was derived (clear it); anything else was set
 * by hand (keep it). Nothing changes while the slug stays the same.
 */
export function clearSavedAddress(savedUrl: string | null | undefined, oldSlug: unknown, newSlug: unknown): boolean {
  const saved = typeof savedUrl === "string" ? savedUrl.trim() : "";
  if (!saved) return false;
  const before = typeof oldSlug === "string" ? oldSlug.trim() : "";
  const after = typeof newSlug === "string" ? newSlug.trim() : "";
  if (before === after) return false;
  const derived = articleAddressFor(before);
  return derived !== null && saved === derived;
}

/** The address to use: the one saved by hand when there is one, otherwise the one derived from the slug. Null when neither exists. */
export function effectiveAddress(saved: string | null | undefined, slug: unknown): ArticleAddress | null {
  const manual = typeof saved === "string" ? saved.trim() : "";
  if (manual) return { url: manual, source: "saved" };
  const derived = articleAddressFor(slug);
  return derived ? { url: derived, source: "derived" } : null;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  // Typographic ones a page may also carry.
  mdash: "\u2014",
  ndash: "\u2013",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
};

/** The entities a page's <title> or <h1> can carry (Astro emits &amp; &lt; &gt; &quot; &#39; &apos;; any numeric one, and the common typographic ones), decoded. Unknown named ones stay. */
export function decodeTitleEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/**
 * Lowercase words only, the same on both sides of a comparison: entities
 * decoded; every apostrophe form (' \u2018 \u2019 \u02BC `) dropped; dash
 * and quote variants evened out; accents, punctuation, "&" and spacing
 * evened out.
 */
export function looseText(text: string): string {
  return decodeTitleEntities(text)
    .replace(/['\u2018\u2019\u02BC`\u00B4]/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** A site name after the page title (" | Rupert", " - heyrupert.com"), taken off before comparing. */
const SITE_SUFFIX = /\s+[|–—-]\s*(?:hey\s*)?rupert(?:\.com)?\s*$/i;

/**
 * Whether a page is the letter: after normalising (case, spacing,
 * punctuation, accents; a trailing site name off the page's <title>), the
 * page's <title> or its <h1> must EQUAL the letter's title. A title that is
 * only similar (Smaller vs Bigger, 2026 vs 2027, shorter or longer) is not
 * the letter.
 */
export function titlesMatch(letterTitle: string, pageTitle: string, pageH1 = ""): boolean {
  const want = looseText(letterTitle);
  if (!want) return false;
  return looseText(decodeTitleEntities(pageTitle).replace(/[\u2010-\u2015\u2212]/g, "-").replace(SITE_SUFFIX, "")) === want || looseText(pageH1) === want;
}

/** The path of an address with one trailing slash taken off ("/articles/x/" and "/articles/x" are the same page on the site). */
function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

/** What the live check tells the admin when the site could not be read. Not the same as "not published". */
export const CHECK_FAILED = "The site could not be reached to check. Try again in a minute.";

/** What the reader brought back, as the live check needs it. */
export type LiveRead =
  | { ok: true; finalUrl: string; title: string; h1: string }
  | { ok: false; status?: number; reason: string };

/**
 * The live check's verdict. Live: the page answered at the address asked for
 * (no redirect to another path) and its <title> or <h1> equals the letter's
 * title. Not live: a 404 or 410, a redirect to another page, or a page whose
 * title is not the letter's. Could not check (`unreachable`): any other
 * failure (a timeout, DNS, 403, 429, 5xx...). Sending is refused unless live.
 */
export function liveVerdict(requestedUrl: string, letterTitle: string, read: LiveRead): { live: boolean; unreachable: boolean; reason: string } {
  if (!read.ok) {
    if (read.status === 404 || read.status === 410) return { live: false, unreachable: false, reason: "The page was not found." };
    return { live: false, unreachable: true, reason: CHECK_FAILED };
  }
  const want = pathOf(requestedUrl);
  if (!want || pathOf(read.finalUrl) !== want) return { live: false, unreachable: false, reason: "The address leads to another page, so the letter is not there yet." };
  if (!titlesMatch(letterTitle, read.title, read.h1)) return { live: false, unreachable: false, reason: "A page is there, but its title is not this letter's." };
  return { live: true, unreachable: false, reason: "" };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The site's date format ("December 5, 2026"), for the date in the browser's own time. */
export function siteDate(now: Date): string {
  return `${MONTHS[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
}
