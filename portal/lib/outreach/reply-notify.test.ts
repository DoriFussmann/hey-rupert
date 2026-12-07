import { test } from "node:test";
import assert from "node:assert/strict";
import { digestStatus, digestValues, easternDay, isAfterDigestTime } from "./reply-notify.ts";

test("the client's email goes at 5pm Eastern, winter and summer", () => {
  assert.equal(isAfterDigestTime(new Date("2026-12-07T21:59:00Z")), false); // 4:59pm EST
  assert.equal(isAfterDigestTime(new Date("2026-12-07T22:00:00Z")), true); // 5pm EST
  assert.equal(isAfterDigestTime(new Date("2026-07-07T20:59:00Z")), false); // 4:59pm EDT
  assert.equal(isAfterDigestTime(new Date("2026-07-07T21:00:00Z")), true); // 5pm EDT
  assert.equal(isAfterDigestTime(new Date("2026-12-08T04:30:00Z")), true); // 11:30pm EST
  assert.equal(isAfterDigestTime(new Date("2026-12-08T05:30:00Z")), false); // 12:30am EST, next day
});

test("held while replies wait for Rupert, never sent with nothing passed on", () => {
  const before = new Date("2026-12-07T20:00:00Z");
  const after = new Date("2026-12-07T23:00:00Z");
  assert.equal(digestStatus({ enabled: true, toSend: 0, pending: 3, now: after }), "nothing");
  assert.equal(digestStatus({ enabled: true, toSend: 2, pending: 1, now: after }), "held");
  assert.equal(digestStatus({ enabled: true, toSend: 2, pending: 0, now: before }), "scheduled");
  assert.equal(digestStatus({ enabled: true, toSend: 2, pending: 0, now: after }), "due");
  assert.equal(digestStatus({ enabled: false, toSend: 2, pending: 0, now: after }), "off");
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

test("the Eastern day of a time", () => {
  assert.equal(easternDay("2026-12-08T04:30:00Z"), "2026-12-07");
  assert.equal(easternDay("2026-12-08T05:30:00Z"), "2026-12-08");
});
