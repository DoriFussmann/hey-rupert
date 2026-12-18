// The Fund Database directory: every fund and contact of a version in a small
// form, for searching in DB Overview, and every deal read into date, amount,
// round and company. Built from the version workbook and stored beside the
// index. Pure module.

import { readDeal } from "./overview.ts";
import { RECORD_TYPE, type DbColumn, splitStored } from "./schema.ts";
import { isOverviewRow } from "./scan.ts";
import type { DbTable } from "./workbook.ts";

export const DIRECTORY_SHAPE = 1;

export type DirFirm = {
  id: string;
  name: string;
  website: string;
  type: string;
  stage: string;
  industry: string;
  vertical: string;
  geography: string;
  region: string;
  hqCity: string;
  hqCountry: string;
  source: string;
  websiteCheck: string;
  websiteCheckedOn: string;
  activity: string;
  leads: string;
  linkedin: string;
  description: string;
  chequeMin: string;
  chequeMax: string;
  deals: string;
  portfolioSectors: string;
  contacts: number;
  matchable: number;
};

export type DirContact = {
  firmId: string;
  firm: string;
  name: string;
  title: string;
  email: string;
  status: string;
  emailCheck: string;
  linkedin: string;
  city: string;
  country: string;
  source: string;
};

export type Directory = {
  shape: number;
  label: string;
  firms: DirFirm[];
  contacts: DirContact[];
};

const FIRM_FIELDS: [keyof DirFirm, DbColumn][] = [
  ["name", "Firm Name"],
  ["website", "Website"],
  ["type", "Type of Firm"],
  ["stage", "Stage"],
  ["industry", "Industry"],
  ["vertical", "Vertical"],
  ["geography", "Geography"],
  ["region", "Region"],
  ["hqCity", "HQ City"],
  ["hqCountry", "HQ Country"],
  ["websiteCheck", "Website Check"],
  ["websiteCheckedOn", "Website Checked On"],
  ["activity", "Activity Status"],
  ["leads", "Leads Rounds"],
  ["linkedin", "LinkedIn"],
  ["description", "Fund Description"],
  ["chequeMin", "Cheque Min (GBP)"],
  ["chequeMax", "Cheque Max (GBP)"],
  ["deals", "Deals"],
  ["portfolioSectors", "Portfolio Sectors"],
];

export function buildDirectory(label: string, table: DbTable): Directory {
  const at = new Map(table.header.map((name, index) => [name, index]));
  const cell = (row: string[], column: string) => {
    const index = at.get(column);
    return index === undefined ? "" : (row[index] ?? "").trim();
  };
  const recordType = at.get(RECORD_TYPE);
  const firms = new Map<string, DirFirm>();
  const fromOverview = new Set<string>();
  const contacts: DirContact[] = [];
  const firmOf = (row: string[], id: string): DirFirm => {
    const firm = {
      id,
      contacts: 0,
      matchable: 0,
      source: cell(row, "Source"),
    } as DirFirm;
    for (const [key, column] of FIRM_FIELDS) (firm as Record<string, unknown>)[key] = cell(row, column);
    return firm;
  };
  table.rows.forEach((row, position) => {
    const id = cell(row, "FirmID") || `row-${position}`;
    if (isOverviewRow(row, recordType)) {
      const firm = firmOf(row, id);
      const before = firms.get(id);
      if (before)
        Object.assign(firm, {
          contacts: before.contacts,
          matchable: before.matchable,
        });
      firms.set(id, firm);
      fromOverview.add(id);
      return;
    }
    if (!firms.has(id)) {
      const firm = firmOf(row, id);
      // A fund's source is its Overview row's; without one, the first contact's.
      firms.set(id, firm);
    }
    const firm = firms.get(id)!;
    firm.contacts += 1;
    const email = cell(row, "Work Email");
    const status = cell(row, "Contact Status");
    if (email && !status) firm.matchable += 1;
    contacts.push({
      firmId: id,
      firm: firm.name || cell(row, "Firm Name"),
      name: [cell(row, "First Name"), cell(row, "Last Name")].filter(Boolean).join(" "),
      title: cell(row, "Title"),
      email,
      status,
      emailCheck: cell(row, "Email Check"),
      linkedin: cell(row, "Contact LinkedIn"),
      city: cell(row, "City"),
      country: cell(row, "Country"),
      source: cell(row, "Source"),
    });
  });
  // Firm names on contacts come from the fund (its Overview row may come later in the file).
  for (const contact of contacts) contact.firm = firms.get(contact.firmId)?.name || contact.firm;
  return {
    shape: DIRECTORY_SHAPE,
    label,
    firms: Array.from(firms.values()),
    contacts,
  };
}

// ---------------------------------------------------------------------------
// Searching

