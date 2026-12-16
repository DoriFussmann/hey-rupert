import assert from "node:assert/strict";
import { test } from "node:test";
import { listFormatters, notKnownYet, pickerOptions, whatWeKnow, type KnowInput, type PickerInput } from "./company.ts";
import { formatWhen, type MatchEstimate, type ProspectBrief } from "../prospects/core.ts";

// Made-up people and companies only.

const TZ = "America/Los_Angeles";
const NOW = Date.parse("2026-12-16T18:00:00Z"); // 10:00 PST
const ctx = { nowMs: NOW, today: "2026-12-16", ...listFormatters(TZ) };

test("the list formatters give the same text as formatWhen, built once", () => {
  const f = listFormatters(TZ);
  for (const iso of ["2026-12-16T19:00:00Z", "2026-07-04T03:15:00Z"]) assert.equal(f.when(iso), formatWhen(iso, null, TZ));
  assert.equal(f.dayOf("2026-12-17T07:30:00Z"), "2026-12-16");
});

const row = (id: string, extra: Partial<PickerInput> = {}): PickerInput => ({
  id,
  name: `Founder ${id}`,
  email: `${id}@example.com`,
  companyName: `Co ${id}`,
  status: "call_booked",
  archived: false,
  converted: false,
  createdAt: "2026-12-01T00:00:00Z",
  nextCall: null,
  lastCall: null,
  ...extra,
});

test("the picker: calls today or still to come first, soonest first, then other open prospects, newest first", () => {
  const options = pickerOptions(
    [
      row("later", { nextCall: { start: "2026-12-18T17:00:00Z", end: "2026-12-18T17:30:00Z" } }),
      row("soon", { nextCall: { start: "2026-12-16T19:00:00Z", end: "2026-12-16T19:30:00Z" } }),
      row("earlier-today", { lastCall: { start: "2026-12-16T16:00:00Z", end: "2026-12-16T16:30:00Z", status: "ACCEPTED" } }),
      row("old-call", { status: "call_done", lastCall: { start: "2026-12-10T16:00:00Z", end: "2026-12-10T16:30:00Z", status: "ACCEPTED" } }),
      row("lead", { status: "potential", createdAt: "2026-12-14T00:00:00Z" }),
      row("archived", { archived: true, nextCall: { start: "2026-12-16T20:00:00Z", end: "2026-12-16T20:30:00Z" } }),
      row("nope", { status: "not_a_fit" }),
      row("client", { converted: true, status: "converted" }),
      row("client-call", { converted: true, status: "converted", nextCall: { start: "2026-12-17T17:00:00Z", end: "2026-12-17T17:30:00Z" } }),
    ],
    ctx,
  );
  assert.deepEqual(
    options.map((o) => o.id),
    ["earlier-today", "soon", "client-call", "later", "lead", "old-call"],
  );
  assert.deepEqual(
    options.map((o) => o.group),
    ["soon", "soon", "soon", "soon", "other", "other"],
  );
  const soon = options.find((o) => o.id === "soon")!;
  assert.equal(soon.label, "Founder soon · Co soon");
  assert.match(soon.callLabel ?? "", /Dec 16, 11:00 AM PST/);
  assert.equal(options.find((o) => o.id === "lead")!.callLabel, null);
});

test("the picker: a call under way counts as coming up; a cancelled call today does not", () => {
  const options = pickerOptions(
    [
      row("now", { nextCall: { start: "2026-12-16T17:45:00Z", end: "2026-12-16T18:15:00Z" } }),
      row("cancelled", { status: "cancelled", lastCall: { start: "2026-12-16T17:00:00Z", end: "2026-12-16T17:30:00Z", status: "CANCELLED" } }),
    ],
    ctx,
  );
  assert.deepEqual(options.map((o) => [o.id, o.group]), [["now", "soon"], ["cancelled", "other"]]);
});

const brief: ProspectBrief = {
  person: { summary: "Second-time founder, ex-logistics.", facts: [] },
  company: { oneLiner: "Route planning for cold-chain fleets.", what: "Sells to regional grocers.", hqCountry: "Canada", founded: "2023", website: "https://example.com", rounds: [{ round: "Pre-Seed", amount: "$1M", date: "2024", investors: "Example Ventures" }] },
  raise: { stage: "Seed", amount: "$3M" },
  signals: ["Hiring two engineers."],
  fit: { financing: [], stage: [], geography: [], sector: [], note: "Seed, North America, logistics software." },
  questions: [],
  watchOuts: ["No revenue figure found."],
  sources: [],
};

