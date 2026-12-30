import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { fdbRead, formLists, pickFilters, PAGE_SIZE } from "@/lib/fdb/read-server";
import { MANDATE_LABELS } from "@/lib/fdb/mandates";
import { loadStaging } from "@/lib/fdb/staging-server";
import { FDB_SQL_NOTE, errorText } from "@/lib/fdb/server";
import { createServiceClient } from "@/lib/supabase/admin";
import { AddPanel } from "@/app/admin/fund-database/db/add-panel";
import { CarryPanel } from "@/app/admin/fund-database/db/carry-panel";
import { DedicatedPanel } from "@/app/admin/fund-database/db/dedicated-panel";
import { addFirmPrefill } from "@/lib/fdb/dedicated";
import { loadDedicated } from "@/lib/fdb/dedicated-server";
import { loadCarryClients, loadCarryItems } from "@/lib/fdb/carry-server";
import { listFiles } from "@/lib/fdb/intake-server";
import { MaterialsPanel } from "@/app/admin/fund-database/db/materials/materials-panel";
import { PublishPanel, ReviewPanel, VersionsPanel } from "@/app/admin/fund-database/db/staging-panels";
import {
  CompanyLink,
  DbNav,
  FirmLink,
  Investors,
  Pager,
  Select,
  TABS,
  buttonClass,
  card,
  inputClass,
  money,
  n,
  roundDate,
  td,
  th,
  type TabKey,
} from "@/app/admin/fund-database/db/ui";

// The Funds Database in the portal (v13 shape, fdb_ tables): overview, search,
// add, staged changes and publish, review, versions. Matching does not read
// these tables.
export const dynamic = "force-dynamic";
// Publishing runs in server actions on this page.
export const maxDuration = 300;

type Params = Record<string, string | string[] | undefined>;

const backLink =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading";

function one(params: Params, key: string) {
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function hrefWith(params: Params, patch: Record<string, string>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const text = Array.isArray(value) ? value[0] : value;
    if (text) search.set(key, text);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value) search.set(key, value);
    else search.delete(key);
  }
  return `/admin/fund-database/db?${search.toString()}`;
}

