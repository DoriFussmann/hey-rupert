// See How It Works: the sample data the tour shows on the real portal pages.
// Pure module (server and tests): one fictional company, Lumen Freight, run
// through the same pure functions the real pages use (matchingSummary,
// landscapeSummary, waterfall, planCapacity, outreachFunds, sourceGroups,
// sendingPlan, fillLaunchConfirmation, asNarrative, getSetupItems, fundStage),
// typed against the real types, so a change to a type breaks the build instead
// of letting the tour drift. Every name here is made up; nothing is read from
// the database. Dates are relative to `now`, so the sample never looks stale.

import type { Summary } from "../match/summary/core.ts";
import { landscapeSummary, matchingSummary } from "../match/summary/core.ts";
import type { Competitor } from "../match/landscape/core.ts";
import type { Investor } from "../match/landscape/investors.ts";
import type { CheckRow } from "../match/landscape/check.ts";
import type { RosterCounts } from "../match/roster/core.ts";
import { planCapacity, waterfall, type PlanFund, type PlanInputs, type Placement, type Planned } from "../match/plan/core.ts";
import {
  asEmailCopy,
  asNarrative,
  getSetupItems,
  type EmailCopyPayload,
  type InvestorSummaries,
  type NarrativePayload,
  type SetupItem,
  type SetupRowStatus,
  type SetupStepState,
} from "../setup.ts";
import { DEFAULT_OPT_OUT_LINE, renderEmail } from "../outreach/copy.ts";
import { outreachFunds, sourceGroups, sourceValues, type OutreachFund, type SourceBucket, type SourceCopy } from "../outreach/source-copy.ts";
import {
  DEFAULT_LIVE_SETTINGS,
  addDays,
  campaignWeek,
  clockIn,
  fundStage,
  isPaceDay,
  localDate,
  nextWeekday,
  replyLabelText,
  sendDayHolds,
  sendingPlan,
  type PlanWeek,
} from "../outreach/live.ts";
import { DEFAULT_LAUNCH_CONFIRMATION, fillLaunchConfirmation, planMonthsOf } from "../launch-confirmation.ts";
import type { CampaignData } from "../outreach/analytics-server.ts";
import type { ClientFund, ClientReplies, ClientReply } from "../outreach/replies-server.ts";
import type { UpcomingDay } from "../outreach/presend.ts";

// ---------------------------------------------------------------------------
// The company

export const SAMPLE_COMPANY = {
  name: "Lumen Freight",
  founder: "Maya Lindqvist",
  firstName: "Maya",
  stage: "Seed",
  raise: "$3M",
  sector: "Logistics software",
  geography: "United States + Europe",
  inbox: "maya@lumenfreight.example",
} as const;

const CLIENT_ID = "sample-lumen-freight";
const TZ = DEFAULT_LIVE_SETTINGS.timezone;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Names: all fictional

/** The funds the story is told through (replies, the meeting). */
export const STORY_FUNDS = {
  harbor: "Harbor Peak Ventures",
  alder: "Alder Finch Capital",
  tidewater: "Tidewater Seed",
  coppermill: "Coppermill Ventures",
  sable: "Sable Ridge Partners",
} as const;

export const COMPETITOR_NAMES = ["Cargolane", "Routewise", "Dockline", "Freightloop", "Palletgrid"] as const;

/** Investors who answer, and the one out-of-office. */
export const STORY_PEOPLE = {
  dana: { name: "Dana Whitlock", title: "Partner", fund: STORY_FUNDS.harbor, email: "dana.whitlock@harborpeak.example" },
  priya: { name: "Priya Raman", title: "Principal", fund: STORY_FUNDS.alder, email: "priya.raman@alderfinch.example" },
  jonas: { name: "Jonas Ekström", title: "Partner", fund: STORY_FUNDS.tidewater, email: "jonas.ekstrom@tidewaterseed.example" },
  elena: { name: "Elena Markovic", title: "Partner", fund: STORY_FUNDS.coppermill, email: "elena.markovic@coppermill.example" },
  ruth: { name: "Ruth Calder", title: "Associate", fund: STORY_FUNDS.sable, email: "ruth.calder@sableridge.example" },
} as const;

// Two made-up word lists make the rest of the funds ("Linnetbrook Capital"): 40 × 15 = 600 names.
const STEM_A = [
  "Ashby", "Bramble", "Calder", "Cinder", "Dunmore", "Ember", "Fennel", "Garnet", "Hazel", "Heron",
  "Ivel", "Juniper", "Kestrel", "Larch", "Linnet", "Marrow", "Nettle", "Osprey", "Pebble", "Quill",
  "Rowan", "Saffron", "Sorrel", "Thistle", "Tamarack", "Umber", "Vesper", "Wren", "Yarrow", "Zephyr",
  "Aldous", "Brisk", "Corran", "Delph", "Esker", "Fallow", "Gorse", "Hollin", "Ingle", "Jessamy",
];
const STEM_B = ["bank", "brook", "crest", "field", "gate", "haven", "hollow", "mere", "moor", "reach", "rise", "stone", "vale", "wick", "wood"];
const SUFFIXES = ["Ventures", "Capital", "Partners", "Seed", "Ventures", "Capital", "Fund", "Ventures"];

/** `count` distinct made-up fund names, in a fixed, mixed order. */
export function generatedFundNames(count: number): string[] {
  const total = STEM_A.length * STEM_B.length;
  if (count > total) throw new Error(`Only ${total} sample names.`);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // 7919 is prime and shares no factor with 600: every index once, spread out.
    const at = (i * 7919) % total;
    const a = STEM_A[at % STEM_A.length];
    const b = STEM_B[Math.floor(at / STEM_A.length)];
    names.push(`${a}${b} ${SUFFIXES[i % SUFFIXES.length]}`);
  }
  return names;
}

/** A small, stable pseudo-random number in [0, 1) from an integer. */
function noise(n: number) {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// ---------------------------------------------------------------------------
// Dates, relative to now

/** YYYY-MM of `months` months before `now`. */
function monthsAgo(now: number, months: number) {
  const d = new Date(now);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 7);
}

/** The instant a clock time ("09:30") reads on `day` in Eastern time. */
export function easternAt(day: string, clock: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const [h, mi] = clock.split(":").map(Number);
  for (const offset of [5, 4]) {
    const at = Date.UTC(y, m - 1, d, h + offset, mi);
    if (localDate(at, TZ) === day && clockIn(at, TZ) === clock) return new Date(at).toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, h + 5, mi)).toISOString();
}

