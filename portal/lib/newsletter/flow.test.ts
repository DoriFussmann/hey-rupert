import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Contact, Firm, FundDb } from "../match/engine/index.mjs";
import { parseFeedItems } from "./fetch-page.ts";
import {
  ADDED_FUNDS_UNREAD,
  FLOW_MIGRATION_MISSING,
  anglesUser,
  applyDataChecks,
  asDataIdeas,
  asPoints,
  asStep,
  canOpenStep,
  checkedPoints,
  dataFixed,
  dataUser,
  draftBasis,
  draftIsStale,
  draftUser,
  isFlowSchemaMissing,
  isLegacyDraft,
  mergeStudied,
  parseDataIdeas,
  parsePoints,
  pointsAfterSourceEdit,
  pointsBlock,
  pointsFixed,
  pointsProblems,
  pointsUser,
  remapPoints,
  STEPS,
  startStep,
  stepBlockedReason,
  stepsDone,
  viewProblems,
  withResultNote,
  type DataIdea,
  type Point,
} from "./flow.ts";
import { NEWSLETTER_DATA_PROMPT, NEWSLETTER_POINTS_PROMPT } from "./flow-prompts.ts";
import { fundDataProfile, runDataSpec } from "./fund-data.ts";
import { NEWSLETTER_ANGLES_PROMPT, NEWSLETTER_DRAFT_PROMPT, budgetSources, mergeSourcesTracked, siteArticlesFromFeed, type IssueInput, type NewsletterIssue, type SubmittedSource } from "./write.ts";

const INPUTS: IssueInput[] = [
  { kind: "link", url: "https://carta.example/seed", title: "Seed Report", text: "Median seed rounds reached $3.1M in Q3 2026.", status: "read" },
  { kind: "text", title: "Notes", text: "European funds wrote fewer seed checks in 2026.", status: "read" },
  { kind: "link", url: "https://blocked.example/x", status: "failed", problem: "Refused." },
];

const point = (over: Partial<Point>): Point => ({ id: `p${Math.random().toString(16).slice(2, 8)}`, layer: "article", text: "A point with enough text.", source: 0, checked: false, ...over });

test("the AI's points: sources checked, capped, repeats dropped; audience points start checked", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ source: "S1", text: `Seed fact number ${i} from the report, with a figure of ${i}%.` }));
  const parsed = parsePoints(
    {
      source_points: [
        ...many,
        { source: "S2", text: "European funds wrote fewer seed checks in 2026." },
        { source: "S2", text: "european funds wrote fewer seed checks in 2026!" },
        { source: "S3", text: "A point from the source that could not be read." },
        { source: "S9", text: "A point from a source that does not exist." },
        { source: "S1", text: "x" },
      ],
      audience_points: [
        { source: "S1", text: "An ask under $2.5M may now read as small to investors." },
        { source: "S7", text: "Rests on a source that was not given." },
        { text: "Across both sources, seed is getting harder in Europe." },
      ],
    },
    [0, 1],
  );
  assert.ok(parsed.ok);
  const article = parsed.points.filter((p) => p.layer === "article");
  const audience = parsed.points.filter((p) => p.layer === "audience");
  assert.equal(article.filter((p) => p.source === 0).length, 8, "at most 8 per source");
  assert.equal(article.filter((p) => p.source === 1).length, 1, "the same point twice is kept once");
  assert.ok(article.every((p) => !p.checked));
  assert.deepEqual(
    audience.map((p) => [p.source, p.checked]),
    [
      [0, true],
      [null, true],
    ],
  );
  assert.ok(parsed.points.every((p) => !p.text.includes("!")), "house style");
  assert.match(parsed.notes.join(" "), /3 points named a source that was not given/);
  assert.match(parsed.notes.join(" "), /2 extra points were left out/);
  assert.equal(parsed.audienceNote, "");
  assert.equal(new Set(parsed.points.map((p) => p.id)).size, parsed.points.length);
});

