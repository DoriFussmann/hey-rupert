import "server-only";

import type { ServiceClient } from "@/lib/fdb/server";
import { CH_API, boardSeatsFromOfficers, pickCompany, readCompanySearch, readDirectors } from "@/lib/mx/sources/companies-house";
import { contactsByLastName } from "@/lib/mx/sources/formd-server";
import type { BoardSeat } from "@/lib/mx/sources/formd";

// UK Companies House lookups for direct competitors (step 3, for step 5's
// board seats). Needs COMPANIES_HOUSE_API_KEY (free, from the Companies House
// developer hub); without it the lookup is skipped, not guessed.

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

async function ch(path: string, key: string): Promise<Result<unknown>> {
  const res = await fetch(`${CH_API}${path}`, { headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`, Accept: "application/json" }, cache: "no-store" });
  if (res.status === 404) return { ok: true, value: { items: [] } };
  if (!res.ok) {
    // Show what Companies House says (never the key), so a refusal can be fixed.
    const body = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 160);
    return { ok: false, error: `Companies House answered ${res.status}${body ? `: ${body}` : ""} (${path.split("?")[0].replace(/\/company\/[^/]+/, "/company/…")}).` };
  }
  return { ok: true, value: await res.json().catch(() => ({})) };
}

export async function boardSeatsFromCompaniesHouse(supabase: ServiceClient, company: string): Promise<Result<{ seats: BoardSeat[]; filing: string | null; directors: string[] }>> {
  const key = process.env.COMPANIES_HOUSE_API_KEY?.trim();
  if (!key) return { ok: false, error: "COMPANIES_HOUSE_API_KEY is not set: UK board-seat check skipped." };
  const search = await ch(`/search/companies?q=${encodeURIComponent(company)}&items_per_page=20`, key);
  if (!search.ok) return search;
  const picked = pickCompany(readCompanySearch(search.value), company);
  if (!picked) return { ok: true, value: { seats: [], filing: null, directors: [] } };
  const officers = await ch(`/company/${encodeURIComponent(picked.number)}/officers?items_per_page=100`, key);
  if (!officers.ok) return officers;
  const directors = readDirectors(officers.value);
  const contacts = await contactsByLastName(supabase, directors.map((d) => d.last));
  if (!contacts.ok) return contacts;
  return {
    ok: true,
    value: {
      seats: boardSeatsFromOfficers(directors, contacts.value, picked.number),
      filing: `https://find-and-update.company-information.service.gov.uk/company/${picked.number}/officers`,
      directors: directors.map((d) => `${d.first} ${d.last}`),
    },
  };
}