const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const minutesOf = (clock: string) => {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
};

function previousPaceDay(day: string) {
  let d = addDays(day, -1);
  while (!isPaceDay(d)) d = addDays(d, -1);
  return d;
}

function nextPaceDay(day: string) {
  let d = addDays(day, 1);
  while (!isPaceDay(d)) d = addDays(d, 1);
  return d;
}

// ---------------------------------------------------------------------------
// The Matching Summary and the Competitive Landscape Overview

/** Step 1, the Dry Match: 9,412 funds filtered down to 486. */
export const DRY_SAMPLE = {
  totalFunds: 9412,
  fundCount: 486,
  steps: [
    { step: "financing" as const, chosenLabels: ["Equity"], before: 9412, removed: 1906, left: 7506 },
    { step: "stage" as const, chosenLabels: ["Pre-Seed", "Seed"], before: 7506, removed: 4318, left: 3188 },
    { step: "geography" as const, chosenLabels: ["United States", "Europe"], before: 3188, removed: 1120, left: 2068 },
    { step: "sector" as const, chosenLabels: ["Logistics", "Supply Chain", "Transportation"], before: 2068, removed: 1582, left: 486 },
  ],
};

/** Step 2 adds 34 brought back and 21 new; the client excludes 3: 486 + 34 + 21 − 3 = 538. */
const IN_LIST = 12;
const BROUGHT_BACK = 34;
const ADDED = 21;
const LEFT_OUT = 5;
const EXCLUDED = 3;

/** Funds on the Final Roster by tier. */
const TIER_COUNTS: Record<Placement, number> = { core: 48, sphere: 97, tier3: 136, tier4: 171, outside: 52, none: 34 };

/** The Plan: one inbox, one month, a first email and one follow-up, two contacts per fund. */
export const PLAN_INPUTS: PlanInputs = {
  inboxes: 1,
  emailsPerInboxPerDay: 30,
  sendingDaysPerWeek: 5,
  warmupWeeks: 2,
  warmupPercent: 50,
  followUps: 1,
  followUpDelayDays: 7,
  contactsPerFund: 2,
  months: 1,
};

const HIT: Record<Placement, string[]> = {
  core: ["Logistics Software"],
  sphere: ["Supply Chain"],
  tier3: ["Transportation"],
  tier4: ["Enterprise Software"],
  outside: [],
  none: [],
};

const FUND_TYPES_CYCLE = ["VC", "VC", "VC", "VC", "VC", "VC", "Family office", "VC", "Angel group", "VC", "VC", "PE"];

type Source = "dry" | "brought_back" | "added";

type FundSpec = { name: string; source: Source; backed: string[]; tier: Placement; story?: keyof typeof STORY_FUNDS };

function competitors(now: number): Competitor[] {
  const base = {
    website: "",
    stage: "Seed",
    secondarySectors: [] as string[],
    sectorsChecked: true,
    source: "web" as const,
    newsUrl: "",
    newsTitle: "",
    links: { website: "unchecked" as const, news: "unchecked" as const },
  };
  const rows: { name: string; oneLiner: string; hq: string; geography: string; sector: string; why: string; total: string; round: string; months: number }[] = [
    { name: "Cargolane", oneLiner: "Freight booking marketplace for mid-size shippers.", hq: "Chicago, IL, USA", geography: "United States", sector: "Logistics Software", why: "Sells shipment visibility to the same mid-size forwarders and shippers.", total: "$11M", round: "$8M Seed", months: 7 },
    { name: "Routewise", oneLiner: "Route planning and dispatch software for regional carriers.", hq: "Austin, TX, USA", geography: "United States", sector: "Logistics Software", why: "Its dispatch product overlaps with Lumen Freight's carrier view.", total: "$6M", round: "$5M Seed", months: 11 },
    { name: "Dockline", oneLiner: "Dock scheduling and yard visibility for warehouses.", hq: "Rotterdam, Netherlands", geography: "Netherlands", sector: "Supply Chain", why: "Competes for the same operations budget at European forwarders.", total: "$4M", round: "$4M Seed", months: 15 },
    { name: "Freightloop", oneLiner: "Automated carrier invoicing and freight audit.", hq: "Atlanta, GA, USA", geography: "United States", sector: "Logistics Software", why: "Lumen Freight's invoice matching does the same job for forwarders.", total: "$16M", round: "$12M Series A", months: 4 },
    { name: "Palletgrid", oneLiner: "On-demand warehouse capacity and shipment tracking.", hq: "Berlin, Germany", geography: "Germany", sector: "Supply Chain", why: "Its tracking layer targets the same forwarders in Europe.", total: "$3M", round: "$3M Pre-Seed", months: 9 },
  ];
  return rows.map((r) => ({
    ...base,
    id: r.name.toLowerCase(),
    name: r.name,
    oneLiner: r.oneLiner,
    hq: r.hq,
    geography: r.geography,
    primarySector: r.sector,
    stage: r.round.includes("Series A") ? "Series A" : r.round.includes("Pre-Seed") ? "Pre-Seed" : "Seed",
    why: r.why,
    funding: { totalRaised: r.total, lastRound: r.round, lastRoundDate: monthsAgo(now, r.months), investors: [] },
  }));
}

