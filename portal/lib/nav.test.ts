import assert from "node:assert/strict";
import { test } from "node:test";
import { activeNavGroup, adminNavGroups, isClientsPath, isDeskPath, navItemActive, navPathMatches, navSections } from "./nav.ts";

const group = (id: string) => adminNavGroups.find((item) => item.id === id)!;
const item = (id: string, label: string) => group(id).items.find((entry) => entry.label === label)!;

test("the admin nav has a Clients button, six groups, and keeps every page it had", () => {
  assert.deepEqual(
    adminNavGroups.map((g) => g.label),
    ["Activity", "Matching", "Emails", "Newsletter", "Agents", "Admin"],
  );
  const paths = new Set(adminNavGroups.flatMap((g) => g.items.map((i) => i.href)));
  assert.ok(!paths.has("/admin"), "Clients & Prospects is its own button, not in a menu");
  for (const href of [
    "/admin/nudge",
    "/admin/war-room",
    "/admin/fund-database",
    "/admin/taxonomy",
    "/admin/matching",
    "/admin/notifications",
    "/admin/forms/statement-of-work",
    "/admin/forms/service-order",
    "/admin/forms/nda",
    "/admin/forms/emails",
    "/admin/forms/intake",
    "/admin/forms/materials",
    "/admin/forms/agents",
    "/admin/forms/outreach-styles",
    "/admin/newsletter",
    "/admin/call-guide",
  ]) {
    assert.ok(paths.has(href), href);
  }
});

test("the current page opens its group and highlights its link", () => {
  assert.equal(activeNavGroup("/admin"), null);
  assert.equal(activeNavGroup("/admin/clients/abc/setup"), null);
  assert.equal(activeNavGroup("/admin/war-room/timeline"), "activity");
  assert.equal(activeNavGroup("/admin/matching"), "matching");
  assert.equal(activeNavGroup("/admin/forms/nda"), "admin");
  assert.equal(activeNavGroup("/admin/call-guide"), "admin");
  assert.equal(activeNavGroup("/admin/forms/emails"), "emails");
  assert.equal(activeNavGroup("/admin/nudge"), "emails");
  assert.equal(activeNavGroup("/admin/newsletter"), "newsletter");
  assert.equal(activeNavGroup("/admin/forms/agents"), "agents");
  assert.equal(activeNavGroup("/admin/forms/agents/feedback_email"), "agents");
  assert.equal(activeNavGroup("/nowhere"), null);
  assert.ok(isClientsPath("/admin"));
  assert.ok(isClientsPath("/admin/clients/x"));
  assert.ok(isClientsPath("/admin/prospects/x"));
  assert.ok(!isClientsPath("/admin/clients/x/desk"));
  assert.ok(!isClientsPath("/admin/war-room/timeline"));
});

test("section links: the one in the hash is current, the first one when there is no hash", () => {
  const emails = group("emails");
  const client = item("emails", "Client Emails");
  const reminders = item("emails", "Reminders");
  assert.ok(navItemActive("/admin/forms/emails", "", client, emails));
  assert.ok(!navItemActive("/admin/forms/emails", "", reminders, emails));
  assert.ok(navItemActive("/admin/forms/emails", "emails-reminder", reminders, emails));
  assert.ok(!navItemActive("/admin/forms/emails", "emails-reminder", client, emails));
  assert.ok(!navItemActive("/admin/nudge", "", client, emails));
});

test("Agents: one link per managed prompt; All Prompts is current only on the list itself", () => {
  const agents = group("agents");
  const all = item("agents", "All Prompts");
  const narrative = item("agents", "Narrative Email");
  assert.equal(narrative.href, "/admin/forms/agents/narrative_email");
  assert.equal(agents.items.length, 5 + 57);
  assert.ok(navItemActive("/admin/forms/agents", "", all, agents));
  assert.ok(!navItemActive("/admin/forms/agents/narrative_email", "", all, agents));
  assert.ok(navItemActive("/admin/forms/agents/narrative_email", "", narrative, agents));
});

test("menus: Agents is split into the lists and the prompts by area, every link once; search narrows it", () => {
  const agents = group("agents");
  const sections = navSections(agents);
  assert.equal(sections[0].label, "Lists");
  assert.deepEqual(sections[0].items.map((entry) => entry.label), ["All Prompts", "Intake Topics", "Brief Topics", "Selling Points", "Feedback Topics"]);
  assert.equal(sections.reduce((sum, section) => sum + section.items.length, 0), agents.items.length);
  assert.ok(sections.some((section) => section.label === "Emails to Founders"));
  const found = navSections(agents, "narrative email");
  assert.ok(found.length > 0 && found.every((section) => section.items.every((entry) => /narrative/i.test(entry.label) && /email/i.test(entry.label))));
  assert.deepEqual(navSections(agents, "zzzz"), []);
  // The other groups are one plain list.
  assert.deepEqual(navSections(group("activity")).map((section) => [section.label, section.items.length]), [[null, 2]]);
});

test("the Desk has its own link: the inbox, a client's Desk and its items", () => {
  assert.ok(isDeskPath("/admin/desk"));
  assert.ok(isDeskPath("/admin/clients/abc/desk"));
  assert.ok(isDeskPath("/admin/clients/abc/desk/item-1"));
  assert.ok(!isDeskPath("/admin/clients/abc"));
  assert.ok(!isDeskPath("/admin/clients/abc/setup"));
  assert.equal(activeNavGroup("/admin/clients/abc/desk"), null);
  assert.ok(isClientsPath("/admin/clients/abc"));
});

test("Newsletter: section links, the first is current without a hash", () => {
  const newsletter = group("newsletter");
  const issues = item("newsletter", "Issues");
  const ideas = item("newsletter", "Idea Bank");
  const sources = item("newsletter", "Sources");
  const contacts = item("newsletter", "Contacts");
  assert.deepEqual(newsletter.items.map((entry) => entry.hash), ["issues", "contacts", "ideas", "sources", "settings"]);
  assert.ok(!navItemActive("/admin/newsletter", "", contacts, newsletter));
  assert.ok(navItemActive("/admin/newsletter", "contacts", contacts, newsletter));
  assert.ok(navItemActive("/admin/newsletter", "", issues, newsletter));
  assert.ok(!navItemActive("/admin/newsletter", "", ideas, newsletter));
  assert.ok(navItemActive("/admin/newsletter", "ideas", ideas, newsletter));
  assert.ok(!navItemActive("/admin/newsletter", "", sources, newsletter));
  assert.ok(navItemActive("/admin/newsletter", "sources", sources, newsletter));
});

test("Newsletter: an issue page opens the Newsletter group", () => {
  assert.equal(activeNavGroup("/admin/newsletter/issues/abc"), "newsletter");
});

test("Replies is a tab of the War Room, so its pages light the War Room link", () => {
  assert.equal(activeNavGroup("/admin/war-room/replies"), "activity");
  assert.ok(navPathMatches("/admin/war-room/replies", "/admin/war-room"));
  assert.ok(!group("activity").items.some((item) => item.href === "/admin/replies"));
});