const match: MatchEstimate = {
  total: 5000,
  steps: [
    { step: "stage", label: "Stage", chosen: ["Seed"], left: 2000 },
    { step: "geography", label: "Geography", chosen: ["Canada"], left: 600 },
    { step: "sector", label: "Sector", chosen: ["Logistics"], left: 140 },
  ],
  count: 140,
  examples: [],
  open: [],
  fundDbVersion: "v7",
  at: "2026-12-15T00:00:00Z",
};

const base = (extra: Partial<KnowInput> = {}): KnowInput => ({
  prospect: { name: "Jane Example", email: "jane@example.com", companyName: "Coldroute", website: null, heardFrom: "A friend", brief, match },
  responses: {
    name: { label: "Your name", value: "Jane Example" },
    email: { label: "Email", value: "jane@example.com" },
    raising: { label: "How much are you raising?", value: "$3M" },
    empty: { label: "Anything else?", value: "" },
  },
  notes: "Wants to talk timing.",
  facts: [],
  followUp: { day: "Mon, Dec 21", text: "Send the Statement of Work" },
  latestNotes: ["Newest note", "Older note", "Oldest note"],
  nextCall: "Wed, Dec 16, 11:00 AM PST",
  lastCall: null,
  ...extra,
});

test("what we know: every stored item labelled, grouped, missing items absent", () => {
  const groups = whatWeKnow(base({ facts: [{ field: "traction", value: "$40k MRR" }] }));
  assert.deepEqual(
    groups.map((g) => g.title),
    ["Who", "What they told us when booking", "From the pre-call brief", "Accepted from earlier calls", "Notes and follow-up"],
  );
  const all = groups.flatMap((g) => g.items);
  const get = (key: string) => all.find((i) => i.key === key)?.value;
  assert.equal(get("person"), "Jane Example · jane@example.com");
  assert.equal(get("website"), "https://example.com");
  assert.equal(get("heard_from"), "A friend");
  assert.equal(get("answer:raising"), "$3M");
  assert.equal(get("answer:name"), undefined);
  assert.equal(get("answer:empty"), undefined);
  assert.equal(get("last_call"), undefined);
  assert.equal(get("brief.raise"), "Seed, $3M");
  assert.equal(get("brief.rounds"), "Pre-Seed, $1M, 2024: Example Ventures");
  assert.equal(get("match"), "140 of 5,000 funds in the database fit Seed · Canada · Logistics");
  assert.equal(get("fact.1"), "$40k MRR");
  assert.equal(all.find((i) => i.key === "fact.1")?.label, "Traction");
  assert.equal(get("follow_up"), "Mon, Dec 21: Send the Statement of Work");
  assert.deepEqual(all.filter((i) => i.key.startsWith("note.")).map((i) => i.value), ["Newest note", "Older note"]);
});

test("what we know: no brief, no estimate, nothing booked: only who they are", () => {
  const groups = whatWeKnow(
    base({ prospect: { name: null, email: "jane@example.com", companyName: null, website: null, heardFrom: null, brief: null, match: null }, responses: null, notes: null, followUp: null, latestNotes: [], nextCall: null }),
  );
  assert.deepEqual(groups.map((g) => g.title), ["Who"]);
  assert.deepEqual(groups[0].items, [{ key: "person", label: "Person", value: "jane@example.com" }]);
});

test("what we know: an estimate without stage, geography and sector is not shown", () => {
  const partial = { ...match, steps: match.steps.slice(0, 2) };
  const all = whatWeKnow(base({ prospect: { ...base().prospect, match: partial } })).flatMap((g) => g.items);
  assert.equal(all.some((i) => i.key === "match"), false);
});

test("not known yet: the guide's checklist, in order; only what the founder said counts, not the brief's research", () => {
  // The booking answered the amount; the brief's researched round does not count.
  assert.deepEqual(notKnownYet(base()), [
    "Round and timing of the raise",
    "Traction",
    "Who they approached already, and the result",
    "Whether the deck and numbers are ready",
    "Who else decides",
    "How much of their time the raise takes",
    "Why now",
  ]);
  const none = notKnownYet(base({ responses: null }));
  assert.equal(none[0], "Amount, round and timing of the raise");
  const after = notKnownYet(
    base({
      facts: [
        { field: "round", value: "Seed" },
        { field: "raise_timing", value: "Close by March" },
        { field: "traction", value: "$40k MRR" },
        { field: "investors_approached", value: "Five angels, two passed" },
        { field: "other", value: "Deck is ready, model in progress" },
        { field: "decision_maker", value: "Co-founder" },
        { field: "other", value: "Spending 20 hours a week on it" },
        { field: "other", value: "Runway ends in June" },
      ],
    }),
  );
  assert.deepEqual(after, []);
  assert.deepEqual(notKnownYet(base({ facts: [{ field: "round", value: "Seed" }] })).slice(0, 1), ["Timing of the raise"]);
});