/** Lower case, no accents, single spaces: what names are compared in. */
export function fold(text: string) {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const host = (website: string) =>
  fold(website)
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");

/** 3: starts with the query, 2: a word starts with it, 1: contains it, 0: no match. */
function score(text: string, query: string) {
  const value = fold(text);
  if (!query || !value) return 0;
  if (value.startsWith(query)) return 3;
  if (value.includes(` ${query}`) || value.includes(`-${query}`)) return 2;
  return value.includes(query) ? 1 : 0;
}

export type FirmFilters = {
  type?: string;
  stage?: string;
  industry?: string;
  geography?: string;
  hqCountry?: string;
  source?: string;
  websiteCheck?: string;
  /** "with" or "without". */
  contacts?: string;
  deals?: string;
};

export type ContactFilters = {
  /** "matchable" or "blocked". */
  status?: string;
  emailCheck?: string;
  /** "with" or "without". */
  linkedin?: string;
  type?: string;
  hqCountry?: string;
};

const listHas = (value: string, wanted: string) => splitStored(value).some((item) => item === wanted);
const firstPart = (value: string) => value.split(":")[0].trim();

function firmPasses(firm: DirFirm, filters: FirmFilters) {
  if (filters.type && firm.type !== filters.type) return false;
  if (filters.stage && !listHas(firm.stage, filters.stage)) return false;
  if (filters.industry && !listHas(firm.industry, filters.industry)) return false;
  if (filters.geography && !listHas(firm.geography, filters.geography)) return false;
  if (filters.hqCountry && firm.hqCountry !== filters.hqCountry) return false;
  if (filters.source && firm.source !== filters.source) return false;
  if (filters.websiteCheck && (firstPart(firm.websiteCheck) || "Not checked") !== filters.websiteCheck) return false;
  if (filters.contacts === "with" && firm.contacts === 0) return false;
  if (filters.contacts === "without" && firm.contacts > 0) return false;
  if (filters.deals === "with" && !firm.deals) return false;
  if (filters.deals === "without" && firm.deals) return false;
  return true;
}

export function searchFirms(directory: Directory, query: string, filters: FirmFilters, limit = 50) {
  const q = fold(query);
  const scored: { firm: DirFirm; score: number }[] = [];
  for (const firm of directory.firms) {
    if (!firmPasses(firm, filters)) continue;
    const s = q ? Math.max(score(firm.name, q) * 2, host(firm.website).startsWith(q) ? 3 : 0, score(firm.id, q)) : 1;
    if (s > 0) scored.push({ firm, score: s });
  }
  scored.sort((a, b) => b.score - a.score || b.firm.contacts - a.firm.contacts || a.firm.name.localeCompare(b.firm.name, "en"));
  return {
    total: scored.length,
    rows: scored.slice(0, limit).map((item) => item.firm),
  };
}

export function searchContacts(directory: Directory, query: string, filters: ContactFilters, limit = 50) {
  const q = fold(query);
  const firms = new Map(directory.firms.map((firm) => [firm.id, firm]));
  const scored: { contact: DirContact; score: number }[] = [];
  for (const contact of directory.contacts) {
    if (filters.status === "matchable" && (!contact.email || contact.status)) continue;
    if (filters.status === "blocked" && !contact.status) continue;
    if (filters.emailCheck && (contact.emailCheck || "Not checked") !== filters.emailCheck) continue;
    if (filters.linkedin === "with" && !contact.linkedin) continue;
    if (filters.linkedin === "without" && contact.linkedin) continue;
    const firm = firms.get(contact.firmId);
    if (filters.type && firm?.type !== filters.type) continue;
    if (filters.hqCountry && firm?.hqCountry !== filters.hqCountry) continue;
    const s = q ? Math.max(score(contact.name, q) * 2, score(contact.email, q) * 2, score(contact.firm, q), score(contact.title, q)) : 1;
    if (s > 0) scored.push({ contact, score: s });
  }
  scored.sort((a, b) => b.score - a.score || a.contact.name.localeCompare(b.contact.name, "en"));
  return {
    total: scored.length,
    rows: scored.slice(0, limit).map((item) => item.contact),
  };
}

/** Up to `limit` names that complete what is typed: funds by name, contacts by name or email. */
export function suggest(directory: Directory, kind: "firms" | "contacts", query: string, limit = 8): string[] {
  const q = fold(query);
  if (q.length < 2) return [];
  const names =
    kind === "firms" ? directory.firms.map((firm) => firm.name) : directory.contacts.flatMap((contact) => [contact.name, contact.email]);
  const seen = new Set<string>();
  const hits: { name: string; score: number }[] = [];
  for (const name of names) {
    if (!name || seen.has(name)) continue;
    const s = score(name, q);
    if (s > 0) {
      seen.add(name);
      hits.push({ name, score: s });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name, "en"));
  return hits.slice(0, limit).map((hit) => hit.name);
}

/** The values each filter offers, with how many funds or contacts have them, largest first. */
export function directoryFacets(directory: Directory) {
  const tally = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    return Array.from(counts.entries(), ([value, count]) => ({
      value,
      count,
    })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "en"));
  };
  const firms = directory.firms;
  return {
    type: tally(firms.map((firm) => firm.type)),
    stage: tally(firms.flatMap((firm) => splitStored(firm.stage))),
    industry: tally(firms.flatMap((firm) => splitStored(firm.industry))),
    geography: tally(firms.flatMap((firm) => splitStored(firm.geography))),
    hqCountry: tally(firms.map((firm) => firm.hqCountry)),
    source: tally(firms.map((firm) => firm.source)),
    websiteCheck: tally(firms.map((firm) => firstPart(firm.websiteCheck) || "Not checked")),
    emailCheck: tally(directory.contacts.map((contact) => contact.emailCheck || "Not checked")),
  };
}
export type DirectoryFacets = ReturnType<typeof directoryFacets>;

