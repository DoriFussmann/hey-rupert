import { test } from "node:test";
import assert from "node:assert/strict";
import { assignContacts, build, conflictsOf, filterFund, megaList, type BuildInput, type Comparable, type DealRound, type Fund, type Resolvers } from "./core.ts";
import { buildPlan, softLaunchOrder, weekdays } from "./plan.ts";
import { SCORING } from "./scoring.ts";

const client = { sector: "Fintech", vertical: "Payments", stage: "Seed", markets: ["United States"], financing: "equity" as const, roundSizeGbp: null, needsLead: null, startup: true };

const resolvers: Resolvers = {
  geographyCovers: (geo, market) => (geo.some((g) => g === market || g === "Global" || (g === "North America" && market === "United States")) ? "pass" : "fail"),
  stageIncludes: (stages, stage) => (stages.some((s) => s === stage || (s === "Pre-Seed" && stage === "Seed")) ? "pass" : "fail"),
  sectorIncludes: (sectors, sector) => (sectors.includes(sector) ? "pass" : "fail"),
};

function fund(firmId: string, extra: Partial<Fund> = {}): Fund {
  return {
    firmId,
    name: `Fund ${firmId}`,
    geography: ["United States"],
    stages: ["Seed"],
    sectors: ["Fintech"],
    verticals: ["Payments"],
    financingType: "Equity",
    investsInFunds: false,
    chequeMinGbp: null,
    chequeMaxGbp: null,
    leads: false,
    domain: `${firmId.toLowerCase()}.vc`,
    siblings: [],
    contacts: [{ id: `P${firmId}`, name: "A Partner", title: "Partner", email: `a@${firmId.toLowerCase()}.vc`, partner: true, emailCheck: null }],
    ...extra,
  };
}

const comps: Comparable[] = [
  { companyId: "C1", name: "DirectCo", tier: 1, status: "active" },
  { companyId: "C2", name: "AnalogCo", tier: 3, status: "active" },
];

const rounds: DealRound[] = [
  { roundId: "R1", companyId: "C1", roundType: "Seed", date: "2026-05-01", investors: [
    { firmId: "LEAD", name: "Lead", lead: true, boardSeat: false },
    { firmId: "FOL", name: "Follower", lead: false, boardSeat: false },
  ] },
  { roundId: "R2", companyId: "C2", roundType: "Seed", date: "2025-01-01", investors: [
    { firmId: "A", name: "A", lead: false, boardSeat: false },
    { firmId: "FOL", name: "Follower", lead: false, boardSeat: false },
    { firmId: null, name: "Some Angel", lead: false, boardSeat: false },
  ] },
  { roundId: "R3", companyId: "C2", roundType: "Venture Debt", date: "2025-06-01", investors: [{ firmId: "DEBT", name: "Debt", lead: true, boardSeat: false }] },
];

function input(extra: Partial<BuildInput> = {}): BuildInput {
  const funds = new Map<string, Fund>([
    ["LEAD", fund("LEAD", { siblings: [{ firmId: "SIB", score: 0.8 }] })],
    ["FOL", fund("FOL")],
    ["A", fund("A", { geography: ["Europe"] })],
    ["SIB", fund("SIB")],
    ["CO", fund("CO")],
    ["NAMED", fund("NAMED", { stages: ["Series B"] })],
  ]);
  return {
    client,
    comparables: comps,
    rounds,
    coRounds: [{ roundId: "R9", companyId: "C9", roundType: "Seed", date: "2025-01-01", investors: [
      { firmId: "FOL", name: "Follower", lead: false, boardSeat: false },
      { firmId: "CO", name: "Co", lead: false, boardSeat: false },
    ] }],
    funds,
    clientNamed: ["NAMED"],
    broughtBack: new Set(),
    removedByClient: new Set(),
    exclusions: { firmIds: new Map(), blockedDomains: new Set() },
    resolvers,
    asOf: "2026-12-18",
    ...extra,
  };
}

