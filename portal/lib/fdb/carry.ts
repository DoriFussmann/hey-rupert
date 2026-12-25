// Carrying what live (legacy) matching learns into the Funds Database: the
// investors it added (added_funds) and the investments it recorded
// (fund_investments) become Add a Firm and Add a Deal records. Nothing
// incomplete goes in (CEO, 24 Dec 2026): a fund needs every required field, a
// round needs its date. What is missing is looked up first; what can't be
// found is held and listed, never added. Pure: no I/O.

import { firmMissing, readAmount, readDate, CONTACT_REQUIRED } from "./flows.ts";

export type CarryKind = "firm" | "deal";
/**
 * ready: complete, can be sent. needs: something is missing and hasn't been
 * looked up yet. held: looked up (or checked) and still can't go in. staged:
 * sent to the Funds Database's staging. in_db: already there.
 */
export type CarryStatus = "ready" | "needs" | "held" | "staged" | "in_db";

export const CARRY_SOURCE = "Rupert (client matching)";

// ---------------------------------------------------------------------------
// Investors (added_funds).

export type LegacyContact = { first?: string | null; last?: string | null; title?: string | null; email?: string | null; linkedin?: string | null };
export type LegacyFund = {
  id: string;
  firmId: string;
  name: string;
  kind: "fund" | "angel";
  website: string | null;
  description: string | null;
  hqCity: string | null;
  hqCountry: string | null;
  foundedYear: number | null;
  firmType: string | null;
  stages: string[];
  geographies: string[];
  industries: string[];
  verticals: string[];
  financing: string[];
  contacts: LegacyContact[];
  notes: string | null;
};

export type FirmRecord = {
  firmId: string;
  kind: "fund" | "angel";
  /** Workbook headers → values, as Add a Firm takes them. */
  fields: Record<string, string>;
  contacts: Record<string, string>[];
  /** People left out, with why (no email, no title…). */
  contactsLeftOut: string[];
};

/** Live matching's firm types in the Funds Database's spelling. */
const FIRM_TYPE: Record<string, string> = {
  "venture capital firm": "Venture Capital Investment Firm",
  "private equity firm": "Private Equity Investment Firm",
  "family office": "Family Investment Office",
  "angel group": "Angel Investor Group",
};

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/**
 * A list field in the database's spelling: each label through `spell` (which
 * returns "" for a value the database's list doesn't have), joined with "; ".
 */
function listField(labels: string[], spell: (label: string) => string): string {
  return Array.from(new Set(labels.map((label) => spell(text(label))).flatMap((value) => value.split(";").map((part) => part.trim())).filter(Boolean))).join("; ");
}

/**
 * An approved added investor as an Add a Firm record. `spell(header, label)`
 * brings one label to the database's spelling for that column ("" when the
 * database doesn't have it); `site` keeps only a website that is the firm's own.
 */
export function firmRecord(fund: LegacyFund, spell: (header: string, label: string) => string, site: (url: string) => string = (url) => url): FirmRecord {
  const fields: Record<string, string> = {};
  const set = (header: string, value: string) => {
    if (value) fields[header] = value;
  };
  set("Firm Name", text(fund.name));
  set("Website", site(text(fund.website)));
  set("Type of Firm", fund.kind === "angel" ? "Individual Angel" : (FIRM_TYPE[text(fund.firmType).toLowerCase()] ?? spell("Type of Firm", text(fund.firmType))));
  set("Stage", listField(fund.stages ?? [], (label) => spell("Stage", label)));
  set("Financing", listField(fund.financing ?? [], (label) => spell("Financing", label)));
  set("Geography", listField(fund.geographies ?? [], (label) => spell("Geography", label)));
  set("Industry (self-declared)", listField(fund.industries ?? [], (label) => spell("Industry (self-declared)", label)));
  set("Vertical (self-declared)", listField(fund.verticals ?? [], (label) => spell("Vertical (self-declared)", label)));
  set("HQ City", text(fund.hqCity));
  set("HQ Country", text(fund.hqCountry));
  if (fund.foundedYear && fund.foundedYear > 1800 && fund.foundedYear < 2100) set("Year Founded", String(fund.foundedYear));
  set("Fund Description", text(fund.description).slice(0, 1000));
  set("Notes", text(fund.notes).slice(0, 2000));

  const contacts: Record<string, string>[] = [];
  const contactsLeftOut: string[] = [];
  const seen = new Set<string>();
  for (const person of fund.contacts ?? []) {
    const record: Record<string, string> = {
      "First Name": text(person.first),
      "Last Name": text(person.last),
      Title: text(person.title),
      "Work Email": text(person.email).toLowerCase(),
      "Contact LinkedIn": /^https?:\/\/([a-z]+\.)?linkedin\.com\/in\//i.test(text(person.linkedin)) ? text(person.linkedin) : "",
    };
    const who = [record["First Name"], record["Last Name"]].filter(Boolean).join(" ") || record["Work Email"] || "a person";
    const gaps = CONTACT_REQUIRED.filter((header) => !record[header]);
    if (gaps.length) contactsLeftOut.push(`${who}: no ${gaps.join(", ")}`);
    else if (!EMAIL.test(record["Work Email"])) contactsLeftOut.push(`${who}: the email doesn't look like an address`);
    else if (seen.has(record["Work Email"])) contactsLeftOut.push(`${who}: same email twice`);
    else {
      seen.add(record["Work Email"]);
      contacts.push(Object.fromEntries(Object.entries(record).filter(([, value]) => value)));
    }
  }
  return { firmId: fund.firmId, kind: fund.kind, fields, contacts, contactsLeftOut };
}

