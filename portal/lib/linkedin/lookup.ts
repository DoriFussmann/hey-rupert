// LinkedIn lookup, the pure part: from a fund's own web pages, the LinkedIn profile of a contact.
//
// The rule: a link is taken only when the page puts it next to that person's name (the same card,
// row or list item, or the person's own page). A URL is never guessed or built from a name, and
// whenever a page leaves room for doubt the answer is "no link": a miss costs one contact, a wrong
// profile means writing to a stranger.
//
// No network and no database here: lookup-server.ts brings both. Tested in lookup.test.ts.

import { profileIdentifier } from "./core.ts";
import { allNodes, attr, contains, parseHtml, signature, textOf, type HtmlNode } from "./html-tree.ts";
import { dripQueue, sentSincePush, type QueueMessage } from "../outreach/live.ts";
import { interleaveByTier } from "../outreach/mix.ts";
import type { LookupStatus } from "./lookup-status.ts";

// ---------------------------------------------------------------------------
// LinkedIn addresses

/** Slugs in template links that name nobody. */
const PLACEHOLDER = /^(username|user-?name|profile|your-?(name|profile|username)|name|example|me|feed)$/i;

/**
 * A personal profile's address in one form, "https://www.linkedin.com/in/<slug>": no query, no
 * trailing slash, no country host. Null for anything else (company pages, /pub/, share links).
 */
export function normalizeProfileUrl(href: string | null | undefined): string | null {
  const text = String(href ?? "").trim();
  const slug = profileIdentifier(text.startsWith("//") ? `https:${text}` : text)?.trim();
  if (!slug || slug.length > 150 || /\s/.test(slug) || PLACEHOLDER.test(slug)) return null;
  // Member ids ("ACoAA…") are case-sensitive; chosen slugs are not.
  return `https://www.linkedin.com/in/${encodeURIComponent(/^ACo/.test(slug) ? slug : slug.toLowerCase())}`;
}

// ---------------------------------------------------------------------------
// Names