test("filters: blank geography is Global; unknowns are flagged; debt-only dropped for equity", () => {
  assert.equal(filterFund(fund("X", { geography: [] }), client, resolvers).checks.geography, "pass");
  const u = filterFund(fund("X", { stages: [], financingType: null }), client, resolvers);
  assert.equal(u.passed, true);
  assert.deepEqual(u.unknown, ["stage", "financing"]);
  assert.equal(filterFund(fund("X", { financingType: "Debt" }), client, resolvers).failedBy, "financing");
  // Found through a comparable's deal: sector passes whatever the fund's sectors say.
  assert.equal(filterFund(fund("X", { sectors: ["somewhere-else"] }), client, resolvers, { dealProof: true }).checks.sector, "pass");
  assert.equal(filterFund(fund("X", { sectors: [] }), client, resolvers, { dealProof: true }).checks.sector, "pass");
  assert.equal(filterFund(fund("X", { investsInFunds: true }), client, resolvers).failedBy, "fund_of_funds");
  assert.equal(filterFund(fund("X", { chequeMinGbp: 5_000_000 }), { ...client, roundSizeGbp: 1_000_000 }, resolvers).failedBy, "cheque");
});

test("mega list skips debt rounds for an equity client and keeps name-only investors apart", () => {
  const m = megaList(rounds, comps, client, "2026-12-18");
  assert.equal(m.evidence.has("DEBT"), false);
  assert.deepEqual(m.nameOnly.map((n) => n.name), ["Some Angel"]);
  assert.ok(megaList(rounds, comps, { ...client, financing: "debt" }, "2026-12-18").evidence.has("DEBT"));
});

test("conflicts: lead removed, follower marked", () => {
  const c = conflictsOf(rounds, comps);
  assert.equal(c.get("LEAD")?.kind, "removed");
  assert.deepEqual(c.get("FOL"), { kind: "follower", competitors: ["DirectCo"] });
  assert.equal(c.has("A"), false);
});

test("build: removed, filtered, siblings of a conflicted fund, co-investors, client-named first", () => {
  const r = build(input());
  assert.deepEqual(r.removedConflicts.map((x) => x.firmId), ["LEAD"]);
  assert.deepEqual(r.filteredOut.map((x) => x.firmId), ["A"]); // geography
  const ids = r.list.map((x) => x.firmId);
  assert.equal(ids[0], "NAMED"); // client-named section first, even though its stage doesn't fit
  assert.ok(ids.includes("SIB")); // sibling of a removed fund
  assert.ok(ids.includes("CO")); // co-invested with FOL
  const fol = r.list.find((x) => x.firmId === "FOL")!;
  assert.ok(fol.reasons.some((s) => s.startsWith("Follower of DirectCo")));
  assert.equal(r.list.find((x) => x.firmId !== "NAMED")!.shown, 100);
  assert.ok(r.list.every((x) => x.wave !== null));
});

test("build: bring back and client removal", () => {
  const r = build(input({ broughtBack: new Set(["LEAD"]), removedByClient: new Set(["FOL"]) }));
  assert.ok(r.list.some((x) => x.firmId === "LEAD"));
  assert.deepEqual(r.removedByClient.map((x) => x.firmId), ["FOL"]);
});

test("build: exclusions and blocked domains", () => {
  const r = build(input({ exclusions: { firmIds: new Map([["FOL", "Existing investor"]]), blockedDomains: new Set(["co.vc"]) } }));
  assert.ok(r.filteredOut.some((x) => x.firmId === "FOL" && x.excludedBy === "Existing investor"));
  assert.ok(!r.list.some((x) => x.firmId === "CO"));
});

test("contacts: first usable, partners first; none = left out of the plan", () => {
  const r = build(input());
  const funds = input().funds;
  funds.set("SIB", fund("SIB", { contacts: [{ id: "P1", name: "B", title: null, email: "b@x.vc", partner: false, emailCheck: "bad" }] }));
  const { noContact } = assignContacts(r.list, funds);
  assert.deepEqual(noContact, ["SIB"]);
});

