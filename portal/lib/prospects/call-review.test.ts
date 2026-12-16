import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  EMPTY_REVIEW,
  SCORE_CRITERIA,
  TRANSCRIPT_MAX_CHARS,
  analysisStatusNow,
  callGuideText,
  cleanCallReview,
  cleanTranscript,
  factKey,
  factViews,
  factWrite,
  hostShare,
  nextStepFollowUp,
  pickHost,
  promisesNote,
  quoteFound,
  reviewState,
  speakerStats,
  storedReview,
  talkRatioScore,
  withDecision,
} from "./call-review.ts";
import { promptDefinition } from "../prompts.ts";

// Made-up people only: the repo is public.
const MEET = `Intro call - Transcript
00:00:00

Sam Host: Thanks for making the time. Here is the plan for the next thirty minutes, then you ask me anything.
Pat Founder: Sounds good. We are raising a two million seed round and want to close by March.
Pat Founder: We have about forty thousand in monthly revenue, growing ten percent a month.
00:05:00
Sam Host: Have you talked to any investors yet?
Pat Founder: A few angels, and Acme Ventures passed last month.
It was a polite no, they said too early.
Sam Host: I will send you the sample investor list by Friday.
Pat Founder: Great, my co-founder Lee decides with me. We found you through a podcast.
Sam Host: Let's talk again next Tuesday to go through the list.`;

test("a pasted transcript is tidied, and empty, too short or too long text is refused", () => {
  const ok = cleanTranscript("  Sam Host: hello\r\n\r\n\r\n\r\nPat Founder: hi   \n" + "word ".repeat(40));
  assert.ok(ok.ok);
  assert.ok(!ok.body.includes("\r") && !ok.body.includes("\n\n\n") && !/ \n/.test(ok.body));
  assert.equal(cleanTranscript("   ").ok, false);
  assert.equal(cleanTranscript(null).ok, false);
  assert.equal(cleanTranscript("Sam: hi").ok, false);
  const long = cleanTranscript("word ".repeat(TRANSCRIPT_MAX_CHARS / 4));
  assert.ok(!long.ok);
  assert.match(long.error, /limit/);
  // A long call (10,000 words) is fine.
  assert.ok(cleanTranscript("Sam Host: " + "word ".repeat(10_000)).ok);
});

test("speakers: names before lines, continuation lines and clock times", () => {
  const stats = speakerStats(MEET);
  assert.ok(stats.labeled);
  assert.deepEqual(
    stats.speakers.map((s) => s.label),
    ["Pat Founder", "Sam Host"],
  );
  // "It was a polite no..." has no name: it belongs to Pat. The title line counts as unlabelled.
  const pat = stats.speakers.find((s) => s.label === "Pat Founder")!;
  assert.ok(pat.words > 50);
  assert.ok(!stats.speakers.some((s) => /transcript|00/i.test(s.label)));
});

test("a transcript with no speaker names is unlabelled, and says so instead of guessing", () => {
  const plain = "Thanks for making the time today. We are raising a seed round. " + "More talk without any names at all. ".repeat(10);
  const stats = speakerStats(plain);
  assert.equal(stats.labeled, false);
  assert.deepEqual(stats.speakers, []);
  const review = cleanCallReview({ host_speaker: "Sam Host", scorecard: [{ key: "talk_ratio", score: 5 }] }, { body: plain });
  assert.equal(review.labeled, false);
  assert.match(review.speakerNote, /no speaker names/);
  const ratio = review.scorecard.find((s) => s.key === "talk_ratio")!;
  assert.equal(ratio.score, null);
  assert.match(ratio.evidence, /no speaker names/);
  // One name only is not a labelled conversation either.
  assert.equal(speakerStats("Sam Host: " + "word ".repeat(50)).labeled, false);
});