/** The 538 funds on the Final Roster, with where each came from and its tier. */
function rosterSpecs(): { roster: FundSpec[]; leftOut: { name: string; backed: string[] }[] } {
  const backedTotal = IN_LIST + BROUGHT_BACK + ADDED;
  const total = DRY_SAMPLE.fundCount + BROUGHT_BACK + ADDED - EXCLUDED;
  const generated = generatedFundNames(total - 5 + LEFT_OUT);
  let g = 0;
  const nextName = () => generated[g++];
  const comps = COMPETITOR_NAMES;
  const backs = (i: number) => (noise(i + 3) < 0.25 ? [comps[i % comps.length], comps[(i + 2) % comps.length]] : [comps[i % comps.length]]);

  // The story funds first, then the rest of the investors behind the competitors, then the Dry Match.
  const backedSpecs: FundSpec[] = [
    { name: STORY_FUNDS.harbor, source: "brought_back", backed: ["Routewise"], tier: "core", story: "harbor" },
    { name: STORY_FUNDS.alder, source: "dry", backed: ["Cargolane"], tier: "core", story: "alder" },
    { name: STORY_FUNDS.coppermill, source: "added", backed: ["Dockline", "Palletgrid"], tier: "core", story: "coppermill" },
  ];
  const sources: Source[] = [];
  for (let i = 0; i < IN_LIST - 1; i += 1) sources.push("dry");
  for (let i = 0; i < BROUGHT_BACK - 1; i += 1) sources.push("brought_back");
  for (let i = 0; i < ADDED - 1; i += 1) sources.push("added");
  // Mixed, so each tier gets some of each.
  const mixed = sources.map((s, i) => ({ s, k: noise(i + 101) })).sort((a, b) => a.k - b.k).map((x) => x.s);
  // 26 more in Core, 30 in Sphere, 8 in Tier 3 (67 backed in all).
  mixed.forEach((source, i) => {
    const tier: Placement = i < 26 ? "core" : i < 56 ? "sphere" : "tier3";
    backedSpecs.push({ name: nextName(), source, backed: backs(i), tier });
  });
  if (backedSpecs.length !== backedTotal) throw new Error("Sample: backed count.");

  const dryOnly: FundSpec[] = [
    { name: STORY_FUNDS.tidewater, source: "dry", backed: [], tier: "core", story: "tidewater" },
    { name: STORY_FUNDS.sable, source: "dry", backed: [], tier: "sphere", story: "sable" },
  ];
  const left: Record<Placement, number> = {
    core: TIER_COUNTS.core - 30,
    sphere: TIER_COUNTS.sphere - 31,
    tier3: TIER_COUNTS.tier3 - 8,
    tier4: TIER_COUNTS.tier4,
    outside: TIER_COUNTS.outside,
    none: TIER_COUNTS.none,
  };
  for (const tier of ["core", "sphere", "tier3", "tier4", "outside", "none"] as Placement[]) {
    for (let i = 0; i < left[tier]; i += 1) dryOnly.push({ name: nextName(), source: "dry", backed: [], tier });
  }
  const roster = [...backedSpecs, ...dryOnly];
  if (roster.length !== total) throw new Error(`Sample: roster is ${roster.length}, not ${total}.`);
  const leftOut = Array.from({ length: LEFT_OUT }, (_, i) => ({ name: nextName(), backed: [comps[(i + 1) % comps.length]] }));
  return { roster, leftOut };
}

export type SampleMatching = {
  summaries: InvestorSummaries;
  funds: PlanFund[];
  planned: Planned[];
  capacityContacts: number;
  /** Counts the summary is built from, for the test. */
  roster: RosterCounts;
};

export function sampleMatching(now: number): SampleMatching {
  const comps = competitors(now);
  const { roster, leftOut } = rosterSpecs();

  // Plan funds: contacts and rank inside each tier (story funds first).
  const rankIn: Record<string, number> = {};
  const funds: PlanFund[] = roster.map((spec, i) => {
    const placed = spec.tier === "core" || spec.tier === "sphere";
    const contacts = spec.story ? 3 : placed ? (noise(i) < 0.12 ? 1 : 2 + Math.floor(noise(i + 7) * 3)) : Math.floor(noise(i + 11) * 4);
    const ranked = contacts > 0 && spec.tier !== "outside" && spec.tier !== "none";
    const rank = ranked ? (rankIn[spec.tier] = (rankIn[spec.tier] ?? 0) + 1) : 0;
    return {
      firmId: `LF-${String(i + 1).padStart(4, "0")}`,
      name: spec.name,
      website: "",
      source: spec.source,
      tier: spec.tier,
      hit: HIT[spec.tier],
      backed: spec.backed,
      sameStage: spec.backed.filter((name) => name !== "Freightloop"),
      comparables: [],
      clientNamed: false,
      lookAlike: Math.round((0.35 + noise(i + 19) * 0.6) * 100) / 100,
      focus: 2 + Math.floor(noise(i + 23) * 8),
      contacts,
      type: spec.story ? "VC" : FUND_TYPES_CYCLE[i % FUND_TYPES_CYCLE.length],
      rank,
    };
  });

  const capacityContacts = planCapacity(PLAN_INPUTS).contacts;
  const planned = waterfall(funds, capacityContacts, PLAN_INPUTS.contactsPerFund).planned;

  // Step 2: the investors behind the competitors, and what became of each.
  const backedFunds = funds.filter((f) => f.backed.length > 0);
  const investors: Investor[] = [];
  const rows: CheckRow[] = [];
  const blankRow = {
    match: { how: "name" as const, firmIds: [] as string[] },
    firmWeb: null,
    failure: null,
    candidates: [],
    decision: null,
    unsure: false,
    defaulted: true,
    overlap: { client: [] as string[], competitor: [] as string[] },
    suggestion: null,
  };
  const investorOf = (id: string, name: string, backed: string[]): Investor => ({
    id,
    name,
    website: "",
    kind: "fund",
    source: "research",
    backed: backed.map((competitor, i) => ({
      competitorId: competitor.toLowerCase(),
      competitor,
      round: comps.find((c) => c.name === competitor)?.funding.lastRound ?? "",
      lead: i === 0 && noise(name.length) < 0.4,
      sourceUrl: "",
    })),
  });
  backedFunds.forEach((f, i) => {
    const inv = investorOf(`inv-${i + 1}`, f.name, f.backed);
    investors.push(inv);
    const source = f.source as Source;
    if (source === "dry") {
      rows.push({ ...blankRow, investor: inv, match: { how: "name", firmIds: [f.firmId] }, firmId: f.firmId, firmName: f.name, bucket: "in_list", action: null, added: null });
    } else if (source === "brought_back") {
      rows.push({
        ...blankRow,
        investor: inv,
        match: { how: "name", firmIds: [f.firmId] },
        firmId: f.firmId,
        firmName: f.name,
        bucket: "not_in_list",
        failure: { step: "sector", label: "Sector", fundValues: "Enterprise Software" },
        action: "bring_back",
        added: null,
      });
    } else {
      rows.push({
        ...blankRow,
        investor: inv,
        firmId: null,
        firmName: null,
        bucket: "added",
        action: null,
        added: { id: `added-${i + 1}`, firmId: f.firmId, status: "approved", contacts: f.contacts, website: "" },
      });
    }
  });
  leftOut.forEach((entry, i) => {
    const inv = investorOf(`inv-out-${i + 1}`, entry.name, entry.backed);
    investors.push(inv);
    rows.push({
      ...blankRow,
      investor: inv,
      match: { how: "name", firmIds: [`LF-OUT-${i + 1}`] },
      firmId: `LF-OUT-${i + 1}`,
      firmName: entry.name,
      bucket: "not_in_list",
      failure: { step: "stage", label: "Stage", fundValues: "Series B, Growth" },
      action: "leave_out",
      added: null,
    });
  });
  // Each competitor names its first few investors.
  for (const c of comps) c.funding.investors = investors.filter((inv) => inv.backed.some((b) => b.competitor === c.name)).slice(0, 4).map((inv) => inv.name);

  const roster_: RosterCounts = {
    dry: DRY_SAMPLE.fundCount,
    broughtBack: BROUGHT_BACK,
    added: ADDED,
    combined: DRY_SAMPLE.fundCount + BROUGHT_BACK + ADDED,
    excluded: EXCLUDED,
    total: DRY_SAMPLE.fundCount + BROUGHT_BACK + ADDED - EXCLUDED,
    backed: backedFunds.length,
    addedFailed: 0,
    addedMissing: 0,
    gone: 0,
  };

  const matching = matchingSummary({
    clientName: SAMPLE_COMPANY.name,
    dry: DRY_SAMPLE,
    landscape: { competitors: comps, investors },
    rows,
    like: null,
    roster: roster_,
    plan: { inputs: PLAN_INPUTS, capacityContacts, planned, funds },
  });
  const landscape = landscapeSummary({
    clientName: SAMPLE_COMPANY.name,
    companies: comps,
    investors,
    rows,
    outreach: new Set(planned.map((p) => p.firmId)),
  });
  return { summaries: { matching, landscape, peers: null }, funds, planned, capacityContacts, roster: roster_ };
}

