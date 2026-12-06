import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { CHECK_FAILED, SITE_ORIGIN, articleAddressFor, clearSavedAddress, decodeTitleEntities, effectiveAddress, liveVerdict, looseText, siteDate, titlesMatch } from "./article-address.ts";
import { pageH1 } from "./fetch-page.ts";
import { isArticleUrl } from "./send.ts";

test("articleAddressFor builds the address from a plain slug only", () => {
  assert.equal(articleAddressFor("what-the-batch-tells-you"), "https://www.heyrupert.com/articles/what-the-batch-tells-you/");
  assert.equal(articleAddressFor("  seed-2027 "), "https://www.heyrupert.com/articles/seed-2027/");
  for (const bad of ["", "   ", "Bad Slug", "a/b", "../x", "x?y=1", "-x", "x-", "a--b", "x".repeat(81), null, undefined, 4]) assert.equal(articleAddressFor(bad), null, String(bad));
  assert.ok(isArticleUrl(articleAddressFor("fine-slug")), "a derived address passes the send checks");
  assert.ok(SITE_ORIGIN.startsWith("https://www.heyrupert.com"));
});

test("effectiveAddress prefers an address saved by hand, then the slug's", () => {
  assert.deepEqual(effectiveAddress(null, "my-letter"), { url: "https://www.heyrupert.com/articles/my-letter/", source: "derived" });
  assert.deepEqual(effectiveAddress("", "my-letter"), { url: "https://www.heyrupert.com/articles/my-letter/", source: "derived" });
  assert.deepEqual(effectiveAddress("  https://heyrupert.com/articles/other/ ", "my-letter"), { url: "https://heyrupert.com/articles/other/", source: "saved" });
  assert.equal(effectiveAddress(null, ""), null);
  assert.deepEqual(effectiveAddress("https://heyrupert.com/articles/other/", ""), { url: "https://heyrupert.com/articles/other/", source: "saved" });
});

test("looseText evens out case, accents, punctuation and ampersands", () => {
  assert.equal(looseText("  Café: Seed & Series-A, Today's Rules! "), "cafe seed and series a todays rules");
});

test("titlesMatch: the page's <title> or <h1> must equal the letter's title after normalising", () => {
  const title = "What the Latest Batch Tells You About What VCs Want";
  // The site's name after the page title is taken off; case, punctuation and spacing do not matter.
  assert.ok(titlesMatch(title, "What the Latest Batch Tells You About What VCs Want | Rupert"));
  assert.ok(titlesMatch(title, "what the latest batch tells you about what vcs want - Rupert"));
  assert.ok(titlesMatch(title, "What the Latest Batch Tells You  About What VCs Want — heyrupert.com"));
  assert.ok(titlesMatch(title, `${title}.`));
  // The H1 when the <title> differs.
  assert.ok(titlesMatch(title, "Rupert", title));
  // Similar is not equal.
  assert.ok(!titlesMatch("Why Seed Rounds Are Getting Smaller for Founders in 2026", "Why Seed Rounds Are Getting Bigger for Founders in 2026 | Rupert"), "Smaller vs Bigger");
  assert.ok(!titlesMatch("Why Seed Rounds Are Getting Smaller for Founders in 2026", "Why Seed Rounds Are Getting Smaller for Founders in 2027"), "2026 vs 2027");
  assert.ok(!titlesMatch("What the Latest Batch Tells You About What VCs Want to Fund in 2027", "What the Latest Batch Tells You About What VCs Want | Rupert"), "a shorter page title");
  assert.ok(!titlesMatch(title, "What the Latest Batch Tells You About What VCs Want to Fund | Rupert"), "a longer page title");
  assert.ok(!titlesMatch(title, "Rupert", `Home / Letters ${title} By Dori`), "an H1 that only contains the title");
  assert.ok(!titlesMatch(title, "Page Not Found | Rupert", "Page Not Found"));
  assert.ok(!titlesMatch(title, "", ""));
  assert.ok(!titlesMatch("", "", ""), "an empty letter title never matches");
  // " | Rupert" is only taken off the end, and only as a site name.
  assert.ok(titlesMatch("Rupert", "Rupert | Rupert"), "a title that is the site name still compares");
  assert.ok(!titlesMatch("Investors - Rupert", "Investors"), "the letter's own title is not stripped");
});

