// The site's article rules: what a letter must meet before it goes to Night
// Ventures, because heyrupert.com's build fails on an article that breaks
// them (seo-core's articleSchema: title 55 to 60 characters, description 140
// to 160, 4 to 6 tags) or because Night Ventures refuses it (raw HTML,
// "javascript:"). Used by the draft editor's Site Rules checklist, the push to
// Night Ventures (refused while any problem remains), the draft parser's notes
// and the tests. Pure module, no imports at run time, so write.ts can import
// it without a cycle and the browser can load it.
import type { IssueArticle } from "./write.ts";

export const SITE_RULES = {
  title: { min: 55, max: 60 },
  description: { min: 140, max: 160 },
  tags: { min: 4, max: 6 },
  faqs: { min: 3, max: 5 },
  key_takeaways: { min: 3, max: 5 },
  where_things_stand: { minSentences: 2, maxSentences: 4, max: 600 },
} as const;

/** Lowercase letters and digits in words joined by single hyphens. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** An internal link the site accepts: an article on heyrupert.com, nothing after the slug. */
const INTERNAL_LINK = /^https:\/\/(?:www\.)?heyrupert\.com\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/;

/** The slug of an internal link to a site article, or null when it is not one. */
export function internalLinkSlug(url: string): string | null {
  return INTERNAL_LINK.exec(url.trim())?.[1] ?? null;
}

/** Sections Night Ventures adds around the body itself, so the body must not have them. */
export const ADDED_SECTIONS = ["The Short Answer", "Key Takeaways", "Where Things Stand"] as const;

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
const AS_OF = new RegExp(String.raw`\bas of (?:(?:early|mid|late|mid-)\s*)?(?:${MONTHS}) \d{4}\b`, "i");

/** Whether text dates itself with "As of <Month Year>" ("As of December 2026", "as of early March 2027"). */
export function hasAsOfDate(text: string): boolean {
  return AS_OF.test(text);
}

/**
 * Sentences in plain text: a ".", "?" or "!" (closing quotes or brackets may
 * follow) at the end, or before a space and a capital letter, digit or
 * opening quote. "$3.1M" and "U.S. funds" are not sentence ends.
 */
