// Reads one page of a fund's website for the LinkedIn lookup, with the newsletter reader
// (lib/newsletter/fetch-page.ts): http(s) only, no local or private address by name or number, checked
// again on every redirect; no cookies, no login. It says who it is, never follows a site to
// LinkedIn, and passes on when a site turns it away.

import { fetchPublic, type FetchOptions } from "../newsletter/fetch-page.ts";
import { notAFundSite, type Fetched } from "./lookup.ts";

export const LOOKUP_USER_AGENT = "Mozilla/5.0 (compatible; RupertLookup/1.0; +https://www.heyrupert.com)";
/** Team pages of site builders run to a megabyte or more. */
const MAX_BYTES = 2_000_000;

/** Never throws. `testHooks`: tests only. */
export async function fetchSitePage(url: string, testHooks?: FetchOptions["testHooks"]): Promise<Fetched> {
  const got = await fetchPublic(url, { maxBytes: MAX_BYTES, userAgent: LOOKUP_USER_AGENT, refuseHost: notAFundSite, testHooks });
  if (!got.ok) return { ok: false, reason: got.reason, ...(got.refused ? { refused: true } : {}) };
  if (got.kind !== "html") return { ok: false, reason: "That address is not a web page." };
  return { ok: true, html: got.body, finalUrl: got.finalUrl };
}