// ---------------------------------------------------------------------------
// Setup steps (the turn banners)

type ReviewStep = "framing" | "investor_list" | "email_copy" | "go_live";

/** The Setup rows as they stand when it is the client's turn on `step`: earlier steps confirmed. */
export function sampleSetup(step: ReviewStep, now: number): { item: SetupItem | null; row: SetupStepState } {
  const order: ReviewStep[] = ["framing", "investor_list", "email_copy", "go_live"];
  const at = (daysBack: number) => new Date(now - daysBack * DAY_MS).toISOString();
  const row = (id: SetupStepState["step"], status: SetupRowStatus, daysBack: number): SetupStepState => ({
    client_id: CLIENT_ID,
    step: id,
    status,
    draft: {},
    published: null,
    version: 1,
    published_at: at(daysBack),
    response: null,
    history: [],
    turn_since: at(daysBack),
    completed_at: status === "confirmed" || status === "submitted" ? at(daysBack - 1) : null,
    client_viewed_at: null,
    client_checks: {},
    updated_at: at(daysBack),
  });
  const index = order.indexOf(step);
  const rows: SetupStepState[] = [row("materials", "submitted", 20)];
  order.forEach((id, i) => {
    if (i < index) rows.push(row(id, "confirmed", 16 - i * 4));
    else if (i === index) rows.push(row(id, "with_client", 1));
  });
  const items = getSetupItems({ stage: "setup", intake_completed_at: at(21), setup_steps: rows });
  return { item: items.find((entry) => entry.id === step) ?? null, row: rows.find((entry) => entry.step === step)! };
}

// ---------------------------------------------------------------------------
// The Outreach Narrative

export function sampleNarrative(now: number): NarrativePayload {
  const name = SAMPLE_COMPANY.name;
  return asNarrative({
    statement: {
      intro: `I've been through everything you shared: the intake, your deck and materials, and my own research. Investors read fast, so I don't pitch ten points. I lead with the three that make the strongest case for ${name}. Here they are, in the order I'll use them.`,
      points: [
        {
          title: "Mid-size forwarders still run freight on email and spreadsheets",
          claim:
            "- A forwarder with 50 staff tracks 2,000 shipments a month across a dozen carrier portals\n- Lumen Freight puts every shipment, carrier and invoice in one live view, and flags a delay before the customer calls",
        },
        {
          title: "Paying customers in two markets, growing fast",
          claim: "- 23 forwarders pay for Lumen Freight today, in the United States and the Netherlands\n- $640K in annual recurring revenue, up 3.1x in twelve months\n- 128% net revenue retention",
        },
        {
          title: "A founder who ran freight operations",
          claim: `- ${SAMPLE_COMPANY.founder} ran operations at a 400-person forwarder for eight years before founding ${name}\n- The team has built carrier integrations for 140 carriers in the US and Europe`,
        },
      ],
      closing: `This is how I'll position ${name} with investors. It's the narrative, not the emails: those come after I've matched the investors. Do you agree with these three and with the order? Confirm, or tell me what you'd change.`,
    },
    feedback: {
      summary: `${name} sells to a part of the market most logistics software skips: forwarders too big for spreadsheets and too small for enterprise systems. The traction is real and the retention is strong. Investors will ask how big that middle is and how quickly you can win it in Europe.`,
      improvements:
        "**High priority**\n\n- Put the 3.1x growth and the 128% retention on the second slide, not the ninth.\n- Size the market from the bottom up: number of mid-size forwarders times your price.\n\n**Medium priority**\n\n- Show one customer's before and after: hours saved per week, delays caught.\n- Say what the $3M buys, in months and milestones.",
      generated_at: new Date(now - 2 * DAY_MS).toISOString(),
      read: [],
      skipped: [],
    },
  });
}

// ---------------------------------------------------------------------------
// Email Copy (copy by source)

const COPY: Record<SourceBucket, { subject: string; body: string }[]> = {
  competitor: [
    {
      subject: "Lumen Freight: one live view for freight forwarders, raising $3M",
      body:
        "Hi {{first_name}},\n\nI'll be brief. {{fund_name}} backed {{backed_company}}, so you know how much of freight still runs on email and spreadsheets.\n\nLumen Freight gives mid-size forwarders one live view of every shipment, carrier and invoice:\n- 23 forwarders pay for it today, in the US and Europe\n- $640K in annual recurring revenue, up 3.1x in a year\n- built by a founder who ran a forwarder's operations for eight years\n\nWe're raising a $3M Seed. Would you be open to a 20-minute call?\n\nMaya",
    },
    {
      subject: "",
      body:
        "Hi {{first_name}},\n\nA quick follow-up. Where {{backed_company}} works with shippers and carriers, we sell to the forwarders in between, a market with few tools built for it.\n\nHappy to send the deck if that's easier than a call.\n\nMaya",
    },
  ],
  lookalike: [
    { subject: "Lumen Freight, raising $3M", body: "Hi {{first_name}},\n\n{{fund_name}} backed {{backed_company}}. We're building the same kind of company for freight forwarders.\n\nMaya" },
    { subject: "", body: "Hi {{first_name}},\n\nA quick follow-up on Lumen Freight.\n\nMaya" },
  ],
  market: [
    {
      subject: "Lumen Freight: software for freight forwarders, raising $3M",
      body:
        "Hi {{first_name}},\n\nI'll be brief. {{fund_name}} invests in {{focus}}, and that's where we're building.\n\nLumen Freight gives mid-size forwarders one live view of every shipment, carrier and invoice:\n- 23 paying forwarders in the US and Europe\n- $640K in annual recurring revenue, up 3.1x in a year\n- 128% net revenue retention\n\nWe're raising a $3M Seed. Would a 20-minute call make sense?\n\nMaya",
    },
    {
      subject: "",
      body: "Hi {{first_name}},\n\nFollowing up in case this got buried. Happy to send the deck, or to find 20 minutes next week.\n\nMaya",
    },
  ],
};

