import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contactKey,
  couldBeName,
  hasNamesake,
  findOnPage,
  heldUrl,
  isFresh,
  looksLikeName,
  lookupQueue,
  lookupSite,
  normalizeProfileUrl,
  outcomeOf,
  readPage,
  sameName,
  siteStart,
  slugSays,
  takeInTurn,
  writeRule,
  teamPages,
  textNames,
  type Evidence,
  type Fetched,
  type LookupMessage,
} from "./lookup.ts";
import { allNodes, parseHtml, textOf } from "./html-tree.ts";
import { LOOKUP_USER_AGENT, fetchSitePage } from "./fetch-site.ts";
import http from "node:http";
import type { AddressInfo } from "node:net";

const BASE = "https://www.fund.example/team";
const find = (html: string, name: string, own = false) => findOnPage(readPage(html, BASE), name, own);
/** Every link either tier would give. */
const links = (html: string, name: string, own = false) => {
  const found = find(html, name, own);
  return [...found.urls, ...found.byPlace];
};
const li = (slug: string) => `https://www.linkedin.com/in/${slug}`;

test("profile URLs: one form; company, /pub/, share and look-alike addresses refused", () => {
  assert.equal(normalizeProfileUrl("https://uk.linkedin.com/in/Jane-Doe/?trk=abc"), li("jane-doe"));
  assert.equal(normalizeProfileUrl("//linkedin.com/in/jane-doe/en"), li("jane-doe"));
  assert.equal(normalizeProfileUrl("https://www.linkedin.com/in/jos%C3%A9"), li("jos%C3%A9"));
  assert.equal(normalizeProfileUrl("https://www.linkedin.com/in/ACoAAB12cD"), li("ACoAAB12cD"));
  for (const bad of [
    "https://www.linkedin.com/company/fund",
    "https://www.linkedin.com/pub/jane-doe/1/2/3",
    "https://www.linkedin.com/shareArticle?url=https://www.linkedin.com/in/jane",
    "https://linkedin.com.evil.example/in/jane",
    "https://www.linkedin.com/in/",
    "https://www.linkedin.com/in/username",
    "javascript:void(0)",
    "",
    null,
  ])
    assert.equal(normalizeProfileUrl(bad), null, String(bad));
});

test("names: accents, middle initials, hyphens, particles, titles and short forms", () => {
  for (const [a, b] of [
    ["José García", "Jose Garcia"],
    ["Søren Østergård", "Soren Ostergard"],
    ["Jane A. Doe", "Jane Doe"],
    ["Dr. Jane Doe, PhD", "JANE DOE"],
    ["Jean-Paul Martin", "Jean Paul Martin"],
    ["Jan van der Berg", "Jan Van Der Berg"],
    ["Conor O'Neill", "Conor O’Neill"],
    ["Robert Smith", "Bob Smith"],
  ])
    assert.equal(sameName(a, b), true, `${a} / ${b}`);
  for (const [a, b] of [
    ["Jane Doe", "John Doe"],
    ["Jane Doe", "Jane Roe"],
    ["John A. Smith", "John B. Smith"],
    ["Jean-Paul Martin", "Jean Martin"],
    ["Jane Doe", "Janet Doe"],
    ["Alexander Hill", "Alexandra Hill"],
    ["Jane Doe", "J. Doe"],
    ["Jane Smith-Jones", "Jane Smith"],
    ["Cher", "Cher"],
  ])
    assert.equal(sameName(a, b), false, `${a} / ${b}`);
  assert.equal(textNames("Jane Doe, CFA | Partner", "Jane Doe"), true);
  assert.equal(textNames("Doe, Jane", "Jane Doe"), true);
  assert.equal(textNames("John & Jane Doe", "John Doe"), false);
  assert.equal(textNames("Jane Roe and John Doe", "Jane Doe"), false);
  assert.equal(looksLikeName("Managing Partner"), false);
  assert.equal(looksLikeName("Read More"), false);
  assert.equal(looksLikeName("Ludwig van Beethoven"), true);
});

test("what a slug says about its owner", () => {
  assert.equal(slugSays(li("jane-doe-4b12a3"), "Jane Doe"), "names");
  assert.equal(slugSays(li("janedoe"), "Jane Doe"), "names");
  assert.equal(slugSays(li("bobsmith1"), "Robert Smith"), "names");
  assert.equal(slugSays(li("jan-van-der-berg"), "Jan van der Berg"), "names");
  assert.equal(slugSays(li("jane-mcdoe"), "Jane Doe"), "open");
  assert.equal(slugSays(li("robert-doe"), "Jane Doe"), "other");
  assert.equal(slugSays(li("mdoe"), "Jane Doe"), "other");
  assert.equal(slugSays(li("bob-smith"), "Jane Doe"), "other");
  assert.equal(slugSays(li("jdoe"), "Jane Doe"), "open");
  assert.equal(slugSays(li("jd83"), "Jane Doe"), "open");
  assert.equal(slugSays(li("ACoAAB12"), "Jane Doe"), "open");
});

const card = (name: string, title: string, link = "") => `<div class="card"><img src="x.jpg" alt="Headshot of ${name}"><h3 class="name">${name}</h3><p>${title}</p>${link}</div>`;
const a = (slug: string, label = "") => `<a href="https://www.linkedin.com/in/${slug}/" class="li">${label || '<svg><path d="M0"/></svg>'}</a>`;

test("the link next to the right name among several people", () => {
  const html = `<main><div class="grid">${card("Ann Lee", "Partner", a("ann-x"))}${card("Jane Doe", "Managing Partner", a("jd83"))}${card("Bob Smith", "Analyst", a("bsmith9"))}</div></main>`;
  assert.deepEqual(find(html, "Jane Doe").urls, []);
  assert.deepEqual(find(html, "Jane Doe").byPlace, [li("jd83")]);
  assert.deepEqual(find(html, "Bob Smith").byPlace, [li("bsmith9")]);
  assert.deepEqual(find(html, "Carl Jung"), { seen: false, urls: [], byPlace: [], personPages: [] });
});