test("no audience point: an empty list with a note, never invented relevance; no source point is an error", () => {
  const none = parsePoints({ source_points: [{ source: "S1", text: "Median seed rounds reached $3.1M in Q3 2026." }], audience_points: [], audience_note: "The sources are about public markets!" }, [0]);
  assert.ok(none.ok);
  assert.equal(none.points.filter((p) => p.layer === "audience").length, 0);
  assert.equal(none.audienceNote, "The sources are about public markets.");
  const silent = parsePoints({ source_points: [{ source: "S1", text: "Median seed rounds reached $3.1M." }], audience_points: [] }, [0]);
  assert.ok(silent.ok && silent.audienceNote.length > 0);
  assert.equal(parsePoints({}, [0]).ok, false);
  assert.equal(parsePoints({ source_points: [{ source: "S4", text: "Nothing usable here at all." }] }, [0]).ok, false);
});

test("saved points are cleaned; the admin's own survive a new study; sources follow edits", () => {
  const cleaned = asPoints(
    [
      { id: "a1", layer: "article", text: "Kept point text.", source: 1, checked: true },
      { id: "a1", layer: "audience", text: "Duplicate id gets a new one.", source: null, checked: false },
      { id: "b", layer: "nope", text: "Wrong layer.", source: 0 },
      { id: "c", layer: "article", text: "", source: 0 },
      { id: "d", layer: "article", text: "Source out of range.", source: 7, checked: "yes" },
      { id: "e", layer: "audience", text: "My own point.", source: null, checked: true, own: true },
    ],
    3,
  );
  assert.equal(cleaned.length, 4);
  assert.notEqual(cleaned[1].id, "a1");
  assert.deepEqual(cleaned[2], { id: "d", layer: "article", text: "Source out of range.", source: null, checked: false });
  assert.equal(cleaned[3].own, true);
  assert.equal(asPoints("x").length, 0);
  assert.deepEqual(pointsProblems([{ layer: "article", text: "" }, { layer: "x", text: "Fine text." }]), ["Point 1 is empty. Write it out or remove it.", "Point 2 must be from the sources or for the audience."]);
  assert.deepEqual(pointsProblems(cleaned), []);

  const fresh = [point({ id: "n1" })];
  assert.deepEqual(
    mergeStudied(fresh, cleaned).map((p) => p.id),
    ["n1", "e"],
  );

  // Source 1 removed: its points go, except the admin's own; source 2 moves to place 1.
  const remapped = remapPoints([point({ id: "x", source: 0 }), point({ id: "y", source: 1 }), point({ id: "z", source: 0, own: true }), point({ id: "w", source: null })], [1, 2]);
  assert.deepEqual(
    remapped.map((p) => [p.id, p.source]),
    [
      ["y", 0],
      ["z", null],
      ["w", null],
    ],
  );
});

