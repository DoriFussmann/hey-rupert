import assert from "node:assert/strict";
import { test } from "node:test";
import { bounceRate, hubFrom, hubRange, totalRow } from "./war-room-analytics.ts";

const row = (name: string, sent: number, bounced: number, opened: number, replies: number, meetings: number) => {
  const delivered = sent - bounced;
  return { name, sent, bounced, delivered, opened, openRate: delivered ? opened / delivered : null, replies, replyRate: delivered ? replies / delivered : null, meetings };
};

test("the period: a known preset, or 30 days", () => {
  assert.equal(hubRange("7d"), "7d");
  assert.equal(hubRange(["all", "7d"]), "all");
  assert.equal(hubRange("nonsense"), "30d");
  assert.equal(hubRange(undefined), "30d");
  assert.equal(hubFrom("day", "2026-12-07"), "2026-12-07");
  assert.equal(hubFrom("7d", "2026-12-07"), "2026-12-01");
  assert.equal(hubFrom("30d", "2026-12-07"), "2026-11-08");
  assert.equal(hubFrom("all", "2026-12-07"), null);
});

test("the total adds the counts and works the rates out from the sums", () => {
  const total = totalRow([row("Small", 10, 0, 10, 1, 0), row("Big", 1000, 100, 90, 8, 2)]);
  assert.equal(total.sent, 1010);
  assert.equal(total.delivered, 910);
  assert.equal(total.meetings, 2);
  // 100 of 910 opened: not the average of 100% and 10%.
  assert.equal(Math.round(total.openRate! * 1000), 110);
  assert.equal(Math.round(total.replyRate! * 10000), 99);
  assert.equal(Math.round(bounceRate(total)! * 1000), 99);
  const none = totalRow([]);
  assert.equal(none.openRate, null);
  assert.equal(bounceRate(none), null);
});