test("plan: 15 a day for 10 sending days then 30, follow-ups first, Soft Launch from Wave 2", () => {
  const funds = Array.from({ length: 300 }, (_, i) => ({ firmId: `F${i}`, contactId: `P${i}`, wave: (i < 60 ? 1 : i < 150 ? 2 : 3) as 1 | 2 | 3, rank: i + 1 }));
  const plan = buildPlan(funds, { start: "2027-01-04", softLaunchDays: 10, softLaunchCap: 15, fullCap: 30, followUpDays: 7, isSendingDay: weekdays });
  const perDay = new Map<string, number>();
  for (const e of plan.emails) perDay.set(e.day, (perDay.get(e.day) ?? 0) + 1);
  const days = Array.from(perDay.keys()).sort();
  assert.ok(days.slice(0, 10).every((d) => perDay.get(d)! <= 15));
  assert.ok(Array.from(perDay.values()).every((n) => n <= 30));
  assert.equal(plan.emails.filter((e) => e.kind === "first").length, 300);
  assert.equal(plan.emails.filter((e) => e.kind === "follow_up").length, 300);
  assert.equal(plan.emails[0].firmId, "F60"); // top of Wave 2
  const day11 = days[10];
  assert.equal(plan.emails.find((e) => e.day === day11 && e.kind === "first")!.firmId, "F0"); // back to the top
  assert.equal(plan.months[0].month, 1);
  assert.deepEqual(softLaunchOrder([{ firmId: "a", contactId: "x", wave: 1, rank: 1 }, { firmId: "b", contactId: "x", wave: 2, rank: 2 }]).map((f) => f.firmId), ["b", "a"]);
});

test("plan: a fund without a contact is left out", () => {
  const plan = buildPlan([{ firmId: "A", contactId: null, wave: 1, rank: 1 }, { firmId: "B", contactId: "P", wave: 2, rank: 2 }], { start: "2027-01-04", ...{ softLaunchDays: 10, softLaunchCap: 15, fullCap: 30, followUpDays: 7 }, isSendingDay: weekdays });
  assert.deepEqual(plan.leftOut, ["A"]);
  assert.equal(plan.emails.length, 2);
  assert.equal(plan.emails[1].day, "2027-01-11");
});

test("shown scores never pass 100, the client-named section included", () => {
  const r = build(input({ clientNamed: ["FOL"] }));
  assert.ok(r.list.every((x) => x.shown <= 100));
  assert.equal(Math.max(...r.list.map((x) => x.shown)), 100);
});

test("a board seat from a filing removes the fund, even when its rounds show no lead", () => {
  const r = build(input({ boardSeats: [{ companyId: "C1", firmId: "FOL", person: "Jo Partner", date: "2026-02-01", source: "SEC Form D" }] }));
  const fol = r.removedConflicts.find((x) => x.firmId === "FOL");
  assert.ok(fol);
  assert.equal(fol!.reasons[0], "Board seat at DirectCo (Jo Partner), filing of Feb 2026");
});

// ---------------------------------------------------------------------------
// Mandate Match (CEO, 22 Dec 2026)

function mandateInput(clientMandates: string[] | undefined, more: [string, Fund][] = []) {
  const base = input();
  const funds = new Map(base.funds);
  // A women-only fund in another industry; a priority fund; one whose mandate is limited to a sector the client is not in.
  funds.set("WOMEN", fund("WOMEN", { sectors: ["Healthcare"], verticals: [], mandates: ["Women Founders"], mandateStrength: "Exclusive" }));
  funds.set("PRIO", fund("PRIO", { sectors: ["Healthcare"], verticals: [], mandates: ["Women Founders", "Black Founders"], mandateStrength: "Priority" }));
  funds.set("LIMITED", fund("LIMITED", { sectors: ["Healthcare"], verticals: [], mandates: ["Women Founders"], mandateStrength: "Exclusive", mandateSectors: ["Healthcare"] }));
  funds.set("UMB", fund("UMB", { sectors: [], verticals: [], mandates: ["Underrepresented Founders"], mandateStrength: "Priority" }));
  funds.set("LATE", fund("LATE", { stages: ["Series B"], mandates: ["Women Founders"], mandateStrength: "Exclusive" }));
  for (const [id, f] of more) funds.set(id, f);
  return { ...base, funds, client: { ...client, mandates: clientMandates } };
}

test("mandate: nothing ticked adds no fund and changes no score", () => {
  const plain = build(input());
  const none = build(mandateInput([]));
  assert.deepEqual(none.list.map((x) => [x.firmId, x.score]), plain.list.map((x) => [x.firmId, x.score]));
  assert.equal(none.counts.mandate, 0);
});