export function sampleEmailCopy(matching: Pick<SampleMatching, "funds" | "planned">): { copy: EmailCopyPayload; outreach: OutreachFund[]; sourceCopy: SourceCopy } {
  const outreach = outreachFunds({ funds: matching.funds, planned: matching.planned });
  const sourceCopy: SourceCopy = {
    groups: sourceGroups(outreach).map((group) => ({ ...group, emails: COPY[group.bucket].map((email) => ({ ...email })) })),
    opt_out_line: DEFAULT_OPT_OUT_LINE,
  };
  // Through the real parser, as the page reads a pushed version.
  const copy: EmailCopyPayload = asEmailCopy({ copy_version: 3, by_source: sourceCopy });
  return { copy, outreach, sourceCopy };
}

// ---------------------------------------------------------------------------
// The Live Campaign

export const LIVE_TOTALS = { sent: 148, delivered: 146, opened: 90, replies: 4, meetings: 1 } as const;

/** Sending days, the sends of each, and what came back. */
type SimContact = {
  id: string;
  email: string;
  person: string;
  title: string;
  fund: OutreachFund;
  tier: number;
  firstDay?: number;
  followDay?: number;
  firstAt?: string;
  followAt?: string;
};

const PEOPLE_FIRST = ["Alex", "Jordan", "Sam", "Taylor", "Morgan", "Casey", "Riley", "Jamie", "Avery", "Quinn", "Rowan", "Hayden", "Reese", "Emerson", "Parker", "Drew"];
const PEOPLE_LAST = ["Hartwell", "Okafor", "Lindgren", "Moreau", "Castell", "Brannigan", "Ashdown", "Vollmer", "Kearney", "Delacroix", "Sutter", "Ingram", "Faraday", "Ostrowski", "Pemberton", "Albescu"];
const TIER_NUMBER: Record<string, number> = { core: 1, sphere: 2, tier3: 3, tier4: 4 };

export type SampleLive = {
  data: CampaignData;
  replies: ClientReplies;
  tracker: ClientFund[];
  upcoming: { days: UpcomingDay[]; today: string; paused: boolean };
  /** Today's sending window is open (the Day Summary says "so far"). */
  sendingNow: boolean;
};

