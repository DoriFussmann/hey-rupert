// The site's article rules: what a letter must meet before it goes to Night
// Ventures, because heyrupert.com's build fails on an article that breaks
// them (seo-core's articleSchema: title 55 to 60 characters, description 140
// to 160, 4 to 6 tags), because Night Ventures' importer refuses it (and the
// refusal uses up the single-use link), or because Night Ventures blocks
// publishing it. The importer's rules are mirrored from the-night-ventures
// src/pages/tools/articles/letterImport.js (parseLetterPayload, unsafeMarkup,
// yamlUnsafeValue, letterProblems, badSiteLinks; read at 868d90b): keep the
// two in step. Used by the draft editor's Site Rules checklist, the push
// (refused while any problem remains), the draft parser's notes and the
// tests. Pure module, no imports at run time, so write.ts can import it
// without a cycle and the browser can load it.
import type { IssueArticle } from "./write.ts";

export const SITE_RULES = {
  title: { min: 55, max: 60 },
  description: { min: 140, max: 160 },
  tags: { min: 4, max: 6 },
  /** 3 to 5 pass; Night Ventures advises 2 to 4, so 5 is a warning and the draft asks for 3 to 4. */
  faqs: { min: 3, max: 5, aim: 4 },
  key_takeaways: { min: 3, max: 5 },
  where_things_stand: { minSentences: 2, maxSentences: 4, max: 600 },
  /** Night Ventures' Short Answer check: the first paragraph, 40 to 100 words (a warning). */
  short_answer_words: { min: 40, max: 100 },
  /** Night Ventures' cap on a link address (LETTER_LIMITS.url). */
  url: 2000,
} as const;

/** The site's articles live at this origin; the only form Night Ventures accepts for a link to one. */
export const SITE_ARTICLE_ORIGIN = "https://www.heyrupert.com";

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

// ---------------------------------------------------------------------------
// Night Ventures' importer rules (letterImport.js), mirrored. Built with
// new RegExp so the portal's TypeScript target accepts lookbehind and \p{L}.

/** A raw HTML tag, closing tag, comment or declaration. A plain "<" before a space, digit or "$" is text. */
const RAW_TAG = /<[A-Za-z/!]/;
/** Entities that can hide a scheme or a tag. */
const RISKY_ENTITY = /&#|&colon;|&tab;|&newline;/i;
const SCHEME_GAP = "[\\s\\u0000-\\u001F\\u007F]*";
const SCRIPT_SCHEME = new RegExp(`(?<![a-z0-9])(?:${["javascript", "vbscript"].map((w) => w.split("").join(SCHEME_GAP)).join("|")})${SCHEME_GAP}:`, "i");
const DATA_SCHEME = new RegExp(`(?<![a-z0-9])d${SCHEME_GAP}a${SCHEME_GAP}t${SCHEME_GAP}a${SCHEME_GAP}:${SCHEME_GAP}[a-z-]+/`, "i");
/** TNV section markers (<!-- NAME:START -->), the marker word alone, and the WTS name. */
const MARKER_TEXT = /WHERE-THINGS-STAND|<!--\s*[A-Za-z][A-Za-z0-9-]*:(?:START|END)\s*-->/i;
const MARKER_WORD = /\b[A-Z][A-Z0-9-]*:(?:START|END)\b/;
const SINGLE_LINE_BAD = new RegExp("[\\u0000-\\u001F\\u007F\\u0085\\u2028\\u2029]");
const MULTI_LINE_BAD = new RegExp("[\\u0000-\\u0008\\u000B-\\u001F\\u007F\\u0085\\u2028\\u2029]");
const PLAIN_WORDS = new RegExp("^[\\p{L}\\p{N}](?:[\\p{L}\\p{N} -]*[\\p{L}\\p{N}])?$", "u");
const HAS_LETTER = new RegExp("\\p{L}", "u");
const YAML_RESERVED = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;
const YAML_NUMBER = /^[-+]?(?:(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|0x[0-9a-f]+|0o[0-7]+|\.inf|\.nan)$/i;

/** A tag or keyword YAML reads back as the same string: plain words (letters, digits, spaces, hyphens), a letter, not a reserved word or a number. */
export function isPlainWords(value: string): boolean {
  return PLAIN_WORDS.test(value) && HAS_LETTER.test(value) && !YAML_RESERVED.test(value) && !YAML_NUMBER.test(value);
}

/** Link targets in markdown: inline [x](target), images, and reference definitions [x]: target (letterImport.js). */
export function markdownLinkTargets(text: string): string[] {
  const source = String(text || "");
  const targets: string[] = [];
  const inline = /\]\(\s*<?([^)\s>]*)/g;
  const reference = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>]+)/gm;
  let m: RegExpExecArray | null;
  while ((m = inline.exec(source))) targets.push(m[1]);
  while ((m = reference.exec(source))) targets.push(m[1]);
  return targets;
}

