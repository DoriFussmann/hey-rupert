import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDb } from "./fake-db.ts";
import { articleFingerprint } from "./push.ts";
import { PUSH_MIGRATION_MISSING, claimExportRun, hashToken, isPushSchemaMissing, newExportToken, pushIssueRun } from "./push-run.ts";
import type { IssueArticle } from "./write.ts";

const ISSUE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const T0 = new Date("2026-12-05T18:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;

function article(over: Partial<IssueArticle> = {}): IssueArticle {
  return {
    title: "How Seed Founders Should Read the Fund Data for 2027 Rounds",
    description: "Most seed funds now ask for proof before a first meeting. Here is what the numbers say, and what to send before you ask an investor for any of their time.",
    slug: "seed-founders-fund-data",
    short_answer: "Raise from funds that invest at your stage.",
    body_md: "## Why does stage matter?\n\nBody text.",
    faqs: [
      { question: "Q1?", answer: "A1." },
      { question: "Q2?", answer: "A2." },
      { question: "Q3?", answer: "A3." },
    ],
    key_takeaways: ["One.", "Two.", "Three."],
    where_things_stand: "As of December 2026, the median seed round was $3.1M. Most funds ask for proof.",
    target_keyword: "seed fund data",
    keywords: ["seed funds"],
    tags: ["fundraising", "seed", "vc", "investors"],
    internal_links: [{ url: "https://heyrupert.com/articles/how-to-find-investors/", anchor: "How to find investors" }],
    external_links: [],
    ...over,
  };
}

function setup(a: IssueArticle | null = article()) {
  const db = new FakeDb();
  db.tables.newsletter_issues = [
    {
      id: ISSUE,
      article: a,
      email: { subject: "Secret subject", preview: "", body_md: "Email body" },
      inputs: [{ kind: "link", url: "https://private.example/source" }],
      view: "The admin's private view.",
      pushed_at: null,
      pushed_basis: "",
      updated_at: "2026-12-05T17:00:00.000Z",
    },
  ];
  db.tables.newsletter_exports = [];
  return db;
}

let counter = 0;
const tokens = () => {
  counter += 1;
  return `${"ab".repeat(32)}${counter.toString(16)}`.slice(-64);
};

async function push(db: FakeDb, now = T0, shown: string | null = articleFingerprint(article())) {
  return pushIssueRun(db, ISSUE, shown, { now: () => now, newToken: tokens });
}

const tokenOf = (url: string) => decodeURIComponent(new URL(url).searchParams.get("import_letter")!).split("?t=")[1];

test("the push stores only the token's hash with a ten-minute expiry, records the push and returns TNV's page", async () => {
  const db = setup();
  const result = await push(db);
  assert.ok(result.ok);
  if (!result.ok) return;
  const token = tokenOf(result.url);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(result.url.startsWith("https://www.thenightventures.com/company/6a4f2d8c-fee7-47e9-91d2-c7f2fcce0b3d/articles?import_letter="));
  const rows = db.tables.newsletter_exports;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, hashToken(token));
  assert.notEqual(rows[0].token_hash, token);
  assert.ok(!JSON.stringify(db.tables).includes(token), "the raw token is stored nowhere");
  assert.equal(rows[0].issue_id, ISSUE);
  assert.equal(rows[0].expires_at, at(10 * MIN).toISOString());
  assert.equal(rows[0].used_at, undefined);
  const issue = db.tables.newsletter_issues[0];
  assert.equal(issue.pushed_at, T0.toISOString());
  assert.equal(issue.pushed_basis, articleFingerprint(article()));
  assert.equal(issue.updated_at, "2026-12-05T17:00:00.000Z", "a push is not an edit");
  assert.equal(hashToken("x"), "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881");
  assert.match(newExportToken(), /^[0-9a-f]{64}$/);
});

test("pushing again removes the older unused links (used ones stay) and makes a new one", async () => {
  const db = setup();
  const first = await push(db);
  const second = await push(db, at(MIN));
  assert.ok(first.ok && second.ok);
  if (!first.ok || !second.ok) return;
  assert.equal(db.tables.newsletter_exports.length, 1);
  assert.equal(db.tables.newsletter_exports[0].token_hash, hashToken(tokenOf(second.url)));
  assert.deepEqual(await claimExportRun(db, tokenOf(first.url), { now: () => at(2 * MIN) }), { kind: "expired" }, "the first link no longer works");
  const served = await claimExportRun(db, tokenOf(second.url), { now: () => at(2 * MIN) });
  assert.equal(served.kind, "letter");
  const third = await push(db, at(3 * MIN));
  assert.ok(third.ok);
  assert.equal(db.tables.newsletter_exports.length, 2, "the used row is kept, the new one added");
});

