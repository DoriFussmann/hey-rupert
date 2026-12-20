// Exa (https://exa.ai): "find similar" from the client's own website gives a
// second, independent list of companies like it for step 2. Pay as you go
// (credits, no subscription). Pure module: reading Exa's answer. The AI still
// places every company in a tier and drops what doesn't belong.

export const EXA_API = "https://api.exa.ai";

export type SimilarCompany = { name: string; domain: string; url: string };

const domainOf = (url: string) => url.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];

/** Exa results → one entry per company domain, the client's own domain left out. */
export function readSimilar(json: unknown, ownDomain: string | null): SimilarCompany[] {
  const results = ((json as { results?: unknown[] })?.results ?? []) as Record<string, unknown>[];
  const seen = new Set<string>(ownDomain ? [ownDomain] : []);
  const out: SimilarCompany[] = [];
  for (const r of results) {
    const url = typeof r.url === "string" ? r.url : "";
    const domain = domainOf(url);
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || seen.has(domain)) continue;
    seen.add(domain);
    const title = typeof r.title === "string" ? r.title : "";
    // "Upflow | Accounts receivable software" → "Upflow"
    const name = title.split(/\s+[|–—-]\s+|:\s/)[0].trim() || domain;
    out.push({ name: name.slice(0, 120), domain, url });
  }
  return out;
}
