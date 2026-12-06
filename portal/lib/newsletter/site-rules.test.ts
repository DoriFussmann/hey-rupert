import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SITE_RULES,
  badSiteLinks,
  collapse,
  hasAsOfDate,
  internalLinkSlug,
  isPlainWords,
  sentenceCount,
  siteRuleChecks,
  siteRuleProblems,
  siteRuleWarnings,
  unsafeMarkup,
  yamlUnsafeValue,
  type SiteRuleArticle,
} from "./site-rules.ts";

const WTS = "As of December 2026, the median seed round was $3.1M, per Carta. Of the funds in Rupert's database that invest at seed, most are in the U.S. and Europe.";

/** An article that meets every rule; each test breaks one thing. */
function good(over: Partial<SiteRuleArticle> = {}): SiteRuleArticle {
  return {
    title: "T".repeat(57),
    description: "D".repeat(150),
    slug: "how-seed-founders-read-fund-data",
    short_answer: `Raise from funds that invest at your stage. ${"Most seed funds now ask for proof before a first meeting, so send it first. ".repeat(3)}`.trim(),
    body_md: "## Why does stage matter?\n\nBody text with a [source](https://example.com/a).",
    faqs: [
      { question: "Q1?", answer: "A1." },
      { question: "Q2?", answer: "A2." },
      { question: "Q3?", answer: "A3." },
    ],
    key_takeaways: ["One.", "Two.", "Three."],
    where_things_stand: WTS,
    tags: ["fundraising", "seed", "vc", "investors"],
    keywords: ["seed funds"],
    target_keyword: "seed funds by stage",
    internal_links: [{ url: "https://www.heyrupert.com/articles/how-to-find-investors/", anchor: "How to find investors" }],
    external_links: [{ label: "Carta", url: "https://carta.com/data" }],
    ...over,
  };
}

const only = (over: Partial<SiteRuleArticle>) => siteRuleProblems(good(over));

test("a letter that meets every rule has no problems, and every rule shows as passing", () => {
  assert.deepEqual(siteRuleProblems(good()), []);
  const checks = siteRuleChecks(good());
  assert.equal(checks.length, 12);
  assert.ok(checks.every((c) => c.problems.length === 0));
  assert.deepEqual(siteRuleWarnings(good()), []);
  assert.deepEqual(siteRuleProblems(null), ["There is no article yet. Write the draft first."]);
});

test("title: 55 to 60 characters inclusive, counted after trimming", () => {
  assert.deepEqual(only({ title: "T".repeat(54) }), ["The title is 54 characters; the site needs 55 to 60."]);
  assert.deepEqual(only({ title: "T".repeat(55) }), []);
  assert.deepEqual(only({ title: "T".repeat(60) }), []);
  assert.deepEqual(only({ title: "T".repeat(61) }), ["The title is 61 characters; the site needs 55 to 60."]);
  assert.deepEqual(only({ title: `  ${"T".repeat(57)}  ` }), []);
  assert.deepEqual(only({ title: "T".repeat(48) }), ["The title is 48 characters; the site needs 55 to 60."]);
  assert.deepEqual(only({ title: "" }), ["The article needs a title (55 to 60 characters)."]);
});

test("description: 140 to 160 characters inclusive", () => {
  assert.deepEqual(only({ description: "D".repeat(139) }), ["The description is 139 characters; the site needs 140 to 160."]);
  assert.deepEqual(only({ description: "D".repeat(140) }), []);
  assert.deepEqual(only({ description: "D".repeat(160) }), []);
  assert.deepEqual(only({ description: "D".repeat(161) }), ["The description is 161 characters; the site needs 140 to 160."]);
  assert.deepEqual(only({ description: " " }), ["The article needs a description (140 to 160 characters)."]);
});

test("tags: 4 to 6", () => {
  assert.deepEqual(only({ tags: ["a", "b", "c"] }), ["The article has 3 tags; the site needs 4 to 6."]);
  assert.deepEqual(only({ tags: ["a", "b", "c", "d"] }), []);
  assert.deepEqual(only({ tags: ["a", "b", "c", "d", "e", "f"] }), []);
  assert.deepEqual(only({ tags: ["a", "b", "c", "d", "e", "f", "g"] }), ["The article has 7 tags; the site needs 4 to 6."]);
  assert.deepEqual(only({ tags: ["a", "b", "c", " "] }), ["The article has 3 tags; the site needs 4 to 6."], "an empty tag does not count");
  assert.deepEqual(only({ tags: ["a"] }), ["The article has 1 tag; the site needs 4 to 6."]);
});

