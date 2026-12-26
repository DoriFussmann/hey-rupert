import "server-only";
import { selectAll } from "@/lib/match/db-server";
import { isApproved } from "@/lib/outreach/core";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { fetchSitePage } from "@/lib/linkedin/fetch-site";
import {
  contactKey,
  heldUrl,
  isFresh,
  lookupQueue,
  lookupSite,
  nameParts,
  pageKey,
  siteStart,
  takeInTurn,
  type Outcome,
  type StoredLookup,
} from "@/lib/linkedin/lookup";
import { LOOKUP_STATUSES, type LookupSource, type LookupStatus } from "@/lib/linkedin/lookup-status";
import type { createServiceClient } from "@/lib/supabase/admin";

// LinkedIn lookup (rules in lookup.ts): for clients on Signal+, the LinkedIn profile of each
// approved contact who hasn't been emailed, from the Funds Database if it holds one, else from the
// fund's own website. Writes only linkedin_lookups; reads outreach_messages, fdb_contacts,
// fdb_firms and added_funds. Sends nothing, and asks LinkedIn nothing.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** Contacts looked up in one run. */
export const MAX_CONTACTS_PER_RUN = 40;
/** Funds read side by side; one fund's pages are read one after another. */
const SITES_AT_ONCE = 5;
/** Stop starting pages after this long, inside the job's 800 s and the admin page's 300 s. */
export const JOB_BUDGET_MS = 600_000;
export const BUTTON_BUDGET_MS = 200_000;

export const LOOKUP_TABLE_MISSING = "The LinkedIn lookup table is missing. Run portal/supabase/linkedin_lookup.sql in the Supabase SQL editor, then try again.";

const tableError = (message: string, code?: string) =>
  code === "42P01" || code === "PGRST205" || /relation .*linkedin_lookups.* does not exist|schema cache/i.test(message) ? LOOKUP_TABLE_MISSING : message;

type StoredRow = StoredLookup & { firm_id: string; person_key: string };

async function loadStored(supabase: ServiceClient, clientId: string): Promise<Result<StoredRow[]>> {
  const rows: StoredRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("linkedin_lookups")
      .select("firm_id, person_key, status, source, checked_at, attempts")
      .eq("client_id", clientId)
      .order("id")
      .range(from, from + 999);
    if (error) return { ok: false, error: tableError(error.message, error.code) };
    rows.push(...((data ?? []) as StoredRow[]));
    if (!data || data.length < 1000) return { ok: true, value: rows };
  }
}

type Target = { clientId: string; key: string; firmId: string; personKey: string; fund: string; name: string; email: string; attempts: number };

type FirmRecords = {
  websites: Map<string, string>;
  contacts: Map<string, { id: string; name: string; email: string; linkedin: string | null }[]>;
};

/** The funds' websites and the LinkedIn URLs the Funds Database holds. Read only. */
async function loadFirms(supabase: ServiceClient, firmIds: string[]): Promise<Result<FirmRecords>> {
  const websites = new Map<string, string>();
  const contacts: FirmRecords["contacts"] = new Map();
  if (!firmIds.length) return { ok: true, value: { websites, contacts } };
  const [firms, added, people] = await Promise.all([
    supabase.from("fdb_firms").select("firm_id, website, website_domain").in("firm_id", firmIds),
    // A fund live matching added that isn't in the Funds Database yet.
    supabase.from("added_funds").select("firm_id, website").in("firm_id", firmIds),
    selectAll<Record<string, string | null>>((from, to) =>
      supabase
        .from("fdb_contacts")
        .select("contact_id, firm_id, first_name, middle_initial, last_name, work_email, contact_linkedin")
        .in("firm_id", firmIds)
        .not("contact_linkedin", "is", null)
        .order("contact_id")
        .range(from, to),
    ),
  ]);
  if (firms.error) return { ok: false, error: `The funds' websites could not be read: ${firms.error.message}` };
  if (added.error) return { ok: false, error: `The added funds could not be read: ${added.error.message}` };
  if (!people.ok) return { ok: false, error: `The Funds Database contacts could not be read: ${people.error}` };
  for (const row of added.data ?? []) if (row.website) websites.set(String(row.firm_id), String(row.website));
  for (const row of firms.data ?? []) {
    const website = String(row.website ?? "").trim() || String(row.website_domain ?? "").trim();
    if (website) websites.set(String(row.firm_id), website);
  }
  for (const row of people.rows) {
    const firm = String(row.firm_id);
    const list = contacts.get(firm) ?? [];
    list.push({
      id: String(row.contact_id),
      name: [row.first_name, row.middle_initial, row.last_name].map((p) => p?.trim()).filter(Boolean).join(" "),
      email: row.work_email ?? "",
      linkedin: row.contact_linkedin,
    });
    contacts.set(firm, list);
  }
  return { ok: true, value: { websites, contacts } };
}

export type LookupRun = {
  /** Clients on Signal+ this run looked at. */
  clients: number;
  /** Contacts with a result written, by status. */
  results: Partial<Record<LookupStatus, number>>;
  checked: number;
  /** Of the found: the URL was already in the Funds Database. */
  held: number;
  sites: number;
  pages: number;
  /** Contacts still to look up after this run. */
  waiting: number;
  errors: string[];
};

/**
 * One run: every Signal+ client, or one (`clientId`; a client on another package has nothing to
 * do). With no Signal+ client it reads the clients table and stops there.
 */
