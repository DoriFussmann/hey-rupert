import { test } from "node:test";
import assert from "node:assert/strict";
import { deskNoticeBody, deskNoticeRef, digestStatus, digestStatusText, digestValues } from "./reply-notify.ts";

test("goes with what Rupert has released, whatever still waits for him", () => {
  assert.equal(digestStatus({ enabled: true, toSend: 0 }), "nothing");
  assert.equal(digestStatus({ enabled: true, toSend: 2 }), "scheduled");
  assert.equal(digestStatus({ enabled: false, toSend: 2 }), "off");
  assert.equal(digestStatus({ enabled: false, toSend: 0 }), "nothing");
});

test("the panel's one line per client", () => {
  assert.equal(digestStatusText("scheduled", 2), "Goes at 5pm PT · 2 released");
  assert.equal(digestStatusText("nothing", 0), "Nothing new");
  assert.equal(digestStatusText("off", 3), "Off · 3 released, not emailed");
});

test("the Desk note counts the replies and has a key of its own per run", () => {
  assert.match(deskNoticeBody(1), /^One new reply was passed/);
  assert.match(deskNoticeBody(3), /^3 new replies were passed/);
  assert.notEqual(deskNoticeRef("c1", "2026-12-12T01:00:00Z"), deskNoticeRef("c1", "2026-12-13T01:00:00Z"));
  assert.notEqual(deskNoticeRef("c1", "2026-12-12T01:00:00Z"), deskNoticeRef("c2", "2026-12-12T01:00:00Z"));
});

test("the email names who replied and counts the other replies in one line", () => {
  const one = digestValues([{ investor: "Chris Saum", fund: "Active Capital", label: "Pass" }], 0);
  assert.equal(one.reply_intro, "One investor replied, and Rupert has reviewed it:");
  assert.equal(one.reply_list, "- Chris Saum, Active Capital (Pass)");
  assert.equal(one.other_line, "");
  const two = digestValues(
    [
      { investor: "Chris Saum", fund: "Active Capital", label: "Pass" },
      { investor: "Dana Lee", fund: "", label: "" },
    ],
    2,
  );
  assert.equal(two.reply_intro, "Two investors replied, and Rupert has reviewed them:");
  assert.equal(two.reply_list, "- Chris Saum, Active Capital (Pass)\n- Dana Lee");
  assert.equal(two.other_line, "Also two other replies (automatic replies, opt-outs and the like), under Other Replies.");
});
