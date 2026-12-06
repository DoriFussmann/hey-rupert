import assert from "node:assert/strict";
import { test } from "node:test";
import { issueFileName, issueMarkdown } from "./export.ts";
import type { NewsletterIssue } from "./write.ts";

const base: NewsletterIssue = {
  id: "0f8fad5b-d9cb-469f-a165-70867728950e",
  idea_id: null,
  audience: "Founders Looking to Raise Capital",
  inputs: [],
  points: [],
  view: "",
  data_ideas: [],
  step: 1,
  draft_basis: "",
  angles: [],
  chosen_angle: null,
  status: "draft",
  article: null,
  email: null,
  linkedin: null,
  scheduled_for: null,
  pushed_at: null,
  pushed_basis: "",
  created_at: "2026-12-03T19:00:00.000Z",
  updated_at: "2026-12-03T19:30:00.000Z",
};

test("an empty issue still downloads, saying what is not written yet", () => {
  const md = issueMarkdown(base);
  assert.match(md, /^# Newsletter Issue: Untitled draft\n/);
  assert.match(md, /## Sources\n\nNone\./);
  assert.match(md, /## Points From the Sources\n\nNone\./);
  assert.match(md, /## Your View\n\nNot written yet\./);
  assert.match(md, /## From Rupert's Database\n\nNone\./);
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
    points: [
      { id: "p1", layer: "article", text: "Median seed rounds reached $3.1M.", source: 0, checked: true },
      { id: "p2", layer: "article", text: "A point left out.", source: 0, checked: false },
      { id: "p3", layer: "audience", text: "Asks under $2.5M may read as small.", source: null, checked: true, own: true },
    ],
    view: "Raise from US funds first.",
    data_ideas: [
      {
        id: "d1",
        title: "US vs Europe Seed Funds",
        why: "Backs the view.",
        placement: "After the opening.",
        spec: { group_by: ["region"], filters: [], measure: "funds", top: 5 },
        result: { columns: ["Region (HQ)", "Funds"], rows: [["United States", 40], ["Europe", 30]], total_funds: 70, total_contacts: 90, as_of: "December 2026" },
        checked: true,
      },
    ],
    step: 3,
    angles: [angle],
    chosen_angle: angle,
    article: {
      title: "What the Batch Tells You",
      description: "A description.",
      slug: "what-the-batch-tells-you",
      short_answer: "Short answer here.",
      body_md: "## Why does it matter?\n\nBody.",
      faqs: [{ question: "Q one?", answer: "A one." }],
      key_takeaways: ["Check a fund's stage before you write.", "Ask for one clear next step."],
      where_things_stand: "As of December 2026, the batch had 160 companies. Most were seed stage.",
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
    "- **Step:** 3",
    "## Points From the Sources\n\n- [x] Median seed rounds reached $3.1M. (Source 1 (A Post))\n- [ ] A point left out. (Source 1 (A Post))",
    "## Points Relevant to Founders Looking to Raise Capital\n\n- [x] Asks under $2.5M may read as small. (Your Own Point)",
    "## Your View\n\nRaise from US funds first.",
    "### [x] US vs Europe Seed Funds",
    "- **Where it goes:** After the opening.",
    "- **Counted:** Funds by Region (HQ). Rupert's database, December 2026: 70 funds, 90 contacts.",
    "| Region (HQ) | Funds |\n| --- | ---: |\n| United States | 40 |\n| Europe | 30 |",
    "## Angle Used",
    "## Angles Suggested",
    "- **Slug:** what-the-batch-tells-you",
    "- **Keywords:** yc batch, seed",
    "### The Short Answer\n\nShort answer here.",
    "## Why does it matter?",
    "Body.\n\n### Where Things Stand\n\nAs of December 2026, the batch had 160 companies. Most were seed stage.\n\n### FAQs",
    "**Q one?**\n\nA one.",
    "### Key Takeaways\n\n- Check a fund's stage before you write.\n- Ask for one clear next step.",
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

test("issueMarkdown handles a draft made before Key Takeaways existed", () => {
  const md = issueMarkdown({
    id: "i1",
    audience: "Founders",
    inputs: [],
    points: [],
    view: "",
    data_ideas: [],
    step: 3,
    angles: [],
    chosen_angle: null,
    status: "draft",
    article: { title: "Old", description: "", slug: "old", short_answer: "", body_md: "Body", faqs: [], target_keyword: "", keywords: [], tags: [], internal_links: [], external_links: [] },
    email: null,
    linkedin: null,
    created_at: "2026-12-01",
    updated_at: "2026-12-01",
  } as unknown as NewsletterIssue);
  assert.ok(md.includes("### Key Takeaways\n\nNone."));
  assert.ok(md.includes("### Where Things Stand\n\n(empty)"), "a draft made before Where Things Stand existed");
});