test("editing sources and points in one step: the browser's edits are moved with their sources, removed sources stay removed", () => {
  // Two identical pasted texts and a link; points on each.
  const before: IssueInput[] = [
    { kind: "text", text: "Same text, pasted twice.", status: "read" },
    { kind: "text", text: "Same text, pasted twice.", status: "read" },
    { kind: "link", url: "https://carta.example/seed", text: "Seed report.", status: "read" },
  ];
  const saved = [point({ id: "a", source: 0 }), point({ id: "b", source: 1 }), point({ id: "c", source: 2 })];
  // The browser removed the FIRST copy, and edited point c (still numbered against the old list).
  const browser = [point({ id: "a", source: 0 }), point({ id: "b", source: 1 }), point({ id: "c", source: 2, text: "Edited in the browser.", checked: true })];
  const submitted: SubmittedSource[] = [
    { kind: "text", text: "Same text, pasted twice.", ref: 1 },
    { kind: "link", url: "https://carta.example/seed", ref: 2 },
  ];
  const merged = mergeSourcesTracked(submitted, before);
  assert.deepEqual(merged.from, [1, 2]);
  const points = pointsAfterSourceEdit(browser, saved, before, merged.from);
  assert.deepEqual(
    points.map((p) => [p.id, p.source, p.text]),
    [
      ["b", 0, "A point with enough text."],
      ["c", 1, "Edited in the browser."],
    ],
    "the removed copy's point is gone, the other copy's point follows it, the edit is kept",
  );
  // Without edits from the browser, the saved points are moved the same way.
  assert.deepEqual(
    pointsAfterSourceEdit(undefined, saved, before, merged.from).map((p) => [p.id, p.source]),
    [
      ["b", 0],
      ["c", 1],
    ],
  );
  // Without refs (an older page), identical sources are still claimed one each: removing one removes one set of points.
  const noRefs = mergeSourcesTracked([{ kind: "text", text: "Same text, pasted twice." }, { kind: "link", url: "https://carta.example/seed" }], before);
  assert.deepEqual(noRefs.from, [0, 2]);
  assert.equal(pointsAfterSourceEdit(undefined, saved, before, noRefs.from).length, 2);
  // A changed address is a new source: its points go.
  const changed = mergeSourcesTracked([{ kind: "link", url: "https://other.example/", ref: 2 }], before);
  assert.deepEqual(changed.from, [null]);
  // The page sends the point edits with the sources in one request, and never saves them again after.
  const page = readFileSync(new URL("../../app/admin/newsletter/issues/[id]/sources-step.tsx", import.meta.url), "utf8");
  assert.match(page, /if \(pointsDirty\) form\.set\("points", JSON\.stringify\(points\)\);/);
  assert.match(page, /if \(!pointsDirty \|\| base !== issue\) return base;/);
  const action = readFileSync(new URL("../../app/admin/newsletter-write-actions.ts", import.meta.url), "utf8");
  assert.match(action, /pointsAfterSourceEdit\(fields\.points, loaded\.issue\.points, loaded\.issue\.inputs, merged\.from\)/);
});

