import assert from "node:assert/strict";
import { test } from "node:test";
import { accessKey, welcomeLines, type WelcomeAccess, type WelcomeLogRow } from "./welcome.ts";
import { businessDaysAfter, unseenWelcomes } from "./welcome-unseen.ts";

const row = (over: Partial<WelcomeLogRow> = {}): WelcomeLogRow => ({
  client_id: "c1", recipients: ["maya@acme.com"], created_at: "2026-12-16T22:34:00.000Z", delivered_at: "d",
  open_count: 0, last_opened_at: null, click_count: 0, first_clicked_at: null, bounced_at: null, ...over,
});
const none: WelcomeAccess = { passwordSet: null, lastSignIn: null, linkExpires: "2026-12-30T22:30:00.000Z" };
const run = (today: string, over: Partial<WelcomeLogRow> = {}, access: Partial<WelcomeAccess> | null = {}) => {
  const map = access ? new Map([[accessKey("c1", "maya@acme.com"), { ...none, ...access }]]) : null;
  return unseenWelcomes([{ company: "Acme", lines: welcomeLines([row(over)], map).c1 }], today, Date.parse(`${today}T23:00:00Z`));
};

test("weekends and holidays are not business days", () => {
  assert.equal(businessDaysAfter("2026-12-18", "2026-12-20"), 0);
  assert.equal(businessDaysAfter("2026-12-24", "2026-12-28"), 1);
});

test("raised from the second business day, new only that day", () => {
  assert.deepEqual(run("2026-12-17"), []);
  assert.deepEqual(run("2026-12-18"), [{ text: "Acme · maya@acme.com: no click or sign-in since Dec 16; set-password link expires Dec 30.", isNew: true }]);
  assert.equal(run("2026-12-21")[0].isNew, false);
});

test("a click, a password or a sign-in clears it; an open alone doesn't", () => {
  assert.equal(run("2026-12-21", { click_count: 1, first_clicked_at: "x" }).length, 0);
  assert.equal(run("2026-12-21", {}, { passwordSet: "2026-12-17T00:00:00Z" }).length, 0);
  assert.equal(run("2026-12-21", {}, { lastSignIn: "2026-12-17T00:00:00Z" }).length, 0);
  assert.equal(run("2026-12-21", { open_count: 1, last_opened_at: "x" }).length, 1);
});

test("unreadable logins are never reported as not seen", () => {
  assert.deepEqual(run("2026-12-21", {}, null), []);
});

test("a removed address is left out, and a click on an earlier send still counts", () => {
  const map = new Map([[accessKey("c1", "maya@acme.com"), none]]);
  const lines = welcomeLines(
    [row({ click_count: 1, first_clicked_at: "x", created_at: "2026-12-14T18:00:00.000Z" }), row(), row({ recipients: ["gone@acme.com"] })],
    map,
  ).c1;
  assert.deepEqual(lines.map((line) => line.email), ["maya@acme.com"]);
  assert.deepEqual(unseenWelcomes([{ company: "Acme", lines }], "2026-12-21", 0), []);
});