test("slug: lowercase letters, digits and single hyphens", () => {
  assert.deepEqual(only({ slug: "" }), ["The article needs a slug."]);
  for (const slug of ["Has-Capitals", "two--hyphens", "-leading", "trailing-", "under_score", "with space", "accént"]) {
    assert.deepEqual(only({ slug }), ["The slug can only have lowercase letters, numbers and single hyphens."], slug);
  }
  assert.deepEqual(only({ slug: "seed-2026-funds" }), []);
});

test("Short Answer and body must be there", () => {
  assert.deepEqual(only({ short_answer: "  " }), ["The Short Answer is empty."]);
  assert.deepEqual(only({ body_md: "" }), ["The article body is empty."]);
});

test("the body must not have the sections Night Ventures adds", () => {
  assert.deepEqual(only({ body_md: "Intro.\n\n## The Short Answer\n\nText." }), ['The body has its own "The Short Answer" heading. Take it out: Night Ventures adds that section.']);
  assert.deepEqual(only({ body_md: "Intro.\n\n### key takeaways\n\n- One" }), ['The body has its own "Key Takeaways" heading. Take it out: Night Ventures adds that section.']);
  assert.deepEqual(only({ body_md: "Intro.\n\n## Where Things Stand:\n\nText." }), ['The body has its own "Where Things Stand" heading. Take it out: Night Ventures adds that section.']);
  assert.deepEqual(only({ body_md: "Intro.\n\nWhere Things Stand\n---\n\nText." }), ['The body has its own "Where Things Stand" heading. Take it out: Night Ventures adds that section.'], "an underlined heading too");
  assert.deepEqual(only({ body_md: "## Where things stand for seed founders\n\nThe Short Answer is above.\n\n```\n## Key Takeaways\n```" }), [], "other headings, plain text and code are fine");
});

test("Where Things Stand: present, 2 to 4 sentences, at most 600 characters, dated with As of <Month Year>", () => {
  assert.deepEqual(only({ where_things_stand: "" }), ["Where Things Stand is empty. Write 2 to 4 sentences on where things stand as of today."]);
  assert.deepEqual(only({ where_things_stand: undefined }), ["Where Things Stand is empty. Write 2 to 4 sentences on where things stand as of today."], "a draft made before it existed");
  assert.deepEqual(only({ where_things_stand: "As of December 2026, seed rounds are larger." }), ["Where Things Stand has 1 sentence; the site needs 2 to 4."]);
  assert.deepEqual(only({ where_things_stand: "As of December 2026, one. Two. Three. Four." }), []);
  assert.deepEqual(only({ where_things_stand: "As of December 2026, one. Two. Three. Four. Five." }), ["Where Things Stand has 5 sentences; the site needs 2 to 4."]);
  assert.deepEqual(only({ where_things_stand: "Seed rounds are larger. Funds ask for more proof." }), [
    'Where Things Stand should say "As of <Month Year>" (for example "As of December 2026, ..."), so it still reads correctly later.',
  ]);
  const long = `As of December 2026, ${"x".repeat(560)}. Second sentence here.`;
  assert.ok(long.length > SITE_RULES.where_things_stand.max);
  assert.deepEqual(only({ where_things_stand: long }), [`Where Things Stand is ${long.length} characters; keep it to 600.`]);
});

test("sentences and dates are read sensibly", () => {
  assert.equal(sentenceCount(WTS), 2, "$3.1M and U.S. are not sentence ends");
  assert.equal(sentenceCount("One sentence without a stop"), 1);
  assert.equal(sentenceCount(""), 0);
  assert.equal(sentenceCount('He said "go." Then he left.'), 2);
  assert.equal(sentenceCount("Is it? Yes. 40 funds said so."), 3);
  assert.ok(hasAsOfDate("As of December 2026, x"));
  assert.ok(hasAsOfDate("Seed rounds, as of early March 2027, are larger."));
  assert.ok(hasAsOfDate("As of mid-June 2027, x"));
  assert.ok(!hasAsOfDate("As of today, x"));
  assert.ok(!hasAsOfDate("In December 2026, x"));
  assert.ok(!hasAsOfDate("As of Dec 2026, x"));
});

