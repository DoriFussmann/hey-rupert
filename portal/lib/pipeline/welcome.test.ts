import assert from "node:assert/strict";
import { test } from "node:test";
import { welcomeLines, welcomeText, type WelcomeLogRow } from "./welcome.ts";

const row = (over: Partial<WelcomeLogRow>): WelcomeLogRow => ({
  client_id: "c1",
  recipients: ["maya@acme.com"],
  created_at: "2026-12-16T18:00:00.000Z",
  delivered_at: null,
  open_count: 0,
  last_opened_at: null,
  click_count: 0,
  first_clicked_at: null,
  bounced_at: null,
  ...over,
});

test("each state is the furthest point reached", () => {
  const state = (over: Partial<WelcomeLogRow>) => welcomeLines([row(over)]).c1[0].state;
  assert.equal(state({}), "sent");
  assert.equal(state({ delivered_at: "2026-12-16T18:00:05.000Z" }), "delivered");
  assert.equal(state({ delivered_at: "x", open_count: 2, last_opened_at: "2026-12-16T19:00:00.000Z" }), "opened");
  assert.equal(state({ open_count: 1, last_opened_at: "a", click_count: 1, first_clicked_at: "2026-12-16T19:01:00.000Z" }), "clicked");
  assert.equal(state({ delivered_at: "x", bounced_at: "2026-12-16T18:00:09.000Z" }), "bounced", "a bounce wins");
  assert.equal(state({ open_count: 1 }), "sent", "a count with no time is not an open");
});

test("one line per person, the signer (written to first) first, each client apart", () => {
  const lines = welcomeLines([
    row({ recipients: ["ben@acme.com"], created_at: "2026-12-16T18:00:02.000Z", delivered_at: "d" }),
    row({ recipients: ["Maya@Acme.com "], created_at: "2026-12-16T18:00:00.000Z", open_count: 3, last_opened_at: "o" }),
    row({ client_id: "c2", recipients: ["zed@other.io"] }),
  ]);
  assert.deepEqual(lines.c1.map((line) => line.email), ["maya@acme.com", "ben@acme.com"]);
  assert.deepEqual(lines.c1.map(welcomeText), ["Opened 3×", "Accepted by their server, not opened"]);
  assert.deepEqual(lines.c2.map((line) => line.email), ["zed@other.io"]);
});

test("a welcome sent again replaces the earlier one, and keeps the person's place", () => {
  const lines = welcomeLines([
    row({ created_at: "2026-12-10T18:00:00.000Z", open_count: 1, last_opened_at: "o" }),
    row({ recipients: ["ben@acme.com"], created_at: "2026-12-11T18:00:00.000Z" }),
    row({ created_at: "2026-12-16T18:00:00.000Z", delivered_at: "d" }),
  ]);
  assert.deepEqual(lines.c1.map((line) => [line.email, line.state]), [["maya@acme.com", "delivered"], ["ben@acme.com", "sent"]]);
});

test("wording", () => {
  const line = (over: Partial<WelcomeLogRow>) => welcomeText(welcomeLines([row(over)]).c1[0]);
  assert.equal(line({ open_count: 1, last_opened_at: "o" }), "Opened");
  assert.equal(line({ click_count: 2, first_clicked_at: "c" }), "Clicked the link");
  assert.equal(line({ bounced_at: "b" }), "Bounced");
  assert.equal(line({}), "Sent");
});

test("check marks: each step on its own; a click implies opened and delivered; a bounce clears them", () => {
  const marks = (over: Partial<WelcomeLogRow>) => {
    const line = welcomeLines([row(over)]).c1[0];
    return [line.delivered, line.opened, line.clicked];
  };
  assert.deepEqual(marks({}), [false, false, false]);
  assert.deepEqual(marks({ delivered_at: "d" }), [true, false, false]);
  assert.deepEqual(marks({ delivered_at: "d", open_count: 2, last_opened_at: "o" }), [true, true, false]);
  assert.deepEqual(marks({ click_count: 1, first_clicked_at: "c" }), [true, true, true]);
  assert.deepEqual(marks({ delivered_at: "d", open_count: 1, last_opened_at: "o", bounced_at: "b" }), [false, false, false]);
});
