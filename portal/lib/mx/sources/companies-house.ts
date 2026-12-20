// UK Companies House: board seats at UK direct competitors (step 5). Pure
// module. The register lists every company's officers; a fund partner who is
// a current director of a direct competitor holds a board seat there. Free,
// with a free API key (rate-limited: 600 requests per 5 minutes).

import { matchBoardSeats, sameCompany, type BoardSeat, type ContactRef, type RelatedPerson } from "./formd.ts";

export const CH_API = "https://api.company-information.service.gov.uk";

export type ChCompany = { number: string; name: string; status: string };

export function readCompanySearch(json: unknown): ChCompany[] {
  const items = ((json as { items?: unknown[] })?.items ?? []) as Record<string, unknown>[];
  return items
    .map((i) => ({ number: String(i.company_number ?? ""), name: String(i.title ?? ""), status: String(i.company_status ?? "") }))
    .filter((c) => c.number && c.name);
}

/** The comparable's company on the register: same name once legal words are dropped; active ones first. */
export function pickCompany(found: ChCompany[], comparable: string): ChCompany | null {
  const same = found.filter((c) => sameCompany(c.name, comparable));
  return same.find((c) => c.status === "active") ?? same[0] ?? null;
}

/** "RABOIS, Keith Michael" → first "Keith", last "Rabois". */
export function splitOfficerName(name: string): { first: string; last: string } {
  const [last, rest = ""] = name.split(",");
  const first = rest.trim().split(/\s+/)[0] ?? "";
  const cap = (s: string) => s.toLowerCase().replace(/(^|[-' ])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());
  return { first: cap(first), last: cap(last.trim()) };
}

/** Current directors (not resigned, not corporate) as related persons. */
export function readDirectors(json: unknown): RelatedPerson[] {
  const items = ((json as { items?: unknown[] })?.items ?? []) as Record<string, unknown>[];
  return items
    .filter((o) => /director/i.test(String(o.officer_role ?? "")) && !o.resigned_on && !/corporate/i.test(String(o.officer_role ?? "")))
    .map((o) => ({ ...splitOfficerName(String(o.name ?? "")), relationships: ["Director"], clarification: String(o.occupation ?? "") }))
    .filter((p) => p.last);
}

export function boardSeatsFromOfficers(directors: RelatedPerson[], contacts: ContactRef[], companyNumber: string): BoardSeat[] {
  return matchBoardSeats(directors, contacts, { fileDate: "", url: `https://find-and-update.company-information.service.gov.uk/company/${companyNumber}/officers` }).map((s) => ({
    ...s,
    source: `UK Companies House · ${s.source.replace(/^SEC Form D · /, "")}`,
  }));
}
