import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ALLOWED_METHODS,
  EXPIRED_MESSAGE,
  EXPORT_URL,
  TNV_ORIGIN,
  articleFingerprint,
  buildExportPayload,
  exportDate,
  exportHeaders,
  exportUrl,
  isExportToken,
  nightVenturesImportUrl,
  originAllowed,
} from "./push.ts";
import { siteRuleProblems, unsafeMarkup, isPlainWords } from "./site-rules.ts";
import { asArticle, type IssueArticle } from "./write.ts";

const TOKEN = "a".repeat(64);

function sampleArticle(over: Partial<IssueArticle> = {}): IssueArticle {
  return {
    title: "How Seed Founders Should Read the Fund Data for 2027 Rounds",
    description: "Most seed funds now ask for proof before a first meeting. Here is what the numbers say, and what to send before you ask an investor for any of their time.",
    slug: "seed-founders-fund-data",
    short_answer: "Raise from funds that invest at your stage.",
    body_md: "## Why does stage matter?\n\nBody text with a [source](https://example.com/a).",
    faqs: [
      { question: "Q1?", answer: "A1." },
      { question: "Q2?", answer: "A2." },
      { question: "Q3?", answer: "A3." },
    ],
    key_takeaways: ["One.", "Two.", "Three."],
    where_things_stand: "As of December 2026, the median seed round was $3.1M. Most funds ask for proof.",
    target_keyword: "seed fund data",
    keywords: ["seed funds", "fund data"],
    tags: ["fundraising", "seed", "vc", "investors"],
    internal_links: [
      { url: "https://heyrupert.com/articles/how-to-find-investors", anchor: "How to find investors" },
      { url: "https://www.heyrupert.com/articles/pre-seed-funding/", anchor: "Pre-seed funding" },
    ],
    external_links: [{ label: "Carta", url: "https://carta.com/data" }],
    ...over,
  };
}

test("the token is 64 lowercase hex characters, nothing else", () => {
  assert.ok(isExportToken(TOKEN));
  assert.ok(isExportToken("0123456789abcdef".repeat(4)));
  for (const bad of ["", "a".repeat(63), "a".repeat(65), "A".repeat(64), `${"a".repeat(63)}g`, `${"a".repeat(62)}%0`, `${"a".repeat(63)} `, null, undefined, 42, ["a".repeat(64)]]) {
    assert.ok(!isExportToken(bad), JSON.stringify(bad));
  }
});

test("the export link and the TNV page are exactly what TNV accepts", () => {
  assert.equal(EXPORT_URL, "https://www.heyrupert.com/api/newsletter/export");
  assert.equal(exportUrl(TOKEN), `https://www.heyrupert.com/api/newsletter/export?t=${TOKEN}`);
  const url = new URL(nightVenturesImportUrl(TOKEN));
  assert.equal(url.origin, "https://www.thenightventures.com");
  assert.equal(url.pathname, "/company/6a4f2d8c-fee7-47e9-91d2-c7f2fcce0b3d/articles");
  assert.deepEqual(Array.from(url.searchParams.keys()), ["import_letter"]);
  assert.equal(url.searchParams.get("import_letter"), exportUrl(TOKEN));
  assert.equal(nightVenturesImportUrl(TOKEN), `${TNV_ORIGIN}/company/6a4f2d8c-fee7-47e9-91d2-c7f2fcce0b3d/articles?import_letter=${encodeURIComponent(exportUrl(TOKEN))}`);
  const inner = new URL(exportUrl(TOKEN));
  assert.equal(inner.port, "");
  assert.equal(inner.hash, "");
  assert.deepEqual(Array.from(inner.searchParams.keys()), ["t"]);
});

test("the origin rule: exactly TNV's origin; a missing, empty or null Origin and any other origin are refused", () => {
  assert.equal(TNV_ORIGIN, "https://www.thenightventures.com");
  assert.ok(originAllowed("https://www.thenightventures.com"));
  assert.ok(!originAllowed(null), "no Origin header (curl, a server)");
  assert.ok(!originAllowed(undefined));
  for (const origin of ["", "null", "https://thenightventures.com", "http://www.thenightventures.com", "https://www.thenightventures.com:443", "https://www.thenightventures.com/", "https://www.thenightventures.com.evil.com", "https://evil.com", "https://www.heyrupert.com", "HTTPS://WWW.THENIGHTVENTURES.COM"]) {
    assert.ok(!originAllowed(origin), origin);
  }
});

