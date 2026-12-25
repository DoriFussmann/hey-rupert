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
 * sent to the Funds Database's staging. in_db: already there (published).
 * sending: claimed by a Send that is running.
 */
export type CarryStatus = "ready" | "needs" | "held" | "sending" | "staged" | "in_db";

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
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** Below this a figure isn't a funding round's size: it is a misread, never stored. */
const MIN_ROUND = 10_000;
const SCALE: Record<string, string> = { k: "k", thousand: "k", m: "m", mn: "m", mm: "m", million: "m", b: "bn", bn: "bn", billion: "bn" };

/**
 * The round type a text names, in the database's spelling; null unless the
 * whole text is one round type ("Series A", "seed round", "Pre-Series A").
 * Anything more ("Seed / Series A", "Series A and B") names no single round.
 */
export function roundTypeOf(raw: string): string | null {
  const value = raw.toLowerCase().replace(/\s+/g, " ").trim().replace(/ round$/, "");
  const series = value.match(/^(pre-? ?)?series ([a-k])( extension)?$/);
  if (series) return `${series[1] ? "Pre-" : ""}Series ${series[2].toUpperCase()}${series[3] ? " extension" : ""}`;
  if (/^pre-? ?seed$/.test(value)) return "Pre-Seed";
  if (/^seed ?\+$/.test(value)) return "Seed+";
  if (value === "seed extension") return "Seed extension";
  if (value === "seed") return "Seed";
  if (value === "early") return "Early round";
  if (value === "growth") return "Growth round";
  if (value === "strategic") return "Strategic round";
  if (value === "debt") return "Debt round";
  return null;
}

/**
 * A date a note states and nothing else: "2023" → "2023", "Oct 2025" or
 * "October 2025" → "2025-10". Any other wording ("founded 2019", "expected
 * 2027", "2021-2023", a name before the year) is not a date. Never in the future.
 */
export function dateHint(raw: string, today = new Date().toISOString().slice(0, 10)): string | null {
  const value = raw.toLowerCase().replace(/\s+/g, " ").trim();
  const match = value.match(/^(?:([a-z]{3,9})\.? )?((?:199|20\d)\d)$/);
  if (!match) return null;
  let date = match[2];
  if (match[1]) {
    const month = MONTHS.findIndex((name) => name === match[1] || name.slice(0, 3) === match[1] || (name === "september" && match[1] === "sept"));
    if (month < 0) return null;
    date = `${match[2]}-${String(month + 1).padStart(2, "0")}`;
  }
  return date > today.slice(0, date.length) ? null : date;
}

/**
 * The rounds one investor's text names. A piece is read only when it is an
 * optional amount and exactly one round type, with notes in brackets; a piece
 * saying anything else comes back with type null (it is held, never guessed).
 * A lead counts only from a note that says just "lead" or "co-lead"; a date
 * only from a note (or a comma-separated part of one) that is just a date.
 */