export function sampleLive(now: number, matching: Pick<SampleMatching, "funds" | "planned">, copy: SourceCopy): SampleLive {
  const settings = { ...DEFAULT_LIVE_SETTINGS };
  const today = localDate(now, TZ);
  const clock = clockIn(now, TZ);
  // Today sends only once the window has been open a while; otherwise the last sending day is earlier.
  const todaySends = isPaceDay(today) && minutesOf(clock) >= minutesOf("09:40");
  const lastDay = todaySends ? today : isPaceDay(today) ? previousPaceDay(today) : previousPaceDay(addDays(today, 1));
  const days: string[] = [lastDay];
  while (days.length < 10) days.unshift(previousPaceDay(days[0]));
  const futureDays: string[] = [];
  let f = lastDay;
  while (futureDays.length < 6) {
    f = nextPaceDay(f);
    futureDays.push(f);
  }

  // The contacts, in sending order: each fund's slots, the tiers mixed.
  const outreach = outreachFunds({ funds: matching.funds, planned: matching.planned });
  const byName = new Map<string, SimContact>();
  const contacts: SimContact[] = [];
  const story = new Map<string, (typeof STORY_PEOPLE)[keyof typeof STORY_PEOPLE]>(Object.values(STORY_PEOPLE).map((p) => [p.fund, p]));
  let n = 0;
  for (const fund of outreach) {
    for (let slot = 0; slot < fund.contacts; slot += 1) {
      const person = slot === 0 ? story.get(fund.name) : undefined;
      const first = PEOPLE_FIRST[(n * 7) % PEOPLE_FIRST.length];
      const last = PEOPLE_LAST[(n * 5 + 3) % PEOPLE_LAST.length];
      const domain = fund.name.toLowerCase().replace(/[^a-z]/g, "").slice(0, 18);
      const c: SimContact = {
        id: `sample-${String(n + 1).padStart(4, "0")}`,
        email: person?.email ?? `${first.toLowerCase()}.${last.toLowerCase()}@${domain}.example`,
        person: person?.name ?? `${first} ${last}`,
        title: person?.title ?? (n % 3 === 0 ? "Principal" : "Partner"),
        fund,
        tier: TIER_NUMBER[fund.tier] ?? 4,
      };
      contacts.push(c);
      if (person) byName.set(person.name, c);
      n += 1;
    }
  }
  // Story contacts go out in the first days; the rest alternate Core and Sphere.
  const storyFirst = Object.values(STORY_PEOPLE).map((p) => byName.get(p.name)).filter((c): c is SimContact => Boolean(c));
  const rest = contacts.filter((c) => !storyFirst.includes(c));
  const core = rest.filter((c) => c.tier === 1);
  const wider = rest.filter((c) => c.tier !== 1);
  const queue: SimContact[] = [];
  const ordered = [storyFirst[2], storyFirst[0], storyFirst[1], storyFirst[3], storyFirst[4]].filter(Boolean);
  while (core.length || wider.length) {
    if (core.length) queue.push(core.shift()!);
    if (core.length) queue.push(core.shift()!);
    if (wider.length) queue.push(wider.shift()!);
  }
  // Jonas day 1, Dana day 1, Priya day 2, Elena day 3, Ruth day 4.
  queue.splice(0, 0, ordered[0], ordered[1]);
  queue.splice(16, 0, ordered[2]);
  queue.splice(33, 0, ordered[3]);
  queue.splice(48, 0, ordered[4]);

  // Who replies (no follow-up after the reply), and who bounces.
  const replyDay: Record<string, number> = {};
  const dana = byName.get(STORY_PEOPLE.dana.name);
  const priya = byName.get(STORY_PEOPLE.priya.name);
  const jonas = byName.get(STORY_PEOPLE.jonas.name);
  const elena = byName.get(STORY_PEOPLE.elena.name);
  const ruth = byName.get(STORY_PEOPLE.ruth.name);
  if (dana) replyDay[dana.id] = 2;
  if (priya) replyDay[priya.id] = 4;
  if (elena) replyDay[elena.id] = 5;
  // Jonas answers the follow-up (day 6).
  if (jonas) replyDay[jonas.id] = 7;

  // Simulate the Soft Launch: 15 a day, follow-ups due first (5 sending days later), new contacts fill the rest.
  const CAP = 15;
  const sends: { contact: SimContact; step: number; day: number }[] = [];
  let next = 0;
  const due = new Map<number, SimContact[]>();
  const bounced = new Set<string>();
  const totalDays = days.length + futureDays.length;
  const planned: { firsts: number; followups: number; funds: string[] }[] = [];
  for (let d = 0; d < totalDays; d += 1) {
    const follow = (due.get(d) ?? []).filter((c) => !(replyDay[c.id] !== undefined && replyDay[c.id] <= d) && !bounced.has(c.id));
    const fresh: SimContact[] = [];
    while (follow.length + fresh.length < CAP && next < queue.length) fresh.push(queue[next++]);
    planned.push({ firsts: fresh.length, followups: follow.length, funds: Array.from(new Set(fresh.map((c) => c.fund.name))) });
    if (d >= days.length) {
      for (const c of fresh) due.set(d + 5, [...(due.get(d + 5) ?? []), c]);
      continue;
    }
    const dayOrder = [...follow.map((c) => ({ c, step: 2 })), ...fresh.map((c) => ({ c, step: 1 }))];
    for (const { c, step } of dayOrder) {
      sends.push({ contact: c, step, day: d });
      if (step === 1) {
        c.firstDay = d;
        due.set(d + 5, [...(due.get(d + 5) ?? []), c]);
      } else c.followDay = d;
    }
    // Two addresses bounce on day 3.
    if (d === 2) {
      for (const s of sends.filter((x) => x.day === 2 && x.step === 1 && !story.has(x.contact.fund.name)).slice(3, 5)) bounced.add(s.contact.id);
    }
  }

  // Today's window is still open: the last two of today's 15 are still to go (148 sent).
  const lastIndex = days.length - 1;
  const lastDaySends = sends.filter((s) => s.day === lastIndex);
  const held = new Set(lastDaySends.slice(-2));
  const sent = sends.filter((s) => !held.has(s));
  for (const s of Array.from(held)) if (s.step === 1) s.contact.firstDay = undefined;

  // Times: spread over each day's window (today: up to now).
  const nowMinutes = minutesOf(clock);
  const events: CampaignData["events"] = [];
  const byDay = new Map<number, typeof sent>();
  for (const s of sent) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
  byDay.forEach((list, d) => {
    const day = days[d];
    const start = 9 * 60 + 2;
    const end = day === today ? Math.max(start + list.length, Math.min(nowMinutes - 3, 16 * 60 + 50)) : 16 * 60 + 40;
    list.forEach((s, i) => {
      const at = easternAt(day, clockOf(Math.round(start + ((end - start) * i) / Math.max(1, list.length))));
      events.push({ event_type: "email_sent", lead_email: s.contact.email, step: s.step, at });
      if (s.step === 1) s.contact.firstAt = at;
      else s.contact.followAt = at;
      if (bounced.has(s.contact.id) && s.step === 1) {
        events.push({ event_type: "email_bounced", lead_email: s.contact.email, step: 1, at: new Date(Date.parse(at) + 4 * 60_000).toISOString() });
      }
    });
  });

  // Opens: 90 of the 146 delivered emails, the story's first.
  const delivered = sent.filter((s) => !(bounced.has(s.contact.id) && s.step === 1));
  const sentAt = (s: (typeof sent)[number]) => (s.step === 1 ? s.contact.firstAt! : s.contact.followAt!);
  const openable = delivered
    .map((s, i) => ({ s, k: story.has(s.contact.fund.name) ? -1 : noise(i + 501), at: Date.parse(sentAt(s)) + (20 + Math.floor(noise(i + 601) * 200)) * 60_000 }))
    .filter((o) => o.at <= now - 60_000)
    .sort((a, b) => a.k - b.k)
    .slice(0, LIVE_TOTALS.opened);
  openable.forEach((o, i) => {
    events.push({ event_type: "email_opened", lead_email: o.s.contact.email, step: o.s.step, at: new Date(o.at).toISOString() });
    if (noise(i + 701) < 0.3) events.push({ event_type: "email_opened", lead_email: o.s.contact.email, step: o.s.step, at: new Date(Math.min(now - 30_000, o.at + 3 * 3600_000)).toISOString() });
  });

  // Replies: released to the client's Investor Inbox, and one out-of-office in Other Replies.
  const replyAt = (c: SimContact | undefined, d: number, at: string) => (c ? easternAt(days[Math.min(d, lastIndex)], at) : "");
  const story4 = [
    { c: dana, label: "interested", at: replyAt(dana, 2, "10:14") },
    { c: priya, label: "question", at: replyAt(priya, 4, "14:32") },
    { c: elena, label: "pass", at: replyAt(elena, 5, "11:05") },
    { c: jonas, label: "not_now", at: replyAt(jonas, 7, "16:20") },
  ].filter((r): r is { c: SimContact; label: string; at: string } => Boolean(r.c && r.at && Date.parse(r.at) <= now));
  const meetingAt = dana ? easternAt(days[Math.min(4, lastIndex)], "11:00") : null;

  const data: CampaignData = {
    clientId: CLIENT_ID,
    liveAt: easternAt(days[0], "08:30"),
    launchDay: days[0],
    paceStart: days[0],
    holds: sendDayHolds({ now, settings, sentAt: events.filter((e) => e.event_type === "email_sent").map((e) => e.at), complete: true }),
    today,
    currentWeek: campaignWeek(days[0], today),
    settings,
    pausedAt: null,
    sendStartDay: null,
    messages: contacts.map((c) => ({
      id: c.id,
      email: c.email,
      tier: c.tier,
      fund_type: c.fund.type,
      meeting_at: c === dana && meetingAt && Date.parse(meetingAt) <= now ? meetingAt : null,
      fund_name: c.fund.name,
      firm_id: c.fund.firmId,
      person_name: c.person,
      person_title: c.title,
      pushed_at: c.firstAt ? easternAt(localDate(c.firstAt, TZ), "07:00") : null,
      planned_send_day: c.firstAt ? localDate(c.firstAt, TZ) : null,
      first_sent_at: c.firstAt ?? null,
      slot: "active",
      bounce: null,
      old_emails: [],
      bounced_at: bounced.has(c.id) && c.firstAt ? new Date(Date.parse(c.firstAt) + 4 * 60_000).toISOString() : null,
      replied_at: story4.find((r) => r.c === c)?.at ?? null,
      unsubscribed_at: null,
      send_check: c.firstAt ? "pass" : null,
      send_check_at: null,
      send_check_note: null,
      replaces_message_id: null,
    })),
    events,
    instantlyReplied: story4.map((r) => r.c.email),
    replies: [
      ...story4.map((r) => ({ message_id: r.c.id, lead_email: r.c.email, at: r.at, auto: false, visibility: "released", fund_name: r.c.fund.name, label: r.label })),
      ...(ruth?.firstAt
        ? [{ message_id: ruth.id, lead_email: ruth.email, at: new Date(Date.parse(ruth.firstAt) + 2 * 60_000).toISOString(), auto: true, visibility: "other", fund_name: ruth.fund.name, label: "out_of_office" }]
        : []),
    ],
    plan: [],
    activeTotal: contacts.length,
    followups: 1,
  };
  data.plan = sendingPlan({
    total: contacts.length,
    settings,
    launchDay: days[0],
    today,
    followups: 1,
    holds: data.holds,
    tiers: [1, 2, 3, 4].map((tier) => ({ label: ["", "Core", "Sphere", "Tier 3", "Tier 4"][tier], count: contacts.filter((c) => c.tier === tier).length })),
  });

  // The Investor Inbox.
  const groupFor = (c: SimContact) => copy.groups.find((g) => g.bucket === c.fund.bucket);
  const sentEmails = (c: SimContact) => {
    const group = groupFor(c);
    if (!group) return [];
    const values = { ...sourceValues(c.fund), first_name: c.person.split(" ")[0] };
    const steps = c.followAt && (!story4.find((r) => r.c === c) || Date.parse(c.followAt) < Date.parse(story4.find((r) => r.c === c)!.at)) ? [0, 1] : [0];
    return steps.map((i) => renderEmail(group.emails[i], values, i === 0 ? copy.opt_out_line : ""));
  };
  const TEXT: Record<string, { status: ClientReply["status"]; body: string; recommendation: string; suggested: string; fund: string; contact: string }> = {
    [STORY_PEOPLE.dana.name]: {
      status: "meeting",
      body: "Hi Maya,\n\nThanks for reaching out. We know the forwarder space well from our work with Routewise and I'd like to learn more. Could you do a call next week? Tuesday or Thursday afternoon works on my side.\n\nBest,\nDana",
      recommendation: "A warm reply from a partner who knows the market. Book the call this week and send the deck ahead of it.",
      suggested: "Hi Dana,\n\nThank you. Thursday at 2pm Eastern works well; I'll send an invite with the deck attached.\n\nBest,\nMaya",
      fund: "Seed and Series A fund focused on logistics and supply chain software. Backed Routewise. Writes first checks of $1M to $3M.",
      contact: "Partner since 2019, previously ran product at a freight brokerage. Sits on four logistics boards.",
    },
    [STORY_PEOPLE.priya.name]: {
      status: "new",
      body: "Hi Maya,\n\nInteresting. Before we go further: how do you see yourselves against Cargolane? We're investors there, so I want to make sure there's no conflict.\n\nPriya",
      recommendation: "A fair question, and a door left open. Answer the conflict point directly: Cargolane sells to shippers, Lumen Freight to forwarders.",
      suggested: "Hi Priya,\n\nGood question. Cargolane serves shippers booking freight; we serve the forwarders who move it for them, and several of our customers use both. Happy to walk you through it on a short call.\n\nMaya",
      fund: "Early-stage fund investing in supply chain and industrial software. Investor in Cargolane.",
      contact: "Principal who leads the fund's supply chain work.",
    },
    [STORY_PEOPLE.elena.name]: {
      status: "closed",
      body: "Hi Maya,\n\nThanks for thinking of us. We have a conflict with an existing portfolio company, so we'll pass, but good luck with the round.\n\nElena",
      recommendation: "A clear pass because of a portfolio conflict. Thank her briefly; nothing more is needed.",
      suggested: "Hi Elena,\n\nUnderstood, and thank you for the quick answer. Good luck to the team at Dockline.\n\nMaya",
      fund: "Seed fund investing in European logistics. Backed Dockline and Palletgrid.",
      contact: "Partner based in Amsterdam.",
    },
    [STORY_PEOPLE.jonas.name]: {
      status: "replied",
      body: "Hi Maya,\n\nThe traction is impressive. We're focused on closing our current fund for the next two months; could you check back with me in the spring?\n\nJonas",
      recommendation: "Interested, but not now. Reply to keep the door open and set a reminder to write again in the spring with new numbers.",
      suggested: "Hi Jonas,\n\nThank you, I will. I'll write again in the spring with an update.\n\nMaya",
      fund: "Pre-Seed and Seed fund in the United States and Nordics, investing in logistics and mobility.",
      contact: "General partner who led the fund's last three logistics deals.",
    },
  };
  const inbox: ClientReply[] = story4
    .map((r) => {
      const t = TEXT[r.c.person];
      const sentList = sentEmails(r.c);
      return {
        id: `reply-${r.c.id}`,
        firm_id: r.c.fund.firmId,
        label_key: r.label,
        status_at: t.status === "new" ? null : r.at,
        investor: r.c.person,
        fund: r.c.fund.name,
        email: r.c.email,
        answered_for: "",
        subject: `Re: ${sentList[0]?.subject ?? ""}`,
        preview: t.body.replace(/\s+/g, " ").slice(0, 120),
        body: t.body,
        received_at: r.at,
        unread: t.status === "new",
        label: replyLabelText(r.label),
        status: t.status,
        recommendation: t.recommendation,
        suggested_reply: t.suggested,
        fund_brief: t.fund,
        contact_brief: t.contact,
        sent: sentList,
        sent_at: r.c.firstAt ?? null,
      };
    })
    .sort((a, b) => b.received_at.localeCompare(a.received_at));
  const other: ClientReply[] = data.replies
    .filter((r) => r.visibility === "other")
    .map((r) => ({
      id: `reply-${r.message_id}`,
      firm_id: "",
      label_key: r.label,
      status_at: null,
      investor: ruth?.person ?? "",
      fund: r.fund_name,
      email: r.lead_email,
      answered_for: "",
      subject: "Automatic reply: Out of office",
      preview: "I'm out of the office until next Monday, with limited access to email.",
      body: "I'm out of the office until next Monday, with limited access to email. I'll reply when I'm back.",
      received_at: r.at,
      unread: false,
      label: replyLabelText(r.label),
      status: "new",
      recommendation: "",
      suggested_reply: "",
      fund_brief: "",
      contact_brief: "",
      sent: [],
      sent_at: null,
    }));

  // The Engagement Tracker: each fund's stage, as the real page works it out.
  const tracker: ClientFund[] = [];
  const firms = new Map<string, SimContact[]>();
  for (const c of contacts) firms.set(c.fund.firmId, [...(firms.get(c.fund.firmId) ?? []), c]);
  const opened = new Set(events.filter((e) => e.event_type === "email_opened").map((e) => e.lead_email));
  firms.forEach((rows, firmId) => {
    const delivery = rows.map((c) => ({
      firm_id: firmId,
      fund_name: c.fund.name,
      pushed_at: c.firstAt ?? null,
      sent_at: c.firstAt ?? null,
      opened_at: opened.has(c.email) ? (c.firstAt ?? null) : null,
      meeting_at: data.messages.find((m) => m.id === c.id)?.meeting_at ?? null,
      bounced_at: null,
    }));
    const released = story4.filter((r) => r.c.fund.firmId === firmId).map((r) => ({ firm_id: firmId, label: r.label }));
    const stage = fundStage(delivery, released);
    if (!stage) return;
    const contacted = rows.filter((c) => c.firstAt).length || rows.length;
    tracker.push({
      firm_id: firmId,
      fund: rows[0].fund.name,
      contacts: `${contacted} investor${contacted === 1 ? "" : "s"} contacted`,
      tier: rows[0].tier,
      stage,
      answer: Array.from(new Set(released.map((r) => replyLabelText(r.label)))).join(", "),
    });
  });

  // The next five sending days, from the same queue.
  const upcomingDays: UpcomingDay[] = [];
  const startIndex = todaySends ? lastIndex : lastIndex + 1;
  const allDays = [...days, ...futureDays];
  for (let d = startIndex; d < allDays.length && upcomingDays.length < 5; d += 1) {
    const p = planned[d];
    upcomingDays.push({ day: allDays[d], firsts: p.firsts, followups: p.followups, funds: p.funds.slice(0, 3), fundCount: p.funds.length });
  }

  const sendingNow = todaySends && minutesOf(clock) < minutesOf(settings.to);
  return { data, replies: { inbox, other }, tracker, upcoming: { days: upcomingDays, today, paused: false }, sendingNow };
}

