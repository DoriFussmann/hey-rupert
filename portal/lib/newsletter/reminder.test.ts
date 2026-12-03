import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewsletterIdea } from "./core.ts";
import { comingFriday, reminderEmail, whyNow } from "./reminder.ts";

const idea = (title: string, score: number | null, over: Partial<NewsletterIdea> = {}): NewsletterIdea => ({
  id: title,
  title,
  notes: `An angle.\n\nWhy now: because of ${title}.`,
  audience: null,
  status: "open",
  origin: "scan",
  score,
  score_reason: "reason",
  sources: [],
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...over,
});
const WED = new Date("2026-12-02T16:00:00Z");

test("comingFriday is in Los Angeles time", () => {
  assert.equal(comingFriday(WED), "2026-12-04");
  assert.equal(comingFriday(new Date("2026-12-04T20:00:00Z")), "2026-12-04");
  // Saturday 03:00 UTC is still Friday evening in Los Angeles.
  assert.equal(comingFriday(new Date("2026-12-05T03:00:00Z")), "2026-12-04");
});

test("whyNow reads the line from the notes, else the score reason", () => {
  assert.equal(whyNow({ notes: "x\n\nWhy now: soon", score_reason: "r" }), "soon");
  assert.equal(whyNow({ notes: "x", score_reason: "r" }), "r");
  assert.equal(whyNow({ notes: "", score_reason: null }), "");
});

test("the reminder lists the top five open ideas by score with their why-now lines", () => {
  const ideas = [idea("A", 50), idea("B", 90), idea("C", 70), idea("D", null), idea("E", 80), idea("F", 60), idea("Used", 99, { status: "used" })];
  const { subject, text } = reminderEmail({ ideas, issues: [], now: WED, baseUrl: "https://www.heyrupert.com/" });
  assert.equal(subject, "Newsletter: nothing drafted for Friday yet");
  assert.match(text, /^Newsletter for Friday, December 4\./);
  assert.match(text, /1\. B \(score 90\)\n   Why now: because of B\.\n2\. E \(score 80\)/);
  assert.ok(!text.includes("Used"));
  assert.ok(!/\d\. D\b/.test(text), "only five");
  assert.match(text, /5\. A \(score 50\)/);
  assert.match(text, /Open the newsletter: https:\/\/www.heyrupert.com\/admin\/newsletter$/);
});

test("the reminder says whether Friday's issue is scheduled or drafted", () => {
  const scheduled = reminderEmail({
    ideas: [],
    issues: [{ title: "T", has_email: true, sent_at: null, scheduled_for: "2026-12-04T16:00:00Z", updated_at: "2026-12-01T00:00:00Z" }],
    now: WED,
    baseUrl: "https://x.com",
  });
  assert.equal(scheduled.subject, "Newsletter: Friday's issue is scheduled");
  assert.match(scheduled.text, /Scheduled: "T" goes out Friday, December 4 at 8:00 AM \(Los Angeles time\)\./);
  assert.match(scheduled.text, /no open ideas/);
  const drafted = reminderEmail({ ideas: [], issues: [{ title: "", has_email: true, sent_at: null, scheduled_for: null, updated_at: "2026-12-01T00:00:00Z" }], now: WED, baseUrl: "https://x.com" });
  assert.equal(drafted.subject, "Newsletter: Friday's issue is drafted, not scheduled");
  assert.match(drafted.text, /"Untitled draft"/);
});
