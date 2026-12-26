import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contactKey,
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
  teamPages,
  textNames,
  type Evidence,
  type Fetched,
  type LookupMessage,
} from "./lookup.ts";
import { parseHtml, textOf } from "./html-tree.ts";

const BASE = "https://www.fund.example/team";
const find = (html: string, name: string, own = false) => findOnPage(readPage(html, BASE), name, own);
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
  assert.deepEqual(find(html, "Jane Doe").urls, [li("jd83")]);
  assert.deepEqual(find(html, "Bob Smith").urls, [li("bsmith9")]);
  assert.deepEqual(find(html, "Carl Jung"), { seen: false, urls: [], personPages: [] });
});

test("a card without a link never takes a neighbour's, whatever the slug", () => {
  const grid = (bob: string) => `<div class="grid">${card("Jane Doe", "Partner")}${bob}</div>`;
  assert.deepEqual(find(grid(card("Bob Smith", "Partner", a("xk12"))), "Jane Doe"), { seen: true, urls: [], personPages: [] });
  // The neighbour's name isn't recognised as one: the like card still gives it away.
  assert.deepEqual(find(grid(card("bob", "partner", a("xk12"))), "Jane Doe").urls, []);
  assert.deepEqual(find(`<ul><li>Jane Doe</li><li>B. Smith ${a("xk12")}</li></ul>`, "Jane Doe").urls, []);
});

test("same last name, different person: no match", () => {
  const html = `<div class="grid">${card("John Doe", "Partner", a("jdoe"))}${card("Jane Doe", "Partner")}</div>`;
  assert.deepEqual(find(html, "Jane Doe").urls, []);
  assert.deepEqual(find(`<div>${card("John Doe", "Partner", a("john-doe"))}</div>`, "Jane Doe"), { seen: false, urls: [], personPages: [] });
  // Even on her own card, an address that spells somebody else is not taken.
  assert.deepEqual(find(card("Jane Doe", "Partner", a("robert-doe")), "Jane Doe").urls, []);
});

test("company pages are ignored, and a page's footer link is nobody's", () => {
  const html = `${card("Jane Doe", "Partner", '<a href="https://www.linkedin.com/company/fund">LinkedIn</a>')}`;
  assert.deepEqual(find(html, "Jane Doe"), { seen: true, urls: [], personPages: [] });
  assert.deepEqual(find(`${card("Jane Doe", "Partner")}<footer>${a("xk12")}</footer>`, "Jane Doe").urls, []);
});

test("table rows, flat lists and labelled links", () => {
  const table = `<table><tr><td>Jane Doe<td>Partner<td>${a("jd83", "LinkedIn")}<tr><td>Bob Smith<td>Partner<td>${a("bs1", "LinkedIn")}</table>`;
  assert.deepEqual(find(table, "Jane Doe").urls, [li("jd83")]);
  // Flat: only an address that spells the name is taken.
  const flat = `<div><h3>Jane Doe</h3><p>Partner</p>${a("jane-doe-1a2b")}<h3>Bob Smith</h3><p>Partner</p>${a("bs1")}</div>`;
  assert.deepEqual(find(flat, "Jane Doe").urls, [li("jane-doe-1a2b")]);
  assert.deepEqual(find(flat, "Bob Smith").urls, []);
  assert.deepEqual(find(`<div><a href="https://linkedin.com/in/xk12" aria-label="Jane Doe on LinkedIn"></a></div>`, "Jane Doe").urls, [li("xk12")]);
  assert.deepEqual(find(`<h3>Jane Doe</h3><a href="https://linkedin.com/in/xk12" aria-label="Bob Smith's LinkedIn profile"></a>`, "Jane Doe").urls, []);
  assert.deepEqual(find(`<h3><span>Jane</span> <span>Doe</span></h3>${a("jd83")}`, "Jane Doe").urls, [li("jd83")]);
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
  assert.deepEqual(outcomes.get("Jane Doe"), { status: "found", url: li("jd83"), page: "https://fund.example/team/jane-doe", note: "" });
  assert.equal(outcomes.get("Bob Smith")?.status, "on_site_no_link");
  assert.equal(outcomes.get("Carl Jung")?.status, "not_on_team_page");
  assert.ok(pages <= 6);
  assert.equal(new Set(s.asked).size, s.asked.length, "no page is read twice");
});

test("a person's own page that shows a colleague's link: not taken", () => {
  const html = `<h1>Jane Doe</h1>${FILLER}<div class="more"><h2>More people</h2>${card("Bob Smith", "Partner", a("xk12"))}</div>`;
  assert.deepEqual(find(html, "Jane Doe", true).urls, []);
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
  const e: Evidence = { siteRead: true, siteReason: "", urls: [{ url: li("a1"), page: "p" }, { url: li("b2"), page: "q" }], seenOn: "p", ownPageFailed: false, teamLinked: 1, teamRead: 1, teamWithPeople: 1, anyText: true, cutShort: false };
  assert.equal(outcomeOf(e).status, "on_site_no_link");
  assert.equal(outcomeOf({ ...e, urls: [e.urls[0], e.urls[0]] }).url, li("a1"));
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