test("a card without a link never takes a neighbour's, whatever the slug", () => {
  const grid = (bob: string) => `<div class="grid">${card("Jane Doe", "Partner")}${bob}</div>`;
  assert.deepEqual(find(grid(card("Bob Smith", "Partner", a("xk12"))), "Jane Doe"), { seen: true, urls: [], byPlace: [], personPages: [] });
  // The neighbour's name isn't recognised as one: the like card still gives it away.
  assert.deepEqual(links(grid(card("bob", "partner", a("xk12"))), "Jane Doe"), []);
  assert.deepEqual(links(`<ul><li>Jane Doe</li><li>B. Smith ${a("xk12")}</li></ul>`, "Jane Doe"), []);
});

test("same last name, different person: no match", () => {
  const html = `<div class="grid">${card("John Doe", "Partner", a("jdoe"))}${card("Jane Doe", "Partner")}</div>`;
  assert.deepEqual(links(html, "Jane Doe"), []);
  assert.deepEqual(find(`<div>${card("John Doe", "Partner", a("john-doe"))}</div>`, "Jane Doe"), { seen: false, urls: [], byPlace: [], personPages: [] });
  // Even on her own card, an address that spells somebody else is not taken.
  assert.deepEqual(links(card("Jane Doe", "Partner", a("robert-doe")), "Jane Doe"), []);
});

test("company pages are ignored, and a page's footer link is nobody's", () => {
  const html = `${card("Jane Doe", "Partner", '<a href="https://www.linkedin.com/company/fund">LinkedIn</a>')}`;
  assert.deepEqual(find(html, "Jane Doe"), { seen: true, urls: [], byPlace: [], personPages: [] });
  assert.deepEqual(links(`${card("Jane Doe", "Partner")}<footer>${a("xk12")}</footer>`, "Jane Doe"), []);
});

test("table rows, flat lists and labelled links", () => {
  const table = `<table><tr><td>Jane Doe<td>Partner<td>${a("jd83", "LinkedIn")}<tr><td>Bob Smith<td>Partner<td>${a("bs1", "LinkedIn")}</table>`;
  assert.deepEqual(find(table, "Jane Doe").byPlace, [li("jd83")]);
  // Flat: no card of her own, so an address that spells her name is for review.
  const flat = `<div><h3>Jane Doe</h3><p>Partner</p>${a("jane-doe-1a2b")}<h3>Bob Smith</h3><p>Partner</p>${a("bs1")}</div>`;
  assert.deepEqual([find(flat, "Jane Doe").urls, find(flat, "Jane Doe").byPlace], [[], [li("jane-doe-1a2b")]]);
  assert.deepEqual(links(flat, "Bob Smith"), []);
  assert.deepEqual(find(`<div><a href="https://linkedin.com/in/xk12" aria-label="Jane Doe on LinkedIn"></a></div>`, "Jane Doe").byPlace, [li("xk12")]);
  assert.deepEqual(links(`<h3>Jane Doe</h3><a href="https://linkedin.com/in/xk12" aria-label="Bob Smith's LinkedIn profile"></a>`, "Jane Doe"), []);
  assert.deepEqual(find(`<h3><span>Jane</span> <span>Doe</span></h3>${a("jd83")}`, "Jane Doe").byPlace, [li("jd83")]);
});

test("a mention in a sentence is not a place on the team", () => {
  assert.equal(find("<p>Jane Doe joined the fund in 2019 and led three rounds.</p>", "Jane Doe").seen, false);
});

test("broken HTML doesn't throw or lose the page", () => {
  assert.equal(textOf(parseHtml("<p>One<p>Two</div><li>Three <b>four")), "One Two Three four");
  assert.equal(textOf(parseHtml("<!doctype html><script>var a='<p>no</p>'</script>a < b<!-- x")), "a b");
  for (const html of ["", "<", "<a", "<a href=\"", "</div></div>", "<<<>>>"]) assert.doesNotThrow(() => readPage(html, BASE));
});

test("team links from the menu, best first; careers and news are not team pages", () => {
  const page = readPage(
    `<nav><a href="/about">About</a><a href="/our-team/">Our team</a><a href="/careers/join-our-team">Join our team</a><a href="/news/our-team-grows">Our team grows</a><a href="https://other.example/team">Team</a></nav>`,
    "https://fund.example/",
  );
  assert.deepEqual(teamPages(page), ["https://fund.example/our-team/", "https://fund.example/about"]);
});

test("where to start: the fund's own site only", () => {
  assert.equal(siteStart("fund.example"), "https://fund.example/");
  assert.equal(siteStart(" http://www.fund.example/x "), "http://www.fund.example/x");
  for (const bad of ["", null, "n/a", "https://www.linkedin.com/company/fund", "crunchbase.com/fund", "ftp://fund.example"]) assert.equal(siteStart(bad), null, String(bad));
});

const FILLER = `<p>${"We back founders from their first round and stay with them for years. ".repeat(6)}</p>`;
const HOME = `<nav><a href="/team">Team</a></nav>${FILLER}`;
function site(pages: Record<string, string>) {
  const asked: string[] = [];
  const fetchPage = async (url: string): Promise<Fetched> => {
    asked.push(url);
    const html = pages[new URL(url).pathname];
    return html === undefined ? { ok: false, reason: "The page was not found." } : { ok: true, html, finalUrl: url };
  };
  return { asked, fetchPage };
}
const person = (name: string) => ({ key: name, name });