test("the push is refused without a draft, while a site rule fails, or when the page shows another version", async () => {
  const none = await pushIssueRun(setup(null), ISSUE, null, { now: () => T0, newToken: tokens });
  assert.deepEqual(none, { ok: false, error: "Write the draft first." });
  const db = setup(article({ title: "T".repeat(48) }));
  const broken = await push(db, T0, articleFingerprint(article({ title: "T".repeat(48) })));
  assert.ok(!broken.ok);
  if (!broken.ok) assert.equal(broken.error, "Fix the Site Rules first. The title is 48 characters; the site needs 55 to 60.");
  assert.equal(db.tables.newsletter_exports.length, 0);
  assert.equal(db.tables.newsletter_issues[0].pushed_at, null);
  const stale = await push(setup(), T0, articleFingerprint(article({ body_md: "An older version." })));
  assert.ok(!stale.ok && /changed somewhere else since this page loaded/.test(stale.error));
  const unknown = await pushIssueRun(setup(), "11111111-1111-4111-8111-111111111111", null, { now: () => T0, newToken: tokens });
  assert.deepEqual(unknown, { ok: false, error: "Issue not found." });
  const badToken = await pushIssueRun(setup(), ISSUE, null, { now: () => T0, newToken: () => "short" });
  assert.ok(!badToken.ok);
});

test("claiming serves the letter once, built from the article's named fields only", async () => {
  const db = setup();
  const pushed = await push(db);
  assert.ok(pushed.ok);
  if (!pushed.ok) return;
  const token = tokenOf(pushed.url);
  const served = await claimExportRun(db, token, { now: () => at(5 * MIN) });
  assert.equal(served.kind, "letter");
  if (served.kind !== "letter") return;
  assert.equal(served.payload.version, 1);
  assert.equal(served.payload.letter.issue_id, ISSUE);
  assert.equal(served.payload.letter.date, "2026-12-05");
  assert.deepEqual(served.payload.letter.internal_links, [{ url: "https://www.heyrupert.com/articles/how-to-find-investors/", anchor: "How to find investors" }]);
  const json = JSON.stringify(served.payload);
  for (const leak of ["Secret subject", "Email body", "private.example", "private view"]) assert.ok(!json.includes(leak), leak);
  assert.equal(db.tables.newsletter_exports[0].used_at, at(5 * MIN).toISOString());
  assert.deepEqual(await claimExportRun(db, token, { now: () => at(6 * MIN) }), { kind: "expired" }, "used");
});

test("two simultaneous claims: exactly one gets the letter", async () => {
  const db = setup();
  const pushed = await push(db);
  assert.ok(pushed.ok);
  if (!pushed.ok) return;
  const token = tokenOf(pushed.url);
  const results = await Promise.all([1, 2, 3].map(() => claimExportRun(db, token, { now: () => at(MIN) })));
  assert.equal(results.filter((r) => r.kind === "letter").length, 1);
  assert.equal(results.filter((r) => r.kind === "expired").length, 2);
  // All three got past the read; only the conditional update decided.
  assert.equal(db.calls.filter((c) => c === "update newsletter_exports").length, 3);
});

test("expired, unknown and malformed links get the same answer; a malformed one never reaches the database", async () => {
  const db = setup();
  const pushed = await push(db);
  assert.ok(pushed.ok);
  if (!pushed.ok) return;
  const token = tokenOf(pushed.url);
  assert.deepEqual(await claimExportRun(db, token, { now: () => at(10 * MIN) }), { kind: "expired" }, "exactly ten minutes is expired");
  assert.equal(db.tables.newsletter_exports[0].used_at, undefined, "an expired link is not marked used");
  assert.deepEqual(await claimExportRun(db, "b".repeat(64), { now: () => at(MIN) }), { kind: "expired" }, "unknown");
  const before = db.calls.length;
  for (const bad of ["", "x", token.toUpperCase(), `${token}0`, `${token.slice(0, 63)}g`]) {
    assert.deepEqual(await claimExportRun(db, bad, { now: () => at(MIN) }), { kind: "expired" }, bad);
  }
  assert.equal(db.calls.length, before, "no database call for a malformed token");
  // Still valid one millisecond before the expiry.
  assert.equal((await claimExportRun(db, token, { now: () => at(10 * MIN - 1) })).kind, "letter");
});

test("a letter edited since the push, or that no longer meets the site rules, is not served and the link is not used up", async () => {
  const db = setup();
  const pushed = await push(db);
  assert.ok(pushed.ok);
  if (!pushed.ok) return;
  const token = tokenOf(pushed.url);
  db.tables.newsletter_issues[0].article = article({ body_md: "## Edited\n\nA newer body." });
  assert.deepEqual(await claimExportRun(db, token, { now: () => at(MIN) }), { kind: "expired" });
  assert.equal(db.tables.newsletter_exports[0].used_at, undefined);
  db.tables.newsletter_issues[0].article = article({ title: "T".repeat(48) });
  db.tables.newsletter_issues[0].pushed_basis = articleFingerprint(article({ title: "T".repeat(48) }));
  assert.deepEqual(await claimExportRun(db, token, { now: () => at(MIN) }), { kind: "expired" });
  assert.equal(db.tables.newsletter_exports[0].used_at, undefined);
  db.tables.newsletter_issues[0].article = article();
  db.tables.newsletter_issues[0].pushed_basis = articleFingerprint(article());
  assert.equal((await claimExportRun(db, token, { now: () => at(MIN) })).kind, "letter", "back to the pushed version: served");
});

