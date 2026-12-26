import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lastInteraction,
  addDays,
  byUrgency,
  followUpChange,
  followUpState,
  groupByPerson,
  lastNote,
  logLines,
  needsAttention,
  nextStepText,
  openFollowUp,
  prospectStage,
  type PipelineItem,
} from "./core.ts";

const item = (over: Partial<PipelineItem>): PipelineItem => ({
  id: "i",
  prospectId: "p1",
  clientId: null,
  kind: "follow_up",
  body: null,
  dueOn: null,
  auto: null,
  doneAt: null,
  createdBy: null,
  createdAt: "2026-12-01T10:00:00Z",
  ...over,
});

test("prospectStage: a call whose time has passed is a call done, with nothing logged", () => {
  assert.equal(prospectStage({ status: "call_booked", hasUpcomingCall: true, hadCall: false }), "call_booked");
  assert.equal(prospectStage({ status: "call_booked", hasUpcomingCall: false, hadCall: true }), "call_done");
  // A booking never confirmed, with its time passed, is not left waiting.
  assert.equal(prospectStage({ status: "call_booked", hasUpcomingCall: false, hadCall: false }), "call_done");
  assert.equal(prospectStage({ status: "follow_up", hasUpcomingCall: false, hadCall: false }), "call_done");
});

test("prospectStage: no call, a no-show and a cancelled call are leads; a new booking wins", () => {
  for (const status of ["potential", "no_show", "cancelled"]) {
    assert.equal(prospectStage({ status, hasUpcomingCall: false, hadCall: true }), "lead");
    assert.equal(prospectStage({ status, hasUpcomingCall: true, hadCall: false }), "call_booked");
  }
});

test("prospectStage: not a fit and clients are out of the pipeline", () => {
  assert.equal(prospectStage({ status: "not_a_fit", hasUpcomingCall: true, hadCall: true }), null);
  assert.equal(prospectStage({ status: "converted", hasUpcomingCall: false, hadCall: true }), null);
});

test("addDays crosses months and years", () => {
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
});

test("followUpState: due from the day on, with the days late", () => {
  const open = { dueOn: "2026-12-10" };
  assert.deepEqual(followUpState("link_sent", open, "2026-12-09"), { kind: "scheduled", day: "2026-12-10", text: "Thu, Dec 10" });
  assert.deepEqual(followUpState("link_sent", open, "2026-12-10"), { kind: "due", day: "2026-12-10", daysLate: 0, text: "Today" });
  assert.equal(followUpState("link_sent", open, "2026-12-12").text, "Thu, Dec 10 · 2 days ago");
  assert.equal(followUpState("lead", { dueOn: "2027-01-15" }, "2026-12-15").text, "Fri, Jan 15, 2027");
});

test("followUpState: nobody is left without a next step, except while a call is coming up", () => {
  assert.equal(followUpState("call_done", null, "2026-12-15").kind, "missing");
  assert.equal(followUpState("lead", { dueOn: "not a day" }, "2026-12-15").kind, "missing");
  assert.equal(followUpState("call_booked", null, "2026-12-15").kind, "none");
  // A day that has come waits for the call.
  assert.equal(followUpState("call_booked", { dueOn: "2026-12-01" }, "2026-12-15").kind, "scheduled");
  assert.equal(needsAttention(followUpState("call_done", null, "2026-12-15")), true);
  assert.equal(needsAttention(followUpState("call_booked", null, "2026-12-15")), false);
});

test("byUrgency: longest overdue first, then no next step, then by day", () => {
  const today = "2026-12-15";
  const rows = [
    { id: "later", state: followUpState("lead", { dueOn: "2027-01-15" }, today) },
    { id: "missing", state: followUpState("call_done", null, today) },
    { id: "due", state: followUpState("lead", { dueOn: "2026-12-14" }, today) },
    { id: "older", state: followUpState("lead", { dueOn: "2026-12-01" }, today) },
    { id: "soon", state: followUpState("lead", { dueOn: "2026-12-20" }, today) },
  ];
  assert.deepEqual(byUrgency(rows).map((r) => r.id), ["older", "due", "missing", "soon", "later"]);
});

test("openFollowUp: the newest one that isn't closed", () => {
  const items = [
    item({ id: "old", dueOn: "2026-12-05", doneAt: "2026-12-06T00:00:00Z" }),
    item({ id: "open", dueOn: "2026-12-20", createdAt: "2026-12-06T00:00:00Z" }),
    item({ id: "note", kind: "note", body: "Spoke", createdAt: "2026-12-07T00:00:00Z" }),
  ];
  assert.equal(openFollowUp(items)?.id, "open");
  assert.equal(openFollowUp(items.slice(0, 1)), null);
});

