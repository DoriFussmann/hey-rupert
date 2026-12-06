// Where a letter will live on heyrupert.com, and whether it is live yet.
// Pure module (relative imports only) so tests load it directly. The address
// is worked out from the draft's slug; the live check itself (the network
// read) is in send-server.ts and goes through the safe reader in fetch-page.ts.
import { SLUG_PATTERN } from "./write.ts";

export const SITE_ORIGIN = "https://www.heyrupert.com";

/** What the admin sees when sending is refused because the letter is not on the site. */
export const NOT_LIVE_REFUSAL = "The letter is not on the site yet, so the link in the email would be broken.";
export const NOT_LIVE_STATUS = "Not published yet. Publish the letter in Night Ventures, then check again.";
export const PUBLISHING_NOTE = "Publishing happens in Night Ventures. The button that pushes this letter there is the next thing being built; until then a letter cannot be sent.";
/** The first line of a test email while the letter is not live: the link in it does not open yet. */
export const TEST_NOT_LIVE_LINE = "Test note: the letter is not on the site yet, so the article link below will not open until it is published.";

/** The letter's address on the site, from its slug; null when the slug is empty or not a plain slug. */
export function articleAddressFor(slug: unknown): string | null {
  const s = typeof slug === "string" ? slug.trim() : "";
  if (!s || s.length > 80 || !SLUG_PATTERN.test(s)) return null;
  return `${SITE_ORIGIN}/articles/${s}/`;
}

export type ArticleAddress = { url: string; source: "saved" | "derived" };

/** The address to use: the one saved by hand when there is one, otherwise the one derived from the slug. Null when neither exists. */
export function effectiveAddress(saved: string | null | undefined, slug: unknown): ArticleAddress | null {
  const manual = typeof saved === "string" ? saved.trim() : "";
  if (manual) return { url: manual, source: "saved" };
  const derived = articleAddressFor(slug);
  return derived ? { url: derived, source: "derived" } : null;
}

const SEPARATORS = /\s+[|–—:-]\s+/;

/** Lowercase words only: accents, punctuation, "&" and spacing evened out. */
export function looseText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Whether a page is the letter: its title or the start of its text (where the
 * page's H1 is) holds the letter's title, compared loosely. The published
 * title may be a little shorter than the draft's, so a part of the page title
 * that sits inside the letter's title counts, and so do most of the letter's
 * words appearing in the page title.
 */
export function titlesMatch(letterTitle: string, pageTitle: string, pageText = ""): boolean {
  const want = looseText(letterTitle);
  if (!want) return false;
  const head = looseText(pageText.slice(0, 600));
  const title = looseText(pageTitle);
  if (title.includes(want) || head.includes(want)) return true;
  for (const part of pageTitle.split(SEPARATORS).map(looseText)) {
    if (part.length >= 12 && want.includes(part)) return true;
  }
  const words = Array.from(new Set(want.split(" ").filter((w) => w.length > 2)));
  if (words.length < 3) return false;
  const have = new Set((title ? title.split(" ") : []));
  const found = words.filter((w) => have.has(w)).length;
  return found / words.length >= 0.8;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The site's date format ("December 5, 2026"), for the date in the browser's own time. */
export function siteDate(now: Date): string {
  return `${MONTHS[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
}
