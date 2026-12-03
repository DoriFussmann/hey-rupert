import assert from "node:assert/strict";
import { test } from "node:test";
import { issueFileName, issueMarkdown } from "./export.ts";
import type { NewsletterIssue } from "./write.ts";

const base: NewsletterIssue = {
  id: "0f8fad5b-d9cb-469f-a165-70867728950e",
  idea_id: null,
  audience: "Founders Looking to Raise Capital",
  inputs: [],
  angles: [],
  chosen_angle: null,
  status: "draft",
  article: null,
  email: null,
  linkedin: null,
  created_at: "2026-12-03T19:00:00.000Z",
  updated_at: "2026-12-03T19:30:00.000Z",
};

test("an empty issue still downloads, saying what is not written yet", () => {
  const md = issueMarkdown(base);
  assert.match(md, /^# Newsletter Issue: Untitled draft\n/);
  assert.match(md, /## Sources\n\nNone\./);
  assert.match(md, /## Article\n\nNot written yet\./);
  assert.match(md, /## Email\n\nNot written yet\./);
  assert.doesNotMatch(md, /Source Text As Read/);
  assert.equal(issueFileName(base), "newsletter-0f8fad5b.md");
});

test("a full issue has every part, and source text is quoted", () => {
  const angle = { title: "What the Batch Tells You", angle: "The batch is a signal.", why_now: "Demo day was this week.", points: ["One", "Two"], source_refs: [1] };
  const md = issueMarkdown({
    ...base,
    inputs: [
      { kind: "link", url: "https://example.com/a", title: "A Post", text: "# Their heading\nTheir text.", status: "read" },
      { kind: "link", url: "https://blocked.example/b", status: "failed", problem: "The site refused." },
      { kind: "pdf", name: "report.pdf", text: "Report text.", status: "shortened", problem: "Long." },
    ],
    angles: [angle],
    chosen_angle: angle,
    article: {
      title: "What the Batch Tells You",
      description: "A description.",
      slug: "what-the-batch-tells-you",
      short_answer: "Short answer here.",
      body_md: "## Why does it matter?\n\nBody.",
      faqs: [{ question: "Q one?", answer: "A one." }],
      target_keyword: "yc batch",
      keywords: ["yc batch", "seed"],
      tags: ["fundraising"],
      internal_links: [{ url: "https://www.heyrupert.com/articles/x/", anchor: "X" }],
      external_links: [{ label: "A Post", url: "https://example.com/a" }],
    },
    email: { subject: "The subject", preview: "The preview", body_md: "Email body {{article_url}}" },
    linkedin: { profile: "Profile post {{article_url}}", page: "Page post {{article_url}}" },
  });
  for (const part of [
    "# Newsletter Issue: What the Batch Tells You",
    "1. https://example.com/a (A Post) [read]",
    "2. https://blocked.example/b [failed: The site refused.]",
    "3. PDF: report.pdf [shortened: Long.]",
    "## Chosen Angle",
    "## Angles Suggested",
    "- **Slug:** what-the-batch-tells-you",
    "- **Keywords:** yc batch, seed",
    "### The Short Answer\n\nShort answer here.",
    "## Why does it matter?",
    "**Q one?**\n\nA one.",
    "- [X](https://www.heyrupert.com/articles/x/)",
    "- **Subject:** The subject",
    "Email body {{article_url}}",
    "## LinkedIn: Profile\n\nProfile post {{article_url}}",
    "## LinkedIn: Page\n\nPage post {{article_url}}",
    "### Source 1: A Post\n\n> # Their heading\n> Their text.",
    "### Source 3\n\n> Report text.",
  ]) {
    assert.ok(md.includes(part), part);
  }
  // A source that could not be read has no text section.
  assert.doesNotMatch(md, /### Source 2/);
  assert.equal(issueFileName({ id: base.id, article: { slug: "what-the-batch-tells-you" } as NewsletterIssue["article"] }), "newsletter-what-the-batch-tells-you.md");
});
