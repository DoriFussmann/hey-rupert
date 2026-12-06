import assert from "node:assert/strict";
import { test } from "node:test";
import { SITE_ORIGIN, articleAddressFor, effectiveAddress, looseText, siteDate, titlesMatch } from "./article-address.ts";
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

test("titlesMatch compares the letter's title with the page's title or H1 loosely", () => {
  const title = "What the Latest Batch Tells You About What VCs Want";
  // The page title with the site's name after it.
  assert.ok(titlesMatch(title, "What the Latest Batch Tells You About What VCs Want | Rupert"));
  // Case and punctuation differ.
  assert.ok(titlesMatch(title, "what the latest batch tells you about what vcs want - Rupert"));
  // The H1 at the start of the page's text.
  assert.ok(titlesMatch(title, "Rupert", `Home / Letters\n\nLetters\n\n${title}\n\nBy Dori Fussmann`));
  // A published title a little shorter than the draft's.
  assert.ok(titlesMatch("What the Latest Batch Tells You About What VCs Want to Fund in 2027", "What the Latest Batch Tells You About What VCs Want | Rupert"));
  // Most of the words are there.
  assert.ok(titlesMatch("Why Seed Rounds Are Getting Smaller for Founders", "Why seed rounds are getting smaller | Rupert"));
  // Other pages do not match.
  assert.ok(!titlesMatch(title, "Fundraising Email Template | Rupert", "A template for your first email to an investor."));
  assert.ok(!titlesMatch(title, "Page Not Found | Rupert", "The page you are looking for does not exist."));
  assert.ok(!titlesMatch(title, "", ""));
  // An empty or tiny letter title never matches everything.
  assert.ok(!titlesMatch("", "Anything", "Anything at all"));
  assert.ok(!titlesMatch("A B", "Totally different | Rupert", "Totally different"));
});

test("siteDate uses the site's format, month by name", () => {
  assert.equal(siteDate(new Date(2026, 11, 5)), "December 5, 2026");
  assert.equal(siteDate(new Date(2027, 0, 31)), "January 31, 2027");
});