test("Key Takeaways and FAQs: 3 to 5 each, none empty", () => {
  assert.deepEqual(only({ key_takeaways: ["One.", "Two."] }), ["The article has 2 Key Takeaways; the site needs 3 to 5."]);
  assert.deepEqual(only({ key_takeaways: ["1", "2", "3", "4", "5"] }), []);
  assert.deepEqual(only({ key_takeaways: ["1", "2", "3", "4", "5", "6"] }), ["The article has 6 Key Takeaways; the site needs 3 to 5."]);
  assert.deepEqual(only({ key_takeaways: ["1", "2", "3", ""] }), ["A Key Takeaway is empty. Fill it in or remove it."]);
  assert.deepEqual(only({ key_takeaways: [] }), ["The article has 0 Key Takeaways; the site needs 3 to 5."]);
  const faq = { question: "Q?", answer: "A." };
  assert.deepEqual(only({ faqs: [faq, faq] }), ["The article has 2 FAQs; the site needs 3 to 5 (3 to 4 reads best)."]);
  assert.deepEqual(only({ faqs: [faq, faq, faq, faq, faq] }), [], "5 passes");
  assert.deepEqual(siteRuleWarnings(good({ faqs: [faq, faq, faq, faq, faq] })), ["The article has 5 FAQs. Night Ventures advises 2 to 4: consider removing one."], "but is a warning");
  assert.deepEqual(siteRuleWarnings(good({ faqs: [faq, faq, faq, faq] })), []);
  assert.deepEqual(only({ faqs: [faq, faq, faq, faq, faq, faq] }), ["The article has 6 FAQs; the site needs 3 to 5 (3 to 4 reads best)."]);
  assert.deepEqual(only({ faqs: [faq, faq, { question: "Q?", answer: "" }] }), ["FAQ 3 needs a question and an answer."]);
});

test("internal links only to heyrupert.com articles; external links http(s) with a label", () => {
  assert.equal(internalLinkSlug("https://www.heyrupert.com/articles/how-to-find-investors/"), "how-to-find-investors");
  assert.equal(internalLinkSlug("https://heyrupert.com/articles/how-to-find-investors"), "how-to-find-investors");
  for (const url of [
    "http://www.heyrupert.com/articles/x/",
    "https://www.heyrupert.com/letters/x/",
    "https://www.heyrupert.com/articles/x/?utm=1",
    "https://www.heyrupert.com/articles/x/#top",
    "https://www.heyrupert.com/articles/x/y/",
    "https://evil.com/articles/x/",
    "https://www.heyrupert.com.evil.com/articles/x/",
    "/articles/x/",
  ]) {
    assert.equal(internalLinkSlug(url), null, url);
    assert.deepEqual(only({ internal_links: [{ url, anchor: "X" }] }), ["Internal link 1 must be a heyrupert.com article address, like https://www.heyrupert.com/articles/<slug>/."], url);
  }
  assert.deepEqual(only({ internal_links: [{ url: "https://www.heyrupert.com/articles/x/", anchor: "" }] }), ["Internal link 1 needs anchor text."]);
  assert.deepEqual(only({ external_links: [{ label: "X", url: "javascript:alert(1)" }] }), [
    "External link 1 must start with http:// or https://.",
    'The address of external link 1 has a script or data address ("javascript:", "vbscript:" or "data:"). Take it out.',
  ]);
  assert.deepEqual(only({ external_links: [{ label: "", url: "https://x.com" }] }), ["External link 1 needs a label."]);
});

test("no raw HTML, entities or script addresses in any field", () => {
  const html = (label: string, snippet: string) => `The ${label} has "${snippet}": a "<" right before a letter, "/" or "!" reads as raw HTML. Write it another way (for example "under" or "less than").`;
  assert.deepEqual(only({ body_md: "Intro.\n\n<div>Boxed</div>" }), [html("body", "<div>Boxed</")]);
  assert.deepEqual(only({ title: `<b>${"T".repeat(50)}</b>` }), [html("title", `<b>${"T".repeat(9)}`)]);
  assert.deepEqual(only({ key_takeaways: ["One.", "Two.", "<iframe src=x>"] }), [html("Key Takeaway 3", "<iframe src=")]);
  assert.ok(only({ body_md: "Click [here](javascript:void(0))." }).includes('The body has a script or data address ("javascript:", "vbscript:" or "data:"). Take it out.'));
  assert.deepEqual(only({ body_md: "Funds with <5 contacts, rounds < $2M, and a > b are fine." }), [], "a < before a digit, a space or $ is text");
});