test("every answer carries the same headers: no caching, no referrer, nosniff, CORS for TNV only, no credentials", () => {
  assert.deepEqual(exportHeaders(), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Access-Control-Allow-Origin": "https://www.thenightventures.com",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    Vary: "Origin",
  });
  assert.ok(!("Access-Control-Allow-Credentials" in exportHeaders()));
  assert.equal(EXPIRED_MESSAGE, "This link has expired or was already used.");
});

test("the payload: version 1, the article's named fields only, internal links as full www addresses, today in Los Angeles", () => {
  const article = {
    ...sampleArticle({ title: `  ${sampleArticle().title}  ` }),
    // Anything else on the object must never reach TNV.
    email: { subject: "secret" },
    sources: ["https://private.example"],
    view: "the admin's view",
    contacts: ["a@b.com"],
  } as unknown as IssueArticle;
  const payload = buildExportPayload(article, "0f8fad5b-d9cb-469f-a165-70867728950e", new Date("2026-12-06T05:30:00.000Z"));
  assert.deepEqual(Object.keys(payload), ["version", "letter"]);
  assert.equal(payload.version, 1);
  assert.deepEqual(Object.keys(payload.letter).sort(), [
    "body_md",
    "date",
    "description",
    "external_links",
    "faqs",
    "internal_links",
    "issue_id",
    "key_takeaways",
    "keywords",
    "short_answer",
    "slug",
    "tags",
    "target_keyword",
    "title",
    "where_things_stand",
  ]);
  assert.equal(payload.letter.title, sampleArticle().title, "trimmed");
  assert.equal(payload.letter.date, "2026-12-05", "05:30 UTC on Dec 6 is still Dec 5 in Los Angeles");
  assert.equal(payload.letter.issue_id, "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.deepEqual(payload.letter.internal_links, [
    { url: "https://www.heyrupert.com/articles/how-to-find-investors/", anchor: "How to find investors" },
    { url: "https://www.heyrupert.com/articles/pre-seed-funding/", anchor: "Pre-seed funding" },
  ]);
  assert.deepEqual(payload.letter.external_links, [{ label: "Carta", url: "https://carta.com/data" }]);
  assert.deepEqual(payload.letter.faqs[0], { question: "Q1?", answer: "A1." });
  const json = JSON.stringify(payload);
  for (const leak of ["secret", "private.example", "the admin's view", "a@b.com"]) assert.ok(!json.includes(leak), leak);
  assert.ok(json.length < 500_000);
  // Types TNV checks.
  for (const key of ["title", "description", "slug", "short_answer", "body_md", "where_things_stand", "target_keyword", "date", "issue_id"] as const) assert.equal(typeof payload.letter[key], "string", key);
  for (const key of ["key_takeaways", "keywords", "tags"] as const) assert.ok(payload.letter[key].every((x) => typeof x === "string"), key);
});

test("a draft made before Where Things Stand existed exports an empty string, never undefined", () => {
  const { where_things_stand: _gone, ...old } = sampleArticle();
  void _gone;
  const payload = buildExportPayload(old as IssueArticle, "i", new Date("2026-07-01T12:00:00Z"));
  assert.equal(payload.letter.where_things_stand, "");
  assert.equal(payload.letter.date, "2026-07-01");
});

test("exportDate is the Los Angeles calendar day, summer and winter", () => {
  assert.equal(exportDate(new Date("2026-12-05T07:59:00Z")), "2026-12-04");
  assert.equal(exportDate(new Date("2026-12-05T08:00:00Z")), "2026-12-05");
  assert.equal(exportDate(new Date("2026-07-05T06:59:00Z")), "2026-07-04");
  assert.equal(exportDate(new Date("2026-07-05T07:00:00Z")), "2026-07-05");
});