test("one click deeper: the grid links to the person's own page, which has the link", async () => {
  const bio = (name: string, rest: string) => `<title>${name} | Fund</title><main><h1>${name}</h1>${FILLER}${rest}</main><footer><a href="https://www.linkedin.com/company/fund">LinkedIn</a></footer>`;
  const s = site({
    "/": HOME,
    "/team": `${FILLER}<div class="grid"><a class="card" href="/team/jane-doe"><h3>Jane Doe</h3><p>Partner</p></a><a class="card" href="/team/bob-smith"><h3>Bob Smith</h3><p>Partner</p></a></div>`,
    "/team/jane-doe": bio("Jane Doe", `<div class="social">${a("jd83", "LinkedIn")}</div>`),
    "/team/bob-smith": bio("Bob Smith", ""),
  });
  const { outcomes, pages } = await lookupSite({ website: "https://fund.example/", people: [person("Jane Doe"), person("Bob Smith"), person("Carl Jung")], fetchPage: s.fetchPage });
  assert.deepEqual(outcomes.get("Jane Doe"), { status: "needs_review", url: null, candidate: li("jd83"), page: "https://fund.example/team/jane-doe", note: "" });
  assert.equal(outcomes.get("Bob Smith")?.status, "on_site_no_link");
  assert.equal(outcomes.get("Carl Jung")?.status, "not_on_team_page");
  assert.ok(pages <= 6);
  assert.equal(new Set(s.asked).size, s.asked.length, "no page is read twice");
});

test("a person's own page that shows a colleague's link: not taken", () => {
  const html = `<h1>Jane Doe</h1>${FILLER}<div class="more"><h2>More people</h2>${card("Bob Smith", "Partner", a("xk12"))}</div>`;
  assert.deepEqual(links(html, "Jane Doe", true), []);
});

test("a site that can't be read is its own outcome, never 'not on the team page'", async () => {
  const run = async (pages: Record<string, string>) => (await lookupSite({ website: "https://www.fund.example/", people: [person("Jane Doe")], fetchPage: site(pages).fetchPage })).outcomes.get("Jane Doe");
  assert.equal((await run({}))?.status, "site_unreadable");
  assert.equal((await run({ "/": '<div id="root"></div><script src="app.js"></script>' }))?.status, "site_unreadable");
  assert.equal((await run({ "/": HOME }))?.status, "site_unreadable", "the team page didn't load");
  assert.equal((await run({ "/": HOME, "/team": FILLER }))?.status, "site_unreadable", "the team is drawn by script");
  assert.equal((await run({ "/": HOME, "/team": `${FILLER}<h3>Jane Doe</h3><a href="/people/jane-doe">Bio</a>` }))?.status, "site_unreadable", "her own page didn't load");
  assert.equal((await run({ "/": FILLER }))?.status, "not_on_team_page");
});

test("the page limit: those left over wait for the next run, the first person never does", async () => {
  const names = ["Ann Lee", "Bob Smith", "Carl Jung", "Dora Maar", "Eve Hill", "Finn Wolf"];
  const slug = (n: string) => n.toLowerCase().replace(" ", "-");
  const pages: Record<string, string> = { "/": HOME, "/team": FILLER + names.map((n) => `<li><a href="/team/${slug(n)}">${n}</a></li>`).join("") };
  for (const n of names) pages[`/team/${slug(n)}`] = `<h1>${n}</h1>${FILLER}${a(slug(n))}`;
  const s = site(pages);
  const { outcomes, pages: count } = await lookupSite({ website: "https://fund.example/", people: names.map(person), fetchPage: s.fetchPage });
  assert.equal(count, 6);
  assert.deepEqual(Array.from(outcomes.keys()), names.slice(0, 4));
  const none = await lookupSite({ website: "https://fund.example/", people: names.map(person), fetchPage: s.fetchPage, outOfTime: () => true });
  assert.equal(none.outcomes.size, 0);
  assert.equal(none.pages, 0);
});

test("outcome: two different links for one name is no link", () => {
  const e: Evidence = { siteRead: true, siteReason: "", urls: [{ url: li("a1"), page: "p" }, { url: li("b2"), page: "q" }], candidates: [], seenOn: "p", ownPageFailed: false, teamLinked: 1, teamRead: 1, teamWithPeople: 1, anyText: true, cutShort: false, refused: false, shared: false };
  assert.equal(outcomeOf(e).status, "on_site_no_link");
  assert.equal(outcomeOf({ ...e, urls: [e.urls[0], e.urls[0]] }).url, li("a1"));
  // One that spells the name wins over one that only stands there; two that only stand there are no candidate.
  assert.deepEqual(outcomeOf({ ...e, urls: [e.urls[0]], candidates: [e.urls[1]] }), { status: "found", url: li("a1"), candidate: null, page: "p", note: "" });
  assert.deepEqual(outcomeOf({ ...e, urls: [], candidates: [e.urls[1]] }), { status: "needs_review", url: null, candidate: li("b2"), page: "q", note: "" });
  assert.equal(outcomeOf({ ...e, urls: [], candidates: e.urls }).status, "on_site_no_link");
});

test("whom to look up: approved, active, not emailed; the next to go first", () => {
  const m = (id: string, extra: Partial<LookupMessage> = {}) =>
    ({ id, firm_id: `F-${id}`, person_key: id, person: { email: `${id}@fund.example`, name: id }, slot: "active", status: "approved", approved_hash: "h", emails_hash: "h", position: 0, tier: 1, pushed_at: null, ...extra }) as unknown as LookupMessage;
  const t = "2026-12-24T01:00:00Z";
  const list = [
    m("second", { firm_id: "F-first", position: 1 }),
    m("first"),
    m("reserve", { slot: "reserve" }),
    m("draft", { status: "drafted" } as Partial<LookupMessage>),
    m("sent", { pushed_at: t, first_sent_at: "2026-12-24T15:00:00Z", sent_at: "2026-12-24T15:00:00Z" }),
    m("loaded", { pushed_at: t }),
    m("firm-replied", { fund_stopped_at: t }),
    m("bounced", { bounced_at: t }),
    // Bounced, then given a new address: first_sent_at is from before, and it waits to go again.
    m("new-address", { first_sent_at: t, bounce: { action: "new_address" } }),
  ];
  const queue = lookupQueue(list, (x) => (x as unknown as { status: string }).status === "approved");
  assert.deepEqual(queue.map((x) => x.person_key), ["loaded", "new-address", "first", "second"]);
  assert.equal(contactKey(queue[0]), "F-loaded#loaded");
});

