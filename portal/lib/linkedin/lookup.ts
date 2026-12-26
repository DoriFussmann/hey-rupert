// LinkedIn lookup, the pure part: from a fund's own web pages, the LinkedIn profile of a contact.
//
// The rule, in two tiers. FOUND, by itself, takes both: the address (the /in/ part) spells the person's
// first and last name and could be nobody else's on the pages read, and the link stands on their own
// card or below their name on their own page. NEEDS REVIEW: a link with only one of the two, or whose
// label alone names them; an admin decides. A URL is never guessed or built from a name, and doubt
// never ends in "found": a miss costs one contact, a wrong profile means writing to a stranger.
//
// No network and no database here: lookup-server.ts brings both. Tested in lookup.test.ts.

import { profileIdentifier } from "./core.ts";
import { allNodes, attr, contains, parseHtml, textOf, type HtmlNode } from "./html-tree.ts";
import { dripQueue, sentSincePush, type QueueMessage } from "../outreach/live.ts";
import { interleaveByTier } from "../outreach/mix.ts";
import { MISSES, type LookupStatus } from "./lookup-status.ts";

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

export type NameParts = { first: string; middle: string[]; initials: string[]; last: string; /** "jr", "sr", "ii"…; "" when not written. */ generation: string };
const GENERATIONS = new Set(["jr", "sr", "ii", "iii", "iv"]);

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
  let generation = "";
  while (words.length > 2 && SUFFIXES.has(words[words.length - 1])) {
    if (GENERATIONS.has(words[words.length - 1])) generation = words[words.length - 1];
    words = words.slice(0, -1);
  }
  if (words.length < 2) return null;
  const first = words[0];
  const particle = words.findIndex((w, i) => i > 0 && i < words.length - 1 && PARTICLES.has(w));
  const cut = particle === -1 ? words.length - 1 : particle;
  const last = words.slice(cut).join("");
  const between = words.slice(1, cut);
  if (first.length < 2 || last.length < 2) return null;
  return { first, middle: between.filter((w) => w.length > 1), initials: between.map((w) => w[0]), last, generation };
}

