import { test } from "node:test";
import assert from "node:assert/strict";
import { campaignRunning, checkStop, DEFAULT_STOP_REASON, stopDetails, stopReasonLabel, STOP_NOTE_MAX } from "./stop.ts";
import { sameInbox } from "./inbox-connect.ts";

test("a stop needs a reason from the list; only Other needs a note", () => {
  assert.deepEqual(checkStop({ reason: "explain_later", note: "" }), { ok: true, reason: "explain_later", note: "" });
  assert.deepEqual(checkStop({ reason: "round_closed", note: "  Signed Friday.  " }), { ok: true, reason: "round_closed", note: "Signed Friday." });
  assert.deepEqual(checkStop({ reason: "other", note: "" }), { ok: false, error: "Add a few words on why, or choose another reason." });
  assert.equal(checkStop({ reason: "other", note: "Board asked." }).ok, true);
  assert.deepEqual(checkStop({ reason: "made_up", note: "" }), { ok: false, error: "Choose a reason." });
  assert.deepEqual(checkStop({ reason: undefined, note: undefined }), { ok: false, error: "Choose a reason." });
  assert.equal(checkStop({ reason: "explain_later", note: "x".repeat(STOP_NOTE_MAX + 1) }).ok, false);
  assert.equal(DEFAULT_STOP_REASON, "explain_later");
  // The holiday break is Rupert's only.
  assert.deepEqual(checkStop({ reason: "holiday", note: "" }), { ok: false, error: "Choose a reason." });
  assert.deepEqual(checkStop({ reason: "holiday", note: "Back Jan 4" }, "admin"), { ok: true, reason: "holiday", note: "Back Jan 4" });
  assert.equal(stopReasonLabel("holiday"), "Holiday break");
});

test("a stop in words", () => {
  assert.equal(stopDetails({ reason: "explain_later", note: null }), "Reason: Stop now, I'll explain later.");
  assert.equal(stopDetails({ reason: "reply_problem", note: " An investor complained. " }), "Reason: A problem with a reply or an investor.\nThey wrote: An investor complained.");
  assert.equal(stopReasonLabel(null), "No reason given");
});

test("running means live and not stopped", () => {
  assert.equal(campaignRunning({ liveAt: "2026-11-27T19:54:46Z", pausedAt: null }), true);
  assert.equal(campaignRunning({ liveAt: "2026-11-27T19:54:46Z", pausedAt: "2026-11-28T10:00:00Z" }), false);
  assert.equal(campaignRunning({ liveAt: null, pausedAt: null }), false);
});

test("the inbox that connected is the one asked for, whatever the letter case", () => {
  assert.equal(sameInbox("Liron@WeAreDex.com ", "liron@wearedex.com"), true);
  assert.equal(sameInbox("ir@wearedex.com", "liron@wearedex.com"), false);
  // Nothing asked for: any inbox is accepted (Rupert's own connect).
  assert.equal(sameInbox("", "liron@wearedex.com"), true);
  assert.equal(sameInbox(null, "liron@wearedex.com"), true);
});