/** The record's fields with what was looked up filling its empty ones only. */
export function withFound(fields: Record<string, string>, found: Record<string, string> | null | undefined): Record<string, string> {
  const out = { ...fields };
  for (const [header, value] of Object.entries(found ?? {})) if (!out[header] && text(value)) out[header] = text(value);
  return out;
}

/** Required firm fields still empty, once what was looked up is counted. */
export function firmGaps(record: FirmRecord, found?: Record<string, string> | null): string[] {
  return firmMissing(withFound(record.fields, found));
}

// ---------------------------------------------------------------------------
// Rounds (fund_investments). Live matching writes a round as free text, one
// row per investor: "$17M Series A (lead); also Series B", "€14M Series A (Oct
// 2025)", "$5M Seed (2025) and $41M Series A".

export type RoundMention = {
  /** The round's type in the database's spelling ("Series A", "Pre-Seed"); null when the text names none. */
  type: string | null;
  amount: string | null;
  currency: string | null;
  /** "2025", "2025-10": only what the text says. */
  date: string | null;
  /** The text marks this investor as the lead (or co-lead) of this round. */
  lead: boolean;
  text: string;
};

const CURRENCY: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The round type a piece of text names, in the database's spelling. */
export function roundTypeOf(raw: string): string | null {
  const value = raw.toLowerCase();
  const series = value.match(/\b(pre-?\s?)?series\s+([a-k])\b(\s+extension)?/);
  if (series) return `${series[1] ? "Pre-" : ""}Series ${series[2].toUpperCase()}${series[3] ? " extension" : ""}`;
  if (/\bpre-?\s?seed\b/.test(value)) return "Pre-Seed";
  if (/\bseed\s?\+/.test(value)) return "Seed+";
  if (/\bseed\b/.test(value)) return /\bseed\s+extension\b/.test(value) ? "Seed extension" : "Seed";
  if (/\bearly round\b/.test(value)) return "Early round";
  if (/\bgrowth round\b/.test(value)) return "Growth round";
  if (/\bstrategic round\b/.test(value)) return "Strategic round";
  if (/\bdebt\b/.test(value)) return "Debt round";
  return null;
}

/** "Oct 2025" → "2025-10"; "2023" → "2023"; anything else → null. Years 1990 to next year only. */
export function dateHint(raw: string, thisYear = new Date().getUTCFullYear()): string | null {
  const year = raw.match(/\b(19[9]\d|20\d{2})\b/);
  if (!year || Number(year[1]) > thisYear + 1) return null;
  const before = raw.slice(0, year.index).toLowerCase().match(/([a-z]{3,9})\.?,?\s*$/);
  const month = before ? MONTHS.indexOf(before[1].slice(0, 3)) : -1;
  return month >= 0 ? `${year[1]}-${String(month + 1).padStart(2, "0")}` : year[1];
}

/** The rounds one investor's text names. */
export function parseRoundText(raw: string, thisYear?: number): RoundMention[] {
  const pieces = text(raw)
    .split(/;|\s+and\s+(?=(?:[$€£]\s?\d|pre-?\s?seed|seed|series|early|growth))/i)
    .map((piece) => piece.replace(/^\s*also\s+/i, "").trim())
    .filter(Boolean);
  return pieces.map((piece) => {
    const notes = Array.from(piece.matchAll(/\(([^)]*)\)/g)).map((match) => match[1]);
    const bare = piece.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    const money = bare.match(/^([$€£])\s?(\d+(?:\.\d+)?)\s?(k|m|bn|b)?\b/i);
    const amount = money ? readAmount(`${money[2]}${money[3] ?? ""}`) : null;
    const date = notes.map((note) => dateHint(note, thisYear)).find(Boolean) ?? null;
    return {
      type: roundTypeOf(bare),
      amount,
      currency: amount && money ? CURRENCY[money[1]] : null,
      date,
      lead: notes.some((note) => /\b(co-?)?lead\b/i.test(note)),
      text: piece,
    };
  });
}