test("mandate: a ticked box brings in its funds whatever their industry; the other filters still apply", () => {
  const r = build(mandateInput(["Women Founders"]));
  const ids = r.list.map((x) => x.firmId);
  assert.ok(ids.includes("WOMEN") && ids.includes("PRIO"), "industry-agnostic: Healthcare funds on a Fintech client's list");
  assert.ok(ids.includes("UMB"), "the umbrella matches any identity box");
  const women = r.list.find((x) => x.firmId === "WOMEN")!;
  assert.deepEqual(women.ways.map((w) => w.how), ["mandate"]);
  assert.equal(women.filter!.checks.sector, "pass");
  assert.ok(women.reasons.includes("Mandate Match: Women Founders (invests only in them)"));
  assert.ok(women.score > r.list.find((x) => x.firmId === "PRIO")!.score, "Exclusive ranks above Priority");
  // A stated sector limit is checked; stage is checked like any fund's.
  assert.equal(r.filteredOut.find((x) => x.firmId === "LIMITED")?.filter?.failedBy, "sector");
  assert.equal(r.filteredOut.find((x) => x.firmId === "LATE")?.filter?.failedBy, "stage");
  assert.equal(r.counts.mandate, 3);
  assert.equal(r.counts.mandateOnly, 3);
});

test("mandate: a box the fund does not hold is no match; business boxes do not trigger the umbrella", () => {
  const r = build(mandateInput(["Veteran Founders", "Outside Major Hubs"]));
  const ids = r.list.map((x) => x.firmId);
  assert.ok(!ids.includes("WOMEN") && !ids.includes("PRIO"));
  assert.ok(ids.includes("UMB"), "Veteran is an identity box");
  const business = build(mandateInput(["Outside Major Hubs"]));
  assert.ok(!business.list.some((x) => x.firmId === "UMB"));
});

test("mandate: a fund found by a deal too is boosted, and is not a source for siblings", () => {
  const withMandate: [string, Fund][] = [["FOL", fund("FOL", { mandates: ["Women Founders"], mandateStrength: "Priority", siblings: [{ firmId: "WOMEN", score: 0.9 }] })]];
  const before = build(input()).list.find((x) => x.firmId === "FOL")!;
  const after = build(mandateInput(["Women Founders"], withMandate)).list.find((x) => x.firmId === "FOL")!;
  assert.deepEqual(after.ways.map((w) => w.how).sort(), ["deal", "mandate"]);
  assert.equal(after.adjustments.mandate, 1.2);
  assert.ok(after.score > before.score);
  // No mandate way when the mandate's sector limit leaves the client out: the fund stands on its deal alone.
  const limited: [string, Fund][] = [["FOL", fund("FOL", { mandates: ["Women Founders"], mandateStrength: "Exclusive", mandateSectors: ["Healthcare"] })]];
  const kept = build(mandateInput(["Women Founders"], limited)).list.find((x) => x.firmId === "FOL")!;
  assert.deepEqual(kept.ways.map((w) => w.how), ["deal"]);
  assert.equal(kept.score, before.score);
});

test("mandate: a fund that invests only in founders the client did not tick is kept and flagged", () => {
  const exclusive: [string, Fund][] = [["FOL", fund("FOL", { mandates: ["Veteran Founders"], mandateStrength: "Exclusive" })]];
  const r = build(mandateInput(["Women Founders"], exclusive));
  const fol = r.list.find((x) => x.firmId === "FOL")!;
  assert.equal(fol.mandateMismatch, true);
  assert.ok(fol.reasons.includes("Check: invests only in Veteran Founders"));
  // A run from before the boxes concludes nothing.
  const old = build(mandateInput(undefined, exclusive)).list.find((x) => x.firmId === "FOL")!;
  assert.equal(old.mandateMismatch, false);
});

test("mandate: a stored config from before Mandate Match still builds", () => {
  const { mandate: _dropped, ...older } = SCORING;
  void _dropped;
  const r = build({ ...mandateInput(["Women Founders"]), config: older as unknown as typeof SCORING });
  assert.ok(r.list.some((x) => x.firmId === "WOMEN"));
});

test("mandate: met but limited to another sector is not flagged as a mismatch", () => {
  const limited: [string, Fund][] = [["FOL", fund("FOL", { mandates: ["Women Founders"], mandateStrength: "Exclusive", mandateSectors: ["Healthcare"] })]];
  const fol = build(mandateInput(["Women Founders"], limited)).list.find((x) => x.firmId === "FOL")!;
  assert.equal(fol.mandateMismatch, false);
});
