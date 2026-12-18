import assert from "node:assert/strict";
import { test } from "node:test";
import { closedFunds, shortReason, summarySubject, summaryText, type SummaryCampaign } from "./presend-summary.ts";

const campaign = (over: Partial<SummaryCampaign> = {}): SummaryCampaign => ({
  clientId: "c1",
  company: "Acme",
  day: "2026-12-18",
  room: 30,
  ready: 30,
  outcomes: [],
  cost: { usd: 0, searches: 0, hunter: 0 },
  errors: [],
  outOfTime: false,
  ...over,
});
const fail = (fund: string, person: string, over: Partial<SummaryCampaign["outcomes"][number]> = {}) => ({ fund, person, pass: false, ...over });

// Dec 17's evening run, as it should have read.
const argentl = campaign({
  clientId: "a",
  company: "Argentl",
  outcomes: [
    fail("Inovia Capital", "Dennis", { replacement: true }),
    fail("Inovia Capital", "Hugues", { replacement: true }),
    fail("Inovia Capital", "Mia", { replacement: true }),
    fail("Inovia Capital", "Michael"),
  ],
  cost: { usd: 0.59, searches: 15, hunter: 4 },
});
const dex = campaign({
  clientId: "d",
  company: "Dex World",
  room: 29,
  ready: 29,
  outcomes: [{ fund: "Sequoia", person: "Ann", pass: true }, { fund: "Benchmark", person: "Bo", pass: true }, fail("Browder Capital", "Joshua")],
  cost: { usd: 0.34, searches: 9, hunter: 1 },
});
const aegis = campaign({ clientId: "g", company: "Aegis360", room: 2, ready: 0 });

test("Dec 17's evening run: the subject says how full the next day is and who needs a look", () => {
  const push = { added: 59, clients: 2, problems: [] };
  assert.equal(summarySubject([argentl, dex, aegis], push), "Next send day · Fri, Dec 18 · 59 of 61 ready · Check: Aegis360");
  assert.equal(
    summaryText([argentl, dex, aegis], { portalUrl: "https://x", push }),
    [
      "Pushed to Instantly: 59 contacts for 2 clients.",
      "",
      "CHECK",
      "",
      "Aegis360",
      "- 0 of 2 ready: nothing else in the queue has passed the check (expected if this client's wave is done).",
      "Open: https://x/admin/clients/g/setup",
      "",
      "READY",
      "- Argentl: 30 of 30",
      "- Dex World: 29 of 29",
      "",
      "FUNDS CLOSED TONIGHT (no address could be verified)",
      "- Inovia Capital (Argentl): 4 contacts tried",
      "- Browder Capital (Dex World): 1 contact tried",
      "",
      "Check cost tonight: $0.93 (24 searches, 5 Hunter credits)",
    ].join("\n"),
  );
});

test("all clear; Swaps that passed are named on the client's line", () => {
  const c = campaign({ outcomes: [fail("Accel", "Al", { replacedBy: "Bea" }), { fund: "Accel", person: "Bea", pass: true, replacement: true }] });
  assert.equal(summarySubject([c]), "Next send day · Fri, Dec 18 · 30 of 30 ready · All clear");
  const text = summaryText([c], { portalUrl: "https://x" });
  assert.match(text, /^Nothing to check\.\n\nREADY\n- Acme: 30 of 30 · Swapped in at Accel\n\nCheck cost tonight: \$0\.00 \(0 searches, 0 Hunter credits\)$/);
  assert.deepEqual(closedFunds(c), []);
});

test("a fund stays open when the failed contact was replaced by someone settled earlier", () => {
  assert.deepEqual(closedFunds(campaign({ outcomes: [fail("Accel", "Al", { replacedBy: "Cy" })] })), []);
  // Replaced by another of tonight's failures: still closed.
  assert.deepEqual(closedFunds(campaign({ outcomes: [fail("Accel", "Al", { replacedBy: "Bea" }), fail("Accel", "Bea", { replacement: true })] })), [{ fund: "Accel", tried: 2 }]);
});

test("why a day is short", () => {
  assert.equal(shortReason(campaign()), null);
  assert.match(shortReason(campaign({ ready: 28, outOfTime: true })) ?? "", /ran out of time/);
  assert.equal(shortReason(campaign({ ready: 28, outcomes: [fail("A", "a"), fail("B", "b")] })), "2 contacts failed the check and the queue had no more to take their place.");
});

test("push problems and errors go under Check", () => {
  const c = campaign({ errors: ["Hunter: 429", "Hunter: 429"] });
  const push = { added: 0, clients: 0, problems: ["Argentl: Instantly timed out"] };
  assert.equal(summarySubject([c], push), "Next send day · Fri, Dec 18 · 30 of 30 ready · Check: Acme, push");
  assert.match(summaryText([c], { portalUrl: "https://x", push }), /CHECK\n\nAcme\n- Error: Hunter: 429\nOpen: https:\/\/x\/admin\/clients\/c1\/setup\n\nPush to Instantly\n- Argentl: Instantly timed out/);
});