export type LegacyInvestment = {
  firmId: string;
  investorName: string;
  company: string;
  companyKey: string | null;
  companyWebsite: string | null;
  companySectors: string[];
  round: string | null;
  lead: boolean | null;
  sourceUrl: string | null;
  coInvestors: string[];
};

export type DealInvestorRecord = { name: string; firmId: string | null; lead: boolean };
export type DealRecord = {
  /** Stable per client, company, round type and amount. */
  key: string;
  company: string;
  website: string | null;
  /** Live matching's sector labels for the company (the database's vertical is matched from them). */
  sectors: string[];
  roundType: string;
  amount: string | null;
  currency: string | null;
  /** From the legacy text only ("2025", "2025-10"); null when it gives none. */
  date: string | null;
  investors: DealInvestorRecord[];
  sources: string[];
  texts: string[];
  notes: string[];
};
export type UnreadInvestment = { investor: string; company: string; round: string; why: string };

const keyOf = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
const precisionRank = (date: string | null) => (!date ? 0 : date.length >= 10 ? 3 : date.length >= 7 ? 2 : 1);

/**
 * Live matching's investment rows as deals: one per company, round type and
 * amount, with every investor found in it. A row naming several rounds puts
 * its investor in each. A lead flag counts for a round only when the text
 * marks it or the row names a single round. Rows whose text names no round
 * type are returned in `unread` (never guessed).
 */
export function dealsFrom(rows: LegacyInvestment[], clientId: string, thisYear?: number): { deals: DealRecord[]; unread: UnreadInvestment[] } {
  type Mention = RoundMention & { row: LegacyInvestment; single: boolean };
  const byCompany = new Map<string, { name: string; website: string | null; sectors: string[]; mentions: Mention[] }>();
  const unread: UnreadInvestment[] = [];
  for (const row of rows) {
    const company = text(row.company);
    if (!company || !text(row.firmId)) continue;
    const mentions = parseRoundText(row.round ?? "", thisYear);
    if (!mentions.length) {
      unread.push({ investor: row.investorName, company, round: "", why: "No round recorded" });
      continue;
    }
    const key = keyOf(row.companyKey || company);
    const entry = byCompany.get(key) ?? { name: company, website: null, sectors: [], mentions: [] };
    entry.website = entry.website ?? (text(row.companyWebsite) || null);
    for (const sector of row.companySectors ?? []) if (text(sector) && !entry.sectors.includes(text(sector))) entry.sectors.push(text(sector));
    for (const mention of mentions) {
      if (!mention.type) unread.push({ investor: row.investorName, company, round: mention.text, why: "The round's type couldn't be read" });
      else entry.mentions.push({ ...mention, row, single: mentions.length === 1 });
    }
    byCompany.set(key, entry);
  }

  const deals: DealRecord[] = [];
  for (const [companyKey, entry] of Array.from(byCompany.entries())) {
    const byType = new Map<string, Mention[]>();
    for (const mention of entry.mentions) byType.set(mention.type!, [...(byType.get(mention.type!) ?? []), mention]);
    for (const [type, mentions] of Array.from(byType.entries())) {
      const amounts = Array.from(new Set(mentions.filter((mention) => mention.amount).map((mention) => `${mention.currency}|${mention.amount}`)));
      // One amount (or none): one round. Several: one round per amount; a mention with no amount can't be placed.
      const groups: { amount: string | null; currency: string | null; mentions: Mention[] }[] =
        amounts.length <= 1
          ? [{ amount: amounts[0]?.split("|")[1] ?? null, currency: amounts[0]?.split("|")[0] ?? null, mentions }]
          : amounts.map((pair) => ({ amount: pair.split("|")[1], currency: pair.split("|")[0], mentions: mentions.filter((mention) => `${mention.currency}|${mention.amount}` === pair) }));
      if (amounts.length > 1) {
        for (const mention of mentions.filter((item) => !item.amount)) {
          unread.push({ investor: mention.row.investorName, company: entry.name, round: mention.text, why: `${entry.name} has ${amounts.length} ${type} rounds and this one gives no amount` });
        }
      }
      for (const group of groups) {
        const notes: string[] = [];
        const hints = Array.from(new Set(group.mentions.map((mention) => mention.date).filter((date): date is string => !!date)));
        const years = new Set(hints.map((hint) => hint.slice(0, 4)));
        let date: string | null = null;
        if (years.size === 1) date = hints.sort((a, b) => precisionRank(b) - precisionRank(a))[0];
        else if (years.size > 1) notes.push(`The recorded text gives different years (${Array.from(years).sort().join(", ")}): the date is looked up.`);
        const investors = new Map<string, DealInvestorRecord>();
        const named = new Set<string>();
        for (const mention of group.mentions) {
          const lead = mention.lead || (mention.single && mention.row.lead === true);
          const current = investors.get(mention.row.firmId);
          investors.set(mention.row.firmId, { name: text(mention.row.investorName), firmId: mention.row.firmId, lead: (current?.lead ?? false) || lead });
          named.add(keyOf(mention.row.investorName));
          if (!mention.single && mention.row.lead === true && !mention.lead) {
            notes.push(`${mention.row.investorName}: marked lead on a row naming several rounds; not counted as this round's lead.`);
          }
        }
        // Others the research found in the same round: by name, only from rows naming this round alone.
        const others = new Map<string, DealInvestorRecord>();
        for (const mention of group.mentions.filter((item) => item.single)) {
          for (const name of mention.row.coInvestors ?? []) {
            const clean = text(name);
            if (clean && !named.has(keyOf(clean)) && !others.has(keyOf(clean))) others.set(keyOf(clean), { name: clean, firmId: null, lead: false });
          }
        }
        deals.push({
          key: [clientId, companyKey, keyOf(type), group.amount ? `${group.currency}${group.amount}` : ""].join("|"),
          company: entry.name,
          website: entry.website,
          sectors: entry.sectors,
          roundType: type,
          amount: group.amount,
          currency: group.currency,
          date,
          investors: [...Array.from(investors.values()), ...Array.from(others.values())],
          sources: Array.from(new Set(group.mentions.map((mention) => text(mention.row.sourceUrl)).filter(Boolean))),
          texts: Array.from(new Set(group.mentions.map((mention) => mention.text))),
          notes: Array.from(new Set(notes)),
        });
      }
    }
  }
  return { deals, unread };
}