export function sentenceCount(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  const ends = t.match(/[.?!]+["'”’)\]]*(?=\s+["'“‘(]?[A-Z0-9]|\s*$)/g) ?? [];
  return Math.max(ends.length, 1);
}

/** A raw HTML tag as Night Ventures and the site would read it: "<" then a letter (or "/" and a letter). "<5 funds" is not a tag. */
const HTML_TAG = /<\/?[A-Za-z][^<>]*>/;

/** A heading whose text is one of the added sections, at any level, "#" or underlined. */
function addedSectionHeadings(body: string): string[] {
  const found = new Set<string>();
  const lines = body.split("\n");
  let code = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      code = !code;
      return;
    }
    if (code) return;
    const atx = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)?.[1];
    const setext = i + 1 < lines.length && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1]) && line.trim() ? line.trim() : null;
    for (const text of [atx, setext]) {
      if (!text) continue;
      const plain = text.replace(/[*_`:]+/g, "").trim().toLowerCase();
      for (const section of ADDED_SECTIONS) if (plain === section.toLowerCase()) found.add(section);
    }
  });
  return ADDED_SECTIONS.filter((s) => found.has(s));
}

export type SiteRuleArticle = Pick<
  IssueArticle,
  "title" | "description" | "slug" | "short_answer" | "body_md" | "faqs" | "key_takeaways" | "tags" | "keywords" | "target_keyword" | "internal_links" | "external_links"
> & { where_things_stand?: string };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** One line of the Site Rules checklist: what the rule is, and what breaks it now (empty when it passes). */
export type SiteRuleCheck = { rule: string; problems: string[] };

/**
 * The Site Rules checklist: every rule, each with what breaks it now. Lengths
 * are counted on the trimmed text, as JavaScript string lengths (as the site
 * counts them). `siteRuleProblems` is the same list, flattened.
 */
export function siteRuleChecks(article: SiteRuleArticle | null | undefined): SiteRuleCheck[] {
  const a: Partial<SiteRuleArticle> = article ?? {};
  const range = (n: number, rule: { min: number; max: number }) => n >= rule.min && n <= rule.max;
  const checks: SiteRuleCheck[] = [];
  const check = (rule: string, fill: (problems: string[]) => void) => {
    const problems: string[] = [];
    fill(problems);
    checks.push({ rule, problems });
  };

  const title = text(a.title);
  const description = text(a.description);
  const slug = text(a.slug);
  const tags = list<unknown>(a.tags).map(text).filter(Boolean);
  const shortAnswer = text(a.short_answer);
  const body = text(a.body_md);
  const wts = text(a.where_things_stand);
  const takeaways = list<unknown>(a.key_takeaways).map(text);
  const faqs = list<{ question?: unknown; answer?: unknown }>(a.faqs);
  const internal = list<{ url?: unknown; anchor?: unknown }>(a.internal_links);
  const external = list<{ url?: unknown; label?: unknown }>(a.external_links);

  check(`Title: ${SITE_RULES.title.min} to ${SITE_RULES.title.max} characters`, (p) => {
    if (!title) p.push(`The article needs a title (${SITE_RULES.title.min} to ${SITE_RULES.title.max} characters).`);
    else if (!range(title.length, SITE_RULES.title)) p.push(`The title is ${title.length} characters; the site needs ${SITE_RULES.title.min} to ${SITE_RULES.title.max}.`);
  });
  check(`Description: ${SITE_RULES.description.min} to ${SITE_RULES.description.max} characters`, (p) => {
    if (!description) p.push(`The article needs a description (${SITE_RULES.description.min} to ${SITE_RULES.description.max} characters).`);
    else if (!range(description.length, SITE_RULES.description)) p.push(`The description is ${description.length} characters; the site needs ${SITE_RULES.description.min} to ${SITE_RULES.description.max}.`);
  });
  check("Slug: lowercase letters, numbers and hyphens", (p) => {
    if (!slug) p.push("The article needs a slug.");
    else if (!SLUG_PATTERN.test(slug)) p.push("The slug can only have lowercase letters, numbers and single hyphens.");
  });
  check(`Tags: ${SITE_RULES.tags.min} to ${SITE_RULES.tags.max}`, (p) => {
    if (!range(tags.length, SITE_RULES.tags)) p.push(`The article has ${tags.length} ${tags.length === 1 ? "tag" : "tags"}; the site needs ${SITE_RULES.tags.min} to ${SITE_RULES.tags.max}.`);
  });
  check("The Short Answer", (p) => {
    if (!shortAnswer) p.push("The Short Answer is empty.");
  });
  check("Body, without the sections Night Ventures adds", (p) => {
    if (!body) p.push("The article body is empty.");
    for (const section of addedSectionHeadings(body)) p.push(`The body has its own "${section}" heading. Take it out: Night Ventures adds that section.`);
  });
  const wtsRule = SITE_RULES.where_things_stand;
  check(`Where Things Stand: ${wtsRule.minSentences} to ${wtsRule.maxSentences} sentences, "As of <Month Year>"`, (p) => {
    if (!wts) {
      p.push(`Where Things Stand is empty. Write ${wtsRule.minSentences} to ${wtsRule.maxSentences} sentences on where things stand as of today.`);
      return;
    }
    if (wts.length > wtsRule.max) p.push(`Where Things Stand is ${wts.length} characters; keep it to ${wtsRule.max}.`);
    const sentences = sentenceCount(wts);
    if (sentences < wtsRule.minSentences || sentences > wtsRule.maxSentences) {
      p.push(`Where Things Stand has ${sentences} ${sentences === 1 ? "sentence" : "sentences"}; the site needs ${wtsRule.minSentences} to ${wtsRule.maxSentences}.`);
    }
    if (!hasAsOfDate(wts)) p.push(`Where Things Stand should say "As of <Month Year>" (for example "As of December 2026, ..."), so it still reads correctly later.`);
  });
  check(`Key Takeaways: ${SITE_RULES.key_takeaways.min} to ${SITE_RULES.key_takeaways.max}`, (p) => {
    const filled = takeaways.filter(Boolean);
    if (!range(filled.length, SITE_RULES.key_takeaways)) {
      p.push(`The article has ${filled.length} Key ${filled.length === 1 ? "Takeaway" : "Takeaways"}; the site needs ${SITE_RULES.key_takeaways.min} to ${SITE_RULES.key_takeaways.max}.`);
    }
    if (filled.length < takeaways.length) p.push("A Key Takeaway is empty. Fill it in or remove it.");
  });
  check(`FAQs: ${SITE_RULES.faqs.min} to ${SITE_RULES.faqs.max}`, (p) => {
    if (!range(faqs.length, SITE_RULES.faqs)) p.push(`The article has ${faqs.length} ${faqs.length === 1 ? "FAQ" : "FAQs"}; the site needs ${SITE_RULES.faqs.min} to ${SITE_RULES.faqs.max}.`);
    faqs.forEach((faq, i) => {
      if (!text(faq?.question) || !text(faq?.answer)) p.push(`FAQ ${i + 1} needs a question and an answer.`);
    });
  });
  check("Links: internal links only to heyrupert.com articles", (p) => {
    internal.forEach((link, i) => {
      if (!internalLinkSlug(text(link?.url))) p.push(`Internal link ${i + 1} must be a heyrupert.com article address, like https://www.heyrupert.com/articles/<slug>/.`);
      if (!text(link?.anchor)) p.push(`Internal link ${i + 1} needs anchor text.`);
    });
    external.forEach((link, i) => {
      if (!/^https?:\/\/\S+$/i.test(text(link?.url))) p.push(`External link ${i + 1} must start with http:// or https://.`);
      if (!text(link?.label)) p.push(`External link ${i + 1} needs a label.`);
    });
  });
  // Raw HTML and "javascript:" anywhere: Night Ventures refuses the letter.
  check("No raw HTML in any field", (p) => {
    const fields: [string, string][] = [
      ["title", title],
      ["description", description],
      ["slug", slug],
      ["Short Answer", shortAnswer],
      ["body", body],
      ["Where Things Stand", wts],
      ["target keyword", text(a.target_keyword)],
      ...takeaways.map((t, i): [string, string] => [`Key Takeaway ${i + 1}`, t]),
      ...faqs.map((f, i): [string, string] => [`FAQ ${i + 1}`, `${text(f?.question)}\n${text(f?.answer)}`]),
      ...tags.map((t, i): [string, string] => [`tag ${i + 1}`, t]),
      ...list<unknown>(a.keywords).map((k, i): [string, string] => [`keyword ${i + 1}`, text(k)]),
      ...internal.map((l, i): [string, string] => [`internal link ${i + 1}`, `${text(l?.anchor)}\n${text(l?.url)}`]),
      ...external.map((l, i): [string, string] => [`external link ${i + 1}`, `${text(l?.label)}\n${text(l?.url)}`]),
    ];
    for (const [label, value] of fields) {
      const tag = HTML_TAG.exec(value)?.[0];
      if (tag) p.push(`The ${label} has raw HTML (${tag.length > 40 ? `${tag.slice(0, 40)}…` : tag}). Use plain text or Markdown.`);
      if (/javascript\s*:/i.test(value)) p.push(`The ${label} contains "javascript:". Take it out.`);
    }
  });
  return checks;
}

/**
 * Everything about the article that the site's build or Night Ventures would
 * refuse, in plain words. Empty means it can be pushed.
 */
export function siteRuleProblems(article: SiteRuleArticle | null | undefined): string[] {
  if (!article) return ["There is no article yet. Write the draft first."];
  return siteRuleChecks(article).flatMap((c) => c.problems);
}