// ---------------------------------------------------------------------------
// Night Ventures' importer (the-night-ventures src/pages/tools/articles/letterImport.js):
// each of these passed the portal's earlier rules and was refused by parseLetterPayload,
// which uses up the single-use link. Each must now be a problem before the push.

test("tags and keywords must be plain words", () => {
  for (const bad of ["founder's guide", "Q&A", "2026", "AI/ML funding", "seed.", "true", "1e3", "-seed", "seed!", "c++"]) {
    assert.ok(!isPlainWords(bad), bad);
    assert.ok(only({ tags: ["a", "b", "c", bad] }).some((p) => p.startsWith("Tags must be plain words") && p.includes(`"${bad}"`)), `tag ${bad}`);
    assert.ok(only({ keywords: [bad] }).some((p) => p.startsWith("Keywords must be plain words")), `keyword ${bad}`);
  }
  for (const fine of ["seed funds", "series-a", "ai funding 2026", "café", "b2b saas"]) assert.ok(isPlainWords(fine), fine);
});

test("raw '<' before a letter, '/' or '!' anywhere is refused; '<5' and '< $2M' are not", () => {
  for (const value of ["Funds with <Series A capacity", "<!-- note -->", "a </p> b", "x <!DOCTYPE"]) {
    assert.ok(only({ body_md: value }).some((p) => p.includes("reads as raw HTML") || p.includes("section marker")), value);
  }
  assert.ok(only({ short_answer: `${good().short_answer} Funds with <Series A capacity.` }).some((p) => p.startsWith("The Short Answer has")));
  assert.equal(unsafeMarkup("Under <5 funds"), "");
  assert.equal(unsafeMarkup("Rounds < $2M"), "");
});

test("HTML entities that can hide a scheme or tag are refused", () => {
  for (const value of ["It&#39;s", "a&#x3a;b", "javascript&colon;x", "a&Tab;b", "a&NewLine;b"]) {
    assert.ok(only({ body_md: value }).some((p) => p.includes("HTML entity") || p.includes("script or data")), value);
  }
  assert.equal(unsafeMarkup("Q&A and R&D"), "", "a plain & is text");
});

test("javascript: and vbscript: with gaps, and data: before a media type, are refused", () => {
  for (const value of ["java script:alert(1)", "JaVaScRiPt :x", "vb\tscript:x", "j\u0000avascript:x", "data:text/html,x", "d a t a : image/png"]) {
    assert.ok(only({ body_md: value }).some((p) => p.includes("script or data address") || p.includes("control character")), JSON.stringify(value));
  }
  assert.equal(unsafeMarkup("big data: the trend"), "", "data: before plain words is text");
  assert.equal(unsafeMarkup("subscript: x"), "", "a word ending in script is not javascript:");
});

test("markdown link targets that are not http(s) are refused, mailto: included", () => {
  for (const value of ["[mail](mailto:a@b.com)", "[x](ftp://x.com)", "![img](file:///etc/passwd)", "[x](//evil.com/x)", "[ref]: tel:123"]) {
    assert.ok(only({ body_md: value }).some((p) => p.includes("not an http or https address")), value);
  }
  assert.ok(only({ faqs: [...good().faqs.slice(0, 2), { question: "Q?", answer: "[mail](mailto:a@b.com)" }] }).some((p) => p.startsWith("The answer of FAQ 3 links to")));
});

test("section markers are refused anywhere", () => {
  for (const value of ["WHERE-THINGS-STAND", "where-things-stand", "<!-- CMS-INTERNAL:START -->", "<!--x:end-->", "NOTE:START", "TOC:END"]) {
    assert.ok(only({ body_md: `Text ${value} text.` }).some((p) => p.includes("section marker")), value);
  }
  assert.ok(!only({ body_md: "Text note:start text." }).some((p) => p.includes("section marker")), "lower-case NAME:START alone is text");
});

