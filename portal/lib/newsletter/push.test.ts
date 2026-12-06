import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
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
import type { IssueArticle } from "./write.ts";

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

test("the origin rule: no Origin header or exactly TNV's; anything else is refused", () => {
  assert.equal(TNV_ORIGIN, "https://www.thenightventures.com");
  assert.ok(originAllowed(null));
  assert.ok(originAllowed(undefined));
  assert.ok(originAllowed("https://www.thenightventures.com"));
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
  for (const forbidden of ["getAuthContext", "cookies(", "console.", "createClient(", "@/lib/supabase/server"]) assert.ok(!route.includes(forbidden), forbidden);
});