// ---------------------------------------------------------------------------
// Deals

export type Deal = {
  firmId: string;
  fund: string;
  fundType: string;
  fundHq: string;
  fundStage: string;
  company: string;
  round: string;
  /** The round as written ("Series A extension"). */
  roundText: string;
  /** yyyymm, 0 when undated; yyyy00 when only the year is known. */
  when: number;
  date: string;
  amount: string;
  currency: string;
  /** In millions of `currency`; null when not given. */
  millions: number | null;
  lead: boolean;
  followOn: boolean;
  /** Other investors in the round, as written after "[with": in the database or not. */
  with: string[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const AMOUNT = /^(~?)(C\$|A\$|\$|€|£|CHF|SEK)(\d+(?:\.\d+)?)([kmb])$/i;

/** "$4.5m" → { currency: "$", millions: 4.5 }. */
export function readAmount(text: string): { currency: string; millions: number } | null {
  const match = text.trim().match(AMOUNT);
  if (!match) return null;
  const value = Number(match[3]);
  const unit = match[4].toLowerCase();
  return {
    currency: match[2].toUpperCase(),
    millions: unit === "b" ? value * 1000 : unit === "k" ? value / 1000 : value,
  };
}

/** One entry of a Deals column: "Nov 2026, $4m Seed, Tano (lead) [with Accel / Seedcamp]". */
export function parseDeal(entry: string): Omit<Deal, "firmId" | "fund" | "fundType" | "fundHq" | "fundStage"> {
  let text = entry.trim();
  const others = text.match(/\s*\[with ([^\]]*)\]\s*$/i);
  const coInvestors = others ? others[1].split(" / ").map((name) => name.trim()).filter(Boolean) : [];
  if (others) text = text.slice(0, others.index).trim();
  const tags = text.match(/\s*\(([^()]*)\)\s*$/);
  const tagText = tags && /lead|follow-on/i.test(tags[1]) ? tags[1].toLowerCase() : "";
  if (tagText) text = text.slice(0, tags!.index).trim();
  const parts = text.split(", ");
  let when = 0;
  let date = "";
  const dateMatch = parts[0]?.match(/^(?:([A-Z][a-z]{2}) )?((?:19|20)\d\d)$/);
  if (dateMatch) {
    const month = dateMatch[1] ? MONTHS.indexOf(dateMatch[1]) + 1 : 0;
    when = Number(dateMatch[2]) * 100 + Math.max(0, month);
    date = parts.shift()!;
  }
  let amount = "";
  let roundText = "";
  // The amount and round, when the next part has a round word or an amount; the rest is the company.
  if (parts.length > 1) {
    const words = parts[0].split(" ");
    const amountWord = readAmount(words[0]) ? words.shift()! : "";
    const rest = words.join(" ");
    if (amountWord || /round|seed|series|grant|ipo|bridge|debt/i.test(rest)) {
      amount = amountWord;
      roundText = rest;
      parts.shift();
    }
  }
  const read = readAmount(amount);
  return {
    company: parts.join(", ").trim(),
    round: roundText ? readDeal(roundText).round : "Undisclosed round",
    roundText: roundText || "",
    when,
    date,
    amount,
    currency: read?.currency ?? "",
    millions: read?.millions ?? null,
    lead: /\blead\b/.test(tagText),
    followOn: /follow-on/.test(tagText),
    with: coInvestors,
  };
}

export function directoryDeals(directory: Directory): Deal[] {
  const deals: Deal[] = [];
  for (const firm of directory.firms) {
    for (const entry of splitStored(firm.deals)) {
      deals.push({
        firmId: firm.id,
        fund: firm.name,
        fundType: firm.type,
        fundHq: firm.hqCountry,
        fundStage: firm.stage,
        ...parseDeal(entry),
      });
    }
  }
  return deals.sort((a, b) => b.when - a.when || a.fund.localeCompare(b.fund, "en"));
}

/** The fund's own fields worth showing in its detail, in order. */
export const FIRM_DETAIL: [keyof DirFirm, string][] = [
  ["type", "Type"],
  ["stage", "Stage"],
  ["industry", "Industry"],
  ["vertical", "Vertical"],
  ["geography", "Geography"],
  ["region", "Region"],
  ["hqCity", "HQ City"],
  ["hqCountry", "HQ Country"],
  ["description", "Description"],
  ["leads", "Leads Rounds"],
  ["chequeMin", "Cheque Min (GBP)"],
  ["chequeMax", "Cheque Max (GBP)"],
  ["activity", "Activity"],
  ["portfolioSectors", "Portfolio Sectors"],
  ["websiteCheck", "Website Check"],
  ["websiteCheckedOn", "Website Checked On"],
  ["linkedin", "LinkedIn"],
  ["source", "Source"],
];

// ---------------------------------------------------------------------------
// Rounds: a company's round, with every fund in the database that took part.
// The same round is listed under each of its investors; here it is one row.

export type RoundInvestor = { firmId: string; fund: string; fundType: string; fundHq: string; lead: boolean; followOn: boolean };

export type DealRound = {
  key: string;
  company: string;
  round: string;
  roundText: string;
  when: number;
  date: string;
  amount: string;
  currency: string;
  millions: number | null;
  investors: RoundInvestor[];
  /** Other investors named in the round that are not among `investors` (most are not in the database). */
  others: string[];
};

const companyKey = (company: string) => fold(company).replace(/[^a-z0-9]/g, "");

/**
 * One row per company and round. Deals of one company and round in the same
 * year are one round; an undated deal joins the company's only dated round of
 * that kind, if there is just one. The round keeps the most precise date and
 * the first amount given.
 */
export function groupRounds(deals: Deal[]): DealRound[] {
  const rounds = new Map<string, DealRound>();
  const add = (key: string, deal: Deal) => {
    const round = rounds.get(key) ?? {
      key,
      company: deal.company,
      round: deal.round,
      roundText: deal.roundText,
      when: deal.when,
      date: deal.date,
      amount: deal.amount,
      currency: deal.currency,
      millions: deal.millions,
      investors: [],
      others: [],
    };
    if (deal.when % 100 > 0 && round.when % 100 === 0) Object.assign(round, { when: deal.when, date: deal.date });
    if (!round.amount && deal.amount) Object.assign(round, { amount: deal.amount, currency: deal.currency, millions: deal.millions });
    if (!round.roundText && deal.roundText) round.roundText = deal.roundText;
    const already = round.investors.find((investor) => investor.firmId === deal.firmId);
    if (already) {
      already.lead ||= deal.lead;
      already.followOn ||= deal.followOn;
    } else {
      round.investors.push({
        firmId: deal.firmId,
        fund: deal.fund,
        fundType: deal.fundType,
        fundHq: deal.fundHq,
        lead: deal.lead,
        followOn: deal.followOn,
      });
    }
    for (const name of deal.with ?? []) if (!round.others.some((other) => fold(other) === fold(name))) round.others.push(name);
    rounds.set(key, round);
  };
  // Rounds are told apart by their series letter (C, D… are one group in the charts, not here).
  const exact = (deal: Deal) => deal.roundText.match(/series ([a-k])\b/i)?.[1].toUpperCase() ?? deal.round;
  const base = (deal: Deal) => `${companyKey(deal.company)}|${exact(deal)}`;
  const years = new Map<string, Set<string>>();
  for (const deal of deals.filter((item) => item.when > 0)) {
    const key = `${base(deal)}|${Math.floor(deal.when / 100)}`;
    years.set(base(deal), (years.get(base(deal)) ?? new Set<string>()).add(key));
    add(key, deal);
  }
  for (const deal of deals.filter((item) => item.when === 0)) {
    const matches = Array.from(years.get(base(deal)) ?? []);
    add(matches.length === 1 ? matches[0] : `${base(deal)}|-`, deal);
  }
  for (const round of Array.from(rounds.values())) {
    // Leads first, then by name.
    round.investors.sort((a, b) => Number(b.lead) - Number(a.lead) || a.fund.localeCompare(b.fund, "en"));
    // A named co-investor that is one of the investors in the database is shown once, as that investor.
    const listed = round.investors.map((investor) => companyKey(investor.fund));
    round.others = round.others
      .filter((name) => !listed.some((key) => key && (key === companyKey(name) || key.startsWith(companyKey(name)) || companyKey(name).startsWith(key))))
      .sort((a, b) => a.localeCompare(b, "en"));
  }
  return Array.from(rounds.values()).sort((a, b) => b.when - a.when || a.company.localeCompare(b.company, "en"));
}
