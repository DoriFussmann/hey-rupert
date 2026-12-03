import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TEST_TOKEN,
  contactActions,
  contactsLeft,
  countsAsClick,
  leftoverPlaceholder,
  normaliseEmail,
  buildIssueEmail,
  confirmUrl,
  defaultScheduleTime,
  feedbackUrl,
  isArticleUrl,
  isLikelyEmail,
  isToken,
  issueStats,
  markdownToEmail,
  nextFridayAt,
  planContactSync,
  recipientRows,
  safeHref,
  scheduleProblems,
  sendProblems,
  tagsForClient,
  unsubscribeUrl,
  utcToZoned,
  zonedToUtc,
  type SendIssue,
  type SendSettings,
} from "./send.ts";

const BASE = "https://www.heyrupert.com";
const TOKEN = "a".repeat(64);
const ISSUE_ID = "11111111-2222-4333-8444-555555555555";

const issue = (over: Partial<SendIssue> = {}): SendIssue => ({
  id: ISSUE_ID,
  email: { subject: "What VCs fund now", preview: "The short version", body_md: "Hello.\n\nRead it: {{article_url}}" },
  article_url: "https://www.heyrupert.com/articles/what-vcs-fund",
  sent_at: null,
  scheduled_for: null,
  ...over,
});
const settings = (over: Partial<SendSettings> = {}): SendSettings => ({
  ending: "If this was useful, pass it on: {{article_url}}\n\nForwarded? Subscribe: {{subscribe_url}}\n\nFeedback: {{feedback_url}}",
  from_name: "Dori Fussmann",
  postal_address: "1 Main St\nSan Francisco, CA 94105",
  ...over,
});

// ---------------------------------------------------------------------------
// Markdown

test("markdownToEmail: paragraphs, headings, bold, italic, links, lists, quotes", () => {
  const md = [
    "## Why Now",
    "",
    "A **bold** and *italic* and __strong__ and _em_ line",
    "that continues.",
    "",
    "### Detail",
    "",
    "- one",
    "- two with [a link](https://example.com/x)",
    "",
    "1. first",
    "2. second",
    "",
    "> quoted",
    "> more",
    "",
    "See https://www.heyrupert.com/articles/x.",
    "",
    "---",
  ].join("\n");
  const { html, text } = markdownToEmail(md);
  assert.match(html, /<h2 style="[^"]+">Why Now<\/h2>/);
  assert.match(html, /<h3 style="[^"]+">Detail<\/h3>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<strong>strong<\/strong>/);
  assert.match(html, /<em>em<\/em>/);
  assert.match(html, /<ul style="[^"]+"><li style="[^"]+">one<\/li><li style="[^"]+">two with <a href="https:\/\/example.com\/x" style="color:#5C7A5E">a link<\/a><\/li><\/ul>/);
  assert.match(html, /<ol style="[^"]+"><li[^>]*>first<\/li><li[^>]*>second<\/li><\/ol>/);
  assert.match(html, /<blockquote[^>]*><p[^>]*>quoted<br>more<\/p><\/blockquote>/);
  assert.match(html, /<a href="https:\/\/www.heyrupert.com\/articles\/x"[^>]*>https:\/\/www.heyrupert.com\/articles\/x<\/a>\./, "the dot stays outside the link");
  assert.match(html, /<hr /);
  assert.match(html, /color:#2D2D2D/);

  assert.match(text, /^Why Now\n\nA bold and italic and strong and em line\nthat continues\./);
  assert.match(text, /- one\n- two with a link \(https:\/\/example.com\/x\)/);
  assert.match(text, /1\. first\n2\. second/);
  assert.match(text, /> quoted\n> more/);
  assert.ok(!text.includes("**"));
});

test("markdownToEmail escapes everything and lets no raw HTML through", () => {
  const { html, text } = markdownToEmail('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\nA & B "quoted" \'single\'');
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("<img"));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /A &amp; B &quot;quoted&quot; &#39;single&#39;/);
  assert.match(text, /<script>alert\(1\)<\/script>/, "the plain-text part keeps the characters as typed");
});