test("the host: the AI's name when it is in the transcript, else the one speaker who isn't the founder", () => {
  const stats = speakerStats(MEET);
  assert.equal(pickHost(stats, "Pat Founder", "sam host"), "Sam Host");
  assert.equal(pickHost(stats, "Pat Founder", "Someone Else"), "Sam Host");
  assert.equal(pickHost(stats, "Pat", null), "Sam Host");
  // No founder name and no usable AI answer: unknown.
  assert.equal(pickHost(stats, null, null), null);
  // The founder's name matches nobody: both are "others", so it can't be told.
  assert.equal(pickHost(stats, "Jordan Q", null), null);
});

test("talk ratio is counted from the words, and scored by the host's share", () => {
  const stats = speakerStats("A Host: one two three\nB Guest: one two three four five six seven\n");
  assert.equal(hostShare(stats, "A Host"), 0.3);
  assert.equal(hostShare(stats, null), null);
  assert.equal(talkRatioScore(0.3), 5);
  assert.equal(talkRatioScore(0.45), 5);
  assert.equal(talkRatioScore(0.5), 4);
  assert.equal(talkRatioScore(0.6), 3);
  assert.equal(talkRatioScore(0.7), 2);
  assert.equal(talkRatioScore(0.9), 1);
});

test("quotes are matched ignoring case, punctuation and spacing", () => {
  assert.ok(quoteFound(MEET, "we are raising a two million SEED round"));
  assert.ok(quoteFound(MEET, "Acme Ventures passed last month."));
  assert.ok(!quoteFound(MEET, "we are raising five million"));
  assert.ok(!quoteFound(MEET, "a"));
});

test("the AI's answer is checked: fields, scores, criteria, quotes, next step", () => {
  const review = cleanCallReview(
    {
      host_speaker: "Sam Host",
      facts: [
        { field: "raise_amount", value: "$2M seed", quote: "We are raising a two million seed round" },
        { field: "Raise Amount", value: "$2M  seed", quote: "dup" },
        { field: "stage", value: "Seed", quote: "seed round" },
        { field: "made_up_field", value: "Podcast listener", quote: "invented line" },
        { field: "heard_from", value: "A podcast", quote: "We found you through a podcast" },
        { field: "traction", value: "" },
        "not an object",
      ],
      next_step: { text: "Go through the list together", due_on: "2026-12-22", quote: "next Tuesday" },
      promises: [{ text: "Send the sample investor list by Friday", quote: "I will send you the sample investor list by Friday" }, { text: "" }],
      scorecard: [
        { key: "opening", score: 4, evidence: "Here is the plan", advice: "Ask what they want from the call." },
        { key: "opening", score: 1 },
        { key: "discovery", score: "5" },
        { key: "pricing", score: 7 },
        { key: "close", score: 3.5 },
        { key: "talk_ratio", score: 1, evidence: "made up" },
      ],
      went_well: [1, 2, 3, 4].map((n) => ({ text: `Good ${n}`, quote: "Thanks for making the time" })),
      objections: [{ quote: "they said too early", answer: "Explained timing." }, { answer: "no quote" }],
      questions: "not a list",
    },
    { body: MEET, prospectName: "Pat Founder", guideUsed: true, callDay: "2026-12-16" },
  );
  assert.deepEqual(
    review.facts.map((f) => [f.field, f.value, f.quoteFound]),
    [
      ["raise_amount", "$2M seed", true],
      ["round", "Seed", true],
      ["other", "Podcast listener", false],
      ["heard_from", "A podcast", true],
    ],
  );
  assert.deepEqual(review.nextStep, { text: "Go through the list together", dueOn: "2026-12-22", quote: "next Tuesday" });
  assert.equal(review.promises.length, 1);
  assert.ok(review.promises[0].quoteFound);
  assert.deepEqual(
    review.scorecard.map((s) => s.key),
    SCORE_CRITERIA.map((c) => c.key),
  );
  const score = (key: string) => review.scorecard.find((s) => s.key === key)!.score;
  assert.equal(score("opening"), 4);
  assert.equal(score("discovery"), 5);
  assert.equal(score("pricing"), null);
  assert.equal(score("close"), null);
  assert.equal(score("objections"), null);
  // The talk ratio is the code's count, not the AI's 1.
  const ratio = review.scorecard.find((s) => s.key === "talk_ratio")!;
  assert.ok(ratio.score !== null && ratio.score >= 4);
  assert.match(ratio.evidence, /Sam Host spoke about \d+% of the words/);
  assert.equal(review.wentWell.length, 3);
  assert.equal(review.objections.length, 1);
  assert.deepEqual(review.questions, []);
  assert.equal(review.guideUsed, true);
  assert.equal(review.hostSpeaker, "Sam Host");
});

