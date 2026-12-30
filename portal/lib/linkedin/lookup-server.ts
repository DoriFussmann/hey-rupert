import "server-only";
import { demoClients, demoRefusal } from "@/lib/demo-server";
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
  normalizeProfileUrl,
  pageKey,
  siteStart,
  takeInTurn,
  writeRule,
  type Fetched,
  type Outcome,
  type StoredLookup,
} from "@/lib/linkedin/lookup";
import { LOOKUP_STATUSES, MISSES, type LookupSource, type LookupStatus } from "@/lib/linkedin/lookup-status";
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

type StoredRow = StoredLookup & { firm_id: string; person_key: string; updated_at: string };

async function loadStored(supabase: ServiceClient, clientId: string): Promise<Result<StoredRow[]>> {
  const rows: StoredRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("linkedin_lookups")
      .select("firm_id, person_key, status, source, checked_at, attempts, updated_at")
      .eq("client_id", clientId)
      .order("id")
      .range(from, from + 999);
    if (error) return { ok: false, error: tableError(error.message, error.code) };
    rows.push(...((data ?? []) as StoredRow[]));
    if (!data || data.length < 1000) return { ok: true, value: rows };
  }
}

type Target = { clientId: string; key: string; firmId: string; personKey: string; fund: string; name: string; email: string; before: StoredRow | null };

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
  /** Results not written because the contact's row changed during the run (an admin decided, or another run got there). */
  changed: number;
  errors: string[];
};

/**
 * One run: every Signal+ client, or one (`clientId`; a client on another package has nothing to
 * do). The demo client is never looked up. With no Signal+ client it reads the clients table and stops there.
 */
export async function runLinkedinLookup(supabase: ServiceClient, options: { clientId?: string; budgetMs?: number } = {}): Promise<LookupRun> {
  const started = Date.now();
  const outOfTime = () => Date.now() - started > (options.budgetMs ?? JOB_BUDGET_MS);
  const run: LookupRun = { clients: 0, results: {}, checked: 0, held: 0, sites: 0, pages: 0, waiting: 0, changed: 0, errors: [] };

  // One client (the button): refused with the reason. Every client (the nightly job): the others go on.
  const refused = options.clientId ? await demoRefusal(supabase, options.clientId) : null;
  if (refused) return { ...run, errors: [refused.error] };
  const demo = options.clientId ? { ids: new Set<string>(), note: null } : await demoClients(supabase);
  if (demo.note) run.errors.push(demo.note);
  let query = supabase.from("clients").select("id").eq("package", "signal_plus").is("archived_at", null).order("id");
  if (options.clientId) query = query.eq("id", options.clientId);
  const clients = await query;
  if (clients.error) return { ...run, errors: [...run.errors, `The clients could not be read: ${clients.error.message}`] };
  const signalPlus = (clients.data ?? []).filter(({ id }) => !demo.ids.has(String(id)));
  run.clients = signalPlus.length;
  if (!run.clients) return run;

  const lists: Target[][] = [];
  for (const { id } of signalPlus) {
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
          before: known.get(contactKey(m)) ?? null,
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
    const row = {
      client_id: target.clientId,
      firm_id: target.firmId,
      person_key: target.personKey,
      fund_name: target.fund,
      contact_name: target.name,
      fdb_contact_id: fdbContactId,
      linkedin_url: outcome.url,
      candidate_url: outcome.candidate,
      status: outcome.status,
      source,
      source_page: outcome.page?.slice(0, 2000) ?? null,
      note: outcome.note.slice(0, 500),
      attempts: (target.before?.attempts ?? 0) + 1,
      checked_at: now,
      updated_at: now,
    };
    const rule = writeRule(target.before);
    const table = supabase.from("linkedin_lookups");
    const { data, error } =
      rule.kind === "skip"
        ? { data: [], error: null }
        : rule.kind === "insert"
          ? await table.insert(row).select("id")
          : await table
              .update(row)
              .eq("client_id", target.clientId)
              .eq("firm_id", target.firmId)
              .eq("person_key", target.personKey)
              .eq("status", rule.where.status)
              .eq("updated_at", rule.where.updated_at)
              .select("id");
    // 23505: somebody wrote this contact's row since the run began.
    if (error && error.code !== "23505") {
      run.errors.push(`${target.name || target.personKey} (${target.fund}) not saved: ${tableError(error.message, error.code)}`);
      return;
    }
    if (error || !data?.length) {
      run.changed += 1;
      run.waiting -= 1;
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
      await save(target, { status: "error", url: null, candidate: null, page: null, note: "No full name on record, so nobody to look for." }, null);
      continue;
    }
    const held = heldUrl(target, firms.value.contacts.get(target.firmId) ?? []);
    if (held) {
      await save(target, { status: "found", url: held.url, candidate: null, page: null, note: "" }, "held", held.id);
      continue;
    }
    const website = siteStart(firms.value.websites.get(target.firmId));
    if (!website) {
      await save(target, { status: "no_website", url: null, candidate: null, page: null, note: "" }, null);
      continue;
    }
    const entry = sites.get(pageKey(website)) ?? { website, targets: [] };
    entry.targets.push(target);
    sites.set(pageKey(website), entry);
  }

  // A host that turns the reader away is left alone for the rest of the run, whichever fund asks.
  const refusedHosts = new Map<string, Fetched>();
  const hostOf = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  const fetchPage = async (url: string): Promise<Fetched> => {
    const before = refusedHosts.get(hostOf(url));
    if (before) return before;
    const got = await fetchSitePage(url);
    if (!got.ok && got.refused) refusedHosts.set(hostOf(url), got);
    return got;
  };

  const queue = Array.from(sites.values());
  const work = async () => {
    for (let site = queue.shift(); site && !outOfTime(); site = queue.shift()) {
      run.sites += 1;
      try {
        const { outcomes, pages } = await lookupSite({ website: site.website, people: site.targets.map((t) => ({ key: t.key, name: t.name })), fetchPage, outOfTime });
        run.pages += pages;
        for (const target of site.targets) {
          const outcome = outcomes.get(target.key);
          // None: the page limit or the clock came first. It waits for the next run.
          if (outcome) await save(target, outcome, "fund_website");
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        run.errors.push(`${site.targets[0].fund}: ${reason}`);
        for (const target of site.targets) await save(target, { status: "error", url: null, candidate: null, page: null, note: reason }, "fund_website");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SITES_AT_ONCE, queue.length) }, work));
  return run;
}