/** Whether two written names are the same person's. In doubt: no. */
export function sameName(a: string, b: string): boolean {
  const x = nameParts(a);
  const y = nameParts(b);
  if (!x || !y || (x.generation && y.generation && x.generation !== y.generation)) return false;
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
const PLACES = new Set("york san francisco los angeles palo alto menlo park london berlin paris boston chicago austin tel aviv hong kong singapore north south east west america united states kingdom europe".split(" "));
/** Texts that are a place and nothing else. Not the ones that are also first names (Paris, Austin, London). */
const PLACE_TEXTS = new Set(["new york", "new york city", "new york ny", "san francisco", "san francisco ca", "los angeles", "los angeles ca", "palo alto", "palo alto ca", "menlo park", "menlo park ca", "boston ma", "chicago il", "london uk", "berlin germany", "tel aviv", "hong kong", "singapore", "united states", "united kingdom", "europe", "north america"]);
/** Words that name nobody: a title, a menu, a link's own words. No places: "Adam West" and "Jack London" are people. */
const PLAIN_WORDS = new Set([
  ...Array.from(NOT_NAMES).filter((w) => !PLACES.has(w)),
  ..."co vp svp evp ceo cfo coo cto cio cmo gp lp md non of the and for at to a an by with from on it is linked linkedin link links icon logo page website site connect follow social visit opens open window tab photo photograph headshot portrait picture image avatar jpg jpeg png webp svg tel mobile fax me find tech ai saas hardware robotics energy infrastructure".split(" "),
]);
/** Headings that may stand between a person's name and their own links on their own page. */
const OWN_HEADINGS = new Set("about me bio biography profile connect contact follow social linkedin find on with links".split(" "));

/** The part of a piece of text that could be the name: "Jane Doe, CFA | Partner" → "Jane Doe". */
const leading = (text: string) => text.split(/\s*[,|•·–—(/:]\s*|\s+-\s+/)[0].trim();

/** The words of a short text; of a long one, its beginning is enough. */
const wordsOf = (text: string) => fold(text.slice(0, 400)).replace(/\S+@\S+|https?:\S+/g, " ").replace(/'s\b/g, " ").split(NOT_LETTERS).filter(Boolean);

/** A title, a place, a menu word or a contact detail: a text that surely names nobody. */
function namesNobody(text: string): boolean {
  const words = wordsOf(text);
  return words.every((w) => w.length === 1 || PLAIN_WORDS.has(w)) || PLACE_TEXTS.has(words.join(" "));
}

/**
 * Whether a short text could be somebody's name, for ruling a link out: "Bob", "bob smith", "Bob
 * Smith Partner" and "Adam West" all count. Only words that surely name nobody don't.
 */
export function couldBeName(text: string): boolean {
  return wordsOf(text).length <= PROSE_WORDS && !namesNobody(text);
}
/** A longer text is a sentence, not a name with a title. */
const PROSE_WORDS = 9;

/** Whether a short text surely reads like a person's name: tells a page with people on it from one without. */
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
 * What a slug says about whose profile it is. "names": it spells first and last name. "other": it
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
  const generation = raw.find((w) => GENERATIONS.has(w)) ?? "";
  if (generation && person.generation && generation !== person.generation) return "other";
  const words = slugWords(raw);
  if (!words.length) return "open";
  const forms = firstNameForms(person.first);
  // Any initial that isn't theirs, wherever it stands: "john-b-smith", "b-john-smith", "john-smith-b".
  if (person.initials.length && words.length > 1 && words.some((w) => w.length === 1 && w !== person.first[0] && !person.initials.includes(w))) return "other";
  const whole = words.join("");
  // "johnbsmith" and "john-brian-smith" are not John A. Smith.
  const form = [...forms].sort((a, b) => b.length - a.length).find((f) => whole.startsWith(f));
  if (form && person.initials.length) {
    const at = whole.indexOf(person.last, form.length);
    if (at > form.length && whole[form.length] !== person.initials[0]) return "other";
  }
  if (spells(words, person, forms)) return generation && !person.generation ? "open" : "names";
  // One word that ends in the last name: what stands before it must fit ("jdoe", not "mdoe").
  if (words.length === 1) {
    if (!whole.endsWith(person.last) || whole === person.last) return "open";
    const before = whole.slice(0, -person.last.length);
    const initials = person.first[0] + person.initials.join("");
    return person.first.startsWith(before) || initials.startsWith(before) || forms.some((f) => before.startsWith(f)) ? "open" : "other";
  }
  const longer = words.filter((w) => w.length >= 3);
  const isFirst = (w: string) => forms.includes(w);
  if (words.includes(person.last)) {
    const rest = words.filter((w) => w !== person.last);
    const fits = rest.some((w) => person.first.startsWith(w) || isFirst(w) || person.middle.includes(w));
    return rest.length && !fits ? "other" : "open";
  }
  // Another last name with the right first name can be a married name; two other names cannot.
  return longer.length >= 2 && !words.some(isFirst) ? "other" : "open";
}

const firstNameForms = (first: string) => [first, ...NICKNAMES.flatMap((g) => g).filter((n) => sameFirstName(n, first))];

/** A slug's words, without LinkedIn's own ending and without letters after a name. */
function slugWords(raw: string[]): string[] {
  return raw
    .map((w, i) => (/\d/.test(w) ? (NUMBERED.test(w) && !(i === raw.length - 1 && raw.length > 2) ? w.replace(/\d+$/, "") : "") : w))
    .filter((w) => w && !SUFFIXES.has(w));
}

/** Parts of a longer last name: "jane-mc-doe" and "jane-de-doe" are not Jane Doe. */
const NAME_JOINTS = new Set([...Array.from(PARTICLES), "mc", "mac", "o", "d", "st", "fitz"]);

/** Whether the words are this name: first and last, at most one middle name between them, and nothing around but a title. */
function spells(words: string[], person: NameParts, forms: string[]): boolean {
  if (words.length === 1) return forms.some((f) => words[0] === f + person.last || words[0] === person.last + f);
  const harmless = (w: string) => w.length === 1 || PLAIN_WORDS.has(w) || person.middle.includes(w);
  // Whole words only: "jan-edoe" is not Jane Doe.
  const run = (from: number, to: number) => words.slice(from, to).join("");
  for (let i = 0; i < words.length; i += 1) {
    if (!words.slice(0, i).every(harmless)) break;
    for (let end = i + 1; end <= words.length; end += 1) {
      // "smith-john".
      if (run(i, end) === person.last && forms.some((f) => [1, 2].some((n) => run(end, end + n) === f && words.slice(end + n).every(harmless)))) return true;
      if (end > i + 2 || !forms.includes(run(i, end))) continue;
      for (let from = end; from <= end + 1; from += 1) {
        if (words.slice(end, from).some((w) => NAME_JOINTS.has(w) && !person.initials.includes(w[0]))) continue;
        for (let to = from + 1; to <= words.length; to += 1) if (run(from, to) === person.last && words.slice(to).every(harmless)) return true;
      }
    }
  }
  return false;
}

/** How a name is written, for telling two people of one name apart: first name, middle initial, generation. */
const writtenAs = (p: Pick<NameParts, "first" | "initials" | "generation">) => `${p.first}|${p.initials[0] ?? ""}|${p.generation}`;

/** The same first and last name, or a first name that shortens to the same, in every way a page writes it: also inside sentences. */
function writings(page: Page, person: NameParts): string[] {
  const forms = firstNameForms(person.first);
  const alike = new Set([...forms, ...forms.flatMap(firstNameForms)]);
  const out = new Set<string>();
  const { words } = page;
  /** Where the last name that starts here ends, or 0. */
  const lastAt = (from: number) => {
    let joined = "";
    for (let to = from; to < words.length && joined.length < person.last.length; to += 1) {
      joined += words[to];
      if (joined === person.last) return to + 1;
    }
    return 0;
  };
  for (let i = 0; i < words.length; i += 1) {
    if (!alike.has(words[i])) continue;
    for (let from = i + 1; from <= i + 3; from += 1) {
      const end = lastAt(from);
      if (!end) {
        // "Jane's profile: Jane Doe" is one name after another, not a middle name.
        const between = words[from] ?? "";
        if (alike.has(between) || (between.length > 1 && PLAIN_WORDS.has(between))) break;
        continue;
      }
      const generation = GENERATIONS.has(words[end] ?? "") ? words[end] : "";
      out.add(writtenAs({ first: words[i], initials: words.slice(i + 1, from).map((w) => w[0]), generation }));
      break;
    }
    // "Smith, John B."
    if (i > 0 && words[i - 1] === person.last && words[i + 1]?.length === 1) out.add(writtenAs({ first: words[i], initials: [words[i + 1]], generation: "" }));
  }
  return Array.from(out);
}

/** Whether the pages may name two people of this first and last name. */
export function hasNamesake(pages: Page[], name: string): boolean {
  const person = nameParts(name);
  if (!person) return false;
  const all = new Set(pages.flatMap((page) => writings(page, person)));
  if (all.size > 1) return true;
  return Array.from(all).some((w) => {
    const [, initial, generation] = w.split("|");
    return Boolean((initial && person.initials.length && initial !== person.initials[0]) || (generation && person.generation && generation !== person.generation));
  });
}

/** The words of an address: letters only, LinkedIn's own ending off. */
function wordsOfSlug(url: string): string[] {
  let slug = url.split("/in/")[1] ?? "";
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Read as it is.
  }
  return slugWords(fold(slug).split(NOT_LETTERS_OR_DIGITS).filter(Boolean));
}

/** Whether an address says which of two namesakes it is: the first name, and the initial or generation, written exactly as ours. */
function settles(url: string, person: NameParts): boolean {
  if (!(person.initials.length || person.generation)) return false;
  const generation = fold(url).split(NOT_LETTERS_OR_DIGITS).find((w) => GENERATIONS.has(w)) ?? "";
  const said = nameParts([...wordsOfSlug(url), generation].join(" "));
  return Boolean(said && said.last === person.last && writtenAs(said) === writtenAs(person));
}

/** Whether a run-together address ("janedoe") also fits another name on the page, divided elsewhere ("Jan Edoe"). */
function fitsAnother(page: Page, slug: string, person: NameParts): boolean {
  const forms = firstNameForms(person.first);
  const { words } = page;
  for (let i = 0; i < words.length; i += 1) {
    if (!slug.startsWith(words[i]) && !slug.endsWith(words[i])) continue;
    const next = words[i + 1]?.length === 1 ? words[i + 2] : words[i + 1];
    // "Edoe" + "Jan", last name first in the address.
    if (next && next + words[i] === slug && !(forms.includes(words[i]) || words[i] === person.last)) return true;
    let joined = words[i];
    for (let n = i + 1; n < words.length && joined.length < slug.length; n += 1) {
      if (words[n].length === 1) continue;
      joined += words[n];
      if (joined === slug && !forms.includes(words[i]) && !person.last.startsWith(words[i])) return true;
    }
  }
  return false;
}

/** Whether an address that spells the person's name can be nobody else's on these pages. */
function onlyTheirs(pages: Page[], url: string, name: string, namesake = hasNamesake(pages, name)): boolean {
  const person = nameParts(name);
  if (!person || (namesake && !settles(url, person))) return false;
  const words = wordsOfSlug(url);
  return words.length !== 1 || !pages.some((page) => fitsAnother(page, words[0], person));
}

// ---------------------------------------------------------------------------
// One page

const INLINE = new Set(["span", "b", "strong", "em", "i", "a", "font", "br", "small", "#text"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const PICTURE_WORDS = /\b(head ?shot|photo(graph)?|portrait|picture|image|profile|avatar|of|icon|logo)\b/gi;
const LINK_WORDS = /\b(linked ?in|profile|page|on|view|visit|see|connect|follow|with|icon|logo|link|to|opens?|in|a|new|tab|window|for)\b|['’]s\b/gi;

type Mark = { node: HtmlNode; text: string };
type Anchor = { node: HtmlNode; href: string; label: string; chrome: boolean };

export type Page = {
  url: string;
  root: HtmlNode;
  title: string;
  /** Every short text that could be a full name, in page order. */
  marks: Mark[];
  /** Every text on the page, and what pictures and labels say, in page order. */
  texts: Mark[];
  pictures: HtmlNode[];
  anchors: Anchor[];
  /** The profile links among the anchors. */
  profiles: (Anchor & { url: string; furniture: boolean })[];
  /** Every word of the page in order, texts, labels and title together. */
  words: string[];
  /** Length of the page's visible text. */
  length: number;
};

const couldBeFullName = (text: string) => Boolean(nameParts(leading(text))) || looksLikeName(text);

const inChrome = (node: HtmlNode) => {
  for (let at: HtmlNode | null = node; at; at = at.parent) if (at.tag === "nav" || at.tag === "footer") return true;
  return false;
};

/** "site-header", "footerWidget", "w-nav"; not "card-header" or "bio-footer", which are parts of a card. */
const FURNITURE = /(^|[-_\s])(header|footer|nav|navbar|navigation|menu|topbar|masthead|banner|contentinfo|colophon|cookies?)([-_\s]|$)/;
const PART_OF_A_CARD = /card|member|person|people|profile|bio|team|staff/;
/** Somebody else's words, or somebody else. */
const OTHER_PEOPLE = /testimonial|quote|related|colleague|similar|(^|[-_\s])more[-_](people|team|members)/;

/** Whether a link stands in a part of the page that is not about the person: the site's own header, menu and footer, a quote, "related people". */
function inFurniture(node: HtmlNode, isFurniture: (node: HtmlNode) => boolean): boolean {
  let inArticle = false;
  for (let at: HtmlNode | null = node; at; at = at.parent) {
    if (at.tag === "nav" || at.tag === "footer" || at.tag === "blockquote" || at.tag === "q") return true;
    if (at.tag === "article" || at.tag === "li") inArticle = true;
    // An article's own <header> holds its heading; any other is the site's.
    if (at.tag === "header") {
      let up = at.parent;
      while (up && up.tag !== "article" && up.tag !== "li") up = up.parent;
      if (!inArticle && !up) return true;
    }
    if (at.tag === "body" || at.tag === "html" || at.tag === "main" || at.tag === "#root" || at.tag === "#text") continue;
    if (isFurniture(at)) return true;
  }
  return false;
}

/** Whether an element's class, id or role says so. Each element is read once, and only the start of a very long class. */
function furnitureReader() {
  const known = new Map<HtmlNode, boolean>();
  return (node: HtmlNode) => {
    let answer = known.get(node);
    if (answer === undefined) {
      answer = [...attr(node, "class").slice(0, 2000).split(/\s+/), attr(node, "id").slice(0, 200), attr(node, "role").slice(0, 200)].some((raw) => {
        const word = raw.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
        return Boolean(word) && (OTHER_PEOPLE.test(word) || (FURNITURE.test(word) && !PART_OF_A_CARD.test(word)));
      });
      known.set(node, answer);
    }
    return answer;
  };
}

/** Read a page once: its possible names and its links. */
export function readPage(html: string, url: string): Page {
  const root = parseHtml(html);
  const nodes = allNodes(root);
  const marks: Mark[] = [];
  const texts: Mark[] = [];
  let title = "";
  let length = 0;
  // A name in one piece of text or a picture's description...
  for (const node of nodes) {
    if (node.tag === "title" && !title) title = textOf(node);
    if (node.tag === "#text") {
      if (node.parent?.tag === "title") continue;
      length += node.text.length;
      texts.push({ node, text: node.text });
      if (node.text.length <= 160 && couldBeFullName(node.text)) marks.push({ node, text: node.text });
      continue;
    }
    const said = node.tag === "img" ? attr(node, "alt") : node.tag === "a" ? "" : attr(node, "aria-label");
    if (said) texts.push({ node, text: said });
    if (node.tag === "img") {
      const alt = said.replace(PICTURE_WORDS, " ").trim();
      if (alt.length <= 80 && couldBeFullName(alt)) marks.push({ node, text: alt });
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
    .slice(0, 3000)
    .map((node) => ({ node, href: attr(node, "href") }))
    .filter((a) => a.href)
    .map(({ node, href }) => {
      const alts = allNodes(node).filter((n) => n.tag === "img").map((n) => attr(n, "alt"));
      const label = [textOf(node), attr(node, "aria-label"), attr(node, "title"), ...alts].filter(Boolean).join(" | ").slice(0, 400);
      return { node, href, label, chrome: inChrome(node) };
    });
  const isFurniture = furnitureReader();
  const profiles = anchors
    .map((a) => ({ ...a, url: normalizeProfileUrl(a.href) }))
    .filter((a): a is Anchor & { url: string } => Boolean(a.url))
    .slice(0, 600)
    .map((a) => ({ ...a, furniture: inFurniture(a.node, isFurniture) }));
  const words = [title, ...texts.map((t) => t.text), ...anchors.map((a) => a.label)].flatMap((t) => fold(t).replace(/'s\b/g, " ").replace(/['‐‑-]/g, "").split(NOT_LETTERS).filter(Boolean));
  return { url, root, title, marks, texts, pictures: nodes.filter((n) => n.tag === "img"), anchors, profiles, words, length };
}

type Sighting = { page: Page; name: string; own: Mark[]; others: Mark[] };

function sight(page: Page, name: string): Sighting {
  const own: Mark[] = [];
  const others: Mark[] = [];
  for (const mark of page.marks) {
    if (textNames(mark.text, name)) own.push(mark);
    else if (couldBeName(mark.text)) others.push(mark);
  }
  return { page, name, own, others };
}

/** The marks inside a node. Marks are in page order, so the first is found by halving. */
function within(area: HtmlNode, marks: Mark[]): Mark[] {
  let low = 0;
  let high = marks.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (marks[mid].node.start < area.start) low = mid + 1;
    else high = mid;
  }
  const out: Mark[] = [];
  for (let i = low; i < marks.length && marks[i].node.start <= area.end; i += 1) out.push(marks[i]);
  return out;
}
const childToward = (area: HtmlNode, node: HtmlNode) => area.children.find((c) => contains(c, node)) ?? null;
const nearest = (marks: Mark[], node: HtmlNode) =>
  marks.reduce<Mark | null>((best, m) => (!best || Math.abs(m.node.start - node.start) < Math.abs(best.node.start - node.start) ? m : best), null);
const headingOf = (node: HtmlNode) => {
  for (let at: HtmlNode | null = node; at; at = at.parent) if (HEADINGS.has(at.tag)) return at;
  return null;
};

/** Whether a text near the link could be about somebody else. Anything short that isn't plainly a title, a place or the person's own name counts. */
function mayNameAnother(mark: Mark, seen: Sighting): boolean {
  const own = seen.own.find((m) => contains(m.node, mark.node));
  const person = nameParts(seen.name)!;
  const theirs = (w: string) => sameFirstName(w, person.first) || person.last.includes(w) || person.first.includes(w) || person.middle.includes(w);
  if (own) {
    // Their name; what follows it in the same text must be a title, not a second name.
    const rest = own.node === mark.node ? mark.text : "";
    return wordsOf(rest).some((w) => w.length > 1 && !PLAIN_WORDS.has(w) && !SUFFIXES.has(w) && !HONORIFICS.has(w) && !theirs(w)) && couldBeName(rest);
  }
  // A picture or a label may repeat only their first name ("Jane's photo").
  if (mark.node.tag !== "#text" && wordsOf(mark.text).every((w) => w.length === 1 || PLAIN_WORDS.has(w) || theirs(w))) return false;
  return couldBeName(mark.text);
}

/** The part of the page that holds both a link and the person's name, and the parts of it each stands in. */
function sharedCard(node: HtmlNode, seen: Sighting) {
  for (let area: HtmlNode | null = node; area; area = area.parent) {
    const own = within(area, seen.own);
    if (!own.length) continue;
    // Bigger than any card: the page itself.
    if (area.end - area.start > 4000) return null;
    const name = nearest(own, node)!.node;
    return { area, name, here: childToward(area, node), there: childToward(area, name) };
  }
  return null;
}
type Card = NonNullable<ReturnType<typeof sharedCard>>;

/** The link's part of the card is a card of its own (a neighbour's, perhaps without a readable name). */
function isAnotherCard(card: Card, link: HtmlNode, seen: Sighting): boolean {
  const { here, there } = card;
  if (!here || !there || here === there || here === link) return false;
  if (within(here, seen.page.texts).some((t) => mayNameAnother(t, seen))) return true;
  // A picture beside the link, not in it: a portrait.
  if (seen.page.pictures.some((p) => contains(here, p) && !contains(link, p))) return true;
  if (here.tag !== there.tag) return false;
  const classes = (n: HtmlNode) => attr(n, "class").split(/\s+/).filter(Boolean);
  const cell = here.tag === "td" || here.tag === "span";
  if (!cell && classes(here).some((c) => classes(there).includes(c))) return true;
  return textOf(here).slice(0, 1000).replace(LINK_WORDS, " ").replace(/\S+@\S+/g, " ").replace(NOT_LETTERS, "").length > 1;
}

const CARD_TEXT = 2500;
const TIGHT_CARD_TEXT = 700;

/**
 * The link stands on this person's card and nobody else could be on it: every other short text there
 * is a title, a place or a contact detail.
 */
function onTheirCard(link: HtmlNode, seen: Sighting, maxText: number): boolean {
  const card = sharedCard(link, seen);
  if (!card || isAnotherCard(card, link, seen)) return false;
  const texts = within(card.area, seen.page.texts);
  if (texts.reduce((sum, t) => sum + t.text.length, 0) > maxText || texts.some((t) => mayNameAnother(t, seen))) return false;
  // Sentences in the link's part and not in the name's could be anybody's (a quote).
  return card.here === card.there || maxText > TIGHT_CARD_TEXT || !card.here || within(card.here, texts).every((t) => wordsOf(t.text).length <= PROSE_WORDS);
}

/** On the person's own page: from their name to the link there is no other name and no new section, and none right after it. */
function belowTheirName(link: HtmlNode, seen: Sighting): boolean {
  const card = sharedCard(link, seen);
  if (!card || isAnotherCard(card, link, seen)) return false;
  const texts = within(card.area, seen.page.texts);
  const [from, to] = [Math.min(card.name.start, link.start), Math.max(card.name.start, link.end)];
  const after = texts.find((t) => t.node.start > link.end);
  return !texts.some((t) => {
    if (t.node.start < from || (t.node.start > to && t !== after)) return false;
    if (mayNameAnother(t, seen)) return true;
    const heading = t.node.start < to && headingOf(t.node);
    return Boolean(heading) && !seen.own.some((m) => contains(heading as HtmlNode, m.node) || contains(m.node, t.node)) && !wordsOf(t.text).every((w) => OWN_HEADINGS.has(w));
  });
}

export type PageFinding = {
  /** The person is named on the page (a heading, a card, a row; not a mention in a paragraph). */
  seen: boolean;
  /** Profile links whose address spells their name, on their card or below their name on their own page. */
  urls: string[];
  /** Links with only one of the two, or a label that names them: for an admin to look at, never taken by themselves. */
  byPlace: string[];
  /** Same-site pages that are this person's own, best first. */
  personPages: string[];
};

/** What one page says about one person. `ownPage`: the page was reached from their name. */
export function findOnPage(page: Page, name: string, ownPage = false): PageFinding {
  const person = nameParts(name);
  if (!person) return { seen: false, urls: [], byPlace: [], personPages: [] };
  const seen = sight(page, name);
  const result = (urls: string[], byPlace: string[]): PageFinding => ({ seen: seen.own.length > 0, urls, byPlace: byPlace.filter((url) => !urls.includes(url)), personPages: personPages(seen, name) });
  // "John A. Smith" and "John B. Smith" on one page, and we only know "John Smith": no way to tell.
  if (seen.own.slice(0, 50).some((m) => !sameName(leading(m.text), leading(seen.own[0].text)) && nameParts(leading(m.text))?.initials.length)) return result([], []);

  // The links that could be theirs. Not the site's own, a quote's or "related people"'s, and not one
  // whose address or label names somebody else.
  const links: (Page["profiles"][number] & { spelled: boolean })[] = [];
  /** Addresses that name them, in the address or the label, wherever they stand. */
  const naming = new Set<string>();
  for (const link of page.profiles) {
    if (link.furniture) continue;
    const says = slugSays(link.url, name);
    if (says === "other") continue;
    // The page may know the middle initial we don't.
    const mark = nearest(seen.own, link.node);
    if (mark && slugSays(link.url, leading(mark.text)) === "other") continue;
    const labels = link.label.split(" | ").map((l) => l.replace(LINK_WORDS, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
    const labelled = labels.some((l) => textNames(l, name));
    const first = (l: string) => wordsOf(l).every((w) => sameFirstName(w, person.first) || PLAIN_WORDS.has(w));
    if (labels.some((l) => couldBeName(l) && !first(l) && !textNames(l, name)) && !within(link.node, seen.own).length) continue;
    if (labelled || (says === "names" && seen.own.length)) naming.add(link.url);
    // Two that name them: no way to tell, however many more there are.
    if (naming.size > 1) return result([], Array.from(naming));
    links.push({ ...link, spelled: says === "names" });
  }
  if (!links.length) return result([], []);

  const isOwn = seen.own.some((m) => headingOf(m.node)?.tag === "h1") || textNames(page.title, name) || ownPage;
  const placed = new Set<string>();
  /** Of `placed`: every place the page names them is on that card, so it is not one Jane Doe's card and another's link. */
  const onOnlyCard = new Set<string>();
  for (const link of links) {
    const card = sharedCard(link.node, seen);
    if (!card || page.profiles.some((l) => l.url !== link.url && contains(card.area, l.node))) continue;
    const slug = fold(link.url);
    const related = (person.first.length > 2 && slug.includes(person.first)) || (person.last.length > 2 && slug.includes(person.last));
    if (!onTheirCard(link.node, seen, related ? CARD_TEXT : TIGHT_CARD_TEXT)) continue;
    placed.add(link.url);
    if (isOwn || within(card.area, seen.own).length === seen.own.length) onOnlyCard.add(link.url);
  }

  // Their own page: its one profile link, when it follows their name with nobody else in between.
  if (!placed.size && isOwn && seen.own.length) {
    const main = page.profiles.filter((l) => !l.furniture);
    const link = links[0];
    if (main.every((l) => l.url === link.url)) {
      const label = link.label.replace(LINK_WORDS, " ");
      const named = couldBeName(label) && !wordsOf(label).every((w) => sameFirstName(w, person.first) || PLAIN_WORDS.has(w));
      if (!named && main.every((l) => belowTheirName(l.node, seen))) {
        placed.add(link.url);
        onOnlyCard.add(link.url);
      }
    }
  }
  const sure = Array.from(onOnlyCard).filter((url) => links.some((l) => l.url === url && l.spelled) && onlyTheirs([page], url, name));
  return result(sure, placed.size ? Array.from(placed) : Array.from(naming));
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
const NOT_A_FUND_SITE = /(^|\.)((facebook|twitter|x|instagram|crunchbase|pitchbook|angel|wellfound|medium|youtube|wikipedia)\.(com|co|org)|linkedin\.[a-z.]+|lnkd\.in|licdn\.com)$/i;

/** Addresses this job never requests, first or after a redirect: LinkedIn above all. */
export const notAFundSite = (host: string) => NOT_A_FUND_SITE.test(host.replace(/\.+$/, ""));

/** The address to start from, or null when there is no website of the fund's own. */
export function siteStart(website: string | null | undefined): string | null {
  const text = String(website ?? "").trim().split(/[\s;,]+/)[0];
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^https?:\/\//i.test(text) && !/^[^/:]+\.[^/:]+:\d/.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!url.hostname.includes(".") || notAFundSite(url.hostname)) return null;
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

export type Fetched = { ok: true; html: string; finalUrl: string } | { ok: false; reason: string; /** The site turned the reader away: nothing more is asked of it this run. */ refused?: boolean };
export type Person = { key: string; name: string };
export type Outcome = { status: LookupStatus; url: string | null; /** For "needs_review": the link to look at. Never in `url`. */ candidate: string | null; page: string | null; note: string };

export type Evidence = {
  /** The first page was read. */
  siteRead: boolean;
  siteReason: string;
  /** Links that spell their name and stand by it. */
  urls: { url: string; page: string }[];
  /** Links with only one of the two. */
  candidates: { url: string; page: string }[];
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
  /** The site turned the reader away before its team pages were all read. */
  refused: boolean;
  /** A link stood by their name, and other pages show it is not theirs alone. */
  shared: boolean;
};

/** The outcome of what was read. "Not on the team page" is only said of a site that could be read. */
export function outcomeOf(e: Evidence): Outcome {
  const none = (status: LookupStatus, note: string, page: string | null = null): Outcome => ({ status, url: null, candidate: null, page, note });
  if (!e.siteRead) return none("site_unreadable", e.siteReason);
  const distinct = new Set(e.urls.map((u) => u.url));
  if (distinct.size === 1) return { status: "found", url: e.urls[0].url, candidate: null, page: e.urls[0].page, note: "" };
  if (distinct.size > 1) return none("on_site_no_link", "The site shows more than one LinkedIn link by this name.", e.seenOn);
  const possible = new Set(e.candidates.map((u) => u.url));
  if (possible.size === 1) return { status: "needs_review", url: null, candidate: e.candidates[0].url, page: e.candidates[0].page, note: "" };
  if (possible.size > 1) return none("on_site_no_link", "More than one LinkedIn link could be theirs.", e.seenOn);
  if (e.shared) return none("on_site_no_link", "The only link by their name also stands elsewhere on the site.", e.seenOn);
  const limit = e.cutShort ? " Stopped at the page limit." : "";
  if (e.seenOn) {
    return e.ownPageFailed ? none("site_unreadable", "Named on the site, but their own page could not be read.", e.seenOn) : none("on_site_no_link", limit.trim(), e.seenOn);
  }
  if (!e.anyText) return none("site_unreadable", "The site's pages hold almost no text without a browser.");
  if (e.refused) return none("site_unreadable", "The site turned the reader away before the team was read.");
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
  type Got = { page: Page } | { reason: string };
  /** Every address asked for or arrived at, with what came of it. */
  const read = new Map<string, Got>();
  let pages = 0;
  let stopped = false;
  /** The site turned us away: final for this run. */
  let refused = false;
  const canRead = () => {
    if (outOfTime()) stopped = true;
    return !stopped && !refused && pages < maxPages;
  };
  const get = async (url: string): Promise<Got> => {
    pages += 1;
    const answer = await input.fetchPage(url);
    if (!answer.ok && answer.refused) refused = true;
    // Two addresses can lead to one page.
    const known = answer.ok ? read.get(pageKey(answer.finalUrl)) : undefined;
    const got: Got = !answer.ok ? { reason: answer.reason } : known && "page" in known ? known : { page: readPage(answer.html, answer.finalUrl) };
    read.set(pageKey(url), got);
    if ("page" in got) read.set(pageKey(got.page.url), got);
    return got;
  };

  const state = input.people.map((person) => ({ person, urls: [] as Evidence["urls"], candidates: [] as Evidence["candidates"], seenOn: null as string | null, own: new Map<string, boolean>(), ownPages: new Map<Page, boolean>(), onTeam: false, ownFailed: false, cut: false }));
  type State = (typeof state)[number];
  const site = { teamLinked: 0, teamRead: 0, teamWithPeople: 0, anyText: false };
  /** The home and team pages: about everybody, whoever's link led there. */
  const common = new Set<Page>();
  const look = (s: State, page: Page, ownPage: boolean) => {
    const found = findOnPage(page, s.person.name, ownPage);
    if (found.seen) s.seenOn = s.seenOn ?? page.url;
    s.urls.push(...found.urls.map((url) => ({ url, page: page.url })));
    s.candidates.push(...found.byPlace.map((url) => ({ url, page: page.url })));
    return found;
  };
  const scan = (page: Page, isHome: boolean) => {
    if (common.has(page)) return;
    common.add(page);
    if (page.length >= THIN_PAGE) site.anyText = true;
    for (const s of state) {
      const found = look(s, page, false);
      if (found.seen && !isHome) s.onTeam = true;
      // Whether a page of the team, not only the first page, calls it theirs.
      for (const url of found.personPages) s.own.set(url, s.own.get(url) || !isHome);
    }
  };
  let first: Page | null = null;
  /**
   * The first page may name a namesake (a founder the fund backed). Where the site has a team page, a
   * link counts only from there, or from a page of their own that it leads to.
   */
  const fromTeam = (s: State, url: string) =>
    s.urls.some((u) => {
      if (u.url !== url) return false;
      if (site.teamLinked === 0 && site.teamWithPeople === 0) return true;
      const own = Array.from(s.ownPages.entries()).find(([page]) => page.url === u.page);
      return own ? own[1] : u.page !== first?.url;
    });

  /**
   * One that is in the site's header on any page, or also by somebody else's name, is nobody's. A link
   * only its place ties to them must moreover be by their name wherever it stands (their own page aside).
   */
  const isShared = (s: State, url: string, byPlace: boolean, all: Page[]) => {
    if (state.some((o) => o !== s && !sameName(o.person.name, s.person.name) && [...o.urls, ...(byPlace ? o.candidates : [])].some((u) => u.url === url))) return true;
    return all.some((page) => {
      const places = page.profiles.filter((l) => l.url === url);
      if (!places.length) return false;
      if (places.some((l) => l.furniture)) return true;
      if (!byPlace || s.ownPages.has(page)) return false;
      const found = findOnPage(page, s.person.name);
      return !found.urls.includes(url) && !found.byPlace.includes(url);
    });
  };
  const finish = (siteRead: boolean, siteReason: string, teamsLeft: boolean, refusedEarly = false) => {
    const all = Array.from(new Set(Array.from(read.values()).flatMap((got) => ("page" in got ? [got.page] : []))));
    const kept = state.map((s) => {
      // Somebody of the same name on any page: an address that doesn't say which of them is for an admin.
      const namesake = s.urls.length > 0 && hasNamesake(all, s.person.name);
      const sure = (url: string) => fromTeam(s, url) && onlyTheirs(all, url, s.person.name, namesake);
      return {
        urls: s.urls.filter((u) => sure(u.url) && !isShared(s, u.url, false, all)),
        candidates: [...s.urls.filter((u) => !sure(u.url)), ...s.candidates].filter((u) => !isShared(s, u.url, true, all)),
      };
    });
    state.forEach((s, i) => {
      const any = s.urls.length + s.candidates.length;
      const unfinished = s.cut || (teamsLeft && !s.seenOn);
      if (siteRead && !any && (stopped || (unfinished && i > 0))) return;
      outcomes.set(
        s.person.key,
        outcomeOf({ siteRead, siteReason, ...kept[i], seenOn: s.seenOn, ownPageFailed: s.ownFailed && !s.ownPages.size, ...site, cutShort: unfinished, refused: refusedEarly, shared: any > kept[i].urls.length + kept[i].candidates.length }),
      );
    });
    return { outcomes, pages };
  };

  if (!canRead()) return { outcomes, pages };
  let home = await get(input.website);
  if ("reason" in home) {
    // Some funds answer only with "www". Not after a refusal: canRead() is false then.
    const url = new URL(input.website);
    if (!/^www\./i.test(url.hostname) && url.hostname.split(".").length === 2 && canRead()) {
      url.hostname = `www.${url.hostname}`;
      const again = await get(url.href);
      if ("page" in again) home = again;
    }
  }
  if ("reason" in home) return finish(false, home.reason, false);
  first = home.page;
  scan(home.page, true);

  const linked = teamPages(home.page);
  site.teamLinked = linked.length;
  const origin = new URL(home.page.url).origin;
  // Nothing in the menu (it is often drawn by script): the two usual addresses.
  const queue = linked.length ? linked : [`${origin}/team`, `${origin}/people`];
  let teamTries = 0;
  while (queue.length && teamTries < MAX_TEAM_PAGES && state.some((s) => !s.onTeam) && canRead()) {
    const url = queue.shift()!;
    if (read.has(pageKey(url))) continue;
    teamTries += 1;
    const got = await get(url);
    if (!("page" in got) || common.has(got.page)) continue;
    const people = got.page.marks.some((m) => looksLikeName(m.text) && !inChrome(m.node));
    // A guessed address that shows no people is not a team page.
    if (people || site.teamLinked > 0) site.teamRead += 1;
    if (people) site.teamWithPeople += 1;
    scan(got.page, false);
    for (const more of teamPages(got.page)) if (!read.has(pageKey(more)) && !queue.some((q) => pageKey(q) === pageKey(more))) queue.push(more);
  }
  const teamsLeft = queue.length > 0 && teamTries < MAX_TEAM_PAGES && pages >= maxPages;
  const refusedEarly = refused;

  for (const s of state) {
    const done = () => s.urls.some((u) => fromTeam(s, u.url));
    if (done()) continue;
    let tries = 0;
    // The pages the team page leads to first.
    for (const [url, team] of Array.from(s.own.entries()).sort((a, b) => Number(b[1]) - Number(a[1]))) {
      if (done() || tries >= MAX_OWN_PAGES) break;
      // A page already read (for the same person at another client, say) is used again, not asked for again.
      let got = read.get(pageKey(url));
      if (got && "page" in got && common.has(got.page)) continue;
      if (!got) {
        if (!canRead()) {
          if (refused) s.ownFailed = true;
          else s.cut = true;
          break;
        }
        got = await get(url);
      }
      tries += 1;
      if (!("page" in got) || (got.page.length < THIN_PAGE && !got.page.anchors.length)) {
        s.ownFailed = true;
        continue;
      }
      // Their link led back to a page about everybody.
      if (common.has(got.page)) continue;
      s.ownPages.set(got.page, s.ownPages.get(got.page) || team);
      look(s, got.page, true);
    }
  }
  return finish(true, "", teamsLeft, refusedEarly);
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

/** Only a miss is this job's to try again: never a profile found, one to review, or an admin's "Not them". */
const canRetry = (status: string) => (MISSES as string[]).includes(status);

/**
 * How the job may write a contact's result, from the row it read when the run began. A new contact:
 * only if there is still no row. A miss: only if the row is still as it was read. Anything else: not
 * at all. An admin's decision made meanwhile always stands.
 */
export function writeRule(before: { status: string; updated_at: string } | null): { kind: "insert" } | { kind: "update"; where: { status: string; updated_at: string } } | { kind: "skip" } {
  if (!before) return { kind: "insert" };
  return canRetry(before.status) ? { kind: "update", where: { status: before.status, updated_at: before.updated_at } } : { kind: "skip" };
}

export const MAX_ATTEMPTS = 3;
const DAY = 86_400_000;
const RETRY_DAYS: Partial<Record<LookupStatus, number>> = { error: 1, site_unreadable: 7 };
const RETRY_DAYS_DEFAULT = 30;

/**
 * Nothing to do for this contact now: found, waiting for an admin's look, marked "not them", handed to the account search, tried often enough, or
 * tried recently (a day after an error, a week for a site that couldn't be read, else 30 days).
 */
export function isFresh(row: StoredLookup | null | undefined, now: number): boolean {
  if (!row) return false;
  if (!canRetry(row.status) || row.source === "account_search") return true;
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