test("line breaks and control characters in single-line fields are refused", () => {
  const breaks = ["a\nb", "a\rb", "a b", "a b", "a\u0085b", "a\tb", "a\u0007b"];
  for (const br of breaks) {
    const sample = (field: string) => only(field === "title" ? { title: `${"T".repeat(28)}${br}${"T".repeat(27)}` } : field === "description" ? { description: `${"D".repeat(70)}${br}${"D".repeat(70)}` } : {});
    assert.ok(sample("title").includes("The title has a line break or a hidden control character. Keep it on one line."), `title ${JSON.stringify(br)}`);
    assert.ok(sample("description").includes("The description has a line break or a hidden control character. Keep it on one line."), `description ${JSON.stringify(br)}`);
  }
  const expect = (over: Partial<SiteRuleArticle>, label: string) => assert.ok(only(over).includes(`The ${label} has a line break or a hidden control character. Keep it on one line.`), label);
  expect({ slug: "a\nb" }, "slug");
  expect({ target_keyword: "seed\nfunds" }, "target keyword");
  expect({ tags: ["a", "b", "c", "d\ne"] }, "tag 4");
  expect({ keywords: ["seed funds"] }, "keyword 1");
  expect({ key_takeaways: ["One.", "Two.", "Three\nfour."] }, "Key Takeaway 3");
  expect({ faqs: [...good().faqs.slice(0, 2), { question: "Q\n?", answer: "A." }] }, "question of FAQ 3");
  expect({ internal_links: [{ url: "https://www.heyrupert.com/articles/how-to-find-investors/", anchor: "How to\nfind" }] }, "anchor of internal link 1");
  expect({ external_links: [{ label: "Car\nta", url: "https://carta.com/data" }] }, "label of external link 1");
  // Multi-line fields take line breaks and tabs, but not other control characters.
  assert.deepEqual(only({ body_md: "Para one.\r\n\r\nPara\ttwo." }), []);
  assert.ok(only({ body_md: "a\u0007b" }).includes("The body has a hidden control character. Retype the text around it."));
  assert.ok(only({ where_things_stand: `${WTS} ` }).includes("The Where Things Stand has a hidden control character. Retype the text around it."));
});

test("link addresses over 2,000 characters are refused", () => {
  const long = `https://carta.com/${"x".repeat(2000)}`;
  assert.ok(only({ external_links: [{ label: "Carta", url: long }] }).includes(`External link 1 is ${long.length} characters long; the limit is 2000.`));
  assert.deepEqual(only({ external_links: [{ label: "Carta", url: `https://carta.com/${"x".repeat(1982)}` }] }), [], "2,000 exactly passes");
});

test("values YAML would not read back as text are refused (Night Ventures blocks publishing on them)", () => {
  for (const v of ["- a list", "'quoted", "~", "y", "123", "1e3", "=x"]) assert.ok(yamlUnsafeValue(v), v);
  for (const v of ["Seed: a guide", "plain words", "2026-12-05 notes", "", "true"]) assert.ok(!yamlUnsafeValue(v), v);
  assert.ok(only({ title: `- ${"T".repeat(55)}` }).some((p) => p.startsWith("The title would not be read as text")));
  assert.ok(only({ faqs: [...good().faqs.slice(0, 2), { question: "Q?", answer: "42" }] }).some((p) => p.startsWith("FAQ 3 would not be read as text")));
  assert.ok(only({ external_links: [{ label: "~", url: "https://carta.com/data" }] }).some((p) => p.startsWith("External link 1's label would not be read")));
});

test("an H1 in the body, Short Answer or Where Things Stand blocks", () => {
  for (const body of ["# Heading\n\nText.", "Intro.\n\n#\n\nText.", "Big Heading\n===\n\nText.", "Text <h1>x</h1>"]) {
    assert.ok(only({ body_md: body }).some((p) => p.startsWith("The body has a top-level heading")), body);
  }
  assert.deepEqual(only({ body_md: "## Fine\n\n```\n# in code\n```\n\n#hashtag" }), [], "code and #hashtags are not headings");
  assert.ok(only({ where_things_stand: `# ${WTS}` }).some((p) => p.startsWith("The Where Things Stand has a top-level heading")));
});

