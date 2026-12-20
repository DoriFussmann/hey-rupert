import "server-only";

import { EXA_API, readSimilar, type SimilarCompany } from "@/lib/mx/sources/exa";

// Needs EXA_API_KEY (pay-as-you-go credits). Without it, step 2 runs on the
// database and the AI's own web search only.

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export async function similarCompanies(website: string, count = 25): Promise<Result<SimilarCompany[]>> {
  const key = process.env.EXA_API_KEY?.trim();
  if (!key) return { ok: false, error: "EXA_API_KEY is not set: similar-company search skipped." };
  const url = /^https?:\/\//.test(website) ? website : `https://${website}`;
  const res = await fetch(`${EXA_API}/findSimilar`, {
    method: "POST",
    headers: { "x-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ url, numResults: count, excludeSourceDomain: true, category: "company" }),
    cache: "no-store",
  });
  if (!res.ok) return { ok: false, error: `Exa answered ${res.status}.` };
  const own = url.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  return { ok: true, value: readSimilar(await res.json().catch(() => null), own) };
}
