// The Funds Database as the matching engine uses it (brief "Changes Needed
// for the New Matching Engine", 18 Dec 2026). Matching reads through the bulk
// functions below and writes through the same add flows as the portal, so
// every fund, contact, company and deal it finds is staged and published like
// any other change. Choices made for one client (removed, scored, waves) are
// not master data and never come here.
//
// Server-side only in practice (it needs the service role's Rpc), but pure
// apart from the Rpc, so it can be tested against a local database.

import type { Rpc } from "./engine.ts";
import { addContact, addDeal, addFirm, classifyCompany, findFirm, linkInvestors, sectorLists, updateFirm, type DealInput, type FlowResult } from "./flows.ts";
import { applyStep, checkStep, describe, nextVersion, today, type PublishState } from "./publish.ts";

export { addContact, addDeal, addFirm, classifyCompany, findFirm, linkInvestors, sectorLists, updateFirm };
export type { DealInput, FlowResult };

// ---------------------------------------------------------------------------
// Reading.

export type BulkFirm = {
  firm: Record<string, string | null>;
  contacts: { id: string; first: string | null; last: string | null; title: string | null; email: string; isPartner: string | null; linkedin: string | null; emailCheck: string | null; principal: string | null }[];
  siblings: { id: string; name: string; score: number }[];
};
export type BulkRound = {
  round: Record<string, string | null>;
  company: { id: string; name: string; sector: string | null; vertical: string | null; status: string | null; domain: string | null } | null;
  investors: { id: number; firmId: string | null; firmName: string; lead: boolean; followOn: boolean; boardSeat: boolean; partnerContactId: string | null }[];
};

/** Firms by ID, each with its usable contacts (partners first) and its top siblings (step 4, 6, 8). */
export async function firmsByIds(rpc: Rpc, ids: string[], siblings = 10): Promise<BulkFirm[]> {
  const out: BulkFirm[] = [];
  for (let start = 0; start < ids.length; start += 300) {
    out.push(...((await rpc("fdb_firms_bulk", { p_ids: ids.slice(start, start + 300), p_siblings: siblings })) as BulkFirm[]));
  }
  return out;
}

/** Every round of these companies (step 3) and every round these firms were in (step 7), with all investors, lead and board seat. */
export async function roundsOf(rpc: Rpc, input: { companyIds?: string[]; firmIds?: string[] }): Promise<BulkRound[]> {
  return (await rpc("fdb_rounds_bulk", { p_company_ids: input.companyIds ?? null, p_firm_ids: input.firmIds ?? null })) as BulkRound[];
}

/** Companies by ID, or every company in the given verticals (step 2). */
export async function companiesOf(rpc: Rpc, input: { ids?: string[]; verticals?: string[] }): Promise<Record<string, string | null>[]> {
  return (await rpc("fdb_companies_bulk", { p_ids: input.ids ?? null, p_verticals: input.verticals ?? null })) as Record<string, string | null>[];
}

/** Find before create: a company by website domain or any known spelling. */
export async function findCompany(rpc: Rpc, input: { domain?: string | null; name?: string | null }) {
  return (await rpc("fdb_find_company", { p_domain: input.domain ?? null, p_name: input.name ?? null })) as { id: string; name: string; matchedBy: string; staged: boolean }[];
}

/** Find before create: a round of a company by type and date (same type within 60 days = the same round). */
export async function findRound(rpc: Rpc, input: { companyId: string; roundType: string; date?: string | null; precision?: string | null }) {
  return (await rpc("fdb_find_round", { p_company_id: input.companyId, p_round_type: input.roundType, p_date: input.date ?? null, p_precision: input.precision ?? null })) as {
    id: string;
    matchedBy: string;
    staged: boolean;
  }[];
}

// ---------------------------------------------------------------------------
// Writing: auto-publish of matching's own batches.

export type AutoPublishResult =
  | { ok: true; version: string; what: string; state: PublishState }
  | { ok: false; error: string; version?: string; failed?: string[] };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Publishes only the given batches (the ones a client run staged), as one new
 * version, without the workbook export: the next manual Publish exports
 * everything. Waits for a publish already running (up to `waitMs`). If an
 * integrity check fails, the version stays open for a person to finish from
 * Staged & Publish, and this returns the failed checks.
 */
export async function publishOwnBatches(rpc: Rpc, by: string, batchIds: string[], options: { waitMs?: number } = {}): Promise<AutoPublishResult> {
  const deadline = Date.now() + (options.waitMs ?? 120_000);
  for (;;) {
    const status = (await rpc("fdb_publish_status", { p_batches: batchIds })) as {
      publishing: string | null;
      latest: string | null;
      batches: { id: string; title: string; kind: string; status: string; version: string | null }[];
    };
    const staged = status.batches.filter((batch) => batch.status === "staged");
    if (!staged.length) return { ok: false, error: "None of these batches is staged (published or discarded already)." };
    if (status.publishing) {
      if (Date.now() > deadline) return { ok: false, error: `Version ${status.publishing} is being published; try again when it is done.` };
      await sleep(5_000);
      continue;
    }
    const version = nextVersion(status.latest);
    let state: PublishState;
    try {
      state = await applyStep(rpc, by, { version, build: today(), batches: staged.map(({ id, title, kind }) => ({ id, title, kind })) });
    } catch (err) {
      // Another publish began between the status read and ours: wait and try again.
      if (/already running|duplicate key/i.test(String((err as Error)?.message ?? err)) && Date.now() < deadline) {
        await sleep(5_000);
        continue;
      }
      throw err;
    }
    state = await checkStep(rpc, state);
    const failed = (state.integrity ?? []).filter((check) => !check.ok).map((check) => check.check);
    const what = `Auto (matching): ${describe(state)}`;
    if (failed.length) {
      await rpc("fdb_set_publish_details", { p_version: version, p_details: { ...state, step: "failed", what, auto: true } });
      return { ok: false, error: "The integrity checks failed: the version stays open for a person to fix and finish.", version, failed };
    }
    await rpc("fdb_publish_finish", { p_version: version, p_status: "published", p_what: what, p_file: null, p_details: { ...state, step: "published", what, auto: true } });
    return { ok: true, version, what, state: { ...state, step: "published", what } };
  }
}

/** One company's sector and vertical from free text, in the lists' spelling (a new vertical is proposed). */
export async function verticalOf(rpc: Rpc, by: string, input: { sector?: string | null; vertical: string; example?: string | null }) {
  return classifyCompany(rpc, by, input);
}
