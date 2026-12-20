// SEC Form D (US): board seats at direct competitors (step 5). Pure module.
// Form D lists a company's executive officers, directors and promoters, and
// a venture partner on a startup's board appears there as a Director. It does
// not name investors. We read the company's latest Form D, keep its directors
// who are not executive officers, and match their names to fund contacts in
// the Funds Database: a match is a board seat of that fund at the competitor.
// Free, keyless (EDGAR asks for a User-Agent with a contact email, at most 10
// requests a second). Public-domain US government data.

export const EDGAR_SEARCH = "https://efts.sec.gov/LATEST/search-index";
export const EDGAR_ARCHIVES = "https://www.sec.gov/Archives/edgar/data";

export type FormDHit = { adsh: string; cik: string; name: string; fileDate: string };

/** EDGAR full-text search hits for Form D, newest first. */
export function readSearch(json: unknown): FormDHit[] {
  const hits = ((json as { hits?: { hits?: unknown[] } })?.hits?.hits ?? []) as { _source?: Record<string, unknown> }[];
  const out: FormDHit[] = [];
  for (const h of hits) {
    const s = h._source ?? {};
    const adsh = typeof s.adsh === "string" ? s.adsh : null;
    const cik = Array.isArray(s.ciks) && typeof s.ciks[0] === "string" ? s.ciks[0] : null;
    const name = Array.isArray(s.display_names) && typeof s.display_names[0] === "string" ? s.display_names[0] : "";
    const form = typeof s.form === "string" ? s.form : "";
    if (!adsh || !cik || !/^D(\/A)?$/.test(form)) continue;
    out.push({ adsh, cik, name: name.replace(/\s*\(CIK \d+\)\s*$/, "").trim(), fileDate: typeof s.file_date === "string" ? s.file_date : "" });
  }
  return out.sort((a, b) => b.fileDate.localeCompare(a.fileDate));
}

/** The filing's primary document. */
export function primaryDocUrl(hit: FormDHit) {
  return `${EDGAR_ARCHIVES}/${Number(hit.cik)}/${hit.adsh.replace(/-/g, "")}/primary_doc.xml`;
}

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1].replace(/<[^>]+>/g, "").trim() : "";
};
const tags = (xml: string, name: string) => Array.from(xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "gi"))).map((m) => m[1]);

export type RelatedPerson = { first: string; last: string; relationships: string[]; clarification: string };

export function readRelatedPersons(xml: string): { issuer: string; persons: RelatedPerson[] } {
  const issuer = tag(tags(xml, "primaryIssuer")[0] ?? "", "entityName");
  const persons = tags(xml, "relatedPersonInfo").map((p) => ({
    first: tag(p, "firstName"),
    last: tag(p, "lastName"),
    relationships: tags(p, "relationship").map((r) => r.trim()),
    clarification: tag(p, "relationshipClarification"),
  }));
  return { issuer, persons: persons.filter((p) => p.last) };
}

/** Directors who are not the company's own executives: the people who can hold an investor's board seat. */
export function outsideDirectors(persons: RelatedPerson[]) {
  return persons.filter((p) => p.relationships.some((r) => /director/i.test(r)) && !p.relationships.some((r) => /executive officer/i.test(r)));
}

const nameKey = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");

/** The issuer on the filing is the comparable (not a namesake): same words once legal suffixes are dropped. */
export function sameCompany(issuer: string, comparable: string) {
  const k = (s: string) => s.toLowerCase().replace(/[,.]/g, " ").replace(/\b(inc|llc|corp|corporation|co|ltd|limited|holdings?|technologies|technology|labs?)\b/g, " ").replace(/[^a-z0-9]+/g, "");
  return k(issuer) !== "" && k(issuer) === k(comparable);
}

export type ContactRef = { contactId: string; firmId: string; firmName: string; first: string; last: string };
export type BoardSeat = { firmId: string; firmName: string; person: string; contactId: string; filed: string; source: string };

/**
 * Outside directors matched to fund contacts by first + last name. A person
 * who matches contacts at more than one fund is not guessed.
 */
export function matchBoardSeats(directors: RelatedPerson[], contacts: ContactRef[], filing: { fileDate: string; url: string }): BoardSeat[] {
  const byName = new Map<string, ContactRef[]>();
  for (const c of contacts) {
    const k = `${nameKey(c.first)}|${nameKey(c.last)}`;
    byName.set(k, [...(byName.get(k) ?? []), c]);
  }
  const out: BoardSeat[] = [];
  for (const d of directors) {
    const hits = byName.get(`${nameKey(d.first)}|${nameKey(d.last)}`) ?? [];
    const firms = new Set(hits.map((h) => h.firmId));
    if (firms.size !== 1) continue;
    const h = hits[0];
    out.push({ firmId: h.firmId, firmName: h.firmName, person: `${d.first} ${d.last}`.trim(), contactId: h.contactId, filed: filing.fileDate, source: `SEC Form D · ${filing.url}` });
  }
  return out;
}