test("when a stored result still stands", () => {
  const now = Date.parse("2026-12-25T00:00:00Z");
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const row = (status: string, days: number, attempts = 1, source: string | null = "fund_website") => ({ status, source, checked_at: ago(days), attempts });
  assert.equal(isFresh(null, now), false);
  assert.equal(isFresh(row("found", 400), now), true);
  assert.equal(isFresh(row("pending_account_search", 400), now), true, "the account search's, not this job's");
  assert.equal(isFresh(row("on_site_no_link", 400, 1, "account_search"), now), true);
  assert.equal(isFresh(row("needs_review", 400), now), true, "waits for an admin");
  assert.equal(isFresh(row("rejected", 400), now), true, "an admin said it isn't them: never found again by itself");
  assert.equal(isFresh({ ...row("on_site_no_link", 1, 0), checked_at: null }, now), false, "after Look again");
  assert.equal(isFresh(row("on_site_no_link", 10), now), true);
  assert.equal(isFresh(row("on_site_no_link", 31), now), false);
  assert.equal(isFresh(row("site_unreadable", 8), now), false);
  assert.equal(isFresh(row("error", 0.5), now), true);
  assert.equal(isFresh(row("error", 2), now), false);
  assert.equal(isFresh(row("error", 2, 3), now), true, "tried three times");
});

test("one client's list doesn't use up the run", () => {
  assert.deepEqual(takeInTurn([[1, 2, 3, 4], [10], []], 4), [1, 10, 2, 3]);
  assert.deepEqual(takeInTurn([[], []], 4), []);
});

test("a URL already held: same name at the fund, one address", () => {
  const rec = (name: string, email: string, linkedin: string | null, id = name) => ({ name, email, linkedin, id });
  const jane = { name: "Jane Doe", email: "jane@fund.example" };
  assert.deepEqual(heldUrl(jane, [rec("Jane A. Doe", "JANE@fund.example", "linkedin.com/in/jd83/", "C1"), rec("Bob Doe", "b@x", li("bob"))]), { url: li("jd83"), id: "C1" });
  assert.equal(heldUrl(jane, [rec("John Doe", "jane@fund.example", li("jdoe"))]), null, "somebody else's record under her address");
  assert.equal(heldUrl(jane, [rec("Jane Doe", "", li("a1")), rec("Jane Doe", "", li("b2"))]), null);
  assert.equal(heldUrl(jane, [rec("Jane Doe", "", "https://www.linkedin.com/company/fund")]), null);
});

// ---------------------------------------------------------------------------
// From the independent review of 0ce0b1f: every input that gave somebody else's profile

const lookup = async (pages: Record<string, string>, names: string[], website = "https://fund.example/") => {
  const s = site(pages);
  const { outcomes } = await lookupSite({ website, people: names.map(person), fetchPage: s.fetchPage });
  return { outcomes, asked: s.asked };
};
const x = (slug: string) => `<a href="https://linkedin.com/in/${slug}"></a>`;

test("review 1: a site-wide personal link is nobody's, in a header, a footer class or a plain block", async () => {
  const team = `${FILLER}<ul><li><a href="/team/jane-doe">Jane Doe</a></li></ul>`;
  const bio = `<main><h1>Jane Doe</h1>${FILLER}</main>`;
  for (const block of [
    `<header>${x("gpfounder9")}</header>`,
    `<div class="footer">Follow us ${x("gpfounder9")}</div>`,
    `<div id="site-footer">${x("gpfounder9")}</div>`,
    `<div role="contentinfo">${x("gpfounder9")}</div>`,
    `<div class="SiteHeader_top">${x("gpfounder9")}</div>`,
    // Nothing marks this one: it is given away by being on every page.
    `<div class="social">${x("gpfounder9")}</div>`,
  ]) {
    for (const wrap of [(p: string) => block + p, (p: string) => p + block]) {
      const { outcomes } = await lookup({ "/": wrap(HOME), "/team": wrap(team), "/team/jane-doe": wrap(bio) }, ["Jane Doe"]);
      assert.equal(outcomes.get("Jane Doe")?.status, "on_site_no_link", wrap("…"));
      assert.equal(outcomes.get("Jane Doe")?.url, null);
    }
  }
  // Her own link on the page still counts.
  const own = await lookup({ "/": HOME, "/team": team, "/team/jane-doe": `<header>${x("gpfounder9")}</header><h1>Jane Doe</h1><p>Partner</p>${FILLER}${x("jd83")}` }, ["Jane Doe"]);
  assert.equal(own.outcomes.get("Jane Doe")?.candidate, li("jd83"));
});

test("review 1: one link that two people's pages show belongs to neither", async () => {
  const bio = (name: string) => `<h1>${name}</h1>${FILLER}<div class="social">${x("gp9")}</div>`;
  const { outcomes } = await lookup(
    { "/": HOME, "/team": `${FILLER}<li><a href="/team/jane-doe">Jane Doe</a></li><li><a href="/team/carl-jung">Carl Jung</a></li>`, "/team/jane-doe": bio("Jane Doe"), "/team/carl-jung": bio("Carl Jung") },
    ["Jane Doe", "Carl Jung"],
  );
  for (const n of ["Jane Doe", "Carl Jung"]) assert.equal(outcomes.get(n)?.status, "on_site_no_link", n);
});