export default async function FundsDatabasePage({ searchParams }: { searchParams: Params }) {
  await requireAdmin();
  const tabParam = one(searchParams, "tab");
  const tab: TabKey = (TABS.map(([key]) => key) as string[]).includes(tabParam) ? (tabParam as TabKey) : "overview";
  const query = one(searchParams, "q");
  const page = Math.max(0, Number(one(searchParams, "page")) || 0);

  let body: React.ReactNode;
  let counts = { staged: 0, review: 0 };
  if (!isServiceRoleConfigured()) {
    body = <p className="text-body-sm text-error">Service role key is not configured.</p>;
  } else {
    const supabase = createServiceClient();
    const read = fdbRead(supabase);
    try {
      const staging = await loadStaging(supabase);
      counts = { staged: staging.batches.length, review: staging.conflictCount };
      if (tab === "overview") body = <OverviewTab overview={await read.overview()} />;
      else if (tab === "firms" || tab === "needs") {
        const filters = pickFilters(searchParams, ["type", "region", "hqCountry", "source", "stage", "industry", "websiteCheck", "contacts", "deals", "financingType", "mandate"]);
        // Needs Contacts (brief 4.6): firms with no contacts, not merged away or inactive.
        if (tab === "needs") filters.needsContacts = "yes";
        const [facets, result] = await Promise.all([read.facets(), read.firms(query, filters, page)]);
        body = (
          <>
            {tab === "needs" ? (
              <p className="mb-md max-w-prose text-body-sm text-muted">
                {n(result.total)} firms have no contacts, so they can&apos;t be emailed. Matching finds contacts for the ones a client needs when its list is
                final; the rest wait here. Add a contact from the firm&apos;s page or with Add a Contact.
              </p>
            ) : null}
            <form className={`${card} mb-md flex flex-wrap items-end gap-md p-md`} method="get">
              <input type="hidden" name="tab" value={tab} />
              <label className="flex min-w-[16rem] flex-1 flex-col gap-xs text-label uppercase tracking-label text-muted">
                Firm name, website or FirmID
                <input name="q" defaultValue={query} className={`${inputClass} normal-case tracking-normal`} placeholder="Firm name" />
              </label>
              <Select name="type" label="Type" value={filters.type} options={facets.type} />
              <Select name="region" label="Region" value={filters.region} options={facets.region} />
              <Select name="hqCountry" label="HQ Country" value={filters.hqCountry} options={facets.hqCountry} />
              <Select name="stage" label="Stage" value={filters.stage} options={facets.stage} />
              <Select name="industry" label="Industry" value={filters.industry} options={facets.industry} />
              <Select name="source" label="Source" value={filters.source} options={facets.source} />
              <Select name="websiteCheck" label="Website Check" value={filters.websiteCheck} options={facets.websiteCheck} />
              <Select name="financingType" label="Financing Type" value={filters.financingType} options={["Equity", "Debt", "Equity & Debt"]} />
              <Select name="mandate" label="Mandate" value={filters.mandate} options={["any", ...MANDATE_LABELS]} />
              {tab === "firms" ? <Select name="contacts" label="Has Contacts" value={filters.contacts} options={["yes", "no"]} /> : null}
              <Select name="deals" label="Has Deals" value={filters.deals} options={["yes", "no"]} />
              <button className={buttonClass} type="submit">
                Search
              </button>
            </form>
            <div className={`${card} overflow-x-auto`}>
              <table className="w-full min-w-[820px] text-body-sm">
                <thead>
                  <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                    <th className={th}>Firm</th>
                    <th className={th}>Type</th>
                    <th className={th}>HQ</th>
                    <th className={th}>Stage</th>
                    <th className={th}>Financing</th>
                    <th className={`${th} text-right`}>Contacts</th>
                    <th className={`${th} text-right`}>Rounds</th>
                    <th className={th}>Last Deal</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((firm) => (
                    <tr key={firm.id} className="border-b border-border last:border-b-0">
                      <td className={td}>
                        <FirmLink id={firm.id} name={firm.name} />
                        <span className="block text-label text-muted">
                          {firm.id}
                          {firm.domain ? ` · ${firm.domain}` : ""}
                          {firm.statusNote ? ` · ${firm.statusNote}` : ""}
                        </span>
                      </td>
                      <td className={`${td} text-secondary`}>{firm.type}</td>
                      <td className={`${td} text-secondary`}>{firm.hq}</td>
                      <td className={`${td} text-secondary`}>{firm.stage}</td>
                      <td className={`${td} text-secondary`}>{firm.financingType}</td>
                      <td className={`${td} text-right font-mono`}>{n(firm.contacts)}</td>
                      <td className={`${td} text-right font-mono`}>{n(firm.rounds)}</td>
                      <td className={`${td} text-secondary`}>{firm.lastDeal}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager total={result.total} page={page} size={PAGE_SIZE} href={(next) => hrefWith(searchParams, { page: String(next) })} />
          </>
        );
      } else if (tab === "contacts") {
        const filters = pickFilters(searchParams, ["status", "emailCheck", "partner", "firmType", "hqCountry"]);
        const [facets, result] = await Promise.all([read.facets(), read.contacts(query, filters, page)]);
        body = (
          <>
            <form className={`${card} mb-md flex flex-wrap items-end gap-md p-md`} method="get">
              <input type="hidden" name="tab" value="contacts" />
              <label className="flex min-w-[16rem] flex-1 flex-col gap-xs text-label uppercase tracking-label text-muted">
                Name, email, title or firm
                <input name="q" defaultValue={query} className={`${inputClass} normal-case tracking-normal`} />
              </label>
              <Select name="status" label="Status" value={filters.status} options={["usable", "blocked"]} />
              <Select name="emailCheck" label="Email Check" value={filters.emailCheck} options={facets.emailCheck} />
              <Select name="partner" label="Is Partner" value={filters.partner} options={["yes"]} />
              <Select name="firmType" label="Firm Type" value={filters.firmType} options={facets.type} />
              <Select name="hqCountry" label="Firm HQ Country" value={filters.hqCountry} options={facets.hqCountry} />
              <button className={buttonClass} type="submit">
                Search
              </button>
            </form>
            <div className={`${card} overflow-x-auto`}>
              <table className="w-full min-w-[820px] text-body-sm">
                <thead>
                  <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                    <th className={th}>Person</th>
                    <th className={th}>Title</th>
                    <th className={th}>Firm</th>
                    <th className={th}>Email</th>
                    <th className={th}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((contact) => (
                    <tr key={contact.id} className="border-b border-border last:border-b-0">
                      <td className={td}>
                        <span className="text-heading">{contact.name || "(no name)"}</span>
                        <span className="block text-label text-muted">
                          {contact.id}
                          {contact.place ? ` · ${contact.place}` : ""}
                        </span>
                      </td>
                      <td className={`${td} text-secondary`}>
                        {contact.title}
                        {contact.partner === "Yes" ? <span className="ml-xs text-label text-muted">partner</span> : null}
                      </td>
                      <td className={td}>
                        <FirmLink id={contact.firmId} name={contact.firm} />
                      </td>
                      <td className={`${td} font-mono text-secondary`}>{contact.email}</td>
                      <td className={`${td} ${contact.status ? "text-warning" : "text-secondary"}`}>
                        {contact.status ?? "Usable"}
                        {contact.emailCheck ? <span className="block text-label text-muted">email check: {contact.emailCheck}</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager total={result.total} page={page} size={PAGE_SIZE} href={(next) => hrefWith(searchParams, { page: String(next) })} />
          </>
        );
      } else if (tab === "deals") {
        const filters = pickFilters(searchParams, ["roundType", "year", "currency", "leadOnly", "firmId"]);
        const [facets, result] = await Promise.all([read.facets(), read.rounds(query, filters, page)]);
        body = (
          <>
            <form className={`${card} mb-md flex flex-wrap items-end gap-md p-md`} method="get">
              <input type="hidden" name="tab" value="deals" />
              <label className="flex min-w-[16rem] flex-1 flex-col gap-xs text-label uppercase tracking-label text-muted">
                Company or investor
                <input name="q" defaultValue={query} className={`${inputClass} normal-case tracking-normal`} />
              </label>
              <Select name="roundType" label="Round" value={filters.roundType} options={facets.roundType} />
              <Select name="year" label="Year" value={filters.year} options={facets.year} />
              <Select name="currency" label="Currency" value={filters.currency} options={facets.currency} />
              <Select name="leadOnly" label="Lead Known" value={filters.leadOnly} options={["yes"]} />
              {filters.firmId ? <input type="hidden" name="firmId" value={filters.firmId} /> : null}
              <button className={buttonClass} type="submit">
                Search
              </button>
            </form>
            <p className="mb-sm text-body-sm text-muted">One row per round, with every investor recorded in it: leads first, then firms in the database, then name-only investors.</p>
            <div className={`${card} overflow-x-auto`}>
              <table className="w-full min-w-[820px] text-body-sm">
                <thead>
                  <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                    <th className={th}>Company</th>
                    <th className={th}>Round</th>
                    <th className={th}>Date</th>
                    <th className={`${th} text-right`}>Amount</th>
                    <th className={th}>Investors</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((round) => (
                    <tr key={round.id} className="border-b border-border last:border-b-0">
                      <td className={td}>
                        <CompanyLink id={round.companyId} name={round.company} />
                        <span className="block text-label text-muted">{round.id}</span>
                      </td>
                      <td className={`${td} text-secondary`}>{round.type}</td>
                      <td className={`${td} whitespace-nowrap text-secondary`}>{roundDate(round.date, round.precision)}</td>
                      <td className={`${td} whitespace-nowrap text-right font-mono`}>{money(round.amount, round.currency)}</td>
                      <td className={td}>
                        <Investors list={round.investors} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager total={result.total} page={page} size={PAGE_SIZE} href={(next) => hrefWith(searchParams, { page: String(next) })} />
          </>
        );
      } else if (tab === "companies") {
        const result = await read.companies(query, page);
        body = (
          <>
            <form className={`${card} mb-md flex flex-wrap items-end gap-md p-md`} method="get">
              <input type="hidden" name="tab" value="companies" />
              <label className="flex min-w-[16rem] flex-1 flex-col gap-xs text-label uppercase tracking-label text-muted">
                Company name, spelling, website or CompanyID
                <input name="q" defaultValue={query} className={`${inputClass} normal-case tracking-normal`} />
              </label>
              <button className={buttonClass} type="submit">
                Search
              </button>
            </form>
            <div className={`${card} overflow-x-auto`}>
              <table className="w-full min-w-[720px] text-body-sm">
                <thead>
                  <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                    <th className={th}>Company</th>
                    <th className={th}>Sector · Vertical</th>
                    <th className={`${th} text-right`}>Rounds</th>
                    <th className={th}>Last Round</th>
                    <th className={`${th} text-right`}>Investors in DB</th>
                    <th className={`${th} text-right`}>Investors Named</th>
                    <th className={th}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((company) => (
                    <tr key={company.id} className="border-b border-border last:border-b-0">
                      <td className={td}>
                        <CompanyLink id={company.id} name={company.name} />
                        <span className="block text-label text-muted">
                          {company.id}
                          {company.variants && company.variants !== company.name ? ` · ${company.variants}` : ""}
                        </span>
                      </td>
                      <td className={`${td} text-secondary`}>
                        {company.vertical ? (
                          <>
                            {company.sector} · {company.vertical}
                            {company.aiFilled && /Sector|Vertical/.test(company.aiFilled) ? <span className="ml-xs text-label text-muted">AI</span> : null}
                          </>
                        ) : (
                          <span className="text-muted">to fill</span>
                        )}
                      </td>
                      <td className={`${td} text-right font-mono`}>{n(company.rounds)}</td>
                      <td className={`${td} text-secondary`}>{company.lastRound}</td>
                      <td className={`${td} text-right font-mono`}>{n(company.investorsInDb)}</td>
                      <td className={`${td} text-right font-mono`}>{n(company.investorsNamed)}</td>
                      <td className={`${td} text-secondary`}>{company.status ?? "active"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager total={result.total} page={page} size={PAGE_SIZE} href={(next) => hrefWith(searchParams, { page: String(next) })} />
          </>
        );
      } else if (tab === "dedicated") {
        const dedicated = await loadDedicated(supabase);
        body = <DedicatedPanel funds={dedicated.funds} staged={dedicated.staged} initialGroup={one(searchParams, "group")} />;
      } else if (tab === "add") {
        body = <AddPanel kind={one(searchParams, "kind")} lists={await formLists(supabase)} prefill={addFirmPrefill(searchParams)} />;
      } else if (tab === "materials") {
        body = <MaterialsPanel files={await listFiles(supabase)} />;
      } else if (tab === "carry") {
        const clients = await loadCarryClients(supabase);
        if (!clients.ok) body = <p className="text-body-sm text-error">{clients.error}</p>;
        else {
          const picked = clients.value.find((client) => client.clientId === one(searchParams, "client")) ?? clients.value[0] ?? null;
          const items = picked ? await loadCarryItems(supabase, picked.clientId) : null;
          body =
            items && !items.ok ? (
              <p className="text-body-sm text-error">{items.error}</p>
            ) : (
              <CarryPanel clients={clients.value} picked={picked?.clientId ?? null} items={items?.ok ? items.value : []} />
            );
        }
      } else if (tab === "staged") {
        body = <PublishPanel batches={staging.batches} latest={staging.versions[0]?.version ?? null} publishing={staging.publishing?.version ?? null} />;
      } else if (tab === "review") {
        body = <ReviewPanel conflicts={staging.conflicts} proposals={await read.proposals()} lists={(await formLists(supabase)).sectors} />;
      } else {
        body = <VersionsPanel versions={staging.versions} />;
      }
    } catch (err) {
      body = <p className="text-body-sm text-error">{errorText(err) || FDB_SQL_NOTE}</p>;
    }
  }

  return (
    <>
      <PageHeader
        title="Funds Database"
        description="The master copy of the fund data (v13 shape). Changes are staged, then published as a new version. Live matching does not read these tables yet."
        actions={
          <div className="flex flex-wrap gap-sm">
            <Link prefetch={false} href="/admin/fund-database/versions" className={backLink}>
              Database Versions Controls
            </Link>
            <Link prefetch={false} href="/admin/fund-database" className={backLink}>
              ← Fund Database
            </Link>
          </div>
        }
      />
      <DbNav active={tab} counts={counts} />
      {body}
    </>
  );
}

function OverviewTab({ overview }: { overview: Awaited<ReturnType<ReturnType<typeof fdbRead>["overview"]>> }) {
  const t = overview.tiles;
  const tiles: [string, number, string?][] = [
    ["Firms", t.firms, `${n(t.firmsWithContacts)} with contacts`],
    ["Firms With Deals", t.firmsWithDeals, `${n(t.firmsDealsLast12m)} with a deal in the last 12 months`],
    ["Contacts", t.contacts, `${n(t.contactsUsable)} usable (email, no status)`],
    ["Marked Partner", t.partners, "Is Partner = Yes (too broad today)"],
    ["Companies", t.companies],
    ["Rounds", t.rounds, `${n(t.roundsDated)} dated · ${n(t.roundsWithAmount)} with amount · ${n(t.roundsMultiInvestor)} with 2+ investors`],
    ["Round Investors", t.roundInvestors, `${n(t.nameOnly)} name only · ${n(t.leadFlags)} lead flags · ${n(t.boardSeats)} board seats`],
    ["Sibling Pairs", t.similarityPairs, "similar firms, top 20 per firm"],
    ["Needs Contacts", t.firmsNeedContacts, "firms with no contacts"],
    ["Invests in Funds", t.firmsInvestInFunds, "Fund of Funds (LP)"],
    ["Companies Classified", t.companiesWithVertical, `of ${n(t.companies)} have sector and vertical`],
    ["Verticals Proposed", t.verticalsProposed, "waiting for approval on Review"],
    ["Staged Batches", t.stagedBatches, "waiting for Publish"],
    ["Open Conflicts", t.openConflicts, "waiting for Review"],
  ];
  if (!overview.version) {
    return (
      <p className={`${card} p-lg text-body-sm text-secondary`}>
        The tables are empty. Load v13 on{" "}
        <Link className="underline" href="/admin/fund-database/versions#fdb">
          Database Versions Controls
        </Link>
        .
      </p>
    );
  }
  return (
    <>
      <p className="mb-md text-body-sm text-muted">Version v{overview.version}.</p>
      <div className="grid gap-md sm:grid-cols-2 lg:grid-cols-5">
        {tiles.map(([label, value, note]) => (
          <div key={label} className={`${card} p-md`}>
            <p className="text-label uppercase tracking-label text-muted">{label}</p>
            <p className="mt-xs text-h3 font-light text-heading">{n(value)}</p>
            {note ? <p className="mt-xs text-label text-muted">{note}</p> : null}
          </div>
        ))}
      </div>
      <div className="mt-xl grid gap-lg md:grid-cols-2 xl:grid-cols-3">
        {Object.entries(overview.groups ?? {})
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([group, items]) => {
            const total = items.reduce((sum, [, count]) => sum + count, 0);
            return (
              <div key={group} className={`${card} p-md`}>
                <h3 className="mb-sm text-body-sm font-medium text-heading">{group}</h3>
                <ul className="space-y-xs text-body-sm">
                  {items.slice(0, 12).map(([key, count]) => (
                    <li key={key} className="flex justify-between gap-md">
                      <span className="truncate text-secondary" title={key}>
                        {key}
                      </span>
                      <span className="whitespace-nowrap font-mono text-heading">
                        {n(count)} <span className="text-muted">{Math.round((count / Math.max(total, 1)) * 100)}%</span>
                      </span>
                    </li>
                  ))}
                  {items.length > 12 ? <li className="text-label text-muted">and {n(items.length - 12)} more</li> : null}
                </ul>
              </div>
            );
          })}
      </div>
    </>
  );
}

