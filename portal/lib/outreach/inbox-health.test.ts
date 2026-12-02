import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxBlockText, inboxDown, shouldEmailClient } from "./inbox-health.ts";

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