export type FoundRow = { id: string; name: string; fund: string; url: string; held: boolean; page: string | null };
export type LookupSummary = { counts: { status: LookupStatus; count: number }[]; held: number; misses: number; lastCheckedAt: string | null; found: FoundRow[]; review: FoundRow[] };

/** What is stored for one client, for the admin page: how many by status, every profile found and every link to review. */
export async function loadLookupSummary(supabase: ServiceClient, clientId: string): Promise<Result<LookupSummary>> {
  const rows: Record<string, string | null>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("linkedin_lookups")
      .select("id, contact_name, fund_name, linkedin_url, candidate_url, status, source, source_page, checked_at")
      .eq("client_id", clientId)
      .order("fund_name")
      .order("contact_name")
      .order("id")
      .range(from, from + 999);
    if (error) return { ok: false, error: tableError(error.message, error.code) };
    rows.push(...((data ?? []) as Record<string, string | null>[]));
    if (!data || data.length < 1000) break;
  }
  const found: FoundRow[] = [];
  const review: FoundRow[] = [];
  for (const row of rows) {
    // Only a profile address, and only a web page, ever become links.
    const waiting = row.status === "needs_review";
    const url = waiting ? normalizeProfileUrl(row.candidate_url) : row.status === "found" ? normalizeProfileUrl(row.linkedin_url) : null;
    if (url) (waiting ? review : found).push({ id: String(row.id), name: row.contact_name ?? "", fund: row.fund_name ?? "", url, held: row.source === "held", page: /^https?:\/\//i.test(row.source_page ?? "") ? row.source_page : null });
  }
  return {
    ok: true,
    value: {
      counts: LOOKUP_STATUSES.map((status) => ({ status, count: rows.filter((r) => r.status === status).length })).filter((c) => c.count > 0),
      held: rows.filter((r) => r.source === "held" && r.status === "found").length,
      misses: rows.filter((r) => MISSES.includes(r.status as LookupStatus)).length,
      lastCheckedAt: rows.reduce<string | null>((last, r) => (r.checked_at && (!last || Date.parse(r.checked_at) > Date.parse(last)) ? r.checked_at : last), null),
      found,
      review,
    },
  };
}

const CHANGED = "This contact has changed since the page was opened. Refresh and try again.";

/**
 * An admin says a link isn't the contact's, one found or one to review (`from`): no run looks again by
 * itself, and candidate_url keeps the address. Only the row and address the admin was looking at.
 */
export async function rejectLookup(supabase: ServiceClient, clientId: string, id: string, url: string, from: "found" | "needs_review"): Promise<Result<null>> {
  const { data, error } = await supabase
    .from("linkedin_lookups")
    .update({ status: "rejected", linkedin_url: null, candidate_url: url, note: "An admin said this is not them.", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("client_id", clientId)
    .eq("status", from)
    .eq(from === "found" ? "linkedin_url" : "candidate_url", url)
    .select("id");
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  return data?.length ? { ok: true, value: null } : { ok: false, error: CHANGED };
}

/** An admin says a link to review is the contact's. Only the row and address the admin was looking at. */
export async function confirmLookup(supabase: ServiceClient, clientId: string, id: string, url: string): Promise<Result<null>> {
  const { data, error } = await supabase
    .from("linkedin_lookups")
    .update({ status: "found", linkedin_url: url, candidate_url: null, source: "fund_website", note: "Confirmed by an admin.", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("client_id", clientId)
    .eq("status", "needs_review")
    .eq("candidate_url", url)
    .select("id");
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  return data?.length ? { ok: true, value: null } : { ok: false, error: CHANGED };
}

/** The misses start over: the next run looks them up again. Found, "Needs review" and "Not them" contacts stay. */
export async function resetMisses(supabase: ServiceClient, clientId: string): Promise<Result<number>> {
  const { data, error } = await supabase
    .from("linkedin_lookups")
    .update({ attempts: 0, checked_at: null, updated_at: new Date().toISOString() })
    .eq("client_id", clientId)
    .in("status", MISSES)
    // The account search's own results are not this job's to redo.
    .or("source.is.null,source.neq.account_search")
    .select("id");
  return error ? { ok: false, error: tableError(error.message, error.code) } : { ok: true, value: data?.length ?? 0 };
}