test("links to heyrupert.com in the text: full article addresses only, checked against the site's list when it is known", () => {
  const slugs = new Set(["how-to-find-investors", "pre-seed-funding"]);
  assert.deepEqual(badSiteLinks("[a](/articles/pre-seed-funding/) [b](https://heyrupert.com/articles/pre-seed-funding/) [c](https://www.heyrupert.com/articles/pre-seed-funding) [d](https://www.heyrupert.com/pricing/) [e](https://www.heyrupert.com/articles/pre-seed-funding/) [f](https://other.com/x) [g](#top)", { siteSlugs: slugs }), [
    "/articles/pre-seed-funding/",
    "https://heyrupert.com/articles/pre-seed-funding/",
    "https://www.heyrupert.com/articles/pre-seed-funding",
    "https://www.heyrupert.com/pricing/",
  ]);
  assert.deepEqual(badSiteLinks("[x](https://www.heyrupert.com/articles/unknown-one/)", { siteSlugs: slugs }), ["https://www.heyrupert.com/articles/unknown-one/"]);
  assert.deepEqual(badSiteLinks("[x](https://www.heyrupert.com/articles/unknown-one/)", {}), [], "without the list, only the form is checked");
  assert.deepEqual(badSiteLinks("[x](https://www.heyrupert.com/articles/me/)", { ownSlug: "me" }), ["https://www.heyrupert.com/articles/me/"], "a letter does not link to itself");
  assert.ok(only({ body_md: "See [this](/articles/pre-seed-funding/)." }).some((p) => p.startsWith("Links to heyrupert.com must be full addresses")));
  assert.ok(siteRuleProblems(good({ body_md: "See [this](https://www.heyrupert.com/articles/unknown-one/)." }), { siteSlugs: slugs }).some((p) => p.includes("unknown-one")));
  assert.ok(siteRuleProblems(good({ internal_links: [{ url: "https://www.heyrupert.com/articles/unknown-one/", anchor: "X" }] }), { siteSlugs: slugs }).includes("Internal link 1 is not an article on the site: https://www.heyrupert.com/articles/unknown-one/."));
  // In the editor (no list), a link of the right form passes with a warning that the push checks it.
  const editor = good({ body_md: "See [this](https://www.heyrupert.com/articles/unknown-one/)." });
  assert.deepEqual(siteRuleProblems(editor), []);
  assert.deepEqual(siteRuleWarnings(editor), ["Links to heyrupert.com articles are checked against the site's list of published articles when you push."]);
});

test("lengths are counted after collapsing inner whitespace, as Night Ventures counts them", () => {
  const doubled = `${"T".repeat(27)}  ${"T".repeat(27)}`;
  assert.equal(doubled.length, 56);
  assert.equal(collapse(doubled).length, 55);
  assert.deepEqual(only({ title: doubled }), []);
  const fiftyFive = `${"T".repeat(27)}  ${"T".repeat(26)}`;
  assert.deepEqual(only({ title: fiftyFive }), ["The title is 54 characters; the site needs 55 to 60."], "56 raw characters, 54 once collapsed");
  assert.deepEqual(only({ description: `${"D".repeat(70)}   ${"D".repeat(69)}` }), ["The description is 140 characters; the site needs 140 to 160."].filter(() => false));
  assert.deepEqual(only({ description: `${"D".repeat(70)}   ${"D".repeat(68)}` }), ["The description is 139 characters; the site needs 140 to 160."]);
});

test("The Short Answer under 40 or over 100 words is a warning, not a problem", () => {
  assert.deepEqual(only({ short_answer: "Too short to count." }), []);
  assert.deepEqual(siteRuleWarnings(good({ short_answer: "Too short to count." })), ["The Short Answer is 4 words. Night Ventures checks for 40 to 100 (60 to 90 reads best)."]);
  assert.deepEqual(siteRuleWarnings(good({ short_answer: "word ".repeat(101) })), ["The Short Answer is 101 words. Night Ventures checks for 40 to 100 (60 to 90 reads best)."]);
  assert.deepEqual(siteRuleWarnings(good({ short_answer: `${"word ".repeat(40)}\n\nSecond paragraph.` })), [], "only the first paragraph counts");
});
