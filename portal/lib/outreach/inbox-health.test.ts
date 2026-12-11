import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxBlockText, inboxDown, inboxState, inboxSummary, shouldEmailClient } from "./inbox-health.ts";

test("down means Instantly reports an error; paused, active and unchecked are not down", () => {
  assert.equal(inboxDown(-1), true);
  assert.equal(inboxDown(-3), true);
  assert.equal(inboxDown(1), false);
  assert.equal(inboxDown(2), false);
  assert.equal(inboxDown(null), false);
  assert.equal(inboxDown(undefined), false);
});

test("the client is emailed once per outage", () => {
  const connectedAt = "2026-11-25T09:49:26Z";
  // Down, never told.
  assert.equal(shouldEmailClient({ status: -1, connectedAt, lastEmailAt: null }), true);
  // Down, already told since it was connected: not again.
  assert.equal(shouldEmailClient({ status: -1, connectedAt, lastEmailAt: "2026-12-02T23:30:00Z" }), false);
  // Told, reconnected later, down again: told again.
  assert.equal(shouldEmailClient({ status: -1, connectedAt: "2026-12-03T10:00:00Z", lastEmailAt: "2026-12-02T23:30:00Z" }), true);
  // Not down: never.
  assert.equal(shouldEmailClient({ status: 1, connectedAt, lastEmailAt: null }), false);
  assert.equal(shouldEmailClient({ status: 2, connectedAt, lastEmailAt: null }), false);
  assert.equal(shouldEmailClient({ status: null, connectedAt, lastEmailAt: null }), false);
});

test("why Rupert is stopped", () => {
  assert.match(inboxBlockText("liron@wearedex.com", -1), /disconnected in Instantly \(error -1\)/);
  assert.match(inboxBlockText("liron@wearedex.com", 2), /paused in Instantly/);
  assert.match(inboxBlockText("liron@wearedex.com", null), /isn't active in Instantly \(status unknown\)/);
});

test("the admin's inbox summary: all well, or which inbox is down", () => {
  assert.equal(inboxSummary([]), null);
  assert.equal(inboxState(1), "connected");
  assert.equal(inboxState(-1), "down");
  assert.equal(inboxState(2), "not_active");
  assert.equal(inboxState(null), "not_active");
  const fine = inboxSummary([
    { client: "Beta", inbox: "b@beta.com", state: "connected" },
    { client: "Alpha", inbox: "a@alpha.com", state: "connected" },
  ]);
  assert.equal(fine?.subject, "Inbox check · all 2 inboxes connected");
  assert.equal(fine?.body, "Alpha → a@alpha.com: connected\nBeta → b@beta.com: connected");
  assert.equal(inboxSummary([{ client: "Alpha", inbox: "a@alpha.com", state: "connected" }])?.subject, "Inbox check · all 1 inbox connected");
  const bad = inboxSummary([
    { client: "Alpha", inbox: "a@alpha.com", state: "connected" },
    { client: "Beta", inbox: "b@beta.com", state: "down", clientEmailed: true },
    { client: "Gamma", inbox: "g@gamma.com", state: "unchecked", detail: "Instantly timed out" },
  ]);
  assert.equal(bad?.subject, "Inbox check · 1 down, 1 not checked of 3 inboxes");
  assert.equal(bad?.body.split("\n")[0], "Beta → b@beta.com: DOWN (client emailed how to reconnect)");
  assert.match(bad?.body ?? "", /Gamma → g@gamma.com: not checked \(Instantly timed out\)/);
});
