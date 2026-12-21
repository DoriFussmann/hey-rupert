import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignSummary, firstSentence, type SummaryReply } from "./campaign-summary.ts";

const r = (over: Partial<SummaryReply>): SummaryReply => ({
  id: "r", firm_id: "f", fund: "Fund", investor: "Pat", preview: "Thanks. More.", received_at: "2026-12-11T12:00:00Z",
  unread: false, label_key: "interested", status: "new", recommendation: "Send the deck. Then follow up.", ...over,
});
const now = Date.parse("2026-12-21T12:00:00Z");

test("one row per fund; passes folded; waiting days and next step", () => {
  const s = campaignSummary({
    reached: 157,
    meetingFirms: [],
    now,
    replies: [
      r({ id: "a", firm_id: "altair", fund: "AltaIR", investor: "Dmitry", preview: "Please send the deck. Thanks!" }),
      r({ id: "b1", firm_id: "comp", fund: "Companyon", investor: "Firas", label_key: "not_now", received_at: "2026-12-14T12:00:00Z" }),
      r({ id: "b2", firm_id: "comp", fund: "Companyon", investor: "Firas", label_key: "pass", received_at: "2026-12-16T12:00:00Z", preview: "Not for us." }),
      r({ id: "c", firm_id: "beta", fund: "Beta Boom", investor: "Kimmy", label_key: "other", unread: true, received_at: "2026-12-15T12:00:00Z" }),
      r({ id: "d", firm_id: "bbg", fund: "BBG", investor: "Susan", status: "in_discussions" }),
      r({ id: "e", firm_id: "x", fund: "Xcap", investor: "Lee", label_key: "pass", status: "meeting" }),
    ],
  });
  assert.equal(s.repliedFunds, 5);
  assert.equal(s.repliedInvestors, 5);
  assert.deepEqual(s.interested, ["AltaIR", "BBG"]);
  assert.equal(s.meetings, 1);
  assert.deepEqual(s.passed, [{ fund: "Companyon", investor: "Firas", said: "Not for us.", notNow: false }]);
  assert.deepEqual(s.todo.map((t) => [t.fund, t.waiting, t.unread]), [["AltaIR", 10, false], ["Beta Boom", 6, true]]);
  assert.equal(s.todo[0].next, "Send the deck.");
  assert.equal(s.todo[0].said, "Please send the deck.");
  // A pass the founder moved on (a meeting) stays in the tracker.
  assert.ok(s.active.some((t) => t.fund === "Xcap" && t.waiting === null));
  assert.deepEqual(s.funnel.map((f) => f.count), [2, 0, 1, 1, 0, 0]);
});

test("closed is passed, whatever the label", () => {
  const s = campaignSummary({ reached: 1, meetingFirms: ["z"], now, replies: [r({ status: "closed" })] });
  assert.equal(s.active.length, 0);
  assert.equal(s.passed.length, 1);
  assert.equal(s.meetings, 1);
});

test("first sentence, cut at a limit", () => {
  assert.equal(firstSentence("Hi there.  Second."), "Hi there.");
  assert.equal(firstSentence("No stop here"), "No stop here");
  assert.equal(firstSentence("x".repeat(200), 10), `${"x".repeat(9)}…`);
});