test("review 2: a neighbour whose name is hard to recognise keeps their link", () => {
  const names = ["Bob", "bob", "bob smith", "Bob Smith Partner", "B. Smith", "Adam West", "Austin Reed", "Paris Lee", "Jack London", "Kelly North", "Austin", "Paris"];
  for (const n of names) {
    assert.equal(couldBeName(n), true, n);
    for (const html of [
      `<div class="card c1"><h3>Jane Doe</h3></div><div class="card c2"><h3>${n}</h3>${x("xk12")}</div>`,
      `<div class="c1"><h3>Jane Doe</h3></div><section class="c2"><p>${n}</p>${x("xk12")}</section>`,
      `<h3>Jane Doe</h3><p>Partner</p><h3>${n}</h3><p>Partner</p>${x("aw77")}`,
      `<h3>Jane Doe</h3><p>Partner</p>${x("aw77")}<h3>${n}</h3><p>Partner</p>`,
      `<table><tr><td>Jane Doe</td></tr><tr><td>${n}</td><td>${x("xk12")}</td></tr></table>`,
      `<h3>Jane Doe, ${n}</h3>${x("xk12")}`,
    ])
      assert.deepEqual(links(html, "Jane Doe"), [], html);
    for (const html of [
      `<h1>Jane Doe</h1>${FILLER}<h2>More people</h2><div><h3>${n}</h3>${x("xk12")}</div>`,
      `<h1>Jane Doe</h1>${FILLER}<h2>More people</h2>${x("xk12")}<h3>${n}</h3>`,
      `<h1>Jane Doe</h1>${FILLER}<div><p>${n}</p>${x("xk12")}</div>`,
      `<h1>Jane Doe</h1>${FILLER}<div>${x("xk12")}<p>${n}</p></div>`,
    ])
      assert.deepEqual(links(html, "Jane Doe", true), [], html);
  }
  for (const t of ["Managing Partner", "Partner, CFO", "New York", "Read more", "LinkedIn", "jane@fund.example", "+1 212 555 0100"]) assert.equal(couldBeName(t), false, t);
});

test("review 2: a neighbour shown only by a picture, and a quote beside the only team card", () => {
  const jane = '<div class="card c1"><h3>Jane Doe</h3><p>Partner</p></div>';
  for (const next of [
    `<div class="card c2"><img src="b.jpg">${x("xk12")}</div>`,
    `<div class="card c2">${x("xk12")}</div>`,
    `<section><img src="b.jpg" alt="Bob">${x("xk12")}</section>`,
    `<div class="testimonial"><p>They were in our corner from the first day.</p>${x("xk12")}</div>`,
    `<blockquote><p>They were in our corner from the very first day, and it showed in every meeting.</p>${x("xk12")}</blockquote>`,
    `<section><p>They were in our corner from the very first day, and it showed in every meeting.</p>${x("xk12")}</section>`,
    `<section><p>They were in our corner.</p><cite>Adam West, CEO</cite>${x("aw77")}</section>`,
  ])
    assert.deepEqual(links(`<main>${jane}${next}</main>`, "Jane Doe"), [], next);
});

test("review 3: a different middle initial is a different person", () => {
  assert.equal(slugSays(li("john-b-smith"), "John A. Smith"), "other");
  assert.equal(slugSays(li("johnbsmith"), "John A. Smith"), "other");
  assert.equal(slugSays(li("john-brian-smith-1a2b"), "John A. Smith"), "other");
  assert.equal(slugSays(li("john-smith-b"), "John A. Smith"), "other");
  assert.equal(slugSays(li("jbsmith"), "John A. Smith"), "other");
  assert.equal(slugSays(li("john-a-smith"), "John A. Smith"), "names");
  assert.equal(slugSays(li("john-smith"), "John A. Smith"), "names");
  assert.equal(slugSays(li("john-b-smith"), "John Smith"), "names");
  const two = `<div>${card("John A. Smith", "Partner")}${card("John B. Smith", "Partner", x("john-b-smith"))}</div>`;
  assert.deepEqual(links(two, "John A. Smith"), []);
  assert.deepEqual(find(two, "John B. Smith").urls, [li("john-b-smith")]);
  assert.deepEqual(links(two, "John Smith"), [], "which of the two is not known");
  assert.deepEqual(links(card("John Smith", "Partner", x("john-b-smith")), "John A. Smith"), []);
  assert.deepEqual(links(card("John A. Smith", "Partner", x("john-b-smith")), "John Smith"), []);
  assert.deepEqual(links(`<div>${card("John A. Smith", "Partner")}${card("John B. Smith", "Partner", '<a href="https://linkedin.com/in/xk12" aria-label="John B. Smith on LinkedIn"></a>')}</div>`, "John A. Smith"), []);
});

test("review 4: hostile pages of 2 MB are read in linear time", () => {
  const fill = (piece: string) => piece.repeat(Math.ceil(2_000_000 / piece.length));
  for (const piece of ["<script>", "<style><script><template>", "<SCRIPT ", '<a "', "<a ' \" >", "</a \" >", "<!-", "<", "<div>", "<li><a href='https://linkedin.com/in/x'>Jane Doe", "<h3>Jane Doe</h3>", "<p>Bob Smith</p><a href=/team/bob-smith>Bio</a>"]) {
    const started = performance.now();
    findOnPage(readPage(fill(piece), BASE), "Jane Doe", true);
    const ms = performance.now() - started;
    assert.ok(ms < 2000, `${piece}: ${Math.round(ms)} ms`);
  }
  const page = parseHtml(`<script>${"x".repeat(10)}<h3>Jane Doe</h3>`);
  assert.ok(allNodes(page).some((n) => n.tag === "h3"), "an unclosed script doesn't hide the page");
  assert.equal(textOf(parseHtml("İİİ<script>no</script><p>yes</p>")), "İİİ yes");
});