test("nextStepText: the typed step, else the rule's own wording", () => {
  assert.equal(nextStepText(item({ body: " Send SOW " })), "Send SOW");
  assert.match(nextStepText(item({ auto: "link_sent" })), /Standard nudge/);
  assert.equal(nextStepText(item({ auto: "unknown" })), "");
  assert.equal(nextStepText(null), "");
});

test("followUpChange: nothing changed keeps, a cleared day closes, a new day replaces", () => {
  const open = item({ dueOn: "2026-12-20", body: "Send SOW" });
  assert.deepEqual(followUpChange(open, { dueOn: "2026-12-20", nextStep: "Send SOW" }), { action: "keep" });
  assert.deepEqual(followUpChange(open, { dueOn: "", nextStep: "Send SOW" }), { action: "close" });
  assert.deepEqual(followUpChange(open, { dueOn: "2027-01-15", nextStep: "Send SOW" }), { action: "replace", dueOn: "2027-01-15", body: "Send SOW" });
  assert.deepEqual(followUpChange(open, { dueOn: "2026-12-20", nextStep: "Call" }), { action: "replace", dueOn: "2026-12-20", body: "Call" });
  assert.deepEqual(followUpChange(null, { dueOn: "", nextStep: "" }), { action: "keep" });
  assert.deepEqual(followUpChange(null, { dueOn: "2026-12-20", nextStep: "" }), { action: "replace", dueOn: "2026-12-20", body: null });
});

test("followUpChange: a next step needs a day, and a day must exist", () => {
  assert.equal(followUpChange(null, { dueOn: "", nextStep: "Call" }).action, "error");
  assert.equal(followUpChange(null, { dueOn: "2026-02-30", nextStep: "" }).action, "error");
});

test("followUpChange: the app's own wording is not stored as a typed step", () => {
  const auto = item({ dueOn: "2026-12-20", auto: "link_sent" });
  const shown = nextStepText(auto);
  assert.deepEqual(followUpChange(auto, { dueOn: "2026-12-20", nextStep: shown }), { action: "keep" });
  assert.deepEqual(followUpChange(auto, { dueOn: "2026-12-27", nextStep: shown }), { action: "replace", dueOn: "2026-12-27", body: null });
  assert.deepEqual(followUpChange(auto, { dueOn: "", nextStep: shown }), { action: "close" });
});

test("logLines and lastNote: newest first, empty notes left out", () => {
  const items = [
    item({ id: "n1", kind: "note", body: "First call", createdAt: "2026-12-01T00:00:00Z" }),
    item({ id: "f1", dueOn: "2026-12-20", body: "Send SOW", createdAt: "2026-12-02T00:00:00Z" }),
    item({ id: "n2", kind: "note", body: "  ", createdAt: "2026-12-03T00:00:00Z" }),
    item({ id: "n3", kind: "note", body: "Agreed mid January", createdAt: "2026-12-04T00:00:00Z" }),
  ];
  const lines = logLines(items, "2026-12-15");
  assert.deepEqual(lines.map((l) => l.id), ["n3", "f1", "n1"]);
  assert.equal(lines[1].text, "Follow-up set for Sun, Dec 20: Send SOW");
  assert.equal(lastNote(items), "Agreed mid January");
  assert.equal(lastNote([]), null);
});

test("groupByPerson keys prospects and clients apart", () => {
  const map = groupByPerson([item({ id: "a" }), item({ id: "b", prospectId: null, clientId: "c1" }), item({ id: "c" })]);
  assert.deepEqual(map.get("prospect:p1")?.map((i) => i.id), ["a", "c"]);
  assert.deepEqual(map.get("client:c1")?.map((i) => i.id), ["b"]);
});

test("lastInteraction: the latest moment that has happened; a call still ahead doesn't count", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  assert.equal(lastInteraction(["2026-12-01T10:00:00Z", "2026-12-10T09:30:00Z", null, undefined, "", "not a date"], now), "2026-12-10T09:30:00.000Z");
  assert.equal(lastInteraction(["2026-12-10T09:30:00Z", "2026-12-28T15:00:00Z"], now), "2026-12-10T09:30:00.000Z");
  assert.equal(lastInteraction(["2026-12-28T15:00:00Z", null], now), null);
  assert.equal(lastInteraction([], now), null);
});