export async function runLinkedinLookup(supabase: ServiceClient, options: { clientId?: string; budgetMs?: number } = {}): Promise<LookupRun> {
  const started = Date.now();
  const outOfTime = () => Date.now() - started > (options.budgetMs ?? JOB_BUDGET_MS);
  const run: LookupRun = { clients: 0, results: {}, checked: 0, held: 0, sites: 0, pages: 0, waiting: 0, errors: [] };

  let query = supabase.from("clients").select("id").eq("package", "signal_plus").is("archived_at", null).order("id");
  if (options.clientId) query = query.eq("id", options.clientId);
  const clients = await query;
  if (clients.error) return { ...run, errors: [`The clients could not be read: ${clients.error.message}`] };
  run.clients = clients.data?.length ?? 0;
  if (!run.clients) return run;

  const lists: Target[][] = [];
  for (const { id } of clients.data ?? []) {
    const clientId = String(id);
    const stored = await loadStored(supabase, clientId);
    if (!stored.ok) {
      run.errors.push(stored.error);
      if (stored.error === LOOKUP_TABLE_MISSING) return run;
      continue;
    }
    const messages = await loadOutreachMessages(supabase, clientId);
    if (!messages.ok) {
      run.errors.push(messages.error);
      continue;
    }
    const known = new Map(stored.value.map((row) => [contactKey(row), row]));
    lists.push(
      lookupQueue(messages.value, isApproved)
        .filter((m) => !isFresh(known.get(contactKey(m)), started))
        .map((m) => ({
          clientId,
          key: `${clientId}|${contactKey(m)}`,
          firmId: m.firm_id,
          personKey: m.person_key,
          fund: m.fund_name,
          name: m.person.name,
          email: m.person.email,
          attempts: known.get(contactKey(m))?.attempts ?? 0,
        })),
    );
  }
  const total = lists.reduce((sum, list) => sum + list.length, 0);
  const targets = takeInTurn(lists, MAX_CONTACTS_PER_RUN);
  run.waiting = total;
  if (!targets.length) return run;

  const firms = await loadFirms(supabase, Array.from(new Set(targets.map((t) => t.firmId))));
  if (!firms.ok) {
    run.errors.push(firms.error);
    return run;
  }

  const save = async (target: Target, outcome: Outcome, source: LookupSource | null, fdbContactId: string | null = null) => {
    const now = new Date().toISOString();
    // mover_status is left out: it belongs to the later mover check.
    const { error } = await supabase.from("linkedin_lookups").upsert(
      {
        client_id: target.clientId,
        firm_id: target.firmId,
        person_key: target.personKey,
        fund_name: target.fund,
        contact_name: target.name,
        fdb_contact_id: fdbContactId,
        linkedin_url: outcome.url,
        status: outcome.status,
        source,
        source_page: outcome.page?.slice(0, 2000) ?? null,
        note: outcome.note.slice(0, 500),
        attempts: target.attempts + 1,
        checked_at: now,
        updated_at: now,
      },
      { onConflict: "client_id,firm_id,person_key" },
    );
    if (error) {
      run.errors.push(`${target.name || target.personKey} (${target.fund}) not saved: ${tableError(error.message, error.code)}`);
      return;
    }
    run.checked += 1;
    run.waiting -= 1;
    run.results[outcome.status] = (run.results[outcome.status] ?? 0) + 1;
    if (source === "held") run.held += 1;
  };

  // One entry per website, whichever clients or fund records share it: each is read once a run.
  const sites = new Map<string, { website: string; targets: Target[] }>();
  for (const target of targets) {
    if (!nameParts(target.name)) {
      await save(target, { status: "error", url: null, page: null, note: "No full name on record, so nobody to look for." }, null);
      continue;
    }
    const held = heldUrl(target, firms.value.contacts.get(target.firmId) ?? []);
    if (held) {
      await save(target, { status: "found", url: held.url, page: null, note: "" }, "held", held.id);
      continue;
    }
    const website = siteStart(firms.value.websites.get(target.firmId));
    if (!website) {
      await save(target, { status: "no_website", url: null, page: null, note: "" }, null);
      continue;
    }
    const entry = sites.get(pageKey(website)) ?? { website, targets: [] };
    entry.targets.push(target);
    sites.set(pageKey(website), entry);
  }

  const queue = Array.from(sites.values());
  const work = async () => {
    for (let site = queue.shift(); site && !outOfTime(); site = queue.shift()) {
      run.sites += 1;
      try {
        const { outcomes, pages } = await lookupSite({ website: site.website, people: site.targets.map((t) => ({ key: t.key, name: t.name })), fetchPage: fetchSitePage, outOfTime });
        run.pages += pages;
        for (const target of site.targets) {
          const outcome = outcomes.get(target.key);
          // None: the page limit or the clock came first. It waits for the next run.
          if (outcome) await save(target, outcome, "fund_website");
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        run.errors.push(`${site.targets[0].fund}: ${reason}`);
        for (const target of site.targets) await save(target, { status: "error", url: null, page: null, note: reason }, "fund_website");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SITES_AT_ONCE, queue.length) }, work));
  return run;
}

export type LookupSummary = { counts: { status: LookupStatus; count: number }[]; held: number; lastCheckedAt: string | null };

/** What is stored for one client, by status, for the admin page. */
export async function loadLookupSummary(supabase: ServiceClient, clientId: string): Promise<Result<LookupSummary>> {
  const stored = await loadStored(supabase, clientId);
  if (!stored.ok) return stored;
  const rows = stored.value;
  return {
    ok: true,
    value: {
      counts: LOOKUP_STATUSES.map((status) => ({ status, count: rows.filter((r) => r.status === status).length })).filter((c) => c.count > 0),
      held: rows.filter((r) => r.source === "held").length,
      lastCheckedAt: rows.reduce<string | null>((last, r) => (r.checked_at && (!last || Date.parse(r.checked_at) > Date.parse(last)) ? r.checked_at : last), null),
    },
  };
}
