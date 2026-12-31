import { test } from "node:test";
import assert from "node:assert/strict";
import { ALREADY_EMAILED, CARRIED_OVER, assignContacts, build, conflictsOf, filterFund, knownVerticals, megaList, profileMatch, statesVertical, type BuildInput, type Comparable, type DealRound, type Fund, type Resolvers } from "./core.ts";
import { buildPlan, monthOfSendingDay, planSize, sizeForFunds, softLaunchOrder, weekdays } from "./plan.ts";
import { cutForMonths, estimateAtCut, ladderRows, type BuildSummary } from "./planner.ts";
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
    ["ONCE", fund("ONCE")],
    ["NAMED", fund("NAMED", { stages: ["Series B"] })],
  ]);
  return {
    client,
    comparables: comps,
    rounds,
    // CO shared two other rounds with FOL (a co-investor needs two); ONCE shared one.
    coRounds: [
      { roundId: "R9", companyId: "C9", roundType: "Seed", date: "2025-01-01", investors: [
        { firmId: "FOL", name: "Follower", lead: false, boardSeat: false },
        { firmId: "CO", name: "Co", lead: false, boardSeat: false },
        { firmId: "ONCE", name: "Once", lead: false, boardSeat: false },
      ] },
      { roundId: "R10", companyId: "C10", roundType: "Seed", date: "2025-03-01", investors: [
        { firmId: "FOL", name: "Follower", lead: false, boardSeat: false },
        { firmId: "CO", name: "Co", lead: false, boardSeat: false },
      ] },
    ],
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
  assert.ok(ids.includes("CO")); // co-invested with FOL twice
  assert.ok(!ids.includes("ONCE")); // one shared round is not enough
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

const planOn = { start: "2027-01-04", softLaunchDays: 10, softLaunchCap: 15, fullCap: 30, followUpDays: 7, isSendingDay: weekdays };

test("plan: a fund without a contact is planned (one is found before its day); contactsOnly leaves it out", () => {
  const two = [{ firmId: "A", contactId: null, wave: 1 as const, rank: 1 }, { firmId: "B", contactId: "P", wave: 2 as const, rank: 2 }];
  const plan = buildPlan(two, planOn);
  assert.deepEqual(plan.toFind, ["A"]);
  assert.equal(plan.emails.length, 4);
  const only = buildPlan(two, planOn, { contactsOnly: true });
  assert.deepEqual(only.toFind, []);
  assert.equal(only.emails.length, 2);
  assert.equal(only.emails[1].day, "2027-01-11");
});

test("plan size: sending days, weeks of 5 days, months of 4.3 weeks; months are months of service", () => {
  // 150 emails fill the 10 Soft Launch days exactly: 75 funds, first emails and follow-ups.
  const funds = Array.from({ length: 400 }, (_, i) => ({ firmId: `F${i}`, contactId: i % 3 ? `P${i}` : null, wave: (i < 300 ? 3 : 4) as 3 | 4, rank: i + 1 }));
  const plan = buildPlan(funds, planOn);
  const size = planSize(plan);
  assert.equal(size.funds, 400);
  assert.equal(size.emails, 800);
  // 150 emails in the first 10 days, 650 at 30 a day = 22 more days at least.
  assert.ok(size.sendingDays >= 32 && size.sendingDays <= 37, String(size.sendingDays)); // the last follow-ups go a week after the last first emails
  assert.equal(size.weeks, Math.round((size.sendingDays / 5) * 10) / 10);
  assert.equal(size.months, Math.round((size.sendingDays / 5 / 4.3) * 10) / 10);
  assert.equal(size.lastDay, plan.emails[plan.emails.length - 1].day);
  assert.deepEqual(sizeForFunds(400, planOn.start), size);
  assert.deepEqual(sizeForFunds(0, planOn.start), { funds: 0, emails: 0, sendingDays: 0, weeks: 0, months: 0, lastDay: null });
  // Month 1 is the first 21.5 sending days, whatever the calendar says.
  assert.equal(monthOfSendingDay(1), 1);
  assert.equal(monthOfSendingDay(22), 1);
  assert.equal(monthOfSendingDay(23), 2);
  assert.equal(monthOfSendingDay(44), 3);
  assert.deepEqual(plan.months.map((m) => m.month), [1, 2]);
  assert.equal(plan.months[0].from, "2027-01-04");
  assert.equal(plan.months.reduce((sum, m) => sum + m.funds.wave4, 0), 100);
});

test("lookalikes come in by score, never by count; live lists replace the stored ones", () => {
  // Twelve lookalikes of FOL at 0.5 or more, three below.
  const many = Array.from({ length: 15 }, (_, i) => ({ firmId: `L${i}`, score: i < 4 ? 0.8 : i < 12 ? 0.5 : 0.45 }));
  const base = input({ clientNamed: [] });
  for (const s of many) base.funds.set(s.firmId, fund(s.firmId));
  base.funds.set("FOL", fund("FOL", { siblings: many }));
  const onList = (r: ReturnType<typeof build>) => r.list.filter((x) => x.firmId.startsWith("L")).map((x) => x.firmId);
  assert.equal(onList(build(base)).length, 12); // default cut 0.5: more than any old cap of 5
  assert.equal(onList(build({ ...base, lookalikeCut: 0.8 })).length, 4);
  assert.equal(onList(build({ ...base, lookalikeCut: 0.4 })).length, 15);
  // A live list for the source is used in place of its stored siblings.
  const live = build({ ...base, lookalikes: new Map([["FOL", [{ firmId: "L14", score: 0.9 }]]]) });
  assert.deepEqual(onList(live), ["L14"]);
  // A lookalike that fails a filter stays out, whatever its score.
  base.funds.set("L0", fund("L0", { geography: ["Europe"] }));
  assert.ok(!onList(build(base)).includes("L0"));
  assert.equal(build(base).counts.viaLookalike, 12); // 11 from FOL + SIB from LEAD
});

test("profile matches: stated stage, sector and geography all fit; Wave 4, after everything else, unless a stated specialist", () => {
  assert.ok(profileMatch(fund("X"), client, resolvers));
  assert.equal(profileMatch(fund("X", { stages: [] }), client, resolvers), null); // unknown stage is not a match
  assert.equal(profileMatch(fund("X", { sectors: [], verticals: [] }), client, resolvers), null);
  assert.equal(profileMatch(fund("X", { geography: [] }), client, resolvers), null); // blank geography is not positive evidence
  assert.equal(profileMatch(fund("X", { geography: ["Europe"] }), client, resolvers), null);
  assert.ok(profileMatch(fund("X"), client, resolvers)!.score > profileMatch(fund("X", { verticals: ["Lending"] }), client, resolvers)!.score); // vertical beats sector only

  const wide = ["Payments", "Lending", "Insurtech", "Regtech", "Wealth"]; // states the vertical among five: fits, but no specialist
  const base = input({ clientNamed: [], profileFunds: ["PM1", "PM2", "PMX", "SIB"] });
  base.funds.set("PM1", fund("PM1", { verticals: ["Lending"] }));
  base.funds.set("PM2", fund("PM2", { verticals: wide }));
  base.funds.set("PMX", fund("PMX", { stages: ["Series B"] }));
  const r = build(base);
  const ids = r.list.map((x) => x.firmId);
  assert.deepEqual(ids.slice(-2), ["PM2", "PM1"]); // last, the vertical fit first
  assert.ok(!ids.includes("PMX"));
  assert.deepEqual(r.list.filter((x) => x.wave === 4).map((x) => x.firmId), ["PM2", "PM1"]);
  // A fund already on the list another way is not a profile match, and keeps its wave.
  const sib = r.list.find((x) => x.firmId === "SIB")!;
  assert.ok(sib.wave !== 4 && !sib.ways.some((w) => w.how === "profile"));
  assert.equal(r.counts.viaProfile, 2);
  assert.equal(r.counts.specialists, 0);
  assert.equal(r.counts.wave4, 2);
  assert.equal(r.counts.onList, r.counts.viaDeal + r.counts.viaLookalike + r.counts.viaCoinvestor + r.counts.viaMandate + r.counts.viaProfile + r.counts.viaNamedOnly);
  assert.ok(r.list.find((x) => x.firmId === "PM2")!.reasons[0].startsWith("Profile match: invests at Seed in Payments"));
  // Without the pre-selection there is no Wave 4.
  assert.equal(build(input()).counts.wave4, 0);
  // Excluded funds are not profile matches.
  assert.ok(!build({ ...base, exclusions: { firmIds: new Map([["PM2", "Existing investor"]]), blockedDomains: new Set() } }).list.some((x) => x.firmId === "PM2"));
});

test("a fund that states the client's vertical fits the sector, whatever its sector list says (CEO, 2026-12-30)", () => {
  // Bonfire Ventures for a Fintech client: sectors Software and IT Services, verticals E-commerce, Fintech, SaaS, Web3.
  const bonfire = fund("BON", { sectors: ["Software", "IT Services"], verticals: ["E-commerce", "payments ", "SaaS", "Web3"] });
  assert.equal(statesVertical(bonfire, client), true);
  assert.equal(filterFund(bonfire, client, resolvers).checks.sector, "pass");
  assert.ok(profileMatch(bonfire, client, resolvers)?.specialist);
  // No sectors on record at all, but the vertical is stated: a pass, not an unknown.
  assert.equal(filterFund(fund("X", { sectors: [], verticals: ["Payments"] }), client, resolvers).checks.sector, "pass");
  // Another vertical, another sector: still fails; no vertical on the client: nothing changes.
  assert.equal(filterFund(fund("X", { sectors: ["Software"], verticals: ["SaaS"] }), client, resolvers).checks.sector, "fail");
  assert.equal(filterFund(bonfire, { ...client, vertical: "" }, resolvers).checks.sector, "fail");
  // A mandate fund with a stated sector limit is still judged on that limit.
  assert.equal(filterFund({ ...bonfire, mandateSectors: ["Health"] }, client, resolvers, { mandate: true }).checks.sector, "fail");
  // Stage and geography are not loosened.
  assert.equal(profileMatch({ ...bonfire, stages: ["Series B"] }, client, resolvers), null);
  // One deal on record in another vertical must not hide the vertical the fund states.
  const oneDeal = fund("WB", { sectors: ["Software & IT"], verticals: ["AI/ML"], statedVerticals: ["Payments", "AI/ML", "SaaS"] });
  assert.deepEqual(knownVerticals(oneDeal), ["AI/ML", "Payments", "SaaS"]);
  assert.equal(filterFund(oneDeal, client, resolvers).checks.sector, "pass");
  const m = profileMatch(oneDeal, client, resolvers)!;
  assert.equal(m.fit, SCORING.verticalFit.vertical);
  assert.equal(m.specialist, true);
  assert.equal(profileMatch({ ...oneDeal, statedVerticals: ["Payments", "A", "B", "C", "D"] }, client, resolvers)!.specialist, false); // states five
  // One deal on record in the vertical is not the fund stating it (CEO, 2026-12-31): no sector pass, no match.
  const thin = fund("THIN", { sectors: ["Software"], verticals: ["Payments"], statedVerticals: [] });
  assert.equal(statesVertical(thin, client), false);
  assert.equal(filterFund(thin, client, resolvers).checks.sector, "fail");
  assert.equal(profileMatch(thin, client, resolvers), null);
  assert.equal(filterFund({ ...thin, statedVerticals: ["SaaS"] }, client, resolvers).checks.sector, "fail");
  // With a sector that fits, the deal's vertical is still a fit, but the fund is no specialist.
  const dealt = profileMatch({ ...thin, sectors: ["Fintech"] }, client, resolvers)!;
  assert.equal(dealt.fit, SCORING.verticalFit.vertical);
  assert.equal(dealt.specialist, false);
  assert.equal(dealt.score, SCORING.profile.vertical); // scored as a vertical fit (one vertical known), not as sector only
  // Nobody is a specialist in a broad vertical: stating "SaaS" says little about what a fund backs.
  const saasClient = { ...client, sector: "Software", vertical: "SaaS" };
  const saasFund = fund("SAAS", { sectors: ["Health"], verticals: ["SaaS"] });
  assert.equal(filterFund(saasFund, saasClient, resolvers).checks.sector, "pass");
  assert.equal(profileMatch(saasFund, saasClient, resolvers)!.specialist, false);
  assert.ok(SCORING.profile.broadVerticals.includes("SaaS") && !SCORING.profile.broadVerticals.includes("Fintech"));
});

test("stated specialists: Wave 3 after the ranked funds, ahead of the carried-over funds, the most focused first", () => {
  const base = input({ clientNamed: [], profileFunds: ["S1", "S4", "S5", "BROAD", "BON"], carried: [{ firmId: "OLD", rank: 1 }] });
  base.funds.set("S1", fund("S1", { verticals: ["Payments"] }));
  base.funds.set("S4", fund("S4", { verticals: ["Payments", "Lending", "Insurtech", "Regtech"] }));
  base.funds.set("S5", fund("S5", { verticals: ["Payments", "Lending", "Insurtech", "Regtech", "Wealth"] })); // five: past focusMax
  base.funds.set("BROAD", fund("BROAD", { verticals: ["Lending"] })); // sector only
  base.funds.set("BON", fund("BON", { sectors: ["Software"], verticals: ["Payments", "SaaS"] })); // in through its vertical
  base.funds.set("OLD", fund("OLD", { sectors: ["Health"], verticals: [] }));
  const r = build(base);
  const ids = r.list.map((x) => x.firmId);
  assert.equal(SCORING.profile.focusMax, 4);
  assert.deepEqual(ids.slice(-6), ["S1", "BON", "S4", "OLD", "S5", "BROAD"]);
  assert.deepEqual(["S1", "BON", "S4", "OLD", "S5", "BROAD"].map((id) => r.list.find((x) => x.firmId === id)!.wave), [3, 3, 3, 3, 4, 4]);
  // Every fund found through a comparable stays ahead of them.
  const firstSpecialist = ids.indexOf("S1");
  assert.ok(r.list.slice(0, firstSpecialist).every((x) => x.ways.some((w) => w.how !== "profile" && w.how !== "legacy")));
  assert.deepEqual(r.list.map((x) => x.rank), r.list.map((_, i) => i + 1));
  assert.equal(r.counts.specialists, 3);
  assert.equal(r.counts.viaProfile, 5);
  assert.equal(r.counts.wave4, 2);
  assert.equal(r.counts.wave1 + r.counts.wave2 + r.counts.wave3 + r.counts.wave4, r.counts.onList);
  assert.equal(r.list.find((x) => x.firmId === "BON")!.reasons[0], "Stated specialist: invests at Seed in Payments");
  assert.ok(r.list.find((x) => x.firmId === "S5")!.reasons[0].startsWith("Profile match: invests at Seed in Payments"));
  // A run whose stored config predates the specialists still gets them (focusMax falls back).
  const old = build({ ...base, config: { ...SCORING, profile: { vertical: 0.05, sectorOnly: 0.03 } } as unknown as typeof SCORING });
  assert.equal(old.counts.specialists, 3);
});

test("co-investors of a fund that is in everything count for less (CEO, 2026-12-30)", () => {
  const co = (id: string, others: string[]) => ({ roundId: id, companyId: `X${id}`, roundType: "Seed", date: "2025-01-01", investors: ["FOL", ...others].map((f) => ({ firmId: f, name: f, lead: false, boardSeat: false })) });
  // FOL shared two other rounds with CO. With only those two on record there is no discount.
  const uncapped = { ...SCORING, coinvestorCap: Infinity }; // the discount alone, without the cap
  const quiet = build(input({ clientNamed: [], config: uncapped, coRounds: [co("Q1", ["CO"]), co("Q2", ["CO"])] }));
  const quietWay = quiet.list.find((x) => x.firmId === "CO")!.ways.find((w) => w.how === "coinvestor")!;
  assert.equal(quietWay.sourceRounds, 2);
  // The same two shared rounds, but FOL is in 30 other rounds: 6 ÷ 30 of the strength.
  const busyRounds = [co("Q1", ["CO"]), co("Q2", ["CO"]), ...Array.from({ length: 28 }, (_, i) => co(`B${i}`, []))];
  const busy = build(input({ clientNamed: [], config: uncapped, coRounds: busyRounds }));
  const busyWay = busy.list.find((x) => x.firmId === "CO")!.ways.find((w) => w.how === "coinvestor")!;
  assert.equal(busyWay.sourceRounds, 30);
  assert.ok(Math.abs(busyWay.score - quietWay.score * (SCORING.coinvestorBusy / 30)) < 1e-9);
  // However strong the source, what a co-investor takes from it stops at the cap.
  const strong = build(input({ clientNamed: [], coRounds: [co("Q1", ["CO"]), co("Q2", ["CO"]), co("Q3", ["CO"])], rounds: [...rounds, ...Array.from({ length: 8 }, (_, i) => ({ roundId: `X${i}`, companyId: "C1", roundType: "Seed", date: "2026-06-01", investors: [{ firmId: "FOL", name: "Follower", lead: false, boardSeat: false }] }))] }));
  const fol = [...strong.list, ...strong.removedConflicts].find((x) => x.firmId === "FOL")!;
  assert.ok(fol.ways.find((w) => w.how === "deal")!.score > 5);
  assert.equal(strong.list.find((x) => x.firmId === "CO")!.ways.find((w) => w.how === "coinvestor")!.score, SCORING.coinvestorCap);
  // A comparable's own round is not one of the source's other rounds: R1 and R2 (FOL is in both) add nothing.
  const withComparables = build(input({ clientNamed: [], coRounds: [...rounds, co("Q1", ["CO"]), co("Q2", ["CO"])] }));
  assert.equal(withComparables.list.find((x) => x.firmId === "CO")!.ways.find((w) => w.how === "coinvestor")!.sourceRounds, 2);
  // Discounted, never removed; a round listed twice is counted once.
  assert.ok(busy.list.some((x) => x.firmId === "CO"));
  const twice = build(input({ clientNamed: [], coRounds: [co("Q1", ["CO"]), co("Q2", ["CO"]), co("Q2", ["CO"])] }));
  assert.equal(twice.list.find((x) => x.firmId === "CO")!.ways.find((w) => w.how === "coinvestor")!.sharedRounds, 2);
});

test("planner: other settings are sized against the built list; a target in months picks the tightest setting that reaches it", () => {
  const at = { builtCut: 0.5, onList: 300, extra: 0, dropped: 0, passRate: 0.5 as number | null, fallbackRate: 0.8 };
  assert.equal(estimateAtCut({ ...at, cut: 0.5 }), 300); // the built setting is the list itself
  // Lower: only lookalikes not on the list already are added (one there as a profile match just changes its reason), at the share that passed.
  assert.equal(estimateAtCut({ ...at, cut: 0.4, extra: 700 }), 650);
  assert.equal(estimateAtCut({ ...at, cut: 0.4, extra: 0 }), 300); // every extra lookalike was on the list already: nothing is added
  // The built setting had no lookalikes at all: the share of direct funds that passed stands in, so lower settings still grow.
  assert.equal(estimateAtCut({ ...at, cut: 0.4, extra: 700, passRate: null }), 860);
  // Higher: funds on the list only as lookalikes below the setting drop out.
  assert.equal(estimateAtCut({ ...at, cut: 0.7, dropped: 90 }), 210);
  assert.equal(estimateAtCut({ ...at, cut: 0.7, dropped: 999 }), 0);

  const size = (funds: number) => sizeForFunds(funds, "2027-01-04");
  const summary: BuildSummary = {
    settings: { lookalikeCut: 0.5, profile: true, legacy: true },
    counts: { onList: 300, viaLookalike: 100 },
    size: { all: size(300), contactsOnly: size(200) },
    noContact: 100,
    ladder: [{ cut: 0.7, funds: 20, estimate: 210 }, { cut: 0.6, funds: 80, estimate: 240 }, { cut: 0.5, funds: 200, estimate: 300 }, { cut: 0.4, funds: 900, estimate: 650 }],
    legacy: null,
    start: "2027-01-04",
    at: "2026-12-30T00:00:00Z",
  };
  const rows = ladderRows(summary);
  assert.deepEqual(rows.map((r) => r.cut), [0.7, 0.6, 0.5, 0.4]);
  assert.deepEqual(rows.map((r) => r.funds), [210, 240, 300, 650]);
  assert.deepEqual(rows.map((r) => r.lookalikes), [20, 80, 200, 900]);
  assert.deepEqual(rows.map((r) => r.built), [false, false, true, false]);
  assert.deepEqual(rows[2].size, summary.size.all);
  assert.deepEqual(rows[3].size, size(650));
  assert.equal(cutForMonths(rows, rows[2].size.months)!.cut, 0.5);
  assert.equal(cutForMonths(rows, rows[2].size.months + 0.1)!.cut, 0.4);
  assert.equal(cutForMonths(rows, 0.1)!.cut, 0.7);
  assert.equal(cutForMonths(rows, 99), null);
  assert.equal(cutForMonths(rows, 0), null);
});

test("plan: stated specialists are never sent ahead of Wave 1 either", () => {
  // 20 ranked funds (4 in Wave 1) and 100 specialists in Wave 3: the Soft Launch would reach the specialists first.
  const funds = [
    ...Array.from({ length: 20 }, (_, i) => ({ firmId: `R${i}`, contactId: "x", wave: (i < 4 ? 1 : i < 10 ? 2 : 3) as 1 | 2 | 3, rank: i + 1 })),
    ...Array.from({ length: 100 }, (_, i) => ({ firmId: `S${i}`, contactId: "x", wave: 3 as const, rank: 21 + i, late: true })),
  ];
  const order = softLaunchOrder(funds).map((f) => f.firmId);
  assert.deepEqual(order.slice(0, 21), [...Array.from({ length: 16 }, (_, i) => `R${i + 4}`), "R0", "R1", "R2", "R3", "S0"]);
  assert.equal(order.length, 120);
});

test("plan: Wave 4 is never sent ahead of Wave 1, even on a short list", () => {
  // 20 ranked funds (4 in Wave 1) and 300 profile matches: the Soft Launch has room for 75 first emails.
  const funds = [
    ...Array.from({ length: 20 }, (_, i) => ({ firmId: `R${i}`, contactId: "x", wave: (i < 4 ? 1 : i < 10 ? 2 : 3) as 1 | 2 | 3, rank: i + 1 })),
    ...Array.from({ length: 300 }, (_, i) => ({ firmId: `P${i}`, contactId: "x", wave: 4 as const, rank: 21 + i })),
  ];
  assert.deepEqual(softLaunchOrder(funds).slice(0, 21).map((f) => f.wave), [...Array(6).fill(2), ...Array(10).fill(3), ...Array(4).fill(1), 4]);
  const firsts = buildPlan(funds, planOn).emails.filter((e) => e.kind === "first");
  const firstWave4 = firsts.findIndex((e) => e.wave === 4);
  assert.equal(firstWave4, 20);
  assert.ok(firsts.slice(0, firstWave4).every((e) => e.wave !== 4));
  assert.equal(firsts.length, 320);
});

test("inactive or merged funds are never on a list; a fund the client named is not a profile match", () => {
  const base = input({ profileFunds: ["NAMED", "PM", "DEAD"] });
  base.funds.set("PM", fund("PM"));
  base.funds.set("DEAD", fund("DEAD", { inactive: true }));
  base.funds.set("FOL", fund("FOL", { inactive: true })); // a direct investor, marked inactive since
  base.funds.set("NAMED", fund("NAMED")); // named by the client and fits the profile
  const r = build(base);
  const ids = r.list.map((x) => x.firmId);
  assert.ok(!ids.includes("DEAD") && !ids.includes("FOL"));
  assert.equal(r.filteredOut.find((x) => x.firmId === "FOL")!.excludedBy, "Inactive or merged fund");
  assert.equal(profileMatch(fund("X", { inactive: true }), client, resolvers), null);
  const named = r.list.find((x) => x.firmId === "NAMED")!;
  assert.equal(named.wave, 1);
  assert.ok(!named.ways.some((w) => w.how === "profile"));
  assert.equal(r.counts.viaNamedOnly, 1);
  assert.equal(r.counts.viaProfile, 1);
});

test("the live campaign: an emailed fund is kept off the list but stays a source; funds on the current plan are carried over", () => {
  // FOL was emailed already. Its co-investor CO must still be found through it.
  const emailed = build(input({ clientNamed: [], contacted: new Set(["FOL"]) }));
  assert.ok(!emailed.list.some((x) => x.firmId === "FOL"));
  assert.deepEqual(emailed.alreadyContacted.map((x) => x.firmId), ["FOL"]);
  assert.equal(emailed.alreadyContacted[0].excludedBy, ALREADY_EMAILED);
  assert.ok(emailed.list.some((x) => x.firmId === "CO"));
  assert.equal(emailed.counts.alreadyContacted, 1);
  // A fund the client named is not emailed twice either; one that fails a filter is reported as filtered, not as emailed.
  assert.deepEqual(build(input({ contacted: new Set(["NAMED", "A"]) })).alreadyContacted.map((x) => x.firmId), ["NAMED"]);

  // The current plan, in its own order: OLD2, CO (the engine finds it too), OLD1, OLDX (wrong stage), LEAD (conflict), GONE (emailed), PM.
  const base = input({
    clientNamed: [],
    contacted: new Set(["GONE"]),
    carried: [{ firmId: "OLD2", rank: 1 }, { firmId: "CO", rank: 2 }, { firmId: "OLD1", rank: 3 }, { firmId: "OLDX", rank: 4 }, { firmId: "LEAD", rank: 5 }, { firmId: "GONE", rank: 6 }, { firmId: "PM", rank: 7 }, { firmId: "NOTINDB", rank: 8 }],
    profileFunds: ["PM", "PM2"],
  });
  for (const id of ["OLD1", "OLD2", "GONE", "PM", "PM2"]) base.funds.set(id, fund(id));
  base.funds.set("OLDX", fund("OLDX", { stages: ["Series C"], geography: ["Europe"] }));
  const r = build(base);
  const ids = r.list.map((x) => x.firmId);
  // Carried-only funds follow the ranked funds in the old plan's order, ahead of the profile matches; the old plan's
  // choice stands where this engine's stage and geography filters would say no.
  // PM2, a stated specialist (the client's vertical is the one it states), goes ahead of them, also in Wave 3.
  assert.deepEqual(ids.slice(-5), ["PM2", "OLD2", "OLD1", "OLDX", "PM"]);
  assert.deepEqual(r.list.filter((x) => ["OLD2", "OLD1", "OLDX", "PM"].includes(x.firmId)).map((x) => x.wave), [3, 3, 3, 3]);
  assert.equal(r.list.find((x) => x.firmId === "PM2")!.wave, 3);
  // One the engine found too keeps its own rank and reason, and is marked.
  const co = r.list.find((x) => x.firmId === "CO")!;
  assert.ok(co.carried && co.ways.some((w) => w.how === "coinvestor") && !co.ways.some((w) => w.how === "legacy"));
  assert.ok(co.rank < r.list.find((x) => x.firmId === "OLD2")!.rank);
  assert.ok(co.reasons.includes(CARRIED_OVER));
  // A conflict with a direct competitor still removes a carried fund; an emailed one is not carried; one missing from the database is skipped.
  assert.ok(r.removedConflicts.some((x) => x.firmId === "LEAD"));
  assert.ok(!ids.includes("GONE") && !ids.includes("NOTINDB"));
  // A carried-only fund is not a source: nothing is found through OLD1 or OLD2.
  assert.ok(r.list.every((x) => !x.ways.some((w) => w.sourceFirmId === "OLD1" || w.sourceFirmId === "OLD2")));
  assert.equal(r.counts.viaLegacy, 4);
  assert.equal(r.counts.carried, 5);
  assert.equal(r.counts.wave4, 0);
  assert.equal(r.counts.specialists, 1);
  assert.deepEqual(r.list.map((x) => x.rank), r.list.map((_, i) => i + 1));
  assert.equal(r.counts.onList, r.counts.viaDeal + r.counts.viaLookalike + r.counts.viaCoinvestor + r.counts.viaMandate + r.counts.viaLegacy + r.counts.viaProfile + r.counts.viaNamedOnly);
  // An exclusion still keeps a carried fund out.
  assert.ok(!build({ ...base, exclusions: { firmIds: new Map([["OLD1", "Existing investor"]]), blockedDomains: new Set() } }).list.some((x) => x.firmId === "OLD1"));
  // With no carry-over the old plan's funds are not added.
  assert.equal(build({ ...base, carried: [] }).counts.viaLegacy, 0);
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