const LETTERS: Record<string, string> = { ß: "ss", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", æ: "ae", œ: "oe", ı: "i" };

// Built with RegExp(): the compiler target refuses the "u" flag on a literal.
const MARKS = new RegExp("\\p{M}+", "gu");
const NOT_LETTERS = new RegExp("[^\\p{L}]+", "gu");
const NOT_LETTERS_OR_DIGITS = new RegExp("[^\\p{L}\\d]+", "u");
/** "smith1": a name with a number after it. */
const NUMBERED = new RegExp("^\\p{L}{3,}\\d{1,4}$", "u");
const CAPITALISED = new RegExp("^\\p{Lu}[\\p{L}.'’‐‑-]*$", "u");
/** Scripts without capitals. */
const UNCASED = new RegExp("^\\p{Lo}+$", "u");

/** Lower case, accents off. */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ßøłđðþæœı]/g, (c) => LETTERS[c])
    .normalize("NFKD")
    .replace(MARKS, "")
    .replace(/[’‘`´]/g, "'");
}

const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "professor", "sir", "dame", "lord", "lady", "hon"]);
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "phd", "md", "mba", "cfa", "cpa", "caia", "esq", "jd", "ma", "msc", "bsc", "pe", "obe", "mbe", "cbe", "frm", "acca", "aca", "dphil", "mphil"]);
const PARTICLES = new Set(["van", "von", "der", "den", "de", "del", "della", "di", "da", "dos", "das", "du", "la", "le", "ter", "ten", "bin", "al", "el", "ben"]);

/** Short forms that are safe to treat as the same first name. Kept short on purpose. */
const NICKNAMES: string[][] = [
  ["alexander", "alex"], ["alexandra", "alex"], ["andrew", "andy", "drew"], ["anthony", "tony"], ["benjamin", "ben"],
  ["catherine", "cathy", "kate"], ["katherine", "kathy", "kate", "katie"], ["charles", "charlie", "chuck"],
  ["christopher", "chris"], ["christine", "chris"], ["daniel", "dan", "danny"], ["david", "dave"], ["deborah", "debbie", "deb"],
  ["edward", "ed", "eddie"], ["elizabeth", "liz", "beth"], ["frederick", "fred"], ["gregory", "greg"], ["jacob", "jake"],
  ["james", "jim", "jimmy", "jamie"], ["jeffrey", "jeff"], ["jennifer", "jen", "jenny"], ["jonathan", "jon"], ["joseph", "joe"],
  ["joshua", "josh"], ["kenneth", "ken"], ["lawrence", "larry"], ["matthew", "matt"], ["michael", "mike"], ["nathaniel", "nate"],
  ["nicholas", "nick"], ["patricia", "pat"], ["patrick", "pat"], ["peter", "pete"], ["philip", "phil"], ["phillip", "phil"],
  ["rebecca", "becky"], ["richard", "rich", "rick", "dick"], ["robert", "rob", "bob", "bobby"], ["ronald", "ron"], ["samuel", "sam"],
  ["samantha", "sam"], ["stephen", "steve"], ["steven", "steve"], ["susan", "sue"], ["thomas", "tom"], ["timothy", "tim"],
  ["victoria", "vicky"], ["vincent", "vince"], ["william", "will", "bill", "billy"], ["zachary", "zach", "zack"],
];

/** The full name and one of its own short forms, never two short forms of different names. */
export function sameFirstName(a: string, b: string): boolean {
  return a === b || NICKNAMES.some(([full, ...short]) => (a === full && short.includes(b)) || (b === full && short.includes(a)));
}

export type NameParts = { first: string; middle: string[]; initials: string[]; last: string };

/** First, middles and last of a written name; null when it hasn't both a first and a last name. */
export function nameParts(name: string): NameParts | null {
  let words = fold(name)
    .replace(/\([^)]*\)|"[^"]*"/g, " ")
    // A hyphen or an apostrophe holds one name together ("Jean-Paul", "O'Neill").
    .replace(/['‐‑-]/g, "")
    // "Ph.D.", "J.P.": the dots go, the letters stay together only for known suffixes.
    .replace(/\bph\.?\s?d\b\.?/g, "phd")
    .split(NOT_LETTERS)
    .filter(Boolean);
  while (words.length && HONORIFICS.has(words[0])) words = words.slice(1);
  // Never down to fewer than two words: "Yo-Yo Ma" keeps its last name.
  while (words.length > 2 && SUFFIXES.has(words[words.length - 1])) words = words.slice(0, -1);
  if (words.length < 2) return null;
  const first = words[0];
  const particle = words.findIndex((w, i) => i > 0 && i < words.length - 1 && PARTICLES.has(w));
  const cut = particle === -1 ? words.length - 1 : particle;
  const last = words.slice(cut).join("");
  const between = words.slice(1, cut);
  if (first.length < 2 || last.length < 2) return null;
  return { first, middle: between.filter((w) => w.length > 1), initials: between.map((w) => w[0]), last };
}

/** Whether two written names are the same person's. In doubt: no. */
export function sameName(a: string, b: string): boolean {
  const x = nameParts(a);
  const y = nameParts(b);
  if (!x || !y) return false;
  const squeezed = (p: NameParts) => p.first + p.middle.join("") + p.last;
  if (squeezed(x) === squeezed(y) && (!x.initials.length || !y.initials.length || x.initials[0] === y.initials[0])) return true;
  if (x.last !== y.last || !sameFirstName(x.first, y.first)) return false;
  // "John A. Smith" is not "John B. Smith"; a middle name on one side only is fine.
  if (x.initials.length && y.initials.length && x.initials[0] !== y.initials[0]) return false;
  // One middle name on one side is fine; more words in between are more than one person ("Jane Roe and John Doe").
  if (x.middle.length > 1 || y.middle.length > 1) return false;
  return !(x.middle.length && y.middle.length && x.middle[0] !== y.middle[0]);
}

/** Words that look like a name's (capitalised) but are a title, a menu or a place. */
const NOT_NAMES = new Set(
  (
    "partner partners principal associate associates analyst director directors manager managers managing general venture ventures capital president vice chief " +
    "officer founder founders cofounder co-founder chairman chair chairwoman head lead senior junior executive operating operations investment investments " +
    "investor investors advisor advisors adviser advisory board member members team teams people leadership staff partnerships fund funds finance financial legal " +
    "counsel marketing communications talent platform technology science scientist engineering engineer research assistant office administrator controller " +
    "accountant resident entrepreneur scout intern consultant growth equity private seed series early stage portfolio company companies about contact news blog " +
    "insights press media careers jobs home menu search read more view bio biography profile learn see all full load show close open next previous back meet our the " +
    "your us we who what why how where linkedin twitter facebook instagram email phone privacy policy terms cookie cookies conditions rights reserved subscribe newsletter login sign " +
    "in up out focus sector sectors areas expertise experience education university college school healthcare health software fintech climate consumer enterprise " +
    "industrial life sciences biotech digital data security services group global international holdings partners llc llp inc ltd " +
    "new york san francisco los angeles palo alto menlo park london berlin paris boston chicago austin tel aviv hong kong singapore north south east west america united states kingdom europe"
  ).split(" "),
);

/** The part of a piece of text that could be the name: "Jane Doe, CFA | Partner" → "Jane Doe". */
const leading = (text: string) => text.split(/\s*[,|•·–—(/:]\s*|\s+-\s+/)[0].trim();

/** Whether a short text reads like a person's name. Errs towards yes: it is used to rule links out. */
export function looksLikeName(text: string): boolean {
  const words = leading(text).split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 5 || /\d|@|&/.test(words.join(" "))) return false;
  if (words.some((w) => NOT_NAMES.has(fold(w).replace(/[^a-z-]/g, "")))) return false;
  return words.every((w, i) => CAPITALISED.test(w) || (i > 0 && PARTICLES.has(fold(w))) || UNCASED.test(w));
}

/** Whether a piece of page text is this person's name (with letters after it, or as "Doe, Jane"). */
export function textNames(text: string, name: string): boolean {
  if (text.length > 160 || /[&+]|\band\b/i.test(leading(text))) return false;
  if (sameName(leading(text).replace(/['’]s$/i, ""), name)) return true;
  const pieces = text.split(",").map((p) => p.trim());
  return pieces.length === 2 && pieces[0].split(/\s+/).length <= 2 && sameName(`${pieces[1]} ${pieces[0]}`, name);
}

/**
 * What a slug says about whose profile it is. "names": first and last name are in it. "other": it
 * plainly spells another name. "open": it doesn't say ("jd83", a member id, only one of the names).
 */
export function slugSays(url: string, name: string): "names" | "other" | "open" {
  const person = nameParts(name);
  let slug = url.split("/in/")[1] ?? "";
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Read as it is.
  }
  if (!person || /^ACo/.test(slug)) return "open";
  const raw = fold(slug).split(NOT_LETTERS_OR_DIGITS).filter(Boolean);
  const words = raw
    .map((w, i) => (/\d/.test(w) ? (NUMBERED.test(w) && !(i === raw.length - 1 && raw.length > 2) ? w.replace(/\d+$/, "") : "") : w))
    .filter((w) => w && !SUFFIXES.has(w));
  if (!words.length) return "open";
  const forms = [person.first, ...NICKNAMES.flatMap((g) => g).filter((n) => sameFirstName(n, person.first))];
  const whole = words.join("");
  if (forms.some((f) => whole === f + person.last || whole === person.last + f)) return "names";
  const isFirst = (w: string) => forms.includes(w);
  // The last name as whole words: "van-der-berg" and "smith-jones" too, never the end of a longer one ("mcdoe").
  const hasLast = words.some((_, i) => words.slice(i).some((__, n) => words.slice(i, i + n + 1).join("") === person.last));
  if (words.some(isFirst) && hasLast) return "names";
  // One word that ends in the last name: what stands before it must fit ("jdoe", not "mdoe").
  if (words.length === 1) {
    if (!whole.endsWith(person.last) || whole === person.last) return "open";
    const before = whole.slice(0, -person.last.length);
    const initials = person.first[0] + person.initials.join("");
    return person.first.startsWith(before) || initials.startsWith(before) || forms.some((f) => before.startsWith(f)) ? "open" : "other";
  }
  const longer = words.filter((w) => w.length >= 3);
  if (words.includes(person.last)) {
    const rest = words.filter((w) => w !== person.last);
    const fits = rest.some((w) => person.first.startsWith(w) || person.middle.includes(w));
    return rest.length && !fits ? "other" : "open";
  }
  // Another last name with the right first name can be a married name; two other names cannot.
  return longer.length >= 2 && !words.some(isFirst) ? "other" : "open";
}

// ---------------------------------------------------------------------------
// One page

const INLINE = new Set(["span", "b", "strong", "em", "i", "a", "font", "br", "small", "#text"]);
const PICTURE_WORDS = /\b(head ?shot|photo(graph)?|portrait|picture|image|profile|avatar|of|icon|logo)\b/gi;
const LINK_WORDS = /\b(linked ?in|profile|page|on|view|visit|see|connect|follow|with|icon|logo|link|to|opens?|in|a|new|tab|window|for)\b|['’]s\b/gi;

type Mark = { node: HtmlNode; text: string };

export type Page = {
  url: string;
  root: HtmlNode;
  title: string;
  /** Every short text that reads like a person's name or could be one, in page order. */
  marks: Mark[];
  anchors: { node: HtmlNode; href: string; label: string; chrome: boolean }[];
  /** Length of the page's visible text. */
  length: number;
};

const couldName = (text: string) => Boolean(nameParts(leading(text))) || looksLikeName(text);

const inChrome = (node: HtmlNode) => {
  for (let at: HtmlNode | null = node; at; at = at.parent) if (at.tag === "nav" || at.tag === "footer") return true;
  return false;
};

/** Read a page once: its possible names and its links. */
export function readPage(html: string, url: string): Page {
  const root = parseHtml(html);
  const nodes = allNodes(root);
  const marks: Mark[] = [];
  let title = "";
  let length = 0;
  // A name in one piece of text or a picture's description...
  for (const node of nodes) {
    if (node.tag === "title" && !title) title = textOf(node);
    if (node.tag === "#text") {
      if (node.parent?.tag === "title") continue;
      length += node.text.length;
      if (node.text.length <= 160 && couldName(node.text)) marks.push({ node, text: node.text });
    } else if (node.tag === "img") {
      const alt = attr(node, "alt").replace(PICTURE_WORDS, " ").trim();
      if (alt.length <= 80 && couldName(alt)) marks.push({ node, text: alt });
    } else if (!INLINE.has(node.tag) || node.tag === "a" || node.tag === "span") {
      // ...or split over inline pieces: <h3><span>Jane</span> <span>Doe</span></h3>.
      if (node.children.length < 2 || node.children.length > 6 || node.end - node.start > 14) continue;
      const inside = allNodes(node).slice(1);
      if (!inside.every((n) => INLINE.has(n.tag))) continue;
      const pieces = inside.filter((n) => n.tag === "#text");
      if (pieces.length < 2 || pieces.some((n) => nameParts(leading(n.text)))) continue;
      const text = pieces.map((n) => n.text).join(" ");
      if (text.length <= 80) marks.push({ node, text });
    }
  }
  const anchors = nodes
    .filter((n) => n.tag === "a")
    .map((node) => ({ node, href: attr(node, "href") }))
    .filter((a) => a.href)
    .slice(0, 3000)
    .map(({ node, href }) => {
      const alts = allNodes(node).filter((n) => n.tag === "img").map((n) => attr(n, "alt"));
      const label = [textOf(node), attr(node, "aria-label"), attr(node, "title"), ...alts].filter(Boolean).join(" | ").slice(0, 400);
      return { node, href, label, chrome: inChrome(node) };
    });
  return { url, root, title, marks, anchors, length };
}

type Sighting = { page: Page; own: Mark[]; others: Mark[] };

function sight(page: Page, name: string): Sighting {
  const own: Mark[] = [];
  const others: Mark[] = [];
  for (const mark of page.marks) {
    if (textNames(mark.text, name)) own.push(mark);
    else if (looksLikeName(mark.text)) others.push(mark);
  }
  return { page, own, others };
}

const within = (area: HtmlNode, marks: Mark[]) => marks.filter((m) => contains(area, m.node));
const childToward = (area: HtmlNode, node: HtmlNode) => area.children.find((c) => contains(c, node)) ?? null;
const nearest = (marks: Mark[], node: HtmlNode) =>
  marks.reduce<Mark | null>((best, m) => (!best || Math.abs(m.node.start - node.start) < Math.abs(best.node.start - node.start) ? m : best), null);

/** Another person's name stands between these two places in the page. */
function someoneBetween(others: Mark[], a: HtmlNode, b: HtmlNode, like?: HtmlNode | null) {
  const from = Math.min(a.start, b.start);
  const to = Math.max(a.start, b.start);
  return others.some((m) => m.node.start > from && m.node.start < to && (!like || signature(m.node.parent ?? m.node) === signature(like)));
}

/** The smallest part of the page that holds this node and any person's name. */
function cardOf(node: HtmlNode, seen: Sighting): { area: HtmlNode; own: Mark[]; others: Mark[] } | null {
  for (let area: HtmlNode | null = node; area; area = area.parent) {
    const own = within(area, seen.own);
    const others = within(area, seen.others);
    if (own.length || others.length) return { area, own, others };
  }
  return null;
}

/** Only this person's name in the smallest part of the page around the node, and that part is one card, not two. */
function onTheirCard(node: HtmlNode, seen: Sighting, maxText: number): boolean {
  const card = cardOf(node, seen);
  if (!card || !card.own.length || card.others.length) return false;
  if (textOf(card.area).length > maxText) return false;
  const here = childToward(card.area, node);
  const there = childToward(card.area, nearest(card.own, node)!.node);
  // Name and link in two like parts (two cards of a grid), and the link's part has words of its own:
  // it is somebody else's card whose name wasn't recognised.
  if (here && there && here !== there && here.tag !== "#text" && signature(here) === signature(there)) {
    const words = textOf(here).replace(LINK_WORDS, " ").replace(/\S+@\S+/g, " ").replace(NOT_LETTERS, "");
    if (words.length > 1) return false;
  }
  return true;
}

export type PageFinding = {
  /** The person is named on the page (a heading, a card, a row; not a mention in a paragraph). */
  seen: boolean;
  /** Profile links the page puts next to their name. More than one: no way to tell. */
  urls: string[];
  /** Same-site pages that are this person's own, best first. */
  personPages: string[];
};

const CARD_TEXT = 2500;
const TIGHT_CARD_TEXT = 700;

/** What one page says about one person. `ownPage`: the page was reached from their name. */
export function findOnPage(page: Page, name: string, ownPage = false): PageFinding {
  if (!nameParts(name)) return { seen: false, urls: [], personPages: [] };
  const seen = sight(page, name);
  const urls = new Set<string>();
  const links = page.anchors
    .map((a) => ({ ...a, url: normalizeProfileUrl(a.href) }))
    .filter((a): a is typeof a & { url: string } => Boolean(a.url))
    .slice(0, 600);

  for (const link of links) {
    const says = slugSays(link.url, name);
    if (says === "other") continue;
    // The link's own label names someone: that settles it, either way.
    const labels = link.label.split(" | ").map((l) => l.replace(LINK_WORDS, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
    if (labels.some((l) => textNames(l, name))) {
      urls.add(link.url);
      continue;
    }
    if (labels.some((l) => looksLikeName(l)) || !seen.own.length) continue;
    if (says === "names") {
      // First and last name are in the address: enough in a flat list too, with nobody else in between.
      const mark = nearest(seen.own, link.node)!;
      if (!someoneBetween(seen.others, mark.node, link.node, mark.node.parent)) urls.add(link.url);
      continue;
    }
    if (link.chrome) continue;
    const card = cardOf(link.node, seen);
    if (!card || new Set(links.filter((l) => contains(card.area, l.node)).map((l) => l.url)).size > 1) continue;
    const person = nameParts(name)!;
    const slug = fold(link.url);
    const related = (person.first.length > 2 && slug.includes(person.first)) || (person.last.length > 2 && slug.includes(person.last));
    if (onTheirCard(link.node, seen, related ? CARD_TEXT : TIGHT_CARD_TEXT)) urls.add(link.url);
  }

  // Their own page: its one profile link, unless it stands by somebody else's name.
  const heading = seen.own.some((m) => {
    for (let at: HtmlNode | null = m.node; at; at = at.parent) if (at.tag === "h1") return true;
    return false;
  });
  const isOwn = heading || textNames(page.title, name) || (ownPage && seen.own.length > 0);
  if (!urls.size && isOwn && seen.own.length) {
    const main = links.filter((l) => !l.chrome);
    const distinct = new Set(main.map((l) => l.url));
    const link = main[0];
    if (distinct.size === 1 && slugSays(link.url, name) !== "other" && !link.label.split(" | ").some((l) => looksLikeName(l.replace(LINK_WORDS, " ").trim()) && !textNames(l, name))) {
      const card = cardOf(link.node, seen);
      const mark = nearest(seen.own, link.node)!;
      if (card?.own.length && !someoneBetween(seen.others, mark.node, link.node)) urls.add(link.url);
    }
  }

  return { seen: seen.own.length > 0, urls: Array.from(urls), personPages: personPages(seen, name) };
}

// ---------------------------------------------------------------------------
// Which pages to read

/** The address of a same-site page, without its fragment; null for anything else. */
function sameSite(href: string, base: string): URL | null {
  try {
    const from = new URL(base);
    const url = new URL(href, from);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");
    const [a, b] = [host(url), host(from)];
    if (a !== b && !a.endsWith(`.${b}`) && !b.endsWith(`.${a}`)) return null;
    if (/\.(pdf|jpe?g|png|gif|svg|webp|vcf|docx?|zip|mp4)$/i.test(url.pathname)) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

/** One page read once, however it is linked. */
export const pageKey = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();

/** Same-site links that lead to this person's own page: their name is the link, or the link is on their card. */
function personPages(seen: Sighting, name: string): string[] {
  const best = new Map<string, number>();
  const here = pageKey(seen.page.url);
  for (const link of seen.page.anchors) {
    if (link.chrome) continue;
    const url = sameSite(link.href, seen.page.url);
    if (!url || pageKey(url.href) === here || url.pathname === "/") continue;
    const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
    const spelled = last.length < 120 && slugSays(`/in/${last.replace(/\.\w+$/, "")}`, name) === "names";
    const labelled = link.label.split(" | ").some((l) => textNames(l, name));
    const around = within(link.node, seen.own).length > 0 && within(link.node, seen.others).length === 0;
    const bio = /\b(bio|biography|profile|read|more|view|learn|about)\b/i.test(link.label) || !link.label;
    // Section pages about them (a post they wrote) are not their page.
    if (/\/(news|blog|press|insights?|articles?|posts?|events?|portfolio|category|tag)\//i.test(url.pathname)) continue;
    const score = (spelled ? 4 : 0) + (labelled || around ? 3 : 0) + (!spelled && !labelled && !around && bio && onTheirCard(link.node, seen, CARD_TEXT) ? 1 : 0);
    if (score) best.set(url.href, Math.max(best.get(url.href) ?? 0, score));
  }
  return Array.from(best.entries()).sort((a, b) => b[1] - a[1]).map(([url]) => url);
}

const TEAM_WORDS: [RegExp, number][] = [
  [/\b(our |the |meet the |meet our |investment )?team\b|\bequipe\b/, 10],
  [/\b(our )?people\b/, 9],
  [/\b(leadership|professionals|staff|who we are)\b/, 7],
  [/\b(our )?(partners|partnership|founders)\b/, 5],
  [/\babout( us)?\b/, 4],
];
const NOT_TEAM = /\b(news|blog|insights?|press|media|portfolio|careers?|jobs?|join|hiring|events?|privacy|terms|legal|contact|login|limited partners|podcast|articles?|posts?)\b/;

/** Links that lead to the team page, best first. */
export function teamPages(page: Page): string[] {
  const best = new Map<string, { url: string; score: number }>();
  const here = pageKey(page.url);
  for (const link of page.anchors) {
    const url = sameSite(link.href, page.url);
    if (!url || pageKey(url.href) === here) continue;
    const parts = url.pathname.split("/").filter(Boolean);
    let path: string;
    try {
      path = fold(decodeURIComponent(parts.join(" / "))).replace(/[-_.+]+/g, " ");
    } catch {
      continue;
    }
    const label = link.label.length <= 60 ? fold(link.label) : "";
    if (NOT_TEAM.test(path) || NOT_TEAM.test(label)) continue;
    const lastPart = path.split(" / ").pop() ?? "";
    const words = (text: string) => TEAM_WORDS.find(([re]) => re.test(text))?.[1] ?? 0;
    // Only a short label or a short last part: "Our team grows again" is a headline.
    const byPath = lastPart.split(" ").length <= 4 ? words(lastPart) : 0;
    const byLabel = label.split(" ").length <= 4 ? words(label) : 0;
    if (!byPath && !byLabel) continue;
    const score = Math.max(byPath, byLabel) - Math.max(0, parts.length - 1);
    const key = pageKey(url.href);
    if (score > (best.get(key)?.score ?? 0)) best.set(key, { url: url.href, score });
  }
  return Array.from(best.values()).sort((a, b) => b.score - a.score).map((b) => b.url);
}

/** Websites that are somebody else's page about the fund. */
const NOT_A_FUND_SITE = /(^|\.)(linkedin|facebook|twitter|x|instagram|crunchbase|pitchbook|angel|wellfound|medium|youtube|wikipedia)\.(com|co|org)$/i;

/** The address to start from, or null when there is no website of the fund's own. */
export function siteStart(website: string | null | undefined): string | null {
  const text = String(website ?? "").trim().split(/[\s;,]+/)[0];
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^https?:\/\//i.test(text) && !/^[^/:]+\.[^/:]+:\d/.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!url.hostname.includes(".") || NOT_A_FUND_SITE.test(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// One fund's site

/** At most this many pages of one site a run. */
export const MAX_PAGES_PER_SITE = 6;
const MAX_TEAM_PAGES = 3;
const MAX_OWN_PAGES = 2;
/** Less text than this: an empty shell that a browser would fill in. */
const THIN_PAGE = 200;

export type Fetched = { ok: true; html: string; finalUrl: string } | { ok: false; reason: string };
export type Person = { key: string; name: string };
export type Outcome = { status: LookupStatus; url: string | null; page: string | null; note: string };

export type Evidence = {
  /** The first page was read. */
  siteRead: boolean;
  siteReason: string;
  urls: { url: string; page: string }[];
  /** The page that names them. */
  seenOn: string | null;
  /** They have a page of their own, and it could not be read. */
  ownPageFailed: boolean;
  /** Team pages the site links to: read, and read with people on them. */
  teamLinked: number;
  teamRead: number;
  teamWithPeople: number;
  /** Any page had enough text to read. */
  anyText: boolean;
  cutShort: boolean;
};

/** The outcome of what was read. "Not on the team page" is only said of a site that could be read. */
export function outcomeOf(e: Evidence): Outcome {
  const none = (status: LookupStatus, note: string, page: string | null = null): Outcome => ({ status, url: null, page, note });
  if (!e.siteRead) return none("site_unreadable", e.siteReason);
  const distinct = new Set(e.urls.map((u) => u.url));
  if (distinct.size === 1) return { status: "found", url: e.urls[0].url, page: e.urls[0].page, note: "" };
  if (distinct.size > 1) return none("on_site_no_link", "The site shows more than one LinkedIn link by this name.", e.seenOn);
  const limit = e.cutShort ? " Stopped at the page limit." : "";
  if (e.seenOn) {
    return e.ownPageFailed ? none("site_unreadable", "Named on the site, but their own page could not be read.", e.seenOn) : none("on_site_no_link", limit.trim(), e.seenOn);
  }
  if (!e.anyText) return none("site_unreadable", "The site's pages hold almost no text without a browser.");
  if (e.teamLinked > 0 && e.teamRead === 0 && !e.cutShort) return none("site_unreadable", "The team page could not be read.");
  if (e.teamRead > 0 && e.teamWithPeople === 0) return none("site_unreadable", "The team page names nobody without a browser.");
  return none("not_on_team_page", e.teamRead ? limit.trim() : `No team page found.${limit}`);
}

/**
 * Looks for several people on one fund's site: the first page, the team page(s), then a person's own
 * page. Someone the page limit or the clock left unfinished has no outcome and waits for the next
 * run; the first person always gets one (unless the clock ran out), so every run moves on.
 */
export async function lookupSite(input: {
  website: string;
  people: Person[];
  fetchPage: (url: string) => Promise<Fetched>;
  maxPages?: number;
  outOfTime?: () => boolean;
}): Promise<{ outcomes: Map<string, Outcome>; pages: number }> {
  const maxPages = input.maxPages ?? MAX_PAGES_PER_SITE;
  const outOfTime = input.outOfTime ?? (() => false);
  const outcomes = new Map<string, Outcome>();
  const read = new Set<string>();
  let pages = 0;
  let stopped = false;
  const canRead = () => {
    if (outOfTime()) stopped = true;
    return !stopped && pages < maxPages;
  };
  const get = async (url: string): Promise<{ page: Page } | { reason: string }> => {
    read.add(pageKey(url));
    pages += 1;
    const got = await input.fetchPage(url);
    if (!got.ok) return { reason: got.reason };
    read.add(pageKey(got.finalUrl));
    return { page: readPage(got.html, got.finalUrl) };
  };

  const state = input.people.map((person) => ({ person, urls: [] as Evidence["urls"], seenOn: null as string | null, own: [] as string[], ownFailed: false, ownRead: false, cut: false }));
  const site = { teamLinked: 0, teamRead: 0, teamWithPeople: 0, anyText: false };
  const scan = (page: Page) => {
    if (page.length >= THIN_PAGE) site.anyText = true;
    for (const s of state) {
      const found = findOnPage(page, s.person.name);
      if (found.seen) s.seenOn = s.seenOn ?? page.url;
      s.urls.push(...found.urls.map((url) => ({ url, page: page.url })));
      s.own.push(...found.personPages);
    }
  };
  const finish = (siteRead: boolean, siteReason: string, teamsLeft: boolean) => {
    state.forEach((s, i) => {
      const settled = s.urls.length > 0;
      const unfinished = s.cut || (teamsLeft && !s.seenOn);
      if (siteRead && !settled && (stopped || (unfinished && i > 0))) return;
      outcomes.set(s.person.key, outcomeOf({ siteRead, siteReason, urls: s.urls, seenOn: s.seenOn, ownPageFailed: s.ownFailed && !s.ownRead, ...site, cutShort: unfinished }));
    });
    return { outcomes, pages };
  };

  if (!canRead()) return { outcomes, pages };
  let home = await get(input.website);
  if ("reason" in home) {
    // Some funds answer only with "www".
    const url = new URL(input.website);
    if (!/^www\./i.test(url.hostname) && url.hostname.split(".").length === 2 && canRead()) {
      url.hostname = `www.${url.hostname}`;
      const again = await get(url.href);
      if ("page" in again) home = again;
    }
  }
  if ("reason" in home) return finish(false, home.reason, false);
  scan(home.page);

  const linked = teamPages(home.page);
  site.teamLinked = linked.length;
  const origin = new URL(home.page.url).origin;
  // Nothing in the menu (it is often drawn by script): the two usual addresses.
  const queue = linked.length ? linked : [`${origin}/team`, `${origin}/people`];
  let teamTries = 0;
  while (queue.length && teamTries < MAX_TEAM_PAGES && state.some((s) => !s.seenOn && !s.urls.length) && canRead()) {
    const url = queue.shift()!;
    if (read.has(pageKey(url))) continue;
    teamTries += 1;
    const got = await get(url);
    if (!("page" in got)) continue;
    const people = got.page.marks.some((m) => looksLikeName(m.text) && !inChrome(m.node));
    // A guessed address that shows no people is not a team page.
    if (people || site.teamLinked > 0) site.teamRead += 1;
    if (people) site.teamWithPeople += 1;
    scan(got.page);
    for (const more of teamPages(got.page)) if (!read.has(pageKey(more)) && !queue.some((q) => pageKey(q) === pageKey(more))) queue.push(more);
  }
  const teamsLeft = queue.length > 0 && teamTries < MAX_TEAM_PAGES && pages >= maxPages;

  for (const s of state) {
    if (s.urls.length) continue;
    let tries = 0;
    for (const url of Array.from(new Set(s.own))) {
      if (s.urls.length || tries >= MAX_OWN_PAGES) break;
      if (read.has(pageKey(url))) continue;
      if (!canRead()) {
        s.cut = true;
        break;
      }
      tries += 1;
      const got = await get(url);
      if (!("page" in got)) {
        s.ownFailed = true;
        continue;
      }
      if (got.page.length < THIN_PAGE && !got.page.anchors.length) {
        s.ownFailed = true;
        continue;
      }
      s.ownRead = true;
      const found = findOnPage(got.page, s.person.name, true);
      if (found.seen) s.seenOn = s.seenOn ?? got.page.url;
      s.urls.push(...found.urls.map((u) => ({ url: u, page: got.page.url })));
    }
  }
  return finish(true, "", teamsLeft);
}

// ---------------------------------------------------------------------------
// Whom to look up

export type LookupMessage = QueueMessage & {
  person_key: string;
  first_sent_at?: string | null;
  sent_at?: string | null;
  replied_at?: string | null;
  bounced_at?: string | null;
  unsubscribed_at?: string | null;
  sequence_stopped_at?: string | null;
};

/** One contact's key within a client: the outreach rows' own (they are rebuilt, so their id is not kept). */
export const contactKey = (c: { firm_id: string; person_key: string }) => `${c.firm_id}#${c.person_key}`;

/** Their first email has gone out (since they were last added to Instantly). */
export const wasEmailed = (m: LookupMessage) => Boolean(m.sent_at || sentSincePush(m));

/**
 * The approved, active contacts who haven't been emailed, in the order they will be: those already
 * loaded for the next send, then the campaign's own queue, then each fund's later contacts.
 */
export function lookupQueue<T extends LookupMessage>(messages: T[], isApproved: (m: T) => boolean): T[] {
  const open = messages.filter(
    (m) =>
      m.slot === "active" && isApproved(m) && !wasEmailed(m) && !m.replied_at && !m.bounced_at && !m.unsubscribed_at && !m.sequence_stopped_at && !m.fund_stopped_at,
  );
  const loaded = open.filter((m) => m.pushed_at).sort((a, b) => Date.parse(a.pushed_at!) - Date.parse(b.pushed_at!));
  const next = dripQueue(messages, { delayDays: 0, releasedEarly: true, limit: 0 }).filter((m) => open.includes(m));
  const out = new Map<string, T>();
  for (const m of [...loaded, ...next, ...interleaveByTier(open)]) if (!out.has(contactKey(m))) out.set(contactKey(m), m);
  return Array.from(out.values());
}

export type StoredLookup = { status: string; source: string | null; checked_at: string | null; attempts: number };

export const MAX_ATTEMPTS = 3;
const DAY = 86_400_000;
const RETRY_DAYS: Partial<Record<LookupStatus, number>> = { error: 1, site_unreadable: 7 };
const RETRY_DAYS_DEFAULT = 30;

/**
 * Nothing to do for this contact now: found, handed to the account search, tried often enough, or
 * tried recently (a day after an error, a week for a site that couldn't be read, else 30 days).
 */
export function isFresh(row: StoredLookup | null | undefined, now: number): boolean {
  if (!row) return false;
  if (row.status === "found" || row.status === "pending_account_search" || row.source === "account_search") return true;
  if (row.attempts >= MAX_ATTEMPTS) return true;
  const at = Date.parse(row.checked_at ?? "");
  if (!Number.isFinite(at)) return false;
  return now - at < (RETRY_DAYS[row.status as LookupStatus] ?? RETRY_DAYS_DEFAULT) * DAY;
}

/** One from each client in turn, so one long list doesn't use up the run. */
export function takeInTurn<T>(lists: T[][], limit: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i += 1) {
    for (const list of lists) if (i < list.length && out.length < limit) out.push(list[i]);
  }
  return out;
}

/** A URL the Funds Database already holds for this contact: same fund, same name, and only one. */
export function heldUrl(
  contact: { name: string; email: string },
  records: { name: string; email: string; linkedin: string | null; id: string }[],
): { url: string; id: string } | null {
  const email = contact.email.trim().toLowerCase();
  const named = records.map((r) => ({ ...r, url: normalizeProfileUrl(r.linkedin) })).filter((r): r is typeof r & { url: string } => Boolean(r.url) && sameName(r.name, contact.name));
  const byEmail = named.filter((r) => email && r.email.trim().toLowerCase() === email);
  const pool = byEmail.length ? byEmail : named;
  return new Set(pool.map((r) => r.url)).size === 1 ? { url: pool[0].url, id: pool[0].id } : null;
}