test("the fingerprint changes with any exported field and ignores whitespace around it", () => {
  const base = articleFingerprint(sampleArticle());
  assert.match(base, /^[0-9a-f]{8}$/);
  assert.equal(articleFingerprint(sampleArticle({ title: ` ${sampleArticle().title} ` })), base);
  assert.notEqual(articleFingerprint(sampleArticle({ where_things_stand: "As of January 2027, x. Y." })), base);
  assert.notEqual(articleFingerprint(sampleArticle({ tags: ["a", "b", "c", "d"] })), base);
  assert.notEqual(articleFingerprint(sampleArticle({ body_md: "Other." })), base);
  assert.equal(articleFingerprint(null), "");
});

test("the route checks the origin before the token, and serves only through claimExportRun", () => {
  const route = readFileSync(new URL("../../app/api/newsletter/export/route.ts", import.meta.url), "utf8");
  assert.match(route, /export const dynamic = "force-dynamic";/);
  const origin = route.indexOf("originAllowed(request.headers.get(\"origin\"))");
  const token = route.indexOf("searchParams.get(\"t\")");
  const claim = route.indexOf("claimExportRun(");
  assert.ok(origin > 0 && token > origin && claim > token, "origin, then token shape, then the database");
  assert.match(route, /if \(!isExportToken\(token\)\) return expired\(\);/);
  assert.match(route, /export function OPTIONS\(\)/);
  // HEAD would otherwise be answered by running GET (and use the token up): 405, no database.
  const head = route.slice(route.indexOf("export function HEAD()"), route.indexOf("export async function GET"));
  assert.match(head, /status: 405, headers: \{ \.\.\.exportHeaders\(\), Allow: ALLOWED_METHODS \}/);
  assert.doesNotMatch(head, /claimExportRun|createServiceClient/);
  assert.equal(ALLOWED_METHODS, "GET, OPTIONS");
  // Only GET, HEAD and OPTIONS are exported, so Next answers every other method 405; only GET reaches the claim.
  const exported = Array.from(route.matchAll(/export (?:async )?function (\w+)/g), (m) => m[1]).sort();
  assert.deepEqual(exported, ["GET", "HEAD", "OPTIONS"]);
  assert.equal(route.split("claimExportRun(").length - 1, 1);
  for (const forbidden of ["getAuthContext", "cookies(", "console.", "createClient(", "@/lib/supabase/server"]) assert.ok(!route.includes(forbidden), forbidden);
});

// ---------------------------------------------------------------------------
// The contract with Night Ventures' importer.
// Copied from the-night-ventures src/pages/tools/articles/letterImport.js
// (LETTER_LIMITS, read at 868d90b). If TNV changes them, change them here.
const TNV_LETTER_LIMITS = {
  title: 200,
  description: 400,
  slug: 100,
  short_answer: 3000,
  body_md: 120000,
  key_takeaways: 10,
  key_takeaway: 600,
  where_things_stand: 6000,
  faqs: 10,
  faq_question: 400,
  faq_answer: 3000,
  target_keyword: 200,
  keywords: 30,
  keyword: 100,
  tags: 12,
  tag: 60,
  internal_links: 50,
  external_links: 40,
  url: 2000,
  anchor: 300,
  label: 300,
  date: 10,
  issue_id: 200,
};
// letterImport.js: single-line fields refuse any control character or line break; multi-line ones allow tab and newline.
const SINGLE_LINE_BAD = new RegExp("[\\u0000-\\u001F\\u007F\\u0085\\u2028\\u2029]");
const MULTI_LINE_BAD = new RegExp("[\\u0000-\\u0008\\u000B-\\u001F\\u007F\\u0085\\u2028\\u2029]");