/** A link target Night Ventures accepts at all: http(s), a path, or a #fragment. Another scheme, mailto: included, or "//" is refused. */
function acceptableTarget(target: string): boolean {
  const t = String(target || "").trim();
  if (!t) return true;
  if (/^https?:\/\//i.test(t)) return true;
  if (t.startsWith("//")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return false;
  return true;
}

/** Why a piece of letter text would make Night Ventures refuse the letter, or "" (unsafeMarkup in letterImport.js, in plain words). */
export function unsafeMarkup(value: string): string {
  const t = String(value || "");
  if (MARKER_TEXT.test(t) || MARKER_WORD.test(t)) return 'has a section marker (such as "WHERE-THINGS-STAND", "<!-- ... -->" or "NAME:START"). Take it out';
  if (RAW_TAG.test(t)) {
    const at = t.search(RAW_TAG);
    return `has "${t.slice(at, at + 12)}": a "<" right before a letter, "/" or "!" reads as raw HTML. Write it another way (for example "under" or "less than")`;
  }
  if (RISKY_ENTITY.test(t)) return 'has an HTML entity (such as "&#", "&colon;", "&Tab;" or "&NewLine;"). Write the character itself';
  if (SCRIPT_SCHEME.test(t) || DATA_SCHEME.test(t)) return 'has a script or data address ("javascript:", "vbscript:" or "data:"). Take it out';
  const bad = markdownLinkTargets(t).find((target) => !acceptableTarget(target));
  if (bad !== undefined) return `links to "${bad.slice(0, 60)}", which is not an http or https address. Link only to web pages`;
  return "";
}

/** True when Night Ventures' frontmatter writer would leave the value unquoted and YAML would not read it back as the same text (yamlUnsafeValue in letterImport.js). */
export function yamlUnsafeValue(value: unknown): boolean {
  const t = String(value ?? "");
  const quoted =
    t === "" || /[:#{}[\],&*?|>!%@`]/.test(t) || /^\s|\s$/.test(t) || t.includes("\n") || t.includes('"') || /^(true|false|null|yes|no|on|off)$/i.test(t) || /^\d{4}-\d{2}-\d{2}/.test(t);
  if (quoted) return false;
  return /^(?:- |-$|'|~|=)/.test(t) || YAML_RESERVED.test(t) || YAML_NUMBER.test(t);
}

/** Inner whitespace collapsed, as Night Ventures stores single-line text (oneLine) before counting it. */
export function collapse(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/** Markdown without fenced code blocks, so a "#" inside code is not an H1. */
function withoutCode(text: string): string {
  return String(text || "").replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
}

/** A top-level heading the way Night Ventures finds one (# line, === underline, or <h1>). */
export function hasTopHeading(markdown: string): boolean {
  const prose = withoutCode(markdown);
  return /^#[ \t]+\S|^#[ \t]*$/m.test(prose) || /^[^\s#>\-*].*\n=+[ \t]*$/m.test(prose) || /<h1\b/i.test(prose);
}

/** Words in markdown, the way Night Ventures counts The Short Answer (syntax stripped). */
export function markdownWords(markdown: string): number {
  const plain = String(markdown || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>~|]/g, " ")
    .trim();
  return plain ? plain.split(/\s+/).length : 0;
}

/**
 * Links in the text to heyrupert.com that Night Ventures blocks from
 * publishing (badSiteLinks in letterImport.js): relative links (always this
 * site), and any heyrupert.com link that is not exactly
 * https://www.heyrupert.com/articles/<slug>/ of a known article other than the
 * letter itself. Without `siteSlugs`, only the form is checked.
 */
export function badSiteLinks(markdown: string, options: { siteSlugs?: ReadonlySet<string> | null; ownSlug?: string } = {}): string[] {
  const bad: string[] = [];
  for (const raw of markdownLinkTargets(withoutCode(markdown))) {
    const target = String(raw || "").trim();
    if (!target || target.startsWith("#")) continue;
    if (!/^https?:\/\//i.test(target)) {
      bad.push(target);
      continue;
    }
    let u: URL;
    try {
      u = new URL(target);
    } catch {
      bad.push(target);
      continue;
    }
    const host = u.hostname.toLowerCase();
    if (host !== "heyrupert.com" && host !== "www.heyrupert.com") continue;
    const m = /^\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/.exec(u.pathname);
    const exact = u.protocol === "https:" && host === "www.heyrupert.com" && !u.username && !u.port && !u.search && !u.hash && m;
    if (!exact || m[1] === options.ownSlug || (options.siteSlugs && !options.siteSlugs.has(m[1]))) bad.push(target);
  }
  return Array.from(new Set(bad));
}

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
    for (const t of [atx, setext]) {
      if (!t) continue;
      const plain = t.replace(/[*_`:]+/g, "").trim().toLowerCase();
      for (const section of ADDED_SECTIONS) if (plain === section.toLowerCase()) found.add(section);
    }
  });
  return ADDED_SECTIONS.filter((s) => found.has(s));
}

export type SiteRuleArticle = Pick<
  IssueArticle,
  "title" | "description" | "slug" | "short_answer" | "body_md" | "faqs" | "key_takeaways" | "tags" | "keywords" | "target_keyword" | "internal_links" | "external_links"
> & { where_things_stand?: string };

/** Where the checklist runs: `siteSlugs` is the site's article list when it is known (the push and the draft step load it; the editor in the browser does not). */
export type SiteRuleOptions = { siteSlugs?: Iterable<string> | null };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const raw = (value: unknown) => (typeof value === "string" ? value : "");
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** One line of the Site Rules checklist: the rule, what breaks it (blocks the push) and what is worth a look (does not). */
export type SiteRuleCheck = { rule: string; problems: string[]; warnings: string[] };

/**
 * The Site Rules checklist: every rule, each with what breaks it now
 * (`problems`, which block the push) and what Night Ventures only advises on
 * (`warnings`). Lengths are counted the way Night Ventures counts them: inner
 * whitespace collapsed, then JavaScript string length.
 */
export function siteRuleChecks(article: SiteRuleArticle | null | undefined, options: SiteRuleOptions = {}): SiteRuleCheck[] {
  const a: Partial<SiteRuleArticle> = article ?? {};
  const siteSlugs = options.siteSlugs ? new Set(options.siteSlugs) : null;
  const range = (n: number, rule: { min: number; max: number }) => n >= rule.min && n <= rule.max;
  const checks: SiteRuleCheck[] = [];
  const check = (rule: string, fill: (problems: string[], warnings: string[]) => void) => {
    const problems: string[] = [];
    const warnings: string[] = [];
    fill(problems, warnings);
    checks.push({ rule, problems, warnings });
  };

  const title = collapse(a.title);
  const description = collapse(a.description);
  const slug = text(a.slug);
  const tags = list<unknown>(a.tags).map(text).filter(Boolean);
  const keywords = list<unknown>(a.keywords).map(text).filter(Boolean);
  const targetKeyword = text(a.target_keyword);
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
    if (title && yamlUnsafeValue(title)) p.push('The title would not be read as text by the site (it is only a number, a word like "true" or "null", or starts with "- ", \' or ~). Reword it.');
  });
  check(`Description: ${SITE_RULES.description.min} to ${SITE_RULES.description.max} characters`, (p) => {
    if (!description) p.push(`The article needs a description (${SITE_RULES.description.min} to ${SITE_RULES.description.max} characters).`);
    else if (!range(description.length, SITE_RULES.description)) p.push(`The description is ${description.length} characters; the site needs ${SITE_RULES.description.min} to ${SITE_RULES.description.max}.`);
    if (description && yamlUnsafeValue(description)) p.push("The description would not be read as text by the site. Reword it.");
  });
  check("Slug: lowercase letters, numbers and hyphens", (p) => {
    if (!slug) p.push("The article needs a slug.");
    else if (!SLUG_PATTERN.test(slug)) p.push("The slug can only have lowercase letters, numbers and single hyphens.");
  });
  check(`Tags: ${SITE_RULES.tags.min} to ${SITE_RULES.tags.max}, plain words`, (p) => {
    if (!range(tags.length, SITE_RULES.tags)) p.push(`The article has ${tags.length} ${tags.length === 1 ? "tag" : "tags"}; the site needs ${SITE_RULES.tags.min} to ${SITE_RULES.tags.max}.`);
    const notPlain = tags.filter((t) => !isPlainWords(t));
    if (notPlain.length) p.push(`Tags must be plain words (letters, numbers, spaces and hyphens, with a letter, not only a number): ${notPlain.map((t) => `"${t}"`).join(", ")}.`);
  });
  check("Keywords: plain words", (p) => {
    const notPlain = keywords.filter((k) => !isPlainWords(k));
    if (notPlain.length) p.push(`Keywords must be plain words (letters, numbers, spaces and hyphens, with a letter, not only a number): ${notPlain.map((k) => `"${k}"`).join(", ")}.`);
    if (targetKeyword && yamlUnsafeValue(targetKeyword)) p.push("The target keyword would not be read as text by the site. Reword it.");
  });
  const saRule = SITE_RULES.short_answer_words;
  check("The Short Answer", (p, w) => {
    if (!shortAnswer) {
      p.push("The Short Answer is empty.");
      return;
    }
    const words = markdownWords(shortAnswer.split(/\n\s*\n/)[0]);
    if (words < saRule.min || words > saRule.max) w.push(`The Short Answer is ${words} words. Night Ventures checks for ${saRule.min} to ${saRule.max} (60 to 90 reads best).`);
  });
  check("Body: no top-level heading, no added sections", (p) => {
    if (!body) p.push("The article body is empty.");
    for (const section of addedSectionHeadings(body)) p.push(`The body has its own "${section}" heading. Take it out: Night Ventures adds that section.`);
    for (const [label, value] of [["body", body], ["Short Answer", shortAnswer], ["Where Things Stand", wts]] as const) {
      if (hasTopHeading(value)) p.push(`The ${label} has a top-level heading (# or an === underline). The page's title is its heading; use ## instead.`);
    }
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
  check(`FAQs: ${SITE_RULES.faqs.min} to ${SITE_RULES.faqs.aim}`, (p, w) => {
    if (!range(faqs.length, SITE_RULES.faqs)) p.push(`The article has ${faqs.length} ${faqs.length === 1 ? "FAQ" : "FAQs"}; the site needs ${SITE_RULES.faqs.min} to ${SITE_RULES.faqs.max} (${SITE_RULES.faqs.min} to ${SITE_RULES.faqs.aim} reads best).`);
    else if (faqs.length > SITE_RULES.faqs.aim) w.push(`The article has ${faqs.length} FAQs. Night Ventures advises ${SITE_RULES.faqs.min - 1} to ${SITE_RULES.faqs.aim}: consider removing one.`);
    faqs.forEach((faq, i) => {
      if (!text(faq?.question) || !text(faq?.answer)) p.push(`FAQ ${i + 1} needs a question and an answer.`);
      if (yamlUnsafeValue(collapse(faq?.question)) || yamlUnsafeValue(text(faq?.answer))) p.push(`FAQ ${i + 1} would not be read as text by the site (only a number, a word like "true", or starts with "- ", ' or ~). Reword it.`);
    });
  });
  check("Links: heyrupert.com links only to its articles, web addresses only", (p, w) => {
    internal.forEach((link, i) => {
      const url = text(link?.url);
      const linkSlug = internalLinkSlug(url);
      if (!linkSlug) p.push(`Internal link ${i + 1} must be a heyrupert.com article address, like https://www.heyrupert.com/articles/<slug>/.`);
      else if (siteSlugs && !siteSlugs.has(linkSlug)) p.push(`Internal link ${i + 1} is not an article on the site: ${url}.`);
      if (url.length > SITE_RULES.url) p.push(`Internal link ${i + 1} is ${url.length} characters long; the limit is ${SITE_RULES.url}.`);
      if (!text(link?.anchor)) p.push(`Internal link ${i + 1} needs anchor text.`);
    });
    external.forEach((link, i) => {
      const url = text(link?.url);
      if (!/^https?:\/\/\S+$/i.test(url)) p.push(`External link ${i + 1} must start with http:// or https://.`);
      if (url.length > SITE_RULES.url) p.push(`External link ${i + 1} is ${url.length} characters long; the limit is ${SITE_RULES.url}.`);
      if (!text(link?.label)) p.push(`External link ${i + 1} needs a label.`);
      else if (yamlUnsafeValue(collapse(link?.label))) p.push(`External link ${i + 1}'s label would not be read as text by the site. Reword it.`);
    });
    const prose = [shortAnswer, body, wts, ...takeaways].join("\n\n");
    const bad = badSiteLinks(prose, { siteSlugs, ownSlug: slug });
    if (bad.length) {
      p.push(`Links to heyrupert.com must be full addresses of other published articles, like https://www.heyrupert.com/articles/<slug>/ (no relative links): ${bad.map((b) => b.slice(0, 80)).join(", ")}.`);
    }
    if (!siteSlugs && markdownLinkTargets(withoutCode(prose)).some((t) => /^https?:\/\/(www\.)?heyrupert\.com\/articles\//i.test(t.trim()))) {
      w.push("Links to heyrupert.com articles are checked against the site's list of published articles when you push.");
    }
  });
  // Everything Night Ventures' importer refuses outright: the refusal would use up the link.
  check("Plain text: no HTML, hidden characters or unsafe links", (p) => {
    const fields: [string, string, boolean][] = [
      ["title", raw(a.title), false],
      ["description", raw(a.description), false],
      ["slug", raw(a.slug), false],
      ["target keyword", raw(a.target_keyword), false],
      ["Short Answer", raw(a.short_answer), true],
      ["body", raw(a.body_md), true],
      ["Where Things Stand", raw(a.where_things_stand), true],
      ...list<unknown>(a.key_takeaways).map((t, i): [string, string, boolean] => [`Key Takeaway ${i + 1}`, raw(t), false]),
      ...faqs.flatMap((f, i): [string, string, boolean][] => [
        [`question of FAQ ${i + 1}`, raw(f?.question), false],
        [`answer of FAQ ${i + 1}`, raw(f?.answer), true],
      ]),
      ...list<unknown>(a.tags).map((t, i): [string, string, boolean] => [`tag ${i + 1}`, raw(t), false]),
      ...list<unknown>(a.keywords).map((k, i): [string, string, boolean] => [`keyword ${i + 1}`, raw(k), false]),
      ...internal.flatMap((l, i): [string, string, boolean][] => [
        [`anchor of internal link ${i + 1}`, raw(l?.anchor), false],
        [`address of internal link ${i + 1}`, raw(l?.url), false],
      ]),
      ...external.flatMap((l, i): [string, string, boolean][] => [
        [`label of external link ${i + 1}`, raw(l?.label), false],
        [`address of external link ${i + 1}`, raw(l?.url), false],
      ]),
    ];
    for (const [label, value, multiline] of fields) {
      const normalised = multiline ? value.replace(/\r\n?/g, "\n") : value;
      if ((multiline ? MULTI_LINE_BAD : SINGLE_LINE_BAD).test(normalised)) {
        p.push(multiline ? `The ${label} has a hidden control character. Retype the text around it.` : `The ${label} has a line break or a hidden control character. Keep it on one line.`);
      }
      const why = unsafeMarkup(normalised.trim());
      if (why) p.push(`The ${label} ${why}.`);
    }
  });
  return checks;
}

/**
 * Everything about the article that the site's build or Night Ventures would
 * refuse, in plain words. Empty means it can be pushed. Warnings are not
 * included (see siteRuleWarnings).
 */
export function siteRuleProblems(article: SiteRuleArticle | null | undefined, options: SiteRuleOptions = {}): string[] {
  if (!article) return ["There is no article yet. Write the draft first."];
  return siteRuleChecks(article, options).flatMap((c) => c.problems);
}

/** What Night Ventures only advises on: shown, never blocking. */
export function siteRuleWarnings(article: SiteRuleArticle | null | undefined, options: SiteRuleOptions = {}): string[] {
  if (!article) return [];
  return siteRuleChecks(article, options).flatMap((c) => c.warnings);
}
