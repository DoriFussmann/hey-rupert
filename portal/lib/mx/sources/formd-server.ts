import "server-only";

import type { ServiceClient } from "@/lib/fdb/server";
import { EDGAR_SEARCH, matchBoardSeats, outsideDirectors, primaryDocUrl, readRelatedPersons, readSearch, sameCompany, type BoardSeat, type ContactRef } from "@/lib/mx/sources/formd";

// SEC Form D lookups for direct competitors (step 3, for step 5's board
// seats). EDGAR asks every client to send a User-Agent naming who they are
// and how to reach them; set SEC_USER_AGENT (e.g. "Hey Rupert matching
// ops@heyrupert.com"). Without it the lookup is skipped, not guessed.

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function userAgent() {
  const ua = process.env.SEC_USER_AGENT?.trim();
  return ua && /@/.test(ua) ? ua : null;
}

async function edgar(url: string, ua: string): Promise<Result<Response>> {
  const res = await fetch(url, { headers: { "User-Agent": ua, Accept: "application/json, application/xml;q=0.9, */*;q=0.8" }, cache: "no-store" });
  return res.ok ? { ok: true, value: res } : { ok: false, error: `EDGAR answered ${res.status}.` };
}

/**
 * Board seats at one company from its latest Form D: outside directors whose
 * names match exactly one fund's contacts in the Funds Database. US companies
 * only (Form D is a US filing); none found is an answer, not an error.
 */
export async function boardSeatsFromFormD(supabase: ServiceClient, company: string): Promise<Result<{ seats: BoardSeat[]; filing: string | null; directors: string[] }>> {
  const ua = userAgent();
  if (!ua) return { ok: false, error: "SEC_USER_AGENT is not set: Form D board-seat check skipped." };
  const search = await edgar(`${EDGAR_SEARCH}?q=${encodeURIComponent(`"${company}"`)}&forms=D`, ua);
  if (!search.ok) return search;
  const hits = readSearch(await search.value.json().catch(() => null)).filter((h) => sameCompany(h.name, company));
  const latest = hits[0];
  if (!latest) return { ok: true, value: { seats: [], filing: null, directors: [] } };
  const url = primaryDocUrl(latest);
  const doc = await edgar(url, ua);
  if (!doc.ok) return doc;
  const { persons } = readRelatedPersons(await doc.value.text());
  const directors = outsideDirectors(persons);
  if (!directors.length) return { ok: true, value: { seats: [], filing: url, directors: [] } };
  const contacts = await contactsByLastName(supabase, directors.map((d) => d.last));
  if (!contacts.ok) return contacts;
  return {
    ok: true,
    value: {
      seats: matchBoardSeats(directors, contacts.value, { fileDate: latest.fileDate, url }),
      filing: url,
      directors: directors.map((d) => `${d.first} ${d.last}`.trim()),
    },
  };
}

/** Fund contacts whose last name is one of these (exact first + last matching happens in the pure modules). */
export async function contactsByLastName(supabase: ServiceClient, lastNames: string[]): Promise<Result<ContactRef[]>> {
  const names = Array.from(new Set(lastNames.filter(Boolean))).slice(0, 40);
  if (!names.length) return { ok: true, value: [] };
  // Last names in the database vary in case; ask for the common spellings.
  const variants = Array.from(new Set(names.flatMap((n) => [n, n.toUpperCase(), n.charAt(0).toUpperCase() + n.slice(1).toLowerCase()])));
  const { data, error } = await supabase.from("fdb_contacts").select("contact_id, firm_id, first_name, last_name").in("last_name", variants).limit(3000);
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []) as { contact_id: string; firm_id: string; first_name: string | null; last_name: string | null }[];
  const firmIds = Array.from(new Set(rows.map((r) => r.firm_id)));
  const firmNames = new Map<string, string>();
  for (let i = 0; i < firmIds.length; i += 500) {
    const { data: firms } = await supabase.from("fdb_firms").select("firm_id, firm_name").in("firm_id", firmIds.slice(i, i + 500));
    for (const f of (firms ?? []) as { firm_id: string; firm_name: string }[]) firmNames.set(f.firm_id, f.firm_name);
  }
  return { ok: true, value: rows.map((r) => ({ contactId: r.contact_id, firmId: r.firm_id, firmName: firmNames.get(r.firm_id) ?? r.firm_id, first: r.first_name ?? "", last: r.last_name ?? "" })) };
}