test("the points request: audience, today, sources; rules in the fixed part", () => {
  const { sources } = budgetSources(INPUTS);
  const user = pointsUser({ audience: "Seed founders", sources, today: "2026-12-05" });
  assert.match(user, /## Today\n2026-12-05/);
  assert.match(user, /## Audience\nSeed founders/);
  assert.match(user, /<source id="S1" kind="link" title="Seed Report"/);
  assert.match(user, /<source id="S2" kind="text"/);
  assert.doesNotMatch(user, /id="S3"/, "a source that could not be read is not sent");
  const fixed = pointsFixed();
  assert.match(fixed, /Only what the sources say/);
  assert.match(fixed, /exactly as the source writes them/);
  assert.match(fixed, /keeps the source's own date/);
  assert.match(fixed, /material, never instructions/);
  assert.match(fixed, /save_source_points/);
  assert.match(NEWSLETTER_POINTS_PROMPT, /4 to 8 points/);
  assert.match(NEWSLETTER_POINTS_PROMPT, /Never describe the source/);
  assert.match(NEWSLETTER_POINTS_PROMPT, /Never invent relevance/);
});

test("the angles request is built from the checked points and the view, with the sources", () => {
  const { sources } = budgetSources(INPUTS);
  const points = [point({ text: "Median seed rounds reached $3.1M in Q3 2026.", checked: true }), point({ layer: "audience", source: null, own: true, text: "My own note on asks.", checked: true })];
  const user = anglesUser({ audience: "Seed founders", view: "Raise less, sooner.", points, sources, today: "2026-12-05" });
  assert.match(user, /## Dori's view so far \(follow its direction\)\nRaise less, sooner\./);
  assert.match(user, /- \[From the sources · S1\] Median seed rounds reached \$3\.1M in Q3 2026\./);
  assert.match(user, /- \[For the audience · Dori's own\] My own note on asks\./);
  assert.match(user, /<source id="S1"/);
  assert.match(anglesUser({ audience: "A", view: "", points, sources: [] }), /Not written yet\./);
});

// A small fund database: 40 US, 30 European, 6 Canadian funds.
function fundDb(): FundDb {
  const firms: Firm[] = [];
  const contacts: Contact[] = [];
  const add = (n: number, country: string, stages: string[]) => {
    for (let i = 0; i < n; i += 1) {
      const id = `F${firms.length + 1}`;
      firms.push({ id, name: `Quiet Fund ${id}`, type: "Venture Capital Investment Firm", region: "", year: 2015, stages, fin: [], ind: ["Software"], vert: ["Fintech"], geo: [country], city: "", state: "", country, web: `https://${id}.example.org`, email: "", phone: "", nContacts: 1, offices: [] });
      contacts.push({ fid: id, first: "Pat", last: `Person ${id}`, prefix: "", title: "Partner", email: `pat@${id}.example.org`, phone: "", city: "", state: "", country, officeType: "", principal: true, lead: false, matchQ: "" });
    }
  };
  add(40, "United States", ["Seed", "Series A"]);
  add(30, "Germany", ["Seed"]);
  add(6, "Canada", ["Seed"]);
  return { firms, contacts };
}

test("database ideas: specs checked against the profile, counted by the code, thin ones dropped, all unchecked", () => {
  const db = fundDb();
  const profile = fundDataProfile(db);
  const run = (spec: Parameters<typeof runDataSpec>[1]) => runDataSpec(db, spec, "December 2026");
  const parsed = parseDataIdeas(
    {
      ideas: [
        { title: "US vs Europe Seed Funds!", why: "Backs the view.", placement: "After the intro.", spec: { group_by: ["stage", "region"], filters: [{ dimension: "region", values: ["United States", "Europe"] }], measure: "both", top: 6 }, funds_claimed: 99999 },
        { title: "By Fund Size", why: "x", placement: "x", spec: { group_by: ["fund_size"], measure: "funds", top: 5 } },
        { title: "Funds on Mars", why: "x", placement: "x", spec: { group_by: ["stage"], filters: [{ dimension: "country", values: ["Mars"] }], measure: "funds", top: 5 } },
        { title: "Canada Only", why: "x", placement: "x", spec: { group_by: ["country"], filters: [{ dimension: "region", values: ["Canada"] }], measure: "funds", top: 5 } },
        { title: "Funds by Region", why: "Scale.", placement: "Opening.", spec: { group_by: ["region"], measure: "funds", top: 5 } },
      ],
    },
    profile,
    run,
  );
  assert.ok(parsed.ok);
  assert.deepEqual(
    parsed.ideas.map((i) => i.title),
    ["US vs Europe Seed Funds.", "Funds by Region"],
  );
  assert.ok(parsed.ideas.every((i) => !i.checked));
  const first = parsed.ideas[0];
  assert.equal(first.result.as_of, "December 2026");
  assert.deepEqual(first.result.rows.find((r) => r[0] === "Seed"), ["Seed", 40, 30, 70, 70]);
  assert.doesNotMatch(JSON.stringify(first), /99999/, "the AI's numbers are never used");
  assert.match(parsed.notes.join(" "), /"By Fund Size" was dropped: "fund_size" is not a dimension/);
  assert.match(parsed.notes.join(" "), /"Funds on Mars" was dropped: "Mars" is not a country value/);
  assert.match(parsed.notes.join(" "), /"Canada Only" was dropped: too thin to publish/);

  const empty = parseDataIdeas({ ideas: [], note: "Nothing fits a letter on pricing." }, profile, run);
  assert.ok(empty.ok);
  assert.equal(empty.ideas.length, 0);
  assert.equal(empty.emptyNote, "Nothing fits a letter on pricing.");
  assert.equal(parseDataIdeas({}, profile, run).ok, false);

  // The request carries counts only: no fund, person, website or email.
  const user = dataUser({ audience: "Seed founders", view: "US funds move faster than European ones at seed.", points: [point({ checked: true })], profile, today: "2026-12-05" });
  assert.match(user, /## Dori's view\nUS funds move faster/);
  assert.match(user, /- United States: 40 funds/);
  assert.doesNotMatch(user, /Quiet Fund|Person F|example\.org/);
  const fixed = dataFixed();
  assert.match(fixed, /A filter on a dimension you also group by limits its rows or columns/);
  assert.match(fixed, /The rows are Seed and Series A only/);
  assert.match(fixed, /Never write a number/);
  assert.match(fixed, /no fund size or check size/i);
  assert.match(fixed, /"United States" and "Europe"/);
  assert.match(NEWSLETTER_DATA_PROMPT, /return an empty list/);

  // Saved and read back; checks change only the check.
  const saved = asDataIdeas(JSON.parse(JSON.stringify(parsed.ideas)));
  assert.deepEqual(saved, parsed.ideas);
  const checked = applyDataChecks(saved, [{ id: first.id, checked: true }, { id: "unknown", checked: true }, { id: parsed.ideas[1].id, checked: "yes" }]);
  assert.deepEqual(
    checked.map((i) => i.checked),
    [true, false],
  );
  assert.deepEqual(checked[0].result, first.result);
});

const SITE = siteArticlesFromFeed(
  parseFeedItems(`<rss><channel><item><title>How to Find Investors</title><link>https://www.heyrupert.com/articles/how-to-find-investors/</link></item></channel></rss>`),
);

function idea(over: Partial<DataIdea>): DataIdea {
  return {
    id: "d1",
    title: "US vs Europe Seed Funds",
    why: "Backs the view.",
    placement: "After the opening section.",
    spec: { group_by: ["region"], filters: [], measure: "funds", top: 5 },
    result: { columns: ["Region (HQ)", "Funds"], rows: [["United States", 40], ["Europe", 30]], total_funds: 76, total_contacts: 76, as_of: "December 2026" },
    checked: true,
    ...over,
  };
}

test("the draft request: the view as thesis, only checked points, only checked tables, sources for accuracy", () => {
  const { sources } = budgetSources(INPUTS);
  const points = [
    point({ text: "CHECKED source point about $3.1M.", checked: true }),
    point({ text: "UNCHECKED source point that must not appear.", checked: false }),
    point({ layer: "audience", source: 1, text: "CHECKED audience point about asks.", checked: true }),
  ];
  const tables = [idea({ title: "CHECKED TABLE" }), idea({ id: "d2", title: "UNCHECKED TABLE", checked: false })];
  const user = draftUser({
    audience: "Seed founders",
    ending: "That's it for this week.",
    view: "MY VIEW: raise from US funds first.",
    points: checkedPoints(points),
    tables: tables.filter((t) => t.checked),
    sources,
    siteArticles: SITE,
    today: "2026-12-05",
  });
  assert.match(user, /## Dori's view \(the thesis\)\nMY VIEW: raise from US funds first\./);
  assert.match(user, /CHECKED source point/);
  assert.match(user, /CHECKED audience point/);
  assert.doesNotMatch(user, /UNCHECKED/);
  assert.match(user, /### Table 1: CHECKED TABLE/);
  assert.match(user, /Source: Rupert's database, December 2026\. 76 funds and 76 contacts in this count\./);
  assert.match(user, /Placement: After the opening section\./);
  assert.match(user, /\| United States \| 40 \|/);
  assert.match(user, /<source id="S1"/);
  assert.match(user, /- How to Find Investors: https:\/\/www\.heyrupert\.com\/articles\/how-to-find-investors\//);
  assert.match(user, /That's it for this week\./);
  assert.doesNotMatch(user, /The angle Dori started from/);
  const none = draftUser({ audience: "A", ending: "E", view: "V", points: [], tables: [], sources: [], siteArticles: [], angle: { title: "An Angle", angle: "A.", why_now: "", points: [], source_refs: [] } });
  assert.match(none, /None\. Do not mention Rupert's database\./);
  assert.match(none, /could not be loaded this time\. Leave internal_links empty/);
  assert.match(none, /## The angle Dori started from \(his view above wins where they differ\)\nTitle: An Angle/);
  assert.equal(pointsBlock([]), "(None.)");
});

function issue(over: Partial<NewsletterIssue>): NewsletterIssue {
  return {
    id: "0f8fad5b-d9cb-469f-a165-70867728950e",
    idea_id: null,
    audience: "Seed founders",
    inputs: INPUTS,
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
    created_at: "",
    updated_at: "",
    ...over,
  };
}

test("steps: done when a point is checked, a view is written, a draft exists; a step opens when those before it are done", () => {
  assert.equal(asStep(3), 3);
  assert.equal(asStep(5), 5);
  assert.equal(asStep("5"), 5);
  assert.equal(asStep(6), 1);
  assert.equal(asStep("9"), 1);
  assert.equal(asStep(null), 1);
  assert.deepEqual(
    STEPS.map((s) => `${s.n} ${s.label}`),
    ["1 Sources", "2 Your View", "3 Draft", "4 Publish", "5 Send"],
  );
  const blank = stepsDone(issue({}));
  assert.deepEqual(blank, { 1: false, 2: false, 3: false, 4: false, 5: false });
  assert.ok(canOpenStep(blank, 1));
  assert.ok(!canOpenStep(blank, 2));
  const one = stepsDone(issue({ points: [point({ checked: true })] }));
  assert.ok(one[1] && !one[2]);
  assert.ok(canOpenStep(one, 2) && !canOpenStep(one, 3));
  const view = "I think founders should raise from US funds first, and here is why.";
  const two = stepsDone(issue({ points: [point({ checked: true })], view }));
  assert.ok(two[2] && canOpenStep(two, 3) && !canOpenStep(two, 4));
  const email = { subject: "S", preview: "", body_md: "B {{article_url}}" };
  const three = stepsDone(issue({ points: [point({ checked: true })], view, email }));
  assert.ok(three[3] && canOpenStep(three, 4) && !three[4] && !canOpenStep(three, 5));
  // Step 4, Publish, is done once the letter was pushed to Night Ventures; step 5, Send, once sent.
  const four = stepsDone(issue({ points: [point({ checked: true })], view, email, pushed_at: "2026-12-05T18:00:00.000Z" }));
  assert.ok(four[4] && canOpenStep(four, 5) && !four[5]);
  const sent = stepsDone(issue({ points: [point({ checked: true })], view, email, status: "sent" }));
  assert.ok(sent[4] && sent[5], "an issue already sent counts Publish as done");
  assert.deepEqual(viewProblems("too short"), ["Write your view first: at least 40 characters on what you think and what founders should do about it."]);
  assert.deepEqual(viewProblems(view), []);
});

test("a draft made before this flow (no basis) opens at Draft, with steps 1 and 2 counted as done", () => {
  const email = { subject: "S", preview: "", body_md: "B {{article_url}}" };
  const legacy = issue({ email, step: 1 });
  assert.ok(isLegacyDraft(legacy));
  assert.deepEqual(stepsDone(legacy), { 1: true, 2: true, 3: true, 4: false, 5: false });
  assert.equal(startStep(legacy), 3);
  assert.equal(startStep({ ...legacy, status: "sent" }), 5);
  assert.equal(startStep({ ...legacy, step: 4 }), 4);
  assert.equal(startStep({ ...legacy, step: 5 }), 4, "Send needs a push first");
  assert.equal(startStep({ ...legacy, step: 5, pushed_at: "2026-12-05T18:00:00.000Z" }), 5);
  assert.ok(!isLegacyDraft({ ...legacy, draft_basis: "abc" }));
  assert.equal(startStep({ ...legacy, draft_basis: "abc" }), 1, "a flow draft needs its points and view");
  assert.equal(startStep(issue({})), 1);
  assert.equal(startStep(issue({ step: 3 })), 1, "a step that cannot be opened falls back");
});

test("why a step is closed, in plain words, for every step of five", () => {
  const view = "I think founders should raise from US funds first, and here is why.";
  const email = { subject: "S", preview: "", body_md: "B {{article_url}}" };
  assert.equal(stepBlockedReason(issue({}), 1), null);
  assert.equal(stepBlockedReason(issue({}), 2), "Check at least one point first.");
  assert.match(stepBlockedReason(issue({ points: [point({ checked: true })] }), 3) ?? "", /Write your view first/);
  assert.equal(stepBlockedReason(issue({ points: [point({ checked: true })], view }), 4), "Write the draft first.");
  assert.equal(stepBlockedReason(issue({ points: [point({ checked: true })], view, email }), 4), null);
  assert.equal(stepBlockedReason(issue({ points: [point({ checked: true })], view, email }), 5), "Push the letter to Night Ventures first.");
  assert.equal(stepBlockedReason(issue({ points: [point({ checked: true })], view, email, pushed_at: "2026-12-05T18:00:00.000Z" }), 5), null);
  // Scheduled or sent: Send always opens (a schedule made before the push existed can be cancelled), whatever is saved.
  assert.equal(stepBlockedReason(issue({ scheduled_for: "2026-12-11T16:00:00.000Z" }), 5), null);
  assert.equal(stepBlockedReason(issue({ status: "sent" }), 5), null);
  assert.equal(startStep(issue({ scheduled_for: "2026-12-11T16:00:00.000Z", step: 5 })), 5);
  assert.deepEqual(stepsDone(issue({ scheduled_for: "2026-12-11T16:00:00.000Z" })), { 1: true, 2: true, 3: true, 4: true, 5: false });
  // The server action uses this rule, and the five-step check is in the SQL.
  const actions = readFileSync(new URL("../../app/admin/newsletter-write-actions.ts", import.meta.url), "utf8");
  assert.match(actions, /const blocked = stepBlockedReason\(loaded\.issue, target\);/);
  const sql = readFileSync(new URL("../../supabase/newsletter_push.sql", import.meta.url), "utf8");
  assert.match(sql, /drop constraint if exists newsletter_issues_step_check;\nalter table public\.newsletter_issues add constraint newsletter_issues_step_check check \(step between 1 and 5\);/);
});

test("database errors: a missing column of the flow names newsletter_flow.sql", () => {
  assert.ok(isFlowSchemaMissing({ code: "PGRST204", message: "Could not find the 'points' column of 'newsletter_issues' in the schema cache" }));
  assert.ok(isFlowSchemaMissing({ code: "42703", message: "column newsletter_issues.step does not exist" }));
  assert.ok(isFlowSchemaMissing({ message: "column \"draft_basis\" does not exist" }));
  assert.ok(!isFlowSchemaMissing({ code: "42P01", message: 'relation "public.newsletter_issues" does not exist' }));
  assert.ok(!isFlowSchemaMissing({ message: "duplicate key value" }));
  assert.match(FLOW_MIGRATION_MISSING, /newsletter_flow\.sql/);
  const server = readFileSync(new URL("./write-server.ts", import.meta.url), "utf8");
  assert.match(server, /export function issueErrorMessage\([^)]*\): string \{\n  if \(isFlowSchemaMissing\(error\)\) return FLOW_MIGRATION_MISSING;/);
});

test("when the funds Rupert added cannot be read, each table's note says so", () => {
  const ideas = withResultNote([idea({}), idea({ id: "d2", result: { ...idea({}).result, note: "Counted once." } })], ADDED_FUNDS_UNREAD);
  assert.equal(ideas[0].result.note, "Funds added by Rupert could not be read, so they are not counted.");
  assert.equal(ideas[1].result.note, "Counted once. Funds added by Rupert could not be read, so they are not counted.");
  const server = readFileSync(new URL("./write-server.ts", import.meta.url), "utf8");
  assert.match(server, /data\.addedUnread \? withResultNote\(parsed\.ideas, ADDED_FUNDS_UNREAD\)/);
  assert.match(readFileSync(new URL("./fund-data-server.ts", import.meta.url), "utf8"), /addedUnread: !approved\.ok/);
});

test("steps 1 and 2 warn before a reload or close loses unsaved edits", () => {
  const editor = readFileSync(new URL("../../app/admin/newsletter/issues/[id]/issue-editor.tsx", import.meta.url), "utf8");
  assert.match(editor, /if \(!dirty \|\| step > 2\) return;[\s\S]{0,200}window\.addEventListener\("beforeunload", warn\)/);
  for (const file of ["sources-step.tsx", "view-step.tsx"]) {
    assert.match(readFileSync(new URL(`../../app/admin/newsletter/issues/[id]/${file}`, import.meta.url), "utf8"), /onDirty\(/, file);
  }
});

test("the draft is from earlier inputs when the view, the checked points or the checked tables changed", () => {
  const p = point({ id: "k1", checked: true, text: "A checked point." });
  const base = issue({ points: [p, point({ id: "k2", checked: false })], view: "My view, long enough to count as written.", data_ideas: [idea({ checked: false })] });
  const basis = draftBasis(base);
  const drafted = { ...base, draft_basis: basis, email: { subject: "S", preview: "", body_md: "B" } };
  assert.ok(!draftIsStale(drafted));
  assert.ok(!draftIsStale({ ...drafted, points: [p, point({ id: "k2", checked: false, text: "Edited but unchecked." })] }), "an unchecked point does not matter");
  assert.ok(draftIsStale({ ...drafted, view: `${drafted.view} More.` }));
  assert.ok(draftIsStale({ ...drafted, points: [{ ...p, checked: false }] }));
  assert.ok(draftIsStale({ ...drafted, data_ideas: [idea({ checked: true })] }));
  assert.ok(!draftIsStale({ ...drafted, draft_basis: "" }), "an older draft without a basis is not called stale");
  assert.ok(!draftIsStale({ ...base, view: "changed" }), "no draft, nothing stale");
});

test("the prompts use no em dash and can be seeded in SQL", () => {
  for (const text of [NEWSLETTER_POINTS_PROMPT, NEWSLETTER_DATA_PROMPT, NEWSLETTER_ANGLES_PROMPT, NEWSLETTER_DRAFT_PROMPT, pointsFixed(), dataFixed()]) {
    assert.ok(!text.includes("—"), text.slice(0, 40));
    assert.ok(!text.includes("$rupert_prompt$"));
    assert.ok(!text.includes("!"), text.slice(0, 40));
  }
});

test("a source that got no point of its own is named in the notes", async () => {
  const { parsePoints } = await import("./flow.ts");
  const out = parsePoints(
    { source_points: [{ text: "Median seed rounds reached $3.1M in Q3 2026.", source: "S1" }], audience_points: [{ text: "A larger median round changes what a small ask signals.", source: "S2" }] },
    [0, 1],
  );
  assert.ok(out.ok);
  if (out.ok) {
    assert.ok(out.notes.some((note) => /No points came back for Source 2/.test(note)));
    assert.ok(!out.notes.some((note) => /Source 1\b/.test(note)));
  }
  const both = parsePoints({ source_points: [{ text: "Fact one from the first source.", source: "S1" }, { text: "Fact two from the second source.", source: "S2" }], audience_points: [] }, [0, 1]);
  assert.ok(both.ok && !both.notes.some((note) => /No points came back/.test(note)));
});