export function parseRoundText(raw: string, today?: string): RoundMention[] {
  const pieces = text(raw)
    .split(/;|\s+and\s+(?=(?:[$€£]\s?\d|pre-?\s?seed|seed|series\s+[a-k]\b|early|growth))/i)
    .map((piece) => piece.replace(/^\s*also\s+/i, "").trim())
    .filter(Boolean);
  return pieces.map((piece) => {
    const parts = Array.from(piece.matchAll(/\(([^)]*)\)/g)).flatMap((match) => match[1].split(",").map((part) => part.trim()).filter(Boolean));
    const bare = piece.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    const money = bare.match(/^([$€£]) ?(\d+(?:\.\d+)?) ?(k|thousand|mn|mm|million|m|bn|billion|b)?(?= |$)/i);
    const amount = money ? readAmount(`${money[2]}${money[3] ? SCALE[money[3].toLowerCase()] : ""}`) : null;
    // What is left after the amount must be the round type and nothing else; a second amount anywhere means two rounds.
    const rest = (money ? bare.slice(money[0].length) : bare).trim();
    // "$5 Seed": an amount too small to be a round is a text this reader doesn't understand.
    const tiny = !!amount && Number(amount) < MIN_ROUND;
    const dates = Array.from(new Set(parts.map((part) => dateHint(part, today)).filter((date): date is string => !!date)));
    // Two dates in one piece ("Seed (2021, 2024)") may be two rounds: not read.
    const type = tiny || dates.length > 1 || /[$€£]\s?\d/.test(rest) ? null : roundTypeOf(rest);
    return {
      type,
      amount: type ? amount : null,
      currency: type && amount && money ? CURRENCY[money[1]] : null,
      date: dates.length === 1 ? dates[0] : null,
      lead: parts.some((part) => /^(co-?)?(lead|led)$/i.test(part)),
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
export function dealsFrom(rows: LegacyInvestment[], clientId: string, today?: string): { deals: DealRecord[]; unread: UnreadInvestment[] } {
  type Mention = RoundMention & { row: LegacyInvestment; single: boolean };
  const byCompany = new Map<string, { name: string; website: string | null; sectors: string[]; mentions: Mention[] }>();
  const unread: UnreadInvestment[] = [];
  for (const row of rows) {
    const company = text(row.company);
    if (!company || !text(row.firmId)) continue;
    const mentions = parseRoundText(row.round ?? "", today);
    if (!mentions.length) {
      unread.push({ investor: row.investorName, company, round: "", why: "No round recorded" });
      continue;
    }
    const key = keyOf(row.companyKey || company);
    const entry = byCompany.get(key) ?? { name: company, website: null, sectors: [], mentions: [] };
    entry.website = entry.website ?? (text(row.companyWebsite) || null);
    for (const sector of row.companySectors ?? []) if (text(sector) && !entry.sectors.includes(text(sector))) entry.sectors.push(text(sector));
    for (const mention of mentions) {
      if (!mention.type) unread.push({ investor: row.investorName, company, round: mention.text, why: "The text doesn't read as one round (an amount and a round type)" });
      else entry.mentions.push({ ...mention, row, single: mentions.length === 1 });
    }
    byCompany.set(key, entry);
  }

  const deals: DealRecord[] = [];
  for (const [companyKey, entry] of Array.from(byCompany.entries())) {
    const byType = new Map<string, Mention[]>();
    for (const mention of entry.mentions) byType.set(mention.type!, [...(byType.get(mention.type!) ?? []), mention]);
    for (const [type, mentions] of Array.from(byType.entries())) {
      const amountKey = (mention: Mention) => `${mention.currency}|${mention.amount}`;
      const amounts = Array.from(new Set(mentions.filter((mention) => mention.amount).map(amountKey)));
      let groups: { amount: string | null; currency: string | null; mentions: Mention[] }[];
      if (amounts.length <= 1) {
        groups = [{ amount: amounts[0]?.split("|")[1] ?? null, currency: amounts[0]?.split("|")[0] ?? null, mentions }];
      } else {
        // Several amounts for one round type: two rounds, or one round reported two ways. They are told
        // apart only when every amount carries its own year; otherwise a person decides.
        const yearsOf = (pair: string) => new Set(mentions.filter((mention) => amountKey(mention) === pair && mention.date).map((mention) => mention.date!.slice(0, 4)));
        const years = amounts.map((pair) => yearsOf(pair));
        const apart = years.every((set) => set.size === 1) && new Set(years.map((set) => Array.from(set)[0])).size === amounts.length;
        if (!apart) {
          for (const mention of mentions) {
            unread.push({ investor: mention.row.investorName, company: entry.name, round: mention.text, why: `${entry.name} has ${amounts.length} different ${type} amounts on record and they can't be told apart: check whether it is one round or several` });
          }
          continue;
        }
        groups = amounts.map((pair) => ({ amount: pair.split("|")[1], currency: pair.split("|")[0], mentions: mentions.filter((mention) => amountKey(mention) === pair) }));
        for (const mention of mentions.filter((item) => !item.amount)) {
          unread.push({ investor: mention.row.investorName, company: entry.name, round: mention.text, why: `${entry.name} has ${amounts.length} ${type} rounds and this one gives no amount` });
        }
      }
      for (const group of groups) {
        const notes: string[] = [];
        // The date the text gives: the most exact one, when every mention agrees with it. Mentions that
        // disagree may be two rounds of one type (live matching doesn't tell them apart): a person decides.
        const hints = Array.from(new Set(group.mentions.map((mention) => mention.date).filter((date): date is string => !!date))).sort((a, b) => b.length - a.length);
        if (hints.length && !hints.every((hint) => hints[0].startsWith(hint))) {
          for (const mention of group.mentions) {
            unread.push({ investor: mention.row.investorName, company: entry.name, round: mention.text, why: `${entry.name}'s ${type} mentions give different dates (${[...hints].sort().join(", ")}): check whether it is one round or several` });
          }
          continue;
        }
        const date: string | null = hints[0] ?? null;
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
        // Others the research found in the same round, by name. Live matching lists them per round TYPE, so
        // they are taken only when the company has one round of this type, from rows naming this round alone.
        const others = new Map<string, DealInvestorRecord>();
        if (groups.length === 1) {
          for (const mention of group.mentions.filter((item) => item.single)) {
            for (const name of mention.row.coInvestors ?? []) {
              const clean = text(name);
              if (clean && !named.has(keyOf(clean)) && !others.has(keyOf(clean))) others.set(keyOf(clean), { name: clean, firmId: null, lead: false });
            }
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

/**
 * The date a round goes in with: the looked-up one when it still fits the
 * record (checked again every time, since the record can change after the
 * lookup) and is at least as exact as the recorded text's, else the text's.
 */
export function dealDate(record: DealRecord, found?: DealFound | null, today?: string): string | null {
  const looked = found?.date && dateAccepted(record, found.date, today).ok ? found.date : null;
  return looked && precisionRank(looked) >= precisionRank(record.date) ? looked : record.date ?? looked;
}

/**
 * Whether a looked-up date can be trusted for this round: a real date, not in
 * the future, and inside what the recorded text says when it gives a date (the
 * same year; the same month when the text names one).
 */
export function dateAccepted(record: DealRecord, date: string | null | undefined, today = new Date().toISOString().slice(0, 10)): { ok: boolean; why?: string } {
  const read = readDate(date);
  if (!read.date) return { ok: false, why: "no date found" };
  if (read.date > today) return { ok: false, why: `the date found (${date}) is in the future` };
  if (Number(read.date.slice(0, 4)) < 1990) return { ok: false, why: `the date found (${date}) is too old to be right` };
  if (record.date && !read.date.startsWith(record.date.slice(0, Math.min(record.date.length, String(date).length)))) {
    return { ok: false, why: `the date found (${date}) doesn't fit the date recorded (${record.date})` };
  }
  return { ok: true };
}

export type DealLookup = { searched: boolean; roundType?: string | null; date?: string | null; amount?: string | null; currency?: string | null; vertical?: string | null };

/**
 * What may be taken from a lookup of a round. Nothing unless the web was
 * searched and the round found is plainly this one: it states the same round
 * type, and the same size when both give one (within a quarter, compared in
 * GBP at the database's rates when the currencies differ; no rate, no match).
 */
export function judgeDealLookup(
  record: DealRecord,
  answer: DealLookup,
  fx: Record<string, number>,
  today?: string,
): { ok: true; date: string; amount: string | null; currency: string | null } | { ok: false; why: string } {
  if (!answer.searched) return { ok: false, why: "the lookup didn't search the web" };
  const type = answer.roundType ? roundTypeOf(answer.roundType) : null;
  if (!type) return { ok: false, why: answer.roundType ? `the round found is a “${answer.roundType}”, which can't be matched to this ${record.roundType}` : "the lookup didn't say which round it found" };
  if (type !== record.roundType) return { ok: false, why: `the lookup found a ${type} round, not this ${record.roundType}` };
  const theirs = readAmount(answer.amount);
  const currency = text(answer.currency).toUpperCase() || null;
  if (record.amount && theirs) {
    const mine = record.currency === currency ? Number(record.amount) : record.currency && fx[record.currency] ? Number(record.amount) * fx[record.currency] : null;
    const found = record.currency === currency ? Number(theirs) : currency && fx[currency] ? Number(theirs) * fx[currency] : null;
    if (mine === null || found === null) return { ok: false, why: `the round found is in ${currency ?? "an unnamed currency"} and can't be compared with the ${record.currency} on record` };
    if (Math.abs(found - mine) > 0.25 * mine) return { ok: false, why: `the round found is ${currency} ${Number(theirs).toLocaleString("en-GB")}, not the ${record.currency} ${Number(record.amount).toLocaleString("en-GB")} on record` };
  }
  const accepted = dateAccepted(record, answer.date, today);
  if (!accepted.ok) return { ok: false, why: accepted.why ?? "no date found" };
  // A round on record with no amount takes the one found, when it is a plausible round size in a currency the database has a rate for.
  const adopt = !record.amount && !!theirs && Number(theirs) >= MIN_ROUND && !!currency && currency in fx;
  return { ok: true, date: String(answer.date), amount: adopt ? theirs : null, currency: adopt ? currency : null };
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
