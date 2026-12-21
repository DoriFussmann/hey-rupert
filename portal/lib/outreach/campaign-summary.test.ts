import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignSummary, firstSentence, theirWords, type SummaryReply } from "./campaign-summary.ts";

const r = (over: Partial<SummaryReply>): SummaryReply => ({
  id: "r", firm_id: "f", fund: "Fund", investor: "Pat", body: "Hi Nabil,\n\nThanks for reaching out. Please send the deck.\n\nBest,\nPat",
  received_at: "2026-12-11T12:00:00Z", unread: false, label_key: "interested", status: "new", status_at: null,
  recommendation: "Send the deck. Then follow up.", ...over,
});
const now = Date.parse("2026-12-21T12:00:00Z");
const sum = (replies: SummaryReply[], meetingFirms: string[] = []) => campaignSummary({ reached: 157, meetingFirms, now, replies });

test("one row per fund; passes folded with their words; waiting days and next step", () => {
  const s = sum([
    r({ id: "a", firm_id: "altair", fund: "AltaIR", investor: "Dmitry" }),
    r({ id: "b1", firm_id: "comp", fund: "Companyon", investor: "Firas", label_key: "not_now", received_at: "2026-12-14T12:00:00Z" }),
    r({ id: "b2", firm_id: "comp", fund: "Companyon", investor: "Firas", label_key: "pass", received_at: "2026-12-16T12:00:00Z", body: "Thanks for the update. It feels more like a feature. Come back next round.\n\nOn Mon, Dec 14, Nabil wrote:\n> hi" }),
    r({ id: "c", firm_id: "beta", fund: "Beta Boom", investor: "Kimmy", label_key: "other", unread: true, received_at: "2026-12-15T12:00:00Z" }),
    r({ id: "d", firm_id: "bbg", fund: "BBG", investor: "Susan", status: "in_discussions", status_at: "2026-12-12T12:00:00Z" }),
  ]);
  assert.equal(s.repliedFunds, 4);
  assert.deepEqual(s.interested, ["AltaIR", "BBG"]);
  assert.deepEqual(s.passed, [{ fund: "Companyon", investor: "Firas", said: "It feels more like a feature. Come back next round.", notNow: false }]);
  assert.deepEqual(s.todo.map((t) => [t.fund, t.waiting, t.unread]), [["AltaIR", 10, false], ["Beta Boom", 6, true]]);
  assert.equal(s.todo[0].next, "Send the deck.");
  assert.equal(s.todo[0].said, "Please send the deck.");
  assert.deepEqual(s.funnel.map((f) => f.count), [2, 0, 1, 0, 0, 0]);
});

test("the stage set last wins; a new reply after it waits but keeps the stage", () => {
  const s = sum([
    r({ id: "x1", firm_id: "x", status: "term_sheet", status_at: "2026-12-12T12:00:00Z" }),
    r({ id: "x2", firm_id: "x", received_at: "2026-12-19T12:00:00Z" }),
  ]);
  assert.equal(s.active[0].status, "term_sheet");
  assert.equal(s.active[0].replyId, "x2");
  assert.equal(s.todo[0].waiting, 2);
  assert.equal(s.meetings, 1);
  // Handled earlier, nothing since: not waiting.
  assert.deepEqual(sum([r({ status: "replied", status_at: "2026-12-12T12:00:00Z" })]).todo, []);
});

test("a fund the founder marked Passed: no quote from an interested reply, not counted as interested", () => {
  const s = sum([r({ status: "closed", status_at: "2026-12-13T12:00:00Z" })], ["z"]);
  assert.deepEqual(s.passed, [{ fund: "Fund", investor: "Pat", said: "", notNow: false }]);
  assert.deepEqual(s.interested, []);
  assert.equal(s.meetings, 1);
});

test("their words: no greeting, thank-yous, quoted thread or sign-off", () => {
  assert.equal(theirWords("Hi Nabil,\n\nThank you for reaching out. We don't invest in fintech. Best of luck.\n\nBest,\nJohn"), "We don't invest in fintech. Best of luck.");
  assert.equal(theirWords("Not one for us\n\n> earlier"), "Not one for us");
  assert.equal(firstSentence("x".repeat(200), 10), `${"x".repeat(9)}…`);
});

test("their words from real-looking replies: links, signatures and legal notices dropped", () => {
  assert.equal(theirWords("Thx not one for us\nCheers,\n\nKrishna\nwww.crane.vc <http://www.crane.vc/>\nThis message might contain confidential information."), "Thx not one for us");
  assert.equal(
    theirWords("Hi Nabil,\n\nThanks for reaching out. Could you fill out our intake form ( https://x.com/apply/ ) , which puts you in our pipeline?\n\nAll the best,\n\nKimmy\nLinkedIn ( https://l.in/k )"),
    "Could you fill out our intake form, which puts you in our pipeline?",
  );
  assert.equal(theirWords("Thank you for reaching out! We've created this short form\n<https://g.co/url?q=a.b&c=d>\nthat\nhelps us. We reply in 2 weeks.\n\nBest,\nS"), "We've created this short form that helps us. We reply in 2 weeks.");
  assert.equal(theirWords("Nabil, we don’t invest in fin tech.\n\nJ\n\nJOHN\nEVENTS ( https://x.com/e )"), "Nabil, we don’t invest in fin tech.");
});
