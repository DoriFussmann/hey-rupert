import assert from "node:assert/strict";
import { test } from "node:test";
import { SITE_RULES, hasAsOfDate, internalLinkSlug, sentenceCount, siteRuleChecks, siteRuleProblems, type SiteRuleArticle } from "./site-rules.ts";

const WTS = "As of December 2026, the median seed round was $3.1M, per Carta. Of the funds in Rupert's database that invest at seed, most are in the U.S. and Europe.";

/** An article that meets every rule; each test breaks one thing. */
function good(over: Partial<SiteRuleArticle> = {}): SiteRuleArticle {
  return {
    title: "T".repeat(57),
    description: "D".repeat(150),
    slug: "how-seed-founders-read-fund-data",
    short_answer: "Raise from funds that invest at your stage.",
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
  assert.equal(checks.length, 11);
  assert.ok(checks.every((c) => c.problems.length === 0));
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
  assert.deepEqual(only({ faqs: [faq, faq] }), ["The article has 2 FAQs; the site needs 3 to 5."]);
  assert.deepEqual(only({ faqs: [faq, faq, faq, faq, faq] }), []);
  assert.deepEqual(only({ faqs: [faq, faq, faq, faq, faq, faq] }), ["The article has 6 FAQs; the site needs 3 to 5."]);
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
    'The external link 1 contains "javascript:". Take it out.',
  ]);
  assert.deepEqual(only({ external_links: [{ label: "", url: "https://x.com" }] }), ["External link 1 needs a label."]);
});

test("no raw HTML or javascript: in any field", () => {
  assert.deepEqual(only({ body_md: "Intro.\n\n<div>Boxed</div>" }), ["The body has raw HTML (<div>). Use plain text or Markdown."]);
  assert.deepEqual(only({ title: `<b>${"T".repeat(50)}</b>` }), ["The title has raw HTML (<b>). Use plain text or Markdown."]);
  assert.deepEqual(only({ short_answer: "Read this.<script>x</script>" }), ["The Short Answer has raw HTML (<script>). Use plain text or Markdown."]);
  assert.deepEqual(only({ where_things_stand: WTS.replace("2026,", "2026,<br>") }), ["The Where Things Stand has raw HTML (<br>). Use plain text or Markdown."]);
  assert.deepEqual(only({ key_takeaways: ["One.", "Two.", "<iframe src=x>"] }), ["The Key Takeaway 3 has raw HTML (<iframe src=x>). Use plain text or Markdown."]);
  assert.deepEqual(only({ faqs: [{ question: "Q?", answer: "A." }, { question: "Q?", answer: "A." }, { question: "Q?", answer: "<form>" }] }), ["The FAQ 3 has raw HTML (<form>). Use plain text or Markdown."]);
  assert.deepEqual(only({ tags: ["a", "b", "c", "<style>"] }), ["The tag 4 has raw HTML (<style>). Use plain text or Markdown."]);
  assert.deepEqual(only({ body_md: "Click [here](javascript:void(0))." }), ['The body contains "javascript:". Take it out.']);
  assert.deepEqual(only({ body_md: "Funds with <5 contacts and a > b are fine." }), [], "a < before a digit is not a tag");
});