export type DealFound = { date?: string; amount?: string; currency?: string; vertical?: string; source?: string };

/** The date a round goes in with: the looked-up one when it is at least as exact as the recorded text's, else the text's. */
export function dealDate(record: DealRecord, found?: DealFound | null): string | null {
  const looked = found?.date && readDate(found.date).date ? found.date : null;
  return precisionRank(looked) >= precisionRank(record.date) && looked ? looked : record.date ?? looked;
}

/**
 * Whether a looked-up date can be trusted for this round: a real date, not in
 * the future, and in the year the recorded text gives (±1) when it gives one.
 */
export function dateAccepted(record: DealRecord, date: string | null | undefined, today = new Date().toISOString().slice(0, 10)): { ok: boolean; why?: string } {
  const read = readDate(date);
  if (!read.date) return { ok: false, why: "no date found" };
  if (read.date > today) return { ok: false, why: `the date found (${date}) is in the future` };
  if (Number(read.date.slice(0, 4)) < 1990) return { ok: false, why: `the date found (${date}) is too old to be right` };
  if (record.date && Math.abs(Number(read.date.slice(0, 4)) - Number(record.date.slice(0, 4))) > 1) {
    return { ok: false, why: `the date found (${date}) doesn't fit the year recorded (${record.date.slice(0, 4)})` };
  }
  return { ok: true };
}

/**
 * What a round still needs before it can go in: its date, and for a company
 * new to the database, a vertical from the list.
 */
export function dealGaps(record: DealRecord, state: { companyKnown: boolean; vertical: string | null }, found?: DealFound | null): string[] {
  const gaps: string[] = [];
  if (!dealDate(record, found)) gaps.push("Date");
  if (!state.companyKnown && !state.vertical && !found?.vertical) gaps.push("Company Vertical");
  return gaps;
}

/** "techcrunch.com/2022/03/02/conn…" for a Source cell. */
export function shortUrl(url: string, max = 70): string {
  return url.replace(/^[a-z]+:\/\//i, "").replace(/^www\./, "").replace(/[?#].*$/, "").replace(/\/$/, "").slice(0, max);
}
