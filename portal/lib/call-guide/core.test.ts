import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CALL_GUIDE_MAX,
  callGuideProblems,
  confirmNotes,
  formatMinutes,
  parseCallGuide,
  timeBoxOf,
  totalMinutes,
} from "./core.ts";

test("a time box is read from the end of a heading", () => {
  assert.deepEqual(timeBoxOf("Discovery (10 min)"), { title: "Discovery", minutes: 10 });
  assert.deepEqual(timeBoxOf("Before the call (30 sec)"), { title: "Before the call", minutes: 0.5 });
  assert.deepEqual(timeBoxOf("Pitch [5 minutes]"), { title: "Pitch", minutes: 5 });
  assert.deepEqual(timeBoxOf("Opening (1.5 mins)"), { title: "Opening", minutes: 1.5 });
  assert.deepEqual(timeBoxOf("FAQ"), { title: "FAQ", minutes: null });
  assert.deepEqual(timeBoxOf("Pricing (about 3 min)"), { title: "Pricing (about 3 min)", minutes: null });
  assert.deepEqual(timeBoxOf("Zero (0 min)"), { title: "Zero", minutes: null });
});

test("minutes are shown the way they are said", () => {
  assert.equal(formatMinutes(10), "10 min");
  assert.equal(formatMinutes(0.5), "30 sec");
  assert.equal(formatMinutes(1.5), "1 min 30 sec");
  assert.equal(formatMinutes(null), "");
  assert.equal(formatMinutes(0), "");
});

test("the guide is read into sections in call order", () => {
  const guide = parseCallGuide(
    ["# Call Guide", "", "How to use it.", "", "## 1. Opening (3 min)", "Say hello.", "", "## 2. Discovery (10 min)", "1. Ask.", "", "## FAQ", "Answers."].join("\n"),
  );
  assert.equal(guide.title, "Call Guide");
  assert.equal(guide.intro, "How to use it.");
  assert.deepEqual(
    guide.sections.map((s) => [s.number, s.id, s.title, s.minutes, s.body]),
    [
      [1, "opening", "Opening", 3, "Say hello."],
      [2, "discovery", "Discovery", 10, "1. Ask."],
      [3, "faq", "FAQ", null, "Answers."],
    ],
  );
  assert.equal(totalMinutes(guide.sections), 13);
});

test("section ids are unique, and a heading with no letters still gets one", () => {
  const guide = parseCallGuide("## Close\na\n\n## Close\nb\n\n## 2024\nc\n\n## ???\nd");
  const ids = guide.sections.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.slice(0, 2), ["close", "close-2"]);
  assert.ok(ids.every((id) => id.length > 0));
});

test("a heading inside a code fence is not a section, and deeper headings stay in the body", () => {
  const guide = parseCallGuide(["## One", "```", "## Not a section", "```", "### Part", "text"].join("\n"));
  assert.equal(guide.sections.length, 1);
  assert.ok(guide.sections[0].body.includes("## Not a section"));
  assert.ok(guide.sections[0].body.includes("### Part"));
});

test("windows line endings and an empty text are read", () => {
  assert.equal(parseCallGuide("## A (1 min)\r\nbody\r\n").sections[0].body, "body");
  const empty = parseCallGuide("");
  assert.deepEqual(empty, { title: null, intro: "", sections: [] });
  assert.equal(totalMinutes([]), 0);
});

test("[CONFIRM: ...] notes are listed", () => {
  assert.deepEqual(confirmNotes("a [CONFIRM: the price] b [CONFIRM:  two ] c [not this]"), ["the price", "two"]);
  assert.deepEqual(confirmNotes("nothing here"), []);
});

test("a guide can be saved when it has text, sections and fits", () => {
  assert.deepEqual(callGuideProblems("## A\nx"), []);
  assert.deepEqual(callGuideProblems("   "), ["The Call Guide cannot be empty."]);
  assert.equal(callGuideProblems("just text").length, 1);
  const long = `## A\n${"x".repeat(CALL_GUIDE_MAX)}`;
  assert.equal(callGuideProblems(long).length, 1);
});

test("the seed in supabase/call_guide.sql is a ten-section guide that fits the limit", async () => {
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync(new URL("../../supabase/call_guide.sql", import.meta.url), "utf8");
  const seed = sql.split("$guide$")[1];
  assert.ok(seed, "the seed text sits between $guide$ markers");
  assert.deepEqual(callGuideProblems(seed), []);
  const guide = parseCallGuide(seed);
  assert.deepEqual(
    guide.sections.map((s) => s.title),
    ["Before the call", "Opening and agenda", "Discovery", "The pitch", "Proof", "Pricing and terms", "FAQ", "Objections", "Not a fit", "Close and next step"],
  );
  // Time boxes sit inside a 30-minute call.
  assert.ok(totalMinutes(guide.sections) <= 30);
  // No made-up facts: every placeholder is visible.
  assert.ok(confirmNotes(seed).length >= 8);
});