/** Every check parseLetterPayload makes on one letter, against the table above. Returns what it would refuse. */
function tnvRefusals(letter: Record<string, unknown>): string[] {
  const out: string[] = [];
  const L = TNV_LETTER_LIMITS;
  const str = (label: string, value: unknown, max: number, multiline = false) => {
    if (typeof value !== "string") return out.push(`${label} is not text`);
    if ((multiline ? MULTI_LINE_BAD : SINGLE_LINE_BAD).test(value)) out.push(`${label} has a control character`);
    if (value.trim().length > max) out.push(`${label} is over ${max}`);
    if (unsafeMarkup(value.trim())) out.push(`${label} ${unsafeMarkup(value.trim())}`);
  };
  const lst = (label: string, value: unknown, max: number) => {
    if (!Array.isArray(value)) return out.push(`${label} is not a list`) && [];
    if (value.length > max) out.push(`${label} has over ${max}`);
    return value as unknown[];
  };
  str("title", letter.title, L.title);
  str("description", letter.description, L.description);
  str("slug", letter.slug, L.slug);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(letter.slug))) out.push("slug form");
  str("short_answer", letter.short_answer, L.short_answer, true);
  str("body_md", letter.body_md, L.body_md, true);
  str("where_things_stand", letter.where_things_stand, L.where_things_stand, true);
  lst("key_takeaways", letter.key_takeaways, L.key_takeaways).forEach((t, i) => str(`key_takeaway ${i}`, t, L.key_takeaway));
  lst("faqs", letter.faqs, L.faqs).forEach((f, i) => {
    const faq = f as Record<string, unknown>;
    str(`faq ${i} question`, faq.question, L.faq_question);
    str(`faq ${i} answer`, faq.answer, L.faq_answer, true);
  });
  str("target_keyword", letter.target_keyword, L.target_keyword);
  for (const key of ["keywords", "tags"] as const) {
    lst(key, letter[key], L[key]).forEach((t, i) => {
      str(`${key} ${i}`, t, key === "tags" ? L.tag : L.keyword);
      if (!isPlainWords(String(t))) out.push(`${key} ${i} not plain words`);
    });
  }
  lst("internal_links", letter.internal_links, L.internal_links).forEach((l, i) => {
    const link = l as Record<string, unknown>;
    str(`internal ${i} url`, link.url, L.url);
    str(`internal ${i} anchor`, link.anchor, L.anchor);
  });
  lst("external_links", letter.external_links, L.external_links).forEach((l, i) => {
    const link = l as Record<string, unknown>;
    str(`external ${i} label`, link.label, L.label);
    str(`external ${i} url`, link.url, L.url);
  });
  str("date", letter.date, L.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(letter.date))) out.push("date form");
  str("issue_id", letter.issue_id, L.issue_id);
  return out;
}

test("contract: a realistic letter that passes the Site Rules passes every check of Night Ventures' importer", () => {
  const article = sampleArticle({
    body_md: "## Why does stage matter?\n\nFunds with <5 partners and rounds < $2M are common. See [Carta](https://carta.com/data) and [our guide](https://www.heyrupert.com/articles/how-to-find-investors/).\n\n| Stage | Funds |\n| --- | ---: |\n| Seed | 40 |",
    short_answer: `Raise from funds that invest at your stage. ${"Most seed funds now ask for proof before a first meeting. ".repeat(4)}`.trim(),
  });
  assert.deepEqual(siteRuleProblems(article), []);
  const payload = buildExportPayload(article, "0f8fad5b-d9cb-469f-a165-70867728950e", new Date("2026-12-05T18:00:00Z"));
  assert.equal(payload.version, 1);
  assert.deepEqual(tnvRefusals(payload.letter as unknown as Record<string, unknown>), []);
});