test("liveVerdict: live only at the same path with an equal title; 404 is not live; other failures could not be checked", () => {
  const url = "https://www.heyrupert.com/articles/seed-rounds/";
  const title = "Why Seed Rounds Are Getting Smaller for Founders in 2026";
  const page = (over: Partial<{ finalUrl: string; title: string; h1: string }> = {}) => ({ ok: true as const, finalUrl: url, title: `${title} | Rupert`, h1: "Why Seed Rounds Are Getting Smaller", ...over });
  assert.deepEqual(liveVerdict(url, title, page()), { live: true, unreachable: false, reason: "" });
  assert.ok(liveVerdict(url, title, page({ finalUrl: "https://www.heyrupert.com/articles/seed-rounds" })).live, "a trailing slash is the same page");
  assert.ok(liveVerdict("https://heyrupert.com/articles/seed-rounds", title, page()).live, "the bare domain redirecting to www is the same path");
  for (const finalUrl of ["https://www.heyrupert.com/articles/", "https://www.heyrupert.com/articles/other-letter/", "https://www.heyrupert.com/"]) {
    const v = liveVerdict(url, title, page({ finalUrl }));
    assert.deepEqual(v, { live: false, unreachable: false, reason: "The address leads to another page, so the letter is not there yet." }, finalUrl);
  }
  assert.deepEqual(liveVerdict(url, title, page({ title: "Why Seed Rounds Are Getting Bigger for Founders in 2026 | Rupert", h1: "x" })), { live: false, unreachable: false, reason: "A page is there, but its title is not this letter's." });
  assert.deepEqual(liveVerdict(url, title, { ok: false, status: 404, reason: "The page was not found." }), { live: false, unreachable: false, reason: "The page was not found." });
  assert.equal(liveVerdict(url, title, { ok: false, status: 410, reason: "x" }).unreachable, false);
  for (const read of [
    { ok: false as const, reason: "The site took too long to answer." },
    { ok: false as const, reason: "The address could not be found (DNS)." },
    { ok: false as const, status: 403, reason: "refused" },
    { ok: false as const, status: 429, reason: "too many" },
    { ok: false as const, status: 500, reason: "error" },
    { ok: false as const, status: 503, reason: "error" },
  ]) {
    assert.deepEqual(liveVerdict(url, title, read), { live: false, unreachable: true, reason: CHECK_FAILED }, JSON.stringify(read));
  }
  assert.equal(CHECK_FAILED, "The site could not be reached to check. Try again in a minute.");
});

test("the live check uses the verdict, sending refuses when the site could not be read, and the page shows that as an error", () => {
  const server = readFileSync(new URL("./send-server.ts", import.meta.url), "utf8");
  assert.match(server, /const verdict = liveVerdict\(address\.url, article\?\.title \?\? "", read\);/);
  assert.match(server, /if \(check\.unreachable\) return \{ ok: false, error: check\.reason \};\n  if \(!check\.live\) return \{ ok: false, error: NOT_LIVE_REFUSAL \};/);
  const hook = readFileSync(new URL("../../app/admin/newsletter/issues/[id]/live-check.tsx", import.meta.url), "utf8");
  assert.match(hook, /else if \(result\.unreachable\) setLive\(\{ kind: "error", reason: result\.reason \}\);/);
});

test("pageH1 reads the first heading, without its tags", () => {
  assert.equal(pageH1('<html><h1 class="x">Why <em>Seed</em> &amp; Series A</h1><h1>Second</h1>'), "Why Seed & Series A");
  assert.equal(pageH1("<h10>no</h10><p>none</p>"), "");
  assert.equal(pageH1("<header><h1>\n  Spaced   out \n</h1>"), "Spaced out");
});