test("markdownToEmail makes only http and https links", () => {
  const { html, text } = markdownToEmail(
    "[click](javascript:alert(1)) [data](data:text/html,hi) [mail](mailto:a@b.co) [rel](/articles/x) [ok](https://a.com/p?q=1&r=2) [sp](JaVaScRiPt:alert(1))",
  );
  assert.ok(!/href="(?!https:\/\/a\.com)/.test(html), html);
  assert.ok(!html.toLowerCase().includes("javascript"));
  assert.match(html, /<a href="https:\/\/a.com\/p\?q=1&amp;r=2"[^>]*>ok<\/a>/);
  assert.match(text, /^click data mail rel ok \(https:\/\/a.com\/p\?q=1&r=2\) sp$/);
  // An address with its own parentheses keeps them.
  assert.match(markdownToEmail("[w](https://en.wikipedia.org/wiki/Seed_(finance)) after").html, /href="https:\/\/en.wikipedia.org\/wiki\/Seed_\(finance\)"[^>]*>w<\/a> after/);
  // A link whose words contain markup: escaped.
  assert.match(markdownToEmail("[<b>x</b>](https://a.com)").html, /&lt;b&gt;x&lt;\/b&gt;<\/a>/);
  // Quotes cannot break out of the href.
  assert.ok(!markdownToEmail('[x](https://a.com/"onmouseover="alert(1))').html.includes('"onmouseover'));
  assert.equal(safeHref("https://a.com"), "https://a.com/");
  assert.equal(safeHref("ftp://a.com"), null);
  assert.equal(safeHref("https://a.com/\nx"), null);
});

test("markdownToEmail: unmatched markers stay as typed, nesting is always valid", () => {
  assert.match(markdownToEmail("2 * 3 = 6 and snake_case_name and a ** b").html, /2 \* 3 = 6 and snake_case_name and a \*\* b/);
  const crossed = markdownToEmail("*a **b* c**").html;
  // Never <em><strong></em></strong>.
  assert.ok(!/<em>[^<]*<strong>[^]*<\/em>[^]*<\/strong>/.test(crossed), crossed);
  assert.match(markdownToEmail("**[a](https://a.com)**").html, /<strong><a href="https:\/\/a.com\/"[^>]*>a<\/a><\/strong>/);
});

test("markdownToEmail stays fast on hostile input", () => {
  const hostile = [
    "[".repeat(100_000),
    "[a](".repeat(30_000),
    "*".repeat(100_000),
    "**a".repeat(40_000),
    "_".repeat(100_000),
    "http://".repeat(20_000),
    "https://a.com/" + ".".repeat(100_000) + "x",
    "> ".repeat(50_000),
    "- ".repeat(50_000),
    "# ".repeat(50_000),
    "{{".repeat(50_000),
    "](".repeat(50_000),
    ("[a](".repeat(70) + ")").repeat(1000),
    ("[a](".repeat(500) + ")").repeat(200),
    "[x](" + "(".repeat(1900) + ")".repeat(5),
  ];
  for (const input of hostile) {
    const started = performance.now();
    markdownToEmail(input);
    const ms = performance.now() - started;
    assert.ok(ms < 1500, `${JSON.stringify(input.slice(0, 12))}… took ${ms.toFixed(0)} ms`);
  }
});

// ---------------------------------------------------------------------------
// The issue email

test("buildIssueEmail fills the placeholders and adds feedback, footer and headers", () => {
  const built = buildIssueEmail({ issue: issue(), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE });
  const unsub = `${BASE}/api/newsletter/unsubscribe?t=${TOKEN}`;
  assert.equal(built.subject, "What VCs fund now");
  assert.deepEqual(built.headers, { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  assert.ok(!built.html.includes("{{") && !built.text.includes("{{"));
  assert.match(built.html, /href="https:\/\/www.heyrupert.com\/articles\/what-vcs-fund"/);
  assert.match(built.html, /href="https:\/\/www.heyrupert.com\/newsletter"/);
  assert.ok(built.html.includes(`feedback?t=${TOKEN}&amp;i=${ISSUE_ID}&amp;v=useful`));
  assert.ok(built.html.includes(`feedback?t=${TOKEN}&amp;i=${ISSUE_ID}&amp;v=not_useful`));
  assert.match(built.html, />Useful<\/a> · <a[^>]*>Not useful<\/a>/);
  assert.ok(built.html.includes(`href="${unsub}"`));
  assert.match(built.html, /1 Main St<br>San Francisco, CA 94105/);
  assert.match(built.html, /<div style="display:none[^"]*">The short version<\/div>/, "the preview line is hidden preheader text");
  assert.match(built.text, /Read it: https:\/\/www.heyrupert.com\/articles\/what-vcs-fund/);
  assert.match(built.text, /Feedback: https:\/\/www.heyrupert.com\/api\/newsletter\/feedback\?t=a+&i=[-0-9a-f]+&v=useful/);
  assert.ok(built.text.includes(`Unsubscribe: ${unsub}`));
  assert.match(built.text, /1 Main St\nSan Francisco, CA 94105/);
});

test("buildIssueEmail refuses to build with a placeholder left unfilled", () => {
  assert.throws(() => buildIssueEmail({ issue: issue({ email: { subject: "Hi {{first_name}}", preview: "", body_md: "x" } }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /subject.*\{\{first_name\}\}/);
  assert.throws(() => buildIssueEmail({ issue: issue({ email: { subject: "Hi", preview: "", body_md: "See {{ unknown }}" } }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /email body/);
  assert.throws(() => buildIssueEmail({ issue: issue(), settings: settings({ ending: "Bye {{name}}" }), contact: { token: TOKEN }, baseUrl: BASE }), /standard ending/);
  assert.throws(() => buildIssueEmail({ issue: issue({ article_url: null }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /article/);
  assert.throws(() => buildIssueEmail({ issue: issue(), settings: settings({ postal_address: " " }), contact: { token: TOKEN }, baseUrl: BASE }), /postal address/);
  assert.throws(() => buildIssueEmail({ issue: issue({ email: null }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /no email draft/);
});

test("buildIssueEmail escapes the postal address and from name", () => {
  const built = buildIssueEmail({ issue: issue(), settings: settings({ from_name: "<b>Dori</b>", postal_address: "<script>x</script>" }), contact: { token: TOKEN }, baseUrl: BASE });
  assert.ok(!built.html.includes("<script>x"));
  assert.ok(!built.html.includes("<b>Dori"));
});

// ---------------------------------------------------------------------------
// Checks

test("sendProblems lists what blocks a send", () => {
  assert.deepEqual(sendProblems({ issue: issue(), settings: settings(), recipients: 3 }), []);
  assert.ok(sendProblems({ issue: issue({ email: null }), settings: settings(), recipients: 3 }).some((p) => /email draft/.test(p)));
  assert.ok(sendProblems({ issue: issue({ article_url: null }), settings: settings(), recipients: 3 }).some((p) => /article's web address/.test(p)));
  assert.ok(sendProblems({ issue: issue({ article_url: "https://evil.com/articles/x" }), settings: settings(), recipients: 3 }).some((p) => /must start with https:\/\/www.heyrupert.com/.test(p)));
  assert.ok(sendProblems({ issue: issue(), settings: settings({ postal_address: "" }), recipients: 3 }).some((p) => /postal address.*required for bulk email/.test(p)));
  assert.ok(sendProblems({ issue: issue(), settings: settings(), recipients: 0 }).some((p) => /at least one recipient/.test(p)));
  assert.ok(sendProblems({ issue: issue(), settings: settings(), recipients: 201 }).some((p) => /at most 200.*limit is 200/.test(p)));
  assert.deepEqual(sendProblems({ issue: issue(), settings: settings(), recipients: 200 }), []);
  // A sent issue can go to people who have not had it: no refusal (the per-person claim stops a second copy).
  assert.deepEqual(sendProblems({ issue: issue({ sent_at: "2026-12-01T00:00:00Z" }), settings: settings(), recipients: 3 }), []);
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.ok(sendProblems({ issue: issue({ scheduled_for: "2026-12-05T16:00:00Z" }), settings: settings(), recipients: 3, now }).some((p) => /scheduled/.test(p)));
  assert.deepEqual(sendProblems({ issue: issue({ scheduled_for: "2026-12-01T16:00:00Z" }), settings: settings(), recipients: 3, now }), [], "a schedule whose time has passed is a sent issue");
  assert.ok(sendProblems({ issue: issue({ email: { subject: "x", preview: "", body_md: "{{oops}}" } }), settings: settings(), recipients: 3 }).some((p) => /placeholder/.test(p)));
  // A test send ignores the count and "already sent".
  assert.deepEqual(sendProblems({ issue: issue({ sent_at: "2026-12-01T00:00:00Z" }), settings: settings(), recipients: 0, test: true }), []);
});

test("isArticleUrl accepts only the site's own https addresses", () => {
  assert.ok(isArticleUrl("https://www.heyrupert.com/articles/x"));
  assert.ok(isArticleUrl("https://heyrupert.com/articles/x"));
  for (const bad of ["http://www.heyrupert.com/articles/x", "https://www.heyrupert.com/", "https://heyrupert.com.evil.com/x", "https://user@www.heyrupert.com/x", "https://www.heyrupert.com:8443/x", "javascript:alert(1)", "", null]) {
    assert.equal(isArticleUrl(bad), false, String(bad));
  }
});

test("scheduleProblems: in the future and within 30 days", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  assert.deepEqual(scheduleProblems("2026-12-05T16:00:00Z", now), []);
  assert.ok(scheduleProblems("2026-12-03T11:00:00Z", now).length);
  assert.ok(scheduleProblems("2027-01-10T00:00:00Z", now).length);
  assert.ok(scheduleProblems("not a date", now).length);
});

// ---------------------------------------------------------------------------
// Contacts

test("tagsForClient: Live is a client, any other stage is onboarding", () => {
  assert.deepEqual(tagsForClient("live"), ["client"]);
  for (const stage of ["sow", "service_order", "nda", "intake", "setup", null]) assert.deepEqual(tagsForClient(stage), ["onboarding"]);
});

test("planContactSync adds new people, tags them, and skips archived and internal clients", () => {
  const plan = planContactSync({
    clients: [
      { email: "Live@A.com", name: "Ann", stage: "live" },
      { email: "setup@b.com", name: "Ben", stage: "setup" },
      { email: "old@c.com", stage: "live", archived: true },
      { email: "sandbox@d.com", stage: "live", internal: true },
      { email: "not an email", stage: "live" },
    ],
    prospects: [
      { email: "pros@e.com", name: "Pat" },
      { email: "live@a.com", name: "Ann again" },
      { email: "converted@f.com", client_id: "x" },
    ],
    existing: [],
  });
  assert.deepEqual(plan.updates, []);
  assert.deepEqual(plan.inserts, [
    { email: "live@a.com", name: "Ann", tags: ["client"] },
    { email: "setup@b.com", name: "Ben", tags: ["onboarding"] },
    { email: "pros@e.com", name: "Pat", tags: ["prospect"] },
  ]);
});

test("planContactSync never resubscribes and never drops the subscriber tag", () => {
  const plan = planContactSync({
    clients: [
      { email: "gone@a.com", stage: "live" },
      { email: "bounce@a.com", stage: "live" },
      { email: "pending@a.com", stage: "setup" },
      { email: "SUB@a.com", stage: "live" },
    ],
    prospects: [],
    existing: [
      { id: "1", email: "gone@a.com", tags: ["onboarding"], status: "unsubscribed" },
      { id: "2", email: "bounce@a.com", tags: ["client"], status: "bounced" },
      { id: "3", email: "pending@a.com", tags: ["subscriber"], status: "pending" },
      { id: "4", email: "sub@a.com", tags: ["subscriber", "prospect"], status: "subscribed" },
      { id: "5", email: "nobody@a.com", tags: ["client"], status: "subscribed" },
    ],
  });
  assert.deepEqual(plan.inserts, []);
  assert.deepEqual(plan.updates, [
    { id: "1", tags: ["client"] },
    { id: "3", tags: ["onboarding", "subscriber"] },
    { id: "4", tags: ["client", "subscriber"] },
  ]);
  // The plan has no status at all: sync cannot change one.
  for (const row of [...plan.inserts, ...plan.updates]) assert.ok(!("status" in row));
});

test("isLikelyEmail", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.org"]) assert.ok(isLikelyEmail(ok), ok);
  for (const bad of ["", "a", "a@b", "a@b.c", "a b@c.com", "<a@b.com>", "a@@b.com", "a@b..com", `${"a".repeat(250)}@b.com`, 5]) assert.equal(isLikelyEmail(bad), false, String(bad));
});

// ---------------------------------------------------------------------------
// Links and times

test("link builders and token check", () => {
  assert.equal(unsubscribeUrl(`${BASE}/`, TOKEN), `${BASE}/api/newsletter/unsubscribe?t=${TOKEN}`);
  assert.equal(confirmUrl(BASE, TOKEN), `${BASE}/api/newsletter/confirm?t=${TOKEN}`);
  assert.equal(feedbackUrl(BASE, TOKEN, ISSUE_ID, "not_useful"), `${BASE}/api/newsletter/feedback?t=${TOKEN}&i=${ISSUE_ID}&v=not_useful`);
  assert.ok(isToken(TOKEN));
  for (const bad of [TEST_TOKEN, "A".repeat(64), "a".repeat(63), `${"a".repeat(64)} `, null]) assert.equal(isToken(bad), false, String(bad));
});

test("nextFridayAt", () => {
  assert.equal(nextFridayAt(new Date("2026-12-03T10:00:00Z"), 16).toISOString(), "2026-12-04T16:00:00.000Z");
  assert.equal(nextFridayAt(new Date("2026-12-04T15:59:00Z"), 16).toISOString(), "2026-12-04T16:00:00.000Z");
  assert.equal(nextFridayAt(new Date("2026-12-04T16:00:00Z"), 16).toISOString(), "2026-12-11T16:00:00.000Z");
  assert.equal(nextFridayAt(new Date("2026-12-06T00:00:00Z"), 15).toISOString(), "2026-12-11T15:00:00.000Z");
});

test("Los Angeles times, winter and summer", () => {
  assert.equal(zonedToUtc("2026-12-11", "08:00", "America/Los_Angeles")?.toISOString(), "2026-12-11T16:00:00.000Z");
  assert.equal(zonedToUtc("2026-07-10", "08:00", "America/Los_Angeles")?.toISOString(), "2026-07-10T15:00:00.000Z");
  assert.deepEqual(utcToZoned(new Date("2026-12-11T16:00:00Z"), "America/Los_Angeles"), { date: "2026-12-11", time: "08:00" });
  assert.equal(defaultScheduleTime(new Date("2026-12-03T20:00:00Z")).toISOString(), "2026-12-04T16:00:00.000Z");
  // Friday after 8:00 in Los Angeles: the next week.
  assert.equal(defaultScheduleTime(new Date("2026-12-04T17:00:00Z")).toISOString(), "2026-12-11T16:00:00.000Z");
  assert.equal(zonedToUtc("bad", "08:00", "America/Los_Angeles"), null);
});

// ---------------------------------------------------------------------------
// Numbers

test("issueStats counts each recipient once", () => {
  const sends = [
    { id: "s1", contact_id: "c1", email: "a@x.com", resend_id: "r1", status: "sent" },
    { id: "s2", contact_id: "c2", email: "b@x.com", resend_id: "r2", status: "sent" },
    { id: "s3", contact_id: "c3", email: "c@x.com", resend_id: null, status: "failed", error: "Not sent: x" },
    { id: "s4", contact_id: "c4", email: "d@x.com", resend_id: "r4", status: "scheduled", scheduled_for: "2026-12-05T16:00:00Z" },
    { id: "s5", contact_id: "c5", email: "e@x.com", resend_id: "r5", status: "scheduled", scheduled_for: "2026-12-01T16:00:00Z" },
  ];
  const events = [
    { resend_id: "r1", type: "delivered" },
    { resend_id: "r1", type: "opened" },
    { resend_id: "r1", type: "opened" },
    { resend_id: "r1", type: "clicked" },
    { resend_id: "r1", type: "clicked" },
    { resend_id: "r2", type: "bounced" },
    { resend_id: "r5", type: "delivered" },
    { resend_id: "r5", type: "complained" },
    { resend_id: "other", type: "opened" },
  ];
  const feedback = [
    { contact_id: "c1", value: "useful" },
    { contact_id: "c2", value: "not_useful" },
    { contact_id: "stranger", value: "useful" },
  ];
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.deepEqual(issueStats(sends, events, feedback, now), {
    sent: 3,
    scheduled: 1,
    failed: 1,
    delivered: 2,
    opened: 1,
    clicked: 1,
    bounced: 1,
    complained: 1,
    useful: 1,
    not_useful: 1,
  });
  const rows = recipientRows(sends, events, feedback, now);
  assert.equal(rows[0].email, "a@x.com");
  assert.deepEqual({ ...rows[0], id: undefined }, { id: undefined, contact_id: "c1", email: "a@x.com", status: "sent", error: null, retryable: false, delivered: true, opened: true, clicked: true, bounced: false, feedback: "useful" });
  assert.equal(rows.find((r) => r.email === "c@x.com")?.retryable, true);
  assert.equal(rows.find((r) => r.email === "e@x.com")?.status, "sent", "a scheduled email whose time has passed counts as sent");
});

test("the sender's display name can never add a header or an address", async () => {
  const { withSenderName } = await import("../email-from.ts");
  assert.equal(withSenderName("Rupert <hello@mail.heyrupert.com>", "Dori Fussmann"), '"Dori Fussmann" <hello@mail.heyrupert.com>');
  assert.equal(withSenderName("hello@heyrupert.com", "Dori Fussmann"), '"Dori Fussmann" <hello@heyrupert.com>');
  // Commas, quotes and backslashes are removed; the name is always one quoted string.
  assert.equal(withSenderName("hello@heyrupert.com", 'Fussmann, Dori "D" \\ x'), '"Fussmann Dori D x" <hello@heyrupert.com>');
  assert.equal(withSenderName("Rupert <hello@heyrupert.com>", ""), "Rupert <hello@heyrupert.com>");
  assert.equal(withSenderName("Rupert <hello@heyrupert.com>", undefined), "Rupert <hello@heyrupert.com>");
  const hostile = withSenderName("Rupert <hello@heyrupert.com>", 'Evil" <x@evil.com>\r\nBcc: y@evil.com');
  assert.match(hostile, /^"[^"]*" <hello@heyrupert\.com>$/);
  assert.doesNotMatch(hostile, /[\r\n,\\]|@evil|<x/);
  assert.equal((hostile.match(/@/g) ?? []).length, 1);
});

// ---------------------------------------------------------------------------
// Review fixes

test("addresses are normalised and only a small set of characters is accepted", () => {
  assert.equal(normaliseEmail("  Ann.Smith+news@Example.COM "), "ann.smith+news@example.com");
  for (const ok of ["ann@example.com", "o'brien@example.co.uk", "a_b-c+d@sub-domain.example.org"]) assert.ok(isLikelyEmail(ok), ok);
  for (const bad of ["a*@example.com", "*@example.com", "a%b@example.com", "a,b@example.com", "a(b)@example.com", "a b@example.com", "a\tb@example.com", "a\u0000@example.com", "a@exa*mple.com", "a@example.c0m", ".a@example.com", "a.@example.com", "a@-example.com"]) {
    assert.equal(isLikelyEmail(bad), false, JSON.stringify(bad));
  }
});

test("planContactSync skips archived and poor-fit prospects, and untags archived clients", () => {
  const plan = planContactSync({
    clients: [{ email: "Gone@A.com", stage: "live", archived: true }],
    prospects: [
      { email: "fit@a.com", status: "call_done" },
      { email: "nofit@a.com", status: "not_a_fit" },
      { email: "cancel@a.com", status: "cancelled" },
      { email: "noshow@a.com", status: "no_show" },
      { email: "old@a.com", status: "follow_up", archived: true },
    ],
    existing: [
      { id: "1", email: "gone@a.com", tags: ["client", "subscriber"], status: "unsubscribed" },
      { id: "2", email: "nofit@a.com", tags: ["subscriber"], status: "subscribed" },
    ],
  });
  assert.deepEqual(plan.inserts, [{ email: "fit@a.com", name: null, tags: ["prospect"] }]);
  assert.deepEqual(plan.updates, [{ id: "1", tags: ["subscriber"] }], "the archived client keeps the contact, its subscriber tag and its status");
});

test("contactActions: which buttons the admin gets", () => {
  const c = (over: Record<string, unknown>) => ({ status: "subscribed", source: "system", confirmed_at: null, unsubscribed_at: null, ...over }) as Parameters<typeof contactActions>[0];
  assert.deepEqual(contactActions(c({})), { canUnsubscribe: true, canResubscribe: false, needsConfirm: false });
  assert.deepEqual(contactActions(c({ status: "pending", source: "website" })), { canUnsubscribe: true, canResubscribe: false, needsConfirm: false });
  assert.deepEqual(contactActions(c({ status: "bounced" })), { canUnsubscribe: false, canResubscribe: false, needsConfirm: false });
  assert.deepEqual(contactActions(c({ status: "unsubscribed" })), { canUnsubscribe: false, canResubscribe: true, needsConfirm: false });
  assert.deepEqual(contactActions(c({ status: "unsubscribed", unsubscribed_at: "2026-12-01T00:00:00Z" })), { canUnsubscribe: false, canResubscribe: true, needsConfirm: true });
  assert.deepEqual(contactActions(c({ status: "unsubscribed", source: "website" })), { canUnsubscribe: false, canResubscribe: false, needsConfirm: false }, "a site sign-up that never confirmed");
  assert.equal(contactActions(c({ status: "unsubscribed", source: "website", confirmed_at: "2026-11-01T00:00:00Z" })).canResubscribe, true);
});

test("any {{ … }} left over is caught, however long or across lines, and the body must link the article", () => {
  assert.equal(leftoverPlaceholder("fine { } {x}"), null);
  assert.equal(leftoverPlaceholder("a {{ lonely"), null);
  assert.equal(leftoverPlaceholder(`see {{${"x".repeat(200)}}}`)?.endsWith("…"), true);
  assert.equal(leftoverPlaceholder("see {{first\nname}} now"), "{{first name}}");
  const started = performance.now();
  leftoverPlaceholder("{{".repeat(200_000));
  assert.ok(performance.now() - started < 200);
  assert.throws(() => buildIssueEmail({ issue: issue({ email: { subject: "S", preview: "", body_md: `Read: {{article_url}} {{${"long".repeat(40)}}}` } }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /email body.*placeholder/);
  assert.throws(() => buildIssueEmail({ issue: issue({ email: { subject: "S", preview: "", body_md: "Read: {{article_url}} {{first\nname}}" } }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /placeholder/);
  // The ending has the link, but the body does not: refused.
  assert.throws(() => buildIssueEmail({ issue: issue({ email: { subject: "S", preview: "", body_md: "No link here." } }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }), /no link to the article/);
  assert.ok(sendProblems({ issue: issue({ email: { subject: "S", preview: "", body_md: "No link here." } }), settings: settings(), recipients: 1 }).some((p) => /no link to the article/.test(p)));
  // The article's address written out in full counts.
  assert.ok(buildIssueEmail({ issue: issue({ email: { subject: "S", preview: "", body_md: "Read https://www.heyrupert.com/articles/what-vcs-fund" } }), settings: settings(), contact: { token: TOKEN }, baseUrl: BASE }));
});

test("clicks on the unsubscribe, feedback and confirm links are not counted as clicks", () => {
  const sends = [
    { id: "s1", contact_id: "c1", email: "a@x.com", resend_id: "r1", status: "sent" },
    { id: "s2", contact_id: "c2", email: "b@x.com", resend_id: "r2", status: "sent" },
  ];
  const events = [
    { resend_id: "r1", type: "clicked", link: `${BASE}/api/newsletter/unsubscribe?t=${TOKEN}` },
    { resend_id: "r1", type: "clicked", link: `${BASE}/api/newsletter/feedback?t=${TOKEN}&i=x&v=useful` },
    { resend_id: "r2", type: "clicked", link: `${BASE}/articles/what-vcs-fund` },
    { resend_id: "r2", type: "clicked", link: null },
  ];
  assert.equal(issueStats(sends, events, []).clicked, 1);
  assert.deepEqual(recipientRows(sends, events, []).map((r) => r.clicked), [false, true]);
  assert.equal(countsAsClick({ resend_id: "r", type: "opened", link: `${BASE}/api/newsletter/unsubscribe` }), true);
  assert.equal(countsAsClick({ resend_id: "r", type: "clicked", link: `${BASE}/api/newsletter/unsubscribe-guide` }), true);
});

test("contactsLeft: subscribed people who have not had the issue", () => {
  const contacts = [
    { id: "a", status: "subscribed" },
    { id: "b", status: "subscribed" },
    { id: "c", status: "subscribed" },
    { id: "d", status: "unsubscribed" },
  ] as const;
  const recipients = [
    { contact_id: "a", retryable: false },
    { contact_id: "b", retryable: true },
  ];
  assert.deepEqual(contactsLeft(contacts as unknown as { id: string; status: "subscribed" }[], recipients), ["b", "c"]);
});