test("contract: every portal storage cap is within Night Ventures' limits, and the one that is not (link addresses) is a Site Rule", () => {
  const big = (n: number) => "w ".repeat(n);
  const stored = asArticle({
    title: big(500),
    description: big(500),
    slug: "a".repeat(200),
    short_answer: big(5000),
    body_md: "x".repeat(200_000),
    where_things_stand: big(5000),
    key_takeaways: Array.from({ length: 20 }, (_, i) => `t${i} ${big(500)}`),
    faqs: Array.from({ length: 20 }, () => ({ question: big(500), answer: big(5000) })),
    target_keyword: big(500),
    keywords: Array.from({ length: 50 }, (_, i) => `k${i} ${big(100)}`),
    tags: Array.from({ length: 50 }, (_, i) => `t${i} ${big(100)}`),
    internal_links: Array.from({ length: 80 }, (_, i) => ({ url: `https://www.heyrupert.com/articles/a${i}/`, anchor: big(500) })),
    external_links: Array.from({ length: 80 }, (_, i) => ({ url: `https://carta.com/${i}`, label: big(500) })),
  });
  assert.ok(stored);
  if (!stored) return;
  const L = TNV_LETTER_LIMITS;
  const within = (label: string, n: number, max: number) => assert.ok(n <= max, `${label}: ${n} > ${max}`);
  within("title", stored.title.length, L.title);
  within("description", stored.description.length, L.description);
  within("slug", stored.slug.length, L.slug);
  within("short_answer", stored.short_answer.length, L.short_answer);
  within("body_md", stored.body_md.length, L.body_md);
  within("where_things_stand", stored.where_things_stand.length, L.where_things_stand);
  within("key_takeaways", stored.key_takeaways.length, L.key_takeaways);
  for (const t of stored.key_takeaways) within("key_takeaway", t.length, L.key_takeaway);
  within("faqs", stored.faqs.length, L.faqs);
  for (const f of stored.faqs) {
    within("faq_question", f.question.length, L.faq_question);
    within("faq_answer", f.answer.length, L.faq_answer);
  }
  within("target_keyword", stored.target_keyword.length, L.target_keyword);
  within("keywords", stored.keywords.length, L.keywords);
  for (const k of stored.keywords) within("keyword", k.length, L.keyword);
  within("tags", stored.tags.length, L.tags);
  for (const t of stored.tags) within("tag", t.length, L.tag);
  within("internal_links", stored.internal_links.length, L.internal_links);
  for (const l of stored.internal_links) within("anchor", l.anchor.length, L.anchor);
  within("external_links", stored.external_links.length, L.external_links);
  for (const l of stored.external_links) within("label", l.label.length, L.label);
  within("date", exportDate(new Date()).length, L.date);
  within("issue_id", "0f8fad5b-d9cb-469f-a165-70867728950e".length, L.issue_id);
  // Link addresses are not capped in storage: the Site Rules refuse one over TNV's 2,000.
  const longUrl = `https://carta.com/${"x".repeat(L.url)}`;
  assert.ok(siteRuleProblems(sampleArticle({ external_links: [{ label: "Carta", url: longUrl }] })).some((p) => p.includes(`the limit is ${L.url}`)));
});

test("contract: each input Night Ventures refused is now a Site Rule problem, before the push", () => {
  const cases: [string, Partial<IssueArticle>][] = [
    ["tag founder's guide", { tags: ["a", "b", "c", "founder's guide"] }],
    ["tag Q&A", { tags: ["a", "b", "c", "Q&A"] }],
    ["tag 2026", { tags: ["a", "b", "c", "2026"] }],
    ["keyword AI/ML funding", { keywords: ["AI/ML funding"] }],
    ["raw <Series A", { body_md: "Funds with <Series A capacity." }],
    ["comment", { body_md: "Text <!-- note --> text." }],
    ["entity", { body_md: "It&#39;s here." }],
    ["javascript gap", { body_md: "java\tscript:alert(1)" }],
    ["data uri", { body_md: "data:text/html,x" }],
    ["mailto link", { body_md: "[mail](mailto:a@b.com)" }],
    ["marker", { body_md: "WHERE-THINGS-STAND" }],
    ["NAME:START", { body_md: "TOC:START" }],
    ["line break in title", { title: `${"T".repeat(28)}\n${"T".repeat(28)}` }],
    ["U+2028 in a takeaway", { key_takeaways: ["One.", "Two.", "Three\u2028four."] }],
    ["long url", { external_links: [{ label: "Carta", url: `https://carta.com/${"x".repeat(2000)}` }] }],
  ];
  for (const [label, over] of cases) {
    const article = sampleArticle(over);
    assert.ok(siteRuleProblems(article).length > 0, `${label}: the portal must refuse it`);
    const payload = buildExportPayload(article, "i", new Date("2026-12-05T18:00:00Z"));
    assert.ok(tnvRefusals(payload.letter as unknown as Record<string, unknown>).length > 0, `${label}: the importer would refuse it too (the case is real)`);
  }
});