test("siteDate uses the site's format, month by name", () => {
  assert.equal(siteDate(new Date(2026, 11, 5)), "December 5, 2026");
  assert.equal(siteDate(new Date(2027, 0, 31)), "January 31, 2027");
});

test("a slug change clears the saved address only when it was derived from the old slug", () => {
  const old = "https://www.heyrupert.com/articles/old-slug/";
  assert.equal(clearSavedAddress(old, "old-slug", "new-slug"), true, "saved by a send from the old slug: cleared");
  assert.equal(clearSavedAddress(` ${old} `, " old-slug", "new-slug"), true);
  assert.equal(clearSavedAddress(old, "old-slug", "old-slug"), false, "same slug: nothing changes");
  assert.equal(clearSavedAddress("https://heyrupert.com/articles/old-slug/", "old-slug", "new-slug"), false, "a different form was typed by hand: kept");
  assert.equal(clearSavedAddress("https://www.heyrupert.com/articles/custom-address/", "old-slug", "new-slug"), false, "set by hand: kept");
  assert.equal(clearSavedAddress(null, "old-slug", "new-slug"), false);
  assert.equal(clearSavedAddress("", "old-slug", "new-slug"), false);
  assert.equal(clearSavedAddress(old, "", "new-slug"), false, "no old slug: the address cannot have been derived from it");
  assert.equal(clearSavedAddress(old, "old-slug", ""), true, "slug emptied: the old address goes too");
  const actions = readFileSync(new URL("../../app/admin/newsletter-write-actions.ts", import.meta.url), "utf8");
  assert.match(actions, /const address = await addressPatchForArticle\(g\.supabase, issueId, article\?\.slug \?\? ""\);/);
  const server = readFileSync(new URL("./write-server.ts", import.meta.url), "utf8");
  assert.match(server, /const address = await addressPatchForArticle\(supabase, issueId, parsed\.article\.slug\);/);
});

test("titlesMatch evens out apostrophes, entities, dashes and quotes on both sides", () => {
  const title = "Founder's Guide to Q&A With \u201cSeed\u201d Funds \u2014 2027 Edition";
  // Every apostrophe form is the same (dropped): ' \u2018 \u2019 \u02BC and the backtick.
  for (const apostrophe of ["'", "\u2018", "\u2019", "\u02BC", "`"]) {
    assert.ok(titlesMatch(title, `Founder${apostrophe}s Guide to Q&A With "Seed" Funds - 2027 Edition | Rupert`), JSON.stringify(apostrophe));
    assert.ok(titlesMatch(`Founder${apostrophe}s Guide`, "Founders Guide"), `letter side ${JSON.stringify(apostrophe)}`);
  }
  // The named entities Astro can emit, and numeric ones.
  assert.ok(titlesMatch(title, "Founder&#39;s Guide to Q&amp;A With &quot;Seed&quot; Funds &#8212; 2027 Edition | Rupert"));
  assert.ok(titlesMatch(title, "Founder&apos;s Guide to Q&amp;A With &#x201C;Seed&#x201D; Funds &mdash; 2027 Edition"));
  assert.ok(titlesMatch("Seed &lt; Series A &gt; Pre-Seed", "Seed < Series A > Pre-Seed"));
  assert.ok(titlesMatch("Seed < Series A", "Seed &lt; Series A"));
  // Dash variants are the same on both sides, and a dashed site suffix still comes off.
  for (const dash of ["-", "\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212"]) {
    assert.ok(titlesMatch(`Pre${dash}Seed Rounds Explained`, `Pre-Seed Rounds Explained ${dash} Rupert`), JSON.stringify(dash));
  }
  // Still strict: a different word is not the letter.
  assert.ok(!titlesMatch(title, "Founder&#39;s Guide to Q&amp;A With &quot;Seed&quot; Funds &#8212; 2028 Edition"));
  assert.equal(decodeTitleEntities("a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39; &apos;f&apos; &#x41; &#66; &unknown;"), "a & b <c> \"d\" 'e' 'f' A B &unknown;");
});