test("a malformed answer gives an empty review, never an error; a next-step day before the call is dropped", () => {
  for (const bad of [null, undefined, "text", 42, [], { facts: "x", scorecard: {} }]) {
    const review = cleanCallReview(bad, { body: MEET });
    assert.deepEqual(review.facts, []);
    assert.equal(review.nextStep, null);
    assert.equal(review.scorecard.length, SCORE_CRITERIA.length);
  }
  const early = cleanCallReview({ next_step: { text: "Call back", due_on: "2026-12-01" } }, { body: MEET, callDay: "2026-12-16" });
  assert.deepEqual(early.nextStep, { text: "Call back", dueOn: null, quote: "" });
  const badDay = cleanCallReview({ next_step: { text: "Call back", due_on: "next week" } }, { body: MEET });
  assert.equal(badDay.nextStep?.dueOn, null);
  assert.equal(storedReview({ facts: [], scorecard: [] }) !== null, true);
  assert.equal(storedReview("nope"), null);
});

test("facts map to a prospects column only where one exists, and never overwrite silently", () => {
  // No column: recorded on the transcript only.
  assert.deepEqual(factWrite({ field: "raise_amount", value: "$2M" }, { heard_from: "LinkedIn" }), { action: "record" });
  // Empty column: written.
  assert.deepEqual(factWrite({ field: "heard_from", value: "A podcast" }, { heard_from: "  " }), { action: "write", column: "heard_from" });
  assert.deepEqual(factWrite({ field: "heard_from", value: "A podcast" }, {}), { action: "write", column: "heard_from" });
  // Same value, however spelled: nothing to write.
  assert.deepEqual(factWrite({ field: "heard_from", value: "a podcast." }, { heard_from: "A Podcast" }), { action: "record" });
  // A different value: the admin chooses.
  assert.deepEqual(factWrite({ field: "heard_from", value: "A podcast" }, { heard_from: "LinkedIn" }), { action: "conflict", column: "heard_from", current: "LinkedIn" });
  assert.deepEqual(factWrite({ field: "heard_from", value: "A podcast" }, { heard_from: "LinkedIn" }, "keep"), { action: "record" });
  assert.deepEqual(factWrite({ field: "heard_from", value: "A podcast" }, { heard_from: "LinkedIn" }, "replace"), { action: "write", column: "heard_from" });
});

test("decisions are kept per fact, survive a re-run, and a stored state is read defensively", () => {
  const review = cleanCallReview(
    {
      facts: [
        { field: "heard_from", value: "A podcast", quote: "We found you through a podcast" },
        { field: "raise_amount", value: "$2M", quote: "two million" },
      ],
    },
    { body: MEET },
  );
  let state = withDecision(EMPTY_REVIEW, { key: factKey("raise_amount", "$2M"), field: "raise_amount", value: "$2M", quote: "", decision: "dismissed", wrote: null, at: "t1", by: null });
  state = withDecision(state, { key: factKey("raise_amount", "$2M."), field: "raise_amount", value: "$2M", quote: "", decision: "accepted", wrote: null, at: "t2", by: "admin" });
  assert.equal(state.facts.length, 1);
  const views = factViews(review, state, { heard_from: "LinkedIn" });
  assert.deepEqual(
    views.map((v) => [v.field, v.status, v.conflict, v.column]),
    [
      ["heard_from", "open", "LinkedIn", "heard_from"],
      ["raise_amount", "accepted", null, null],
    ],
  );
  const read = reviewState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(read, state);
  assert.deepEqual(reviewState(null), EMPTY_REVIEW);
  assert.deepEqual(reviewState({ facts: [{ key: "x", decision: "maybe" }], followUp: { dueOn: 5 } }), EMPTY_REVIEW);
});

