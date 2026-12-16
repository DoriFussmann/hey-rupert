import assert from "node:assert/strict";
import { test } from "node:test";
import type { MatchEstimate, ProspectBrief } from "./core.ts";
import { choiceLabel, clientPrefill, guestRows, prospectChoices, splitName, type ChoiceProspect } from "./prefill.ts";

const brief = { raise: { stage: "Seed round", amount: "$9.8M" }, company: { website: "https://aegis360.space/", hqCountry: "United States" } } as unknown as ProspectBrief;
const match = {
  total: 1,
  steps: [
    { step: "stage", label: "Stage", chosen: ["Pre-Seed", "Seed"], left: 1 },
    { step: "geography", label: "Geography", chosen: ["Europe"], left: 1 },
    { step: "sector", label: "Sector", chosen: ["Hardware & deep tech"], left: 1 },
  ],
} as unknown as MatchEstimate;

const base = { name: "Naga Rao Vinnakota", email: "naga@aegis360.space", company_name: "Aegis 360 Inc", website: null, brief, match, outcome_notes: "Wants a lead." };

test("the Add Client form is filled from the prospect and the brief", () => {
  const form = clientPrefill({ ...base, website: "https://aegis360.space/" });
  assert.equal(form.first_name, "Naga");
  assert.equal(form.last_name, "Rao Vinnakota");
  assert.equal(form.company_website, "aegis360.space");
  assert.equal(form.raise_stage, "Seed");
  assert.equal(form.raise_amount, "$9.8M");
  assert.equal(form.vertical, "Hardware & deep tech");
  assert.equal(form.geography, "United States");
  assert.match(form.admin_notes, /Wants a lead/);
});

test("nothing is invented: unknown values stay blank", () => {
  const form = clientPrefill({ name: null, email: "a@b.co", company_name: null, website: null, brief: null, match: null, outcome_notes: null });
  assert.deepEqual(form, { first_name: "", last_name: "", email: "a@b.co", company_name: "", company_website: "", raise_amount: "", raise_stage: "", vertical: "", geography: "", admin_notes: "" });
  assert.equal(clientPrefill({ ...base, brief: { raise: { stage: "growth", amount: "" }, company: { website: "", hqCountry: "" } } as unknown as ProspectBrief, match: null }).raise_stage, "");
});

test("names split sensibly", () => {
  assert.deepEqual(splitName("Cher"), { first: "Cher", last: "" });
  assert.deepEqual(splitName("  Ada   Lovelace "), { first: "Ada", last: "Lovelace" });
  assert.deepEqual(splitName(null), { first: "", last: "" });
});

test("guests become Additional people rows, without the person or repeats", () => {
  const rows = guestRows(["Ak@x.com", "ak@x.com", "me@x.com", "not an email", " b@y.io "], "ME@x.com");
  assert.deepEqual(rows, [
    { first_name: "", last_name: "", email: "Ak@x.com" },
    { first_name: "", last_name: "", email: "b@y.io" },
  ]);
});

const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();
const call = (end: string, guests: string[] = []) => ({ status: "ACCEPTED", end_time: end, guests });
const p = (over: Partial<ChoiceProspect>): ChoiceProspect => ({ ...base, id: "1", status: "call_booked", archived_at: null, updated_at: "2026-12-01T00:00:00Z", nextCall: null, lastCall: null, ...over });

test("the list holds open prospects, newest activity first, with the pipeline's stage words", () => {
  const choices = prospectChoices(
    [
      p({ id: "old", updated_at: "2026-11-01T00:00:00Z", nextCall: call(future), lastCall: call(future) }),
      p({ id: "new", name: "Zed", company_name: null, brief: null, updated_at: "2026-12-10T00:00:00Z", lastCall: call(past, ["g@x.com"]) }),
      p({ id: "lead", status: "potential", updated_at: "2026-12-05T00:00:00Z" }),
      p({ id: "archived", archived_at: "2026-12-01T00:00:00Z" }),
      p({ id: "nofit", status: "not_a_fit" }),
      p({ id: "done", status: "converted" }),
    ],
    Date.now(),
  );
  assert.deepEqual(choices.map((c) => c.id), ["new", "lead", "old"]);
  assert.deepEqual(choices.map((c) => c.stage), ["Call Done", "Lead", "Call Booked"]);
  assert.equal(choiceLabel(choices[0]), "Zed · Call Done");
  assert.equal(choiceLabel(choices[2]), "Naga Rao Vinnakota · Aegis 360 Inc · Call Booked");
  assert.deepEqual(choices[0].team, [{ first_name: "", last_name: "", email: "g@x.com" }]);
  assert.equal(choices[2].source, "the booking and Rupert's brief");
});
