import assert from "node:assert/strict";
import { test } from "node:test";
import { groupSequenceSteps } from "./group-campaign.ts";
import { FALLBACK_OPT_OUT_LINE } from "./live.ts";
import { copyStepCell } from "./readiness.ts";
import { compareCampaignCopy, copyClientState, copyDiff, copySummary, readableText, sanitizeEmailHtml, type CopyFooter, type EmailCompare } from "./copy-diff.ts";

// The Copy step's comparison (CEO, 2026-12-06): both sides kept, each email's difference named.

const footer: CopyFooter = { optOutLine: FALLBACK_OPT_OUT_LINE, postalAddress: "100 Congress Ave, Suite 2000, Austin, TX 78701" };
const BODY1 = "Hi {{first_name}},\n\nWe're raising a seed round.\n\n• $600K ARR\n• 3x year on year\n\nDeck: https://deck.example.com/acme\n\nBest,\nDana";
const BODY2 = "Hi {{first_name}}, following up on my note.";

/** Rupert's sequence exactly as groupSequenceSteps writes it to Instantly (the footer under email 1). */
const rupert = () =>
  groupSequenceSteps({ emails: [{ subject: "Acme, seed round", body: BODY1 }, { subject: "", body: BODY2 }] }, { ...footer, delays: [7], delayUnit: "days" }).map((s) => ({ subject: s.variants[0].subject, body: s.variants[0].body }));
const one = (subject: string, body: string) => ({ variants: [{ subject, body }] });
const asInstantly = () => rupert().map((s) => one(s.subject, s.body));
const labelsOf = (instantly: { variants: { subject: string; body: string }[] }[]) => compareCampaignCopy(rupert(), instantly, footer).map((e) => e.labels);

test("what Rupert's email 1 ends with: the opt-out line, then the client's postal address", () => {
  const text = readableText(rupert()[0].body);
  assert.ok(text.endsWith(`${FALLBACK_OPT_OUT_LINE}\n${footer.postalAddress}`));
  assert.ok(readableText(rupert()[1].body).includes(footer.postalAddress), "the follow-up carries the address too");
});

test("matches: Instantly holds exactly what Rupert writes", () => {
  assert.deepEqual(labelsOf(asInstantly()), [["Matches"], ["Matches"]]);
});

test("missing address: Instantly's email 1 ends at the opt-out line (the production case)", () => {
  const i = asInstantly();
  i[0] = one(i[0].variants[0].subject, i[0].variants[0].body.replace(`<div>${footer.postalAddress}</div>`, ""));
  assert.deepEqual(labelsOf(i), [["Missing address"], ["Matches"]]);
  // The opt-out line gone too: both footer pieces named, no "Text differs".
  const both = asInstantly();
  both[0] = one(both[0].variants[0].subject, both[0].variants[0].body.replace(`<div>${footer.postalAddress}</div>`, "").replace(`<div>If this isn&#39;t relevant, tell me and I won&#39;t follow up.</div>`, "").replace(`<div>If this isn't relevant, tell me and I won't follow up.</div>`, ""));
  assert.deepEqual(labelsOf(both)[0], ["Missing address", "Missing footer line"]);
});

test("formatting differs (a difference since 2026-12-22): real list vs typed bullets; a different number of blank lines; bold", () => {
  const i = asInstantly();
  const list = i[0].variants[0].body.replace("<div>• $600K ARR</div><div>• 3x year on year</div>", "<ul><li>$600K ARR</li><li>3x year on year</li></ul>");
  assert.notEqual(list, i[0].variants[0].body, "fixture: the bullets were replaced");
  assert.deepEqual(labelsOf([one(i[0].variants[0].subject, list), i[1]])[0], ["Formatting differs"]);
  const blanks = i[0].variants[0].body.replace("<div><br /></div><div>We&#39;re", "<div>We&#39;re").replace("<div><br /></div><div>We're", "<div>We're");
  assert.notEqual(blanks, i[0].variants[0].body, "fixture: a blank line removed");
  assert.deepEqual(labelsOf([one(i[0].variants[0].subject, blanks), i[1]])[0], ["Formatting differs"]);
  const bold = i[1].variants[0].body.replace("following up", "<b>following up</b>");
  assert.deepEqual(labelsOf([i[0], one("", bold)])[1], ["Formatting differs"]);
});