// ---------------------------------------------------------------------------
// Go Live

export type SampleGoLive = {
  counts: { funds: number; wave1: number; wave2: number };
  plan: PlanWeek[];
  confirmation: { text: string; postalAddress: string; confirmed: null };
  consentText: string;
  paidAt: string;
};

export function sampleGoLive(now: number, matching: Pick<SampleMatching, "funds" | "planned">): SampleGoLive {
  const outreach = outreachFunds({ funds: matching.funds, planned: matching.planned });
  const contacts = outreach.reduce((sum, fund) => sum + fund.contacts, 0);
  const counts = { funds: outreach.length, wave1: outreach.length, wave2: contacts - outreach.length };
  const tiers = ["core", "sphere", "tier3", "tier4"].map((tier, i) => ({
    label: ["Core", "Sphere", "Tier 3", "Tier 4"][i],
    count: outreach.filter((fund) => fund.tier === tier).reduce((sum, fund) => sum + fund.contacts, 0),
  }));
  const plan = sendingPlan({
    total: contacts,
    settings: DEFAULT_LIVE_SETTINGS,
    launchDay: nextWeekday(addDays(localDate(now, TZ), 1)),
    today: null,
    followups: 1,
    tiers,
  });
  const text = fillLaunchConfirmation(DEFAULT_LAUNCH_CONFIRMATION, {
    company: SAMPLE_COMPANY.name,
    funds: counts.funds,
    contacts,
    inbox: SAMPLE_COMPANY.inbox,
    // The fee is the client's own: the sample never names an amount.
    monthlyFee: "the amount in the Service Order",
    planMonths: planMonthsOf(plan.length),
    earlierServiceOrder: null,
  });
  return {
    counts,
    plan,
    confirmation: { text, postalAddress: "", confirmed: null },
    consentText: `I authorize Rupert to send the investor emails I approved from ${SAMPLE_COMPANY.inbox}, in my name, and to receive the replies so he can pass on the ones that matter.`,
    paidAt: new Date(now - 2 * DAY_MS).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Everything, for one request

export type Sample = {
  now: number;
  narrative: NarrativePayload;
  matching: SampleMatching;
  copy: ReturnType<typeof sampleEmailCopy>;
  live: SampleLive;
  goLive: SampleGoLive;
};

export function buildSample(now = Date.now()): Sample {
  const matching = sampleMatching(now);
  const copy = sampleEmailCopy(matching);
  return {
    now,
    narrative: sampleNarrative(now),
    matching,
    copy,
    live: sampleLive(now, matching, copy.sourceCopy),
    goLive: sampleGoLive(now, matching),
  };
}

/** Every name the sample shows for a fund, an investor or a competitor (for the test). */
export function sampleNames(sample: Sample): string[] {
  const names = new Set<string>();
  sample.matching.funds.forEach((f) => names.add(f.name));
  for (const summary of [sample.matching.summaries.matching, sample.matching.summaries.landscape].filter((s): s is Summary => Boolean(s))) {
    for (const step of summary.steps) for (const table of step.tables) for (const row of table.rows) if (typeof row.name === "string") names.add(row.name);
  }
  COMPETITOR_NAMES.forEach((name) => names.add(name));
  Object.values(STORY_PEOPLE).forEach((p) => names.add(p.name));
  sample.live.data.messages.forEach((m) => {
    names.add(m.fund_name);
    names.add(m.person_name);
  });
  return Array.from(names);
}