test("review 5: the same person at two clients gets the same answer, with one request", async () => {
  const pages = { "/": HOME, "/team": `${FILLER}<li><a href="/team/jane-doe">Jane Doe</a></li>`, "/team/jane-doe": `<h1>Jane Doe</h1>${FILLER}${x("jd83")}` };
  const s = site(pages);
  const { outcomes } = await lookupSite({ website: "https://fund.example/", people: [{ key: "c1", name: "Jane Doe" }, { key: "c2", name: "Jane Doe" }], fetchPage: s.fetchPage });
  assert.equal(outcomes.get("c1")?.candidate, li("jd83"));
  assert.deepEqual(outcomes.get("c2"), outcomes.get("c1"));
  assert.equal(s.asked.length, 3);
});

test("review 6 and 7: a redirect to LinkedIn is not followed, and the reader says who it is", async () => {
  const hosts: string[] = [];
  let agent = "";
  const server = http.createServer((req, res) => {
    hosts.push(String(req.headers.host));
    agent = String(req.headers["user-agent"]);
    if (req.url === "/away") res.writeHead(302, { location: `http://www.linkedin.com:${port}/company/fund` }).end();
    else if (req.url === "/no") res.writeHead(403).end();
    else res.writeHead(200, { "content-type": "text/html" }).end("<p>ok</p>");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  const hooks = { resolve: async () => ["127.0.0.1"], blocked: () => false };
  try {
    assert.equal((await fetchSitePage(`http://fund.example:${port}/`, hooks)).ok, true);
    assert.equal(agent, LOOKUP_USER_AGENT);
    assert.match(agent, /compatible; Rupert.*heyrupert\.com/);
    assert.equal((await fetchSitePage(`http://fund.example:${port}/away`, hooks)).ok, false);
    for (const host of ["linkedin.com", "uk.linkedin.com", "www.linkedin.com.", "lnkd.in"]) assert.equal((await fetchSitePage(`http://${host}:${port}/in/jane`, hooks)).ok, false, host);
    assert.ok(hosts.every((h) => h.startsWith("fund.example")), hosts.join());
    assert.deepEqual(await fetchSitePage(`http://fund.example:${port}/no`, hooks).then((r) => !r.ok && r.refused), true);
  } finally {
    server.close();
  }
});

test("review 8: a refusal is final; www is tried only when the site doesn't answer", async () => {
  const asked: string[] = [];
  const run = async (answer: (url: string) => Fetched) => {
    asked.length = 0;
    const fetchPage = async (url: string) => (asked.push(url), answer(url));
    return (await lookupSite({ website: "https://fund.example/", people: [person("Jane Doe")], fetchPage })).outcomes.get("Jane Doe")?.status;
  };
  const refusal: Fetched = { ok: false, reason: "no", refused: true };
  assert.equal(await run(() => refusal), "site_unreadable");
  assert.deepEqual(asked, ["https://fund.example/"]);
  await run(() => ({ ok: false, reason: "The site could not be reached." }));
  assert.deepEqual(asked, ["https://fund.example/", "https://www.fund.example/"]);
  // Turned away at the team page: nothing more is asked, and it isn't "not on the team page".
  assert.equal(await run((url) => (url.endsWith("/") ? { ok: true, html: `${HOME}<a href="/people">People</a>`, finalUrl: url } : refusal)), "site_unreadable");
  assert.equal(asked.length, 2);
});

// ---------------------------------------------------------------------------
// From the review of 37f5a26: a link's place alone is never "found"

test("two tiers: spelled is found, only standing there is for review", async () => {
  const team = (link: string) => ({ "/": HOME, "/team": `${FILLER}<ul><li><h3>Jane Doe</h3><p>Partner</p>${link}</li><li><h3>Carl Jung</h3></li></ul>` });
  const run = async (link: string) => (await lookup(team(link), ["Jane Doe"])).outcomes.get("Jane Doe");
  assert.deepEqual(await run(x("jane-doe-1a2b3")), { status: "found", url: li("jane-doe-1a2b3"), candidate: null, page: "https://fund.example/team", note: "" });
  assert.equal((await run('<a href="https://linkedin.com/in/xk12" title="Jane Doe on LinkedIn"></a>'))?.status, "needs_review");
  for (const slug of ["jd83", "jane83", "jdoe", "jane-doe-jones", "jane-mc-doe", "jane-de-doe", "jane-doe-jr", "ACoAAB12"]) assert.deepEqual([(await run(x(slug)))?.status, (await run(x(slug)))?.url], ["needs_review", null], slug);
});

test("review b1: a neighbour with a name made of plain words is never found", async () => {
  for (const n of ["A. Page", "S. Read", "Scout", "Singapore"]) {
    const html = `<div><h3>Jane Doe</h3><p>Partner</p><h3>${n}</h3><p>Partner</p>${x("xk12")}</div>`;
    assert.deepEqual(find(html, "Jane Doe").urls, [], n);
    const { outcomes } = await lookup({ "/": HOME, "/team": FILLER + html }, ["Jane Doe"]);
    assert.notEqual(outcomes.get("Jane Doe")?.status, "found", n);
    assert.equal(outcomes.get("Jane Doe")?.url, null, n);
  }
});

test("review b2: two of one name anywhere on the site: only an initial in the address settles it", async () => {
  const cards = (slug: string) => `<div class="card"><h3>John A. Smith</h3><p>Partner</p></div><div class="card">${x(slug)}<h3>John B. Smith</h3><p>Partner</p></div>`;
  const run = async (html: string, names: string[]) => (await lookup({ "/": HOME, "/team": FILLER + html }, names)).outcomes;
  const both = ["John A. Smith", "John B. Smith"];
  let out = await run(cards("john-smith-9"), both);
  for (const n of both) assert.equal(out.get(n)?.url, null, n);
  assert.equal(out.get("John A. Smith")?.candidate, null);
  out = await run(cards("john-b-smith-9"), both);
  assert.equal(out.get("John B. Smith")?.url, li("john-b-smith-9"));
  assert.notEqual(out.get("John A. Smith")?.status, "found");
  // The other one is only in a sentence, on another page.
  const elsewhere = { "/": `${HOME}<p>John B. Smith's book on early rounds is out now.</p>`, "/team": `${FILLER}<li><h3>John A. Smith</h3>${x("john-smith-9")}</li>` };
  assert.deepEqual((await lookup(elsewhere, ["John A. Smith"])).outcomes.get("John A. Smith"), { status: "needs_review", url: null, candidate: li("john-smith-9"), page: "https://fund.example/team", note: "" });
  // Generations, and first names that shorten to the same.
  for (const [mine, other, slug] of [
    ["John Smith Jr.", "John Smith, Sr.", "john-smith-9"],
    ["John Smith", "John Smith III", "john-smith-9"],
    ["John Smith", "John B. Smith", "john-b-smith"],
    ["Christopher Lee", "Christine Lee", "chris-lee"],
  ]) {
    const html = `<div class="card"><h3>${mine}</h3></div><div class="card">${x(slug)}<h3>${other}</h3></div>`;
    assert.equal((await run(html, [mine])).get(mine)?.url, null, `${mine} / ${other}`);
  }
  assert.equal(slugSays(li("b-john-smith"), "John A. Smith"), "other");
  assert.equal(slugSays(li("john-smith-sr"), "John Smith Jr"), "other");
  const names = (html: string, name: string) => hasNamesake([readPage(html, BASE)], name);
  assert.equal(names("<h3>Jane Doe</h3><img alt=\"Jane\"><p>Jane Doe's profile. Jane Doe, Partner</p>", "Jane Doe"), false);
  assert.equal(names("<h3><span>Jane</span> <span>B.</span> <span>Doe</span></h3>", "Jane A. Doe"), true);
});

test("review b3: a call to follow somebody unnamed, seen on one bio only", async () => {
  const { outcomes } = await lookup(
    { "/": HOME, "/team": `${FILLER}<li><a href="/team/jane-doe">Jane Doe</a></li>`, "/team/jane-doe": `<h1>Jane Doe</h1>${FILLER}<div class="cta">Follow our managing partner ${x("gp9")}</div>` },
    ["Jane Doe"],
  );
  assert.equal(outcomes.get("Jane Doe")?.url, null);
  assert.ok(["needs_review", "on_site_no_link"].includes(String(outcomes.get("Jane Doe")?.status)));
});

test("review b4: a neighbour introduced in a long sentence, and a neighbour's card with only a link", async () => {
  for (const next of [`<p>Bob Smith is a general partner who joined us in 2019 from Acme Capital</p>${x("xk12")}`, `<div class="c2">${x("xk12")}</div>`]) {
    const { outcomes } = await lookup({ "/": HOME, "/team": `${FILLER}<div><h3>Jane Doe</h3><p>Partner</p>${next}</div>` }, ["Jane Doe"]);
    assert.notEqual(outcomes.get("Jane Doe")?.status, "found", next);
    assert.equal(outcomes.get("Jane Doe")?.url, null, next);
  }
});

test("a link that spells the name but is in the site's footer is not taken", async () => {
  const foot = `<footer>${x("jane-doe")}</footer>`;
  const { outcomes } = await lookup({ "/": HOME + foot, "/team": `${FILLER}<li><h3>Jane Doe</h3></li>${foot}` }, ["Jane Doe"]);
  assert.equal(outcomes.get("Jane Doe")?.url, null);
});

test("a megabyte of class or text beside hundreds of links is read in time", () => {
  const many = Array.from({ length: 600 }, (_, i) => x(`p${i}`)).join("");
  const same = x("xk12").repeat(600);
  const long = "lorem ipsum ".repeat(150_000);
  for (const [what, html] of [
    ["class", `<div class="${long}"><h3>Jane Doe</h3>${many}</div>`],
    ["class, one address", `<div class="${long}"><h3>Jane Doe</h3>${same}</div>`],
    ["text", `<div><h3>Jane Doe</h3><p>${long}</p>${many}</div>`],
    ["text, one address", `<div><h1>Jane Doe</h1><p>${long}</p>${same}</div>`],
    ["one long word", `<div><h1>Jane Doe</h1><p>${"x".repeat(1_800_000)}</p>${same}</div>`],
    ["names and links", `<h3>Jane Doe</h3><a href="https://linkedin.com/in/xk12">Bob Hall</a>`.repeat(20_000)],
  ]) {
    const started = performance.now();
    findOnPage(readPage(html, BASE), "Jane Doe", true);
    const ms = performance.now() - started;
    assert.ok(ms < 2000, `${what}: ${Math.round(ms)} ms`);
  }
});

// ---------------------------------------------------------------------------
// From the review of fd9a75a: "found" takes the address and the card, both

test("review c1: a label that names the person, on an address that doesn't, is never found", async () => {
  const link = (label: string) => `<a href="https://linkedin.com/in/bsmith9" aria-label="${label}"></a>`;
  const labels = ["Jane Doe on LinkedIn", "Jane Doe, Bob Smith", "Jane Doe / Bob Smith", "Jane Doe - interview by Bob Smith", "Jane Doe (assistant: Bob Smith)", "Jane Doe: photo by Bob"];
  for (const html of [
    ...labels.map((l) => `<h3>Bob Smith</h3>${link(l)}`),
    ...labels.map((l) => `<li><h3>Jane Doe</h3>${link(l)}</li><li><h3>Bob Smith</h3></li>`),
    ...labels.map((l) => `<h3>Bob Smith</h3>${link("").replace("aria-label", "title").replace('""', `"${l}"`)}`),
    ...labels.map((l) => `<h3>Bob Smith</h3><a href="https://linkedin.com/in/bsmith9">${l}</a>`),
    '<a href="https://linkedin.com/in/bsmith9"><img alt="Jane Doe"><h3>Bob Smith</h3></a>',
  ]) {
    for (const own of [false, true]) assert.deepEqual(find(html, "Jane Doe", own).urls, [], html);
    const { outcomes } = await lookup({ "/": HOME, "/team": FILLER + html }, ["Jane Doe"]);
    assert.equal(outcomes.get("Jane Doe")?.url, null, html);
  }
});

test("review c1: an address that spells the name on a neighbour's card is never found", async () => {
  const cases: [string, string[], string][] = [
    ["John Smith", ["Jack Smith", "Johnny Smith", "J. Smith", "J.B. Smith"], "john-smith-44"],
    ["Jane Doe", ["Mary Jane Doe", "Jane Doe-Smith"], "jane-doe-9"],
  ];
  for (const [name, neighbours, slug] of cases)
    for (const n of neighbours)
      for (const html of [
        `<div class="card"><h3>${name}</h3><p>Partner</p></div><div class="card"><h3>${n}</h3><p>Partner</p>${x(slug)}</div>`,
        `<div class="card"><h3>${name}</h3><p>Partner</p></div><div class="card">${x(slug)}<h3>${n}</h3><p>Partner</p></div>`,
        `<div class="a"><h2 class="lead">${name}</h2></div><div class="b">${x(slug)}<h4 class="small">${n}</h4></div>`,
        `<div><h2 class="lead">${name}</h2>${x(slug)}<h4 class="small">${n}</h4></div>`,
      ]) {
        const { outcomes } = await lookup({ "/": HOME, "/team": FILLER + html }, [name]);
        assert.equal(outcomes.get(name)?.url, null, html);
        assert.notEqual(outcomes.get(name)?.status, "found", html);
      }
});

test("review c1: a founder of the same name the fund backed is not the partner", async () => {
  const team = `<section class="partners"><div class="card"><h3>Jane Doe</h3><p>Partner</p></div></section>`;
  const founder = `<section class="companies"><div class="card"><h3>Jane Doe</h3><p>Founder</p>${x("jane-doe-9")}</div></section>`;
  const url = async (pages: Record<string, string>) => (await lookup(pages, ["Jane Doe"])).outcomes.get("Jane Doe");
  // On the team page itself, on the first page, and on a page of the founder's own.
  for (const pages of [
    { "/": HOME, "/team": FILLER + team + founder },
    { "/": HOME + founder, "/team": FILLER + team },
    { "/": `${HOME}<li><a href="/founders/jane-doe">Jane Doe</a></li>`, "/team": FILLER + team, "/founders/jane-doe": `<h1>Jane Doe</h1><p>Founder</p>${FILLER}${x("jane-doe-9")}` },
  ])
    assert.equal((await url(pages))?.url, null, JSON.stringify(pages));
  // The partner's own link is still found: on the team page, on her page behind it, and on a site of one page.
  const card = `<div class="card"><h3>Jane Doe</h3><p>Partner</p>${x("jane-doe-9")}</div>`;
  assert.equal((await url({ "/": HOME, "/team": FILLER + card }))?.status, "found");
  assert.equal((await url({ "/": HOME + card, "/team": FILLER + card }))?.status, "found");
  assert.equal((await url({ "/": FILLER + card }))?.status, "found");
  assert.equal((await url({ "/": HOME, "/team": `${FILLER}<li><a href="/team/jane-doe">Jane Doe</a></li>`, "/team/jane-doe": `<h1>Jane Doe</h1><p>Partner</p>${FILLER}${x("jane-doe-9")}` }))?.status, "found");
});

test("review c1: a run-together address that fits another name on the pages is never found", async () => {
  const card = (name: string) => `<div class="card"><h3>${name}</h3><p>Partner</p>${x("janedoe")}</div>`;
  const run = async (home: string, team: string, name: string) => (await lookup({ "/": HOME + home, "/team": FILLER + team }, [name])).outcomes.get(name);
  assert.equal((await run("", card("Jane Doe"), "Jane Doe"))?.status, "found");
  assert.notEqual((await run("", `${card("Jane Doe")}<div class="card"><h3>Jan Edoe</h3></div>`, "Jane Doe"))?.status, "found");
  assert.notEqual((await run("<p>Jan Edoe has joined us.</p>", card("Jane Doe"), "Jane Doe"))?.status, "found");
  assert.notEqual((await run("", `<div class="card"><h3>Jane Doe</h3></div>${card("Jan Edoe")}`, "Jane Doe"))?.status, "found");
  assert.equal(slugSays(li("jan-edoe"), "Jane Doe"), "other");
  assert.equal(slugSays(li("jean-paul-martin"), "Jean-Paul Martin"), "names");
  assert.equal(slugSays(li("smith-john"), "John Smith"), "names");
});

test("review c2: the job never writes over a decision", () => {
  const at = "2026-12-24T02:00:00.123456+00:00";
  assert.deepEqual(writeRule(null), { kind: "insert" });
  for (const status of ["on_site_no_link", "not_on_team_page", "site_unreadable", "no_website", "error"]) assert.deepEqual(writeRule({ status, updated_at: at }), { kind: "update", where: { status, updated_at: at } }, status);
  for (const status of ["found", "needs_review", "rejected", "pending_account_search", "anything else"]) assert.deepEqual(writeRule({ status, updated_at: at }), { kind: "skip" }, status);
});

test("review c3: hundreds of links that spell one name: the second one ends the search", async () => {
  const pad = "lorem ipsum ".repeat(125);
  const html = `<h1>Jane Doe</h1>${Array.from({ length: 600 }, (_, i) => `<div><p>${pad}</p><h3>Jane Doe</h3>${x(`jane-doe-${i}`)}</div>`).join("")}`;
  assert.ok(html.length > 900_000);
  const people = Array.from({ length: 10 }, (_, i) => ({ key: `c${i}`, name: "Jane Doe" }));
  const started = performance.now();
  const { outcomes } = await lookupSite({ website: "https://fund.example/", people, fetchPage: site({ "/": HOME, "/team": html }).fetchPage });
  const ms = performance.now() - started;
  assert.ok(ms < 2000, `${Math.round(ms)} ms`);
  for (const p of people) assert.equal(outcomes.get(p.key)?.status, "on_site_no_link");
});