test("link, variable, subject and text differences are named apart", () => {
  const i = asInstantly();
  const b = i[0].variants[0].body;
  assert.deepEqual(labelsOf([one(i[0].variants[0].subject, b.replace("deck.example.com/acme", "deck.example.com/old")), i[1]])[0], ["Link differs"]);
  assert.deepEqual(labelsOf([one(i[0].variants[0].subject, b.replace("{{firstName}}", "there")), i[1]])[0], ["Variable differs", "Text differs"]);
  assert.deepEqual(labelsOf([one("Acme seed round!!", b), i[1]])[0], ["Subject differs"]);
  assert.deepEqual(labelsOf([one(i[0].variants[0].subject, b.replace("seed round", "Series A")), i[1]])[0], ["Text differs"]);
});

test("missing in / extra in Instantly; every variant compared", () => {
  const i = asInstantly();
  assert.deepEqual(labelsOf([i[0]]), [["Matches"], ["Missing in Instantly"]]);
  assert.deepEqual(labelsOf([...i, one("", "<div>A third email</div>")])[2], ["Extra in Instantly"]);
  const twoVariants = [{ variants: [i[0].variants[0], { subject: i[0].variants[0].subject, body: i[0].variants[0].body.replace("seed", "pre-seed") }] }, i[1]];
  const e = compareCampaignCopy(rupert(), twoVariants, footer)[0];
  assert.deepEqual(e.labels, ["Text differs"]);
  assert.equal(e.instantly?.variants, 2);
});

const email = (n: number, labels: EmailCompare["labels"]): EmailCompare => ({ n, labels, rupert: null, instantly: null });

test("panel summary and client state: watch for any difference, formatting included; ok only when identical", () => {
  const dex = [email(1, ["Missing address"]), email(2, ["Matches"]), email(1, ["Missing address"]), email(2, ["Matches"])];
  assert.equal(copySummary(dex), "2 emails differ: Missing address (2)");
  assert.equal(copyClientState(dex), "watch");
  assert.equal(copySummary([email(1, ["Matches"]), email(2, ["Matches"])]), "Matches");
  const fmt = [email(1, ["Formatting differs"]), email(2, ["Formatting differs"]), email(3, ["Formatting differs"])];
  assert.equal(copySummary(fmt), "3 emails differ: Formatting differs (3)");
  assert.equal(copyClientState(fmt), "watch");
  assert.equal(copySummary([email(1, ["Subject differs", "Text differs"])]), "1 email differs: Subject differs (1), Text differs (1)");
  // The step's cell (unchanged): a result stored before formatting counted keeps its note; an issue is a watch naming it. Never red.
  const confirmed = { state: "ok" as const, value: "v3", detail: "Copy v3, confirmed by the client." };
  const ok = copyStepCell({ confirmed, campaigns: [{ label: "Market Fit", words: { state: "match", formatting: 2 } }] });
  assert.equal(ok.state, "ok");
  assert.match(ok.detail, /2 emails differ only in formatting/);
  const watch = copyStepCell({ confirmed, campaigns: [{ label: "Market Fit", words: { state: "differ", differ: [1], issues: "email 1: Missing address" } }] });
  assert.equal(watch.state, "watch");
  assert.match(watch.detail, /Market Fit \(email 1: Missing address\)/);
});

test("the diff: lines kept in step, changed words marked on each side", () => {
  const d = copyDiff("Hi Dana,\nWe raised 3x.\nBest", "Hi Dana,\nWe raised 4x.\nBest\nPS");
  assert.deepEqual(d.left[1], [{ text: "We raised ", changed: false }, { text: "3x.", changed: true }]);
  assert.deepEqual(d.right[1], [{ text: "We raised ", changed: false }, { text: "4x.", changed: true }]);
  assert.deepEqual(d.left[0], [{ text: "Hi Dana,", changed: false }]);
  assert.equal(d.left.length, 3);
  assert.deepEqual(d.right[3], [{ text: "PS", changed: true }], "a line only on the right is added there");
});

test("readable text and the sanitiser", () => {
  assert.equal(readableText("<div>Hi,</div><div><br /></div><div>• one</div><ul><li>two</li></ul>"), "Hi,\n\n• one\n• two");
  const safe = sanitizeEmailHtml('<div onclick="x()" style="color:red">a<script>bad()</script><a href="javascript:alert(1)">j</a> <a href="https://x.co/y">ok</a><img src=x onerror=alert(1)><b>B</b></div>');
  assert.equal(safe, '<div>a<a>j</a> <a href="https://x.co/y" rel="noopener noreferrer" target="_blank">ok</a><b>B</b></div>');
  assert.equal(sanitizeEmailHtml("a < b\nc"), "a &lt; b<br />c");
});