test("the next step becomes a follow-up: the agreed day, or the one picked", () => {
  const today = "2026-12-16";
  assert.deepEqual(nextStepFollowUp({ text: "Review the list", dueOn: "2026-12-22" }, "", today), { ok: true, nextStep: "Review the list", dueOn: "2026-12-22" });
  assert.deepEqual(nextStepFollowUp({ text: "Review the list", dueOn: "2026-12-22" }, "2026-12-30", today), { ok: true, nextStep: "Review the list", dueOn: "2026-12-30" });
  const noDay = nextStepFollowUp({ text: "Review the list", dueOn: null }, null, today);
  assert.ok(!noDay.ok && /Pick the day/.test(noDay.error));
  assert.ok(!nextStepFollowUp({ text: "Review the list", dueOn: null }, "2026-02-30", today).ok);
  assert.ok(!nextStepFollowUp({ text: "Review the list", dueOn: "2026-12-01" }, null, today).ok);
  assert.ok(!nextStepFollowUp(null, "2026-12-30", today).ok);
  assert.ok(nextStepFollowUp({ text: "Review", dueOn: null }, today, today).ok);
  const long = nextStepFollowUp({ text: "x".repeat(900), dueOn: "2026-12-20" }, null, today);
  assert.ok(long.ok && long.nextStep.length === 500);
});

test("promises become one pipeline note", () => {
  assert.equal(
    promisesNote(
      [
        { text: "Send the sample list", quote: "", quoteFound: false },
        { text: "Check pricing for two rounds", quote: "", quoteFound: false },
      ],
      "Dec 16",
    ),
    "Promised on the call (Dec 16):\n- Send the sample list\n- Check pricing for two rounds",
  );
  assert.equal(promisesNote([], "Dec 16"), "");
});

test("the call guide is read as text whether stored as text or JSON", () => {
  assert.equal(callGuideText("  # Guide\n1. Open  "), "# Guide\n1. Open");
  assert.equal(callGuideText(JSON.stringify({ markdown: "# Guide" })), "# Guide");
  assert.equal(callGuideText(JSON.stringify({ sections: [{ title: "Open", body: "Set the agenda" }] })), "Open\n\nSet the agenda");
  assert.equal(callGuideText(JSON.stringify("Just text")), "Just text");
  assert.equal(callGuideText("{not json"), "{not json");
  assert.equal(callGuideText(null), "");
  assert.equal(callGuideText(""), "");
  assert.equal(callGuideText({}), "");
});

test("a run that never finished counts as failed after ten minutes", () => {
  const start = "2026-12-16T10:00:00Z";
  assert.equal(analysisStatusNow("running", start, Date.parse("2026-12-16T10:05:00Z")), "running");
  assert.equal(analysisStatusNow("running", start, Date.parse("2026-12-16T10:11:00Z")), "failed");
  assert.equal(analysisStatusNow("running", null), "failed");
  assert.equal(analysisStatusNow("done", null), "done");
});

test("the migration seeds the call review prompt with exactly the registry's text, and changes no other table", () => {
  const sql = readFileSync(new URL("../../supabase/call_transcripts.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const prompt = promptDefinition("call_review");
  assert.equal(prompt.slug, "agent_prompt:call_review");
  assert.equal(prompt.group, "Prospects");
  assert.ok(sql.includes(`'${prompt.slug}'`));
  assert.ok(sql.includes(`$rupert_prompt$${prompt.defaultText}$rupert_prompt$`), "text differs from the registry");
  assert.match(sql, /if not exists \(select 1 from public\.form_template_versions where slug = 'agent_prompt:call_review'\)/);
  assert.match(sql, /prospect_call_id uuid not null unique references public\.prospect_calls\(id\) on delete cascade/);
  assert.match(sql, /-- Rollback:/);
  const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(code, /\b(drop \w|alter table public\.(?!call_transcripts)|delete from|update public)/i);
});