test("a deleted issue's link answers expired; a database failure answers error", async () => {
  const db = setup();
  const pushed = await push(db);
  assert.ok(pushed.ok);
  if (!pushed.ok) return;
  const token = tokenOf(pushed.url);
  db.tables.newsletter_issues = [];
  assert.deepEqual(await claimExportRun(db, token, { now: () => at(MIN) }), { kind: "expired" });
  const failing = setup();
  const p2 = await push(failing);
  assert.ok(p2.ok);
  if (!p2.ok) return;
  failing.fail = (table, op) => (table === "newsletter_exports" && op === "update" ? { message: "boom" } : null);
  assert.deepEqual(await claimExportRun(failing, tokenOf(p2.url), { now: () => at(MIN) }), { kind: "error" });
});

test("a database without newsletter_push.sql gets a message naming it", async () => {
  assert.ok(isPushSchemaMissing({ code: "42P01", message: 'relation "public.newsletter_exports" does not exist' }));
  assert.ok(isPushSchemaMissing({ code: "PGRST204", message: "Could not find the 'pushed_at' column of 'newsletter_issues' in the schema cache" }));
  assert.ok(isPushSchemaMissing({ code: "23514", message: 'new row for relation "newsletter_issues" violates check constraint "newsletter_issues_step_check"' }));
  assert.ok(!isPushSchemaMissing({ code: "42P01", message: 'relation "public.newsletter_issues" does not exist' }));
  const db = setup();
  db.fail = (table, op) => (table === "newsletter_exports" && op === "insert" ? { code: "42P01", message: 'relation "public.newsletter_exports" does not exist' } : null);
  assert.deepEqual(await push(db), { ok: false, error: PUSH_MIGRATION_MISSING });
  assert.match(PUSH_MIGRATION_MISSING, /newsletter_push\.sql/);
});

test("each push removes export rows over a day old (any issue's), and keeps newer ones", async () => {
  const db = setup();
  db.tables.newsletter_exports = [
    { token_hash: "old-used", issue_id: "other", expires_at: at(-25 * 60 * MIN).toISOString(), used_at: at(-25 * 60 * MIN).toISOString(), created_at: at(-25 * 60 * MIN).toISOString() },
    { token_hash: "old-expired", issue_id: "other", expires_at: at(-24 * 60 * MIN - 1).toISOString(), created_at: at(-24 * 60 * MIN - 11 * MIN).toISOString() },
    { token_hash: "recent-used", issue_id: "other", expires_at: at(-50 * MIN).toISOString(), used_at: at(-55 * MIN).toISOString(), created_at: at(-60 * MIN).toISOString() },
  ];
  const result = await push(db);
  assert.ok(result.ok);
  const left = db.tables.newsletter_exports.map((r) => r.token_hash);
  assert.ok(!left.includes("old-used") && !left.includes("old-expired"));
  assert.ok(left.includes("recent-used"));
  assert.equal(left.length, 2);
  assert.equal(db.tables.newsletter_exports.find((r) => r.token_hash !== "recent-used")?.created_at, T0.toISOString());
});

test("the push checks links to site articles against the site's list when it loads, and the form only when it does not", async () => {
  const withLink = article({ body_md: "## Why?\n\nSee [this](https://www.heyrupert.com/articles/not-on-the-site/)." });
  const shown = articleFingerprint(withLink);
  const refused = await pushIssueRun(setup(withLink), ISSUE, shown, { now: () => T0, newToken: tokens, siteSlugs: async () => ["how-to-find-investors"] });
  assert.ok(!refused.ok && refused.error.includes("not-on-the-site"), refused.ok ? "" : refused.error);
  const known = await pushIssueRun(setup(withLink), ISSUE, shown, { now: () => T0, newToken: tokens, siteSlugs: async () => ["how-to-find-investors", "not-on-the-site"] });
  assert.ok(known.ok);
  for (const siteSlugs of [async () => null, async () => Promise.reject(new Error("feed down"))]) {
    const formOnly = await pushIssueRun(setup(withLink), ISSUE, shown, { now: () => T0, newToken: tokens, siteSlugs });
    assert.ok(formOnly.ok, "the list could not load: the form is right, so the push goes ahead");
  }
  const relative = article({ body_md: "## Why?\n\nSee [this](/articles/how-to-find-investors/)." });
  const rel = await pushIssueRun(setup(relative), ISSUE, articleFingerprint(relative), { now: () => T0, newToken: tokens, siteSlugs: async () => null });
  assert.ok(!rel.ok && rel.error.includes("no relative links"));
});
