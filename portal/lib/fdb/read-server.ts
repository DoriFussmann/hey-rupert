import "server-only";

import type { SectorLists } from "@/lib/fdb/lists";
import { supabaseRpc, type ServiceClient } from "@/lib/fdb/server";

// Read paths of the Funds Database browser. Every read is one fdb_ function.

export type FirmHit = {
  id: string; name: string; domain: string | null; type: string | null; hq: string; stage: string | null;
  contacts: number; rounds: string; lastDeal: string | null; statusNote: string | null; activity: string | null;
  financingType: string | null; source: string | null;
};
export type ContactHit = {
  id: string; firmId: string; firm: string; name: string; title: string | null; email: string | null; status: string | null;
  emailCheck: string | null; partner: string | null; linkedin: string | null; place: string;
};
export type Investor = { id: number; firmId: string | null; name: string; lead: boolean; followOn: boolean; boardSeat?: boolean; note?: string | null; linkedBy?: string | null };
export type RoundHit = {
  id: string; companyId: string; company: string; date: string | null; precision: string | null; type: string;
  amount: string | null; currency: string | null; amountGbp: string | null; investors: Investor[];
};
export type CompanyHit = {
  id: string; name: string; variants: string | null; rounds: string; lastRound: string | null; investorsInDb: string;
  investorsNamed: string; domain: string | null; status: string | null; sector: string | null; vertical: string | null; aiFilled: string | null;
};
export type Page<T> = { total: number; rows: T[] };
export type Overview = {
  version: string | null;
  counts: Record<string, number>;
  tiles: Record<string, number>;
  groups: Record<string, [string, number][]>;
};
export type Facets = Record<"type" | "region" | "hqCountry" | "source" | "stage" | "industry" | "websiteCheck" | "emailCheck" | "roundType" | "year" | "currency", string[] | null>;

export type Row = Record<string, string | number | null>;
export type FirmPage = {
  firm: Row;
  contacts: Row[];
  rounds: (RoundHit & { lead: boolean; followOn: boolean; boardSeat?: boolean; source: string })[];
  lookalikes: { firmId: string; name: string; score: string; thematic: string; network: string; profile: string; computedOn: string }[];
  lookalikeOf: { firmId: string; name: string; score: string }[];
  staged: { batch: string; kind: string; action: string; values: Row; at: string }[];
  conflicts: Row[];
  history: Row[];
};
export type CompanyPage = {
  company: Row;
  rounds: (Omit<RoundHit, "companyId" | "company"> & { source: string })[];
  comparables: Row[];
};

export type VerticalProposal = { id: number; label: string; sector: string; uses: number; example: string | null; by: string | null; at: string; companies: number };

export const PAGE_SIZE = 50;

export function fdbRead(supabase: ServiceClient) {
  const rpc = supabaseRpc(supabase);
  return {
    overview: async () => (await rpc("fdb_overview", {})) as Overview,
    facets: async () => (await rpc("fdb_facets", {})) as Facets,
    firms: async (query: string, filters: Record<string, string>, page: number) =>
      (await rpc("fdb_search_firms", { p_query: query, p_filters: filters, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE })) as Page<FirmHit>,
    contacts: async (query: string, filters: Record<string, string>, page: number) =>
      (await rpc("fdb_search_contacts", { p_query: query, p_filters: filters, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE })) as Page<ContactHit>,
    rounds: async (query: string, filters: Record<string, string>, page: number) =>
      (await rpc("fdb_search_rounds", { p_query: query, p_filters: filters, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE })) as Page<RoundHit>,
    companies: async (query: string, page: number) =>
      (await rpc("fdb_search_companies", { p_query: query, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE })) as Page<CompanyHit>,
    firm: async (id: string) => (await rpc("fdb_firm_page", { p_firm: id })) as FirmPage | null,
    company: async (id: string) => (await rpc("fdb_company_page", { p_company: id })) as CompanyPage | null,
    proposals: async () => (await rpc("fdb_vertical_proposals_list", {})) as VerticalProposal[],
  };
}

/** Only the filter keys a search knows, with empty values dropped. */
export function pickFilters(params: Record<string, string | string[] | undefined>, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = params[key];
    const text = Array.isArray(value) ? value[0] : value;
    if (text && text.trim()) out[key] = text.trim().slice(0, 200);
  }
  return out;
}

export type FormLists = {
  type: string[];
  region: string[];
  stage: string[];
  financing: string[];
  geography: string[];
  industry: string[];
  vertical: string[];
  /** GBP per unit of each currency, from the rounds holding both amounts (GBP = 1). */
  fx: Record<string, number>;
  /** Company sector and vertical lists (taxonomy groups and categories, plus proposals). */
  sectors: SectorLists;
};

/** The values the Add forms offer: what the database already uses. */
export async function formLists(supabase: ServiceClient): Promise<FormLists> {
  const rpc = supabaseRpc(supabase);
  const [facets, financing, geography, vertical, fx, sectors] = await Promise.all([
    rpc("fdb_facets", {}) as Promise<Facets>,
    rpc("fdb_value_list", { p_column: "financing" }) as Promise<string[]>,
    rpc("fdb_value_list", { p_column: "geography" }) as Promise<string[]>,
    rpc("fdb_value_list", { p_column: "vertical_self_declared" }) as Promise<string[]>,
    rpc("fdb_fx", {}) as Promise<Record<string, number>>,
    rpc("fdb_sector_lists", { p_for: "company" }) as Promise<SectorLists>,
  ]);
  return {
    type: facets.type ?? [],
    region: facets.region ?? [],
    stage: facets.stage ?? [],
    financing: financing ?? [],
    geography: geography ?? [],
    industry: facets.industry ?? [],
    vertical: vertical ?? [],
    fx: { ...Object.fromEntries(Object.entries(fx ?? {}).map(([code, rate]) => [code, Number(rate)])), GBP: 1 },
    sectors: sectors ?? { sectors: [], verticals: [] },
  };
}
