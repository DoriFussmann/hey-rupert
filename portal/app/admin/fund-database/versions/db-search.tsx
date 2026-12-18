"use client";

// Search inside DB Overview: funds and contacts (searched on the server, with
// name suggestions as you type) and deals (loaded once, searched here).

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  loadDbDeals,
  loadDbFacets,
  loadDbFirm,
  searchDbContacts,
  searchDbFirms,
  suggestDb,
} from "@/app/admin/fund-database/versions/update-actions";
import {
  FIRM_DETAIL,
  fold,
  type DealRound,
  type DirContact,
  type DirFirm,
  type DirectoryFacets,
  type RoundInvestor,
} from "@/lib/fund-db/directory";
import { splitStored } from "@/lib/fund-db/schema";

function n(value: number) {
  return value.toLocaleString("en-US");
}

const input =
  "w-full rounded-md border border-border bg-background px-md py-xs text-body-sm text-heading placeholder:text-muted focus:border-primary focus:outline-none";
const select = "rounded-md border border-border bg-background px-sm py-xs text-body-sm text-heading";
const th = "px-sm py-xs text-left text-label font-normal uppercase tracking-label text-muted";
const td = "px-sm py-xs align-top";

/** A text box that offers names as you type (from `suggest`), with a short pause between asks. */
function SuggestBox({
  value,
  onChange,
  placeholder,
  suggest,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  suggest: (query: string) => Promise<string[]>;
  label: string;
}) {
  const listId = useId();
  const [options, setOptions] = useState<string[]>([]);
  const asked = useRef(0);
  useEffect(() => {
    const query = value.trim();
    if (query.length < 2) {
      setOptions([]);
      return;
    }
    const ticket = (asked.current += 1);
    const timer = setTimeout(async () => {
      const names = await suggest(query);
      if (ticket === asked.current) setOptions(names);
    }, 200);
    return () => clearTimeout(timer);
  }, [value, suggest]);
  return (
    <>
      <input
        type="search"
        aria-label={label}
        list={listId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className={input}
        autoComplete="off"
      />
      <datalist id={listId}>
        {options.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
    </>
  );
}

function Filter({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="flex flex-col gap-2xs text-body-sm">
      <span className="text-label uppercase tracking-label text-muted">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className={select}>
        <option value="">All</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const facetOptions = (items: { value: string; count: number }[] | undefined, top = 80) =>
  (items ?? []).slice(0, top).map((item) => ({
    value: item.value,
    label: `${item.value} (${n(item.count)})`,
  }));
const withWithout = (what: string) => [
  { value: "with", label: `With ${what}` },
  { value: "without", label: `Without ${what}` },
];

function useFacets() {
  const [facets, setFacets] = useState<DirectoryFacets | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadDbFacets().then((result) => {
      if (!live) return;
      if (result.ok) setFacets(result.facets);
      else setError(result.error);
    });
    return () => {
      live = false;
    };
  }, []);
  return { facets, error };
}

/** Runs a search after a short pause in typing; the latest answer wins. */
function useSearch<T>(run: () => Promise<{ ok: true; total: number; rows: T[] } | { ok: false; error: string }>, deps: unknown[]) {
  const [result, setResult] = useState<{ total: number; rows: T[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);
  useEffect(() => {
    const ticket = (asked.current += 1);
    setBusy(true);
    const timer = setTimeout(async () => {
      const answer = await run();
      if (ticket !== asked.current) return;
      setBusy(false);
      if (answer.ok) {
        setResult({ total: answer.total, rows: answer.rows });
        setError(null);
      } else setError(answer.error);
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { result, error, busy };
}

function Shown({ total, shown, busy, unit }: { total: number; shown: number; busy: boolean; unit: string }) {
  return (
    <p className="text-body-sm text-muted" role="status">
      {busy ? "Searching…" : total > shown ? `Showing ${n(shown)} of ${n(total)} ${unit}.` : `${n(total)} ${unit}.`}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Funds

export function FirmSearch({ onOpen }: { onOpen: (firmId: string) => void }) {
  const { facets, error: facetError } = useFacets();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const set = (key: string) => (value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const { result, error, busy } = useSearch<DirFirm>(() => searchDbFirms({ query, filters }), [query, JSON.stringify(filters)]);
  const suggestFirms = useMemo(
    () => async (q: string) => {
      const answer = await suggestDb({ kind: "firms", query: q });
      return answer.ok ? answer.names : [];
    },
    [],
  );

  return (
    <section className="rounded-card border border-border bg-surface px-lg py-md">
      <h4 className="text-body-sm font-medium text-heading">Find a Fund</h4>
      <p className="mb-sm text-body-sm text-muted">By name, website or FirmID. The first search of a version takes up to a minute.</p>
      <SuggestBox value={query} onChange={setQuery} placeholder="Fund name, e.g. Sequoia" suggest={suggestFirms} label="Fund name" />
      <div className="mt-sm grid grid-cols-2 gap-sm md:grid-cols-3 xl:grid-cols-5">
        <Filter label="Type" value={filters.type ?? ""} onChange={set("type")} options={facetOptions(facets?.type)} />
        <Filter label="Stage" value={filters.stage ?? ""} onChange={set("stage")} options={facetOptions(facets?.stage)} />
        <Filter label="Industry" value={filters.industry ?? ""} onChange={set("industry")} options={facetOptions(facets?.industry)} />
        <Filter label="Invests In" value={filters.geography ?? ""} onChange={set("geography")} options={facetOptions(facets?.geography)} />
        <Filter label="HQ Country" value={filters.hqCountry ?? ""} onChange={set("hqCountry")} options={facetOptions(facets?.hqCountry)} />
        <Filter label="Source" value={filters.source ?? ""} onChange={set("source")} options={facetOptions(facets?.source)} />
        <Filter
          label="Website Check"
          value={filters.websiteCheck ?? ""}
          onChange={set("websiteCheck")}
          options={facetOptions(facets?.websiteCheck)}
        />
        <Filter label="Contacts" value={filters.contacts ?? ""} onChange={set("contacts")} options={withWithout("contacts")} />
        <Filter label="Deals" value={filters.deals ?? ""} onChange={set("deals")} options={withWithout("deals")} />
      </div>
      {facetError || error ? (
        <p role="alert" className="mt-sm text-body-sm text-error">
          {facetError ?? error}
        </p>
      ) : null}
      <div className="mt-sm">
        <Shown total={result?.total ?? 0} shown={result?.rows.length ?? 0} busy={busy || !result} unit="funds" />
        {result && result.rows.length > 0 ? (
          <div className="mt-xs overflow-x-auto">
            <table className="w-full text-body-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className={th}>Fund</th>
                  <th className={th}>Type</th>
                  <th className={th}>Stage</th>
                  <th className={th}>HQ</th>
                  <th className={`${th} text-right`}>Contacts</th>
                  <th className={`${th} text-right`}>Deals</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((firm) => (
                  <tr key={firm.id} className="border-b border-border/60 hover:bg-background">
                    <td className={td}>
                      <button type="button" onClick={() => onOpen(firm.id)} className="text-left text-primary hover:underline">
                        {firm.name || "(no name)"}
                      </button>
                      <span className="ml-xs font-mono text-label text-muted">{firm.id}</span>
                    </td>
                    <td className={`${td} text-secondary`}>{firm.type}</td>
                    <td className={`${td} text-secondary`}>{firm.stage}</td>
                    <td className={`${td} text-secondary`}>{[firm.hqCity, firm.hqCountry].filter(Boolean).join(", ")}</td>
                    <td className={`${td} text-right font-mono`}>
                      {n(firm.contacts)}
                      {firm.contacts > firm.matchable ? <span className="text-muted"> ({n(firm.matchable)} matchable)</span> : null}
                    </td>
                    <td className={`${td} text-right font-mono`}>{firm.deals ? n(splitStored(firm.deals).length) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** One fund: its fields, contacts and deals. */
export function FirmDetail({ firmId, onClose }: { firmId: string; onClose: () => void }) {
  const [data, setData] = useState<{
    firm: DirFirm;
    contacts: DirContact[];
    rounds: DealRound[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    loadDbFirm(firmId).then((result) => {
      if (!live) return;
      if (result.ok) setData(result);
      else setError(result.error);
    });
    return () => {
      live = false;
    };
  }, [firmId]);

  return (
    <section className="rounded-card border border-primary/40 bg-surface px-lg py-md">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <h4 className="text-body font-medium text-heading">
          {data?.firm.name ?? "Fund"} <span className="font-mono text-body-sm text-muted">{firmId}</span>
        </h4>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-border px-md py-2xs text-body-sm text-secondary hover:text-heading"
        >
          Close Fund
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      ) : !data ? (
        <p role="status" className="text-body-sm text-muted">
          Loading…
        </p>
      ) : (
        <>
          {data.firm.website ? (
            <a href={data.firm.website} target="_blank" rel="noreferrer" className="text-body-sm text-primary hover:underline">
              {data.firm.website}
            </a>
          ) : null}
          <dl className="mt-sm grid gap-x-lg gap-y-xs text-body-sm sm:grid-cols-2 xl:grid-cols-3">
            {FIRM_DETAIL.filter(([key]) => data.firm[key]).map(([key, label]) => (
              <div key={key}>
                <dt className="text-label uppercase tracking-label text-muted">{label}</dt>
                <dd className="break-words text-heading">
                  {key === "linkedin" ? (
                    <a href={String(data.firm[key])} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                      {String(data.firm[key])}
                    </a>
                  ) : (
                    String(data.firm[key])
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <h5 className="mt-md text-body-sm font-medium text-heading">Deals ({n(data.rounds.length)})</h5>
          {data.rounds.length === 0 ? (
            <p className="text-body-sm text-muted">None listed.</p>
          ) : (
            <RoundTable rounds={data.rounds} current={firmId} />
          )}
          <h5 className="mt-md text-body-sm font-medium text-heading">Contacts ({n(data.contacts.length)})</h5>
          {data.contacts.length === 0 ? (
            <p className="text-body-sm text-muted">None.</p>
          ) : (
            <ContactTable contacts={data.contacts} withFirm={false} />
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Contacts

function ContactTable({ contacts, withFirm, onOpen }: { contacts: DirContact[]; withFirm: boolean; onOpen?: (firmId: string) => void }) {
  return (
    <div className="mt-xs overflow-x-auto">
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-border">
            <th className={th}>Name</th>
            <th className={th}>Title</th>
            {withFirm ? <th className={th}>Fund</th> : null}
            <th className={th}>Email</th>
            <th className={th}>Status</th>
            <th className={th}>Email Check</th>
            <th className={th}>LinkedIn</th>
          </tr>
        </thead>
        <tbody>
          {contacts.map((contact, index) => (
            <tr key={`${contact.email}-${index}`} className="border-b border-border/60">
              <td className={`${td} text-heading`}>{contact.name || "(no name)"}</td>
              <td className={`${td} text-secondary`}>{contact.title}</td>
              {withFirm ? (
                <td className={td}>
                  <button type="button" onClick={() => onOpen?.(contact.firmId)} className="text-left text-primary hover:underline">
                    {contact.firm}
                  </button>
                </td>
              ) : null}
              <td className={`${td} font-mono text-secondary`}>{contact.email}</td>
              <td className={`${td} ${contact.status ? "text-warning" : "text-muted"}`}>
                {contact.status || (contact.email ? "Matchable" : "No email")}
              </td>
              <td className={`${td} text-secondary`}>{contact.emailCheck}</td>
              <td className={td}>
                {contact.linkedin ? (
                  <a href={contact.linkedin} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                    Profile
                  </a>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ContactSearch({ onOpen }: { onOpen: (firmId: string) => void }) {
  const { facets } = useFacets();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const set = (key: string) => (value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const { result, error, busy } = useSearch<DirContact>(() => searchDbContacts({ query, filters }), [query, JSON.stringify(filters)]);
  const suggestPeople = useMemo(
    () => async (q: string) => {
      const answer = await suggestDb({ kind: "contacts", query: q });
      return answer.ok ? answer.names : [];
    },
    [],
  );

  return (
    <section className="rounded-card border border-border bg-surface px-lg py-md">
      <h4 className="text-body-sm font-medium text-heading">Find a Contact</h4>
      <p className="mb-sm text-body-sm text-muted">By name, email, title or fund name.</p>
      <SuggestBox
        value={query}
        onChange={setQuery}
        placeholder="Name or email, e.g. Sarah or @accel.com"
        suggest={suggestPeople}
        label="Contact"
      />
      <div className="mt-sm grid grid-cols-2 gap-sm md:grid-cols-3 xl:grid-cols-5">
        <Filter
          label="Status"
          value={filters.status ?? ""}
          onChange={set("status")}
          options={[
            { value: "matchable", label: "Matchable" },
            { value: "blocked", label: "Blocked" },
          ]}
        />
        <Filter
          label="Email Check"
          value={filters.emailCheck ?? ""}
          onChange={set("emailCheck")}
          options={facetOptions(facets?.emailCheck)}
        />
        <Filter label="LinkedIn" value={filters.linkedin ?? ""} onChange={set("linkedin")} options={withWithout("a LinkedIn profile")} />
        <Filter label="Fund Type" value={filters.type ?? ""} onChange={set("type")} options={facetOptions(facets?.type)} />
        <Filter
          label="Fund HQ Country"
          value={filters.hqCountry ?? ""}
          onChange={set("hqCountry")}
          options={facetOptions(facets?.hqCountry)}
        />
      </div>
      {error ? (
        <p role="alert" className="mt-sm text-body-sm text-error">
          {error}
        </p>
      ) : null}
      <div className="mt-sm">
        <Shown total={result?.total ?? 0} shown={result?.rows.length ?? 0} busy={busy || !result} unit="contacts" />
        {result && result.rows.length > 0 ? <ContactTable contacts={result.rows} withFirm onOpen={onOpen} /> : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Deals

/** A fund's part in a round: its name (opens the fund), and whether it led or followed on. */
function Investor({ investor, current, onOpen }: { investor: RoundInvestor; current?: string; onOpen?: (firmId: string) => void }) {
  const tags = [investor.lead ? "lead" : "", investor.followOn ? "follow-on" : ""].filter(Boolean).join(", ");
  const name =
    investor.firmId === current || !onOpen ? (
      <span className={investor.firmId === current ? "font-medium text-heading" : "text-heading"}>{investor.fund}</span>
    ) : (
      <button type="button" onClick={() => onOpen(investor.firmId)} className="text-left text-primary hover:underline">
        {investor.fund}
      </button>
    );
  return (
    <span className="whitespace-nowrap">
      {name}
      {tags ? <span className="text-muted"> ({tags})</span> : null}
    </span>
  );
}

/** One row per round: the company and round first, then every fund in the database that took part. */
function RoundTable({ rounds, current, onOpen }: { rounds: DealRound[]; current?: string; onOpen?: (firmId: string) => void }) {
  return (
    <div className="mt-xs overflow-x-auto">
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-border">
            <th className={th}>Date</th>
            <th className={th}>Company</th>
            <th className={th}>Round</th>
            <th className={`${th} text-right`}>Amount</th>
            <th className={th}>Investors in the Database</th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((round) => (
            <tr key={round.key} className="border-b border-border/60">
              <td className={`${td} whitespace-nowrap text-secondary`}>{round.date || "No date"}</td>
              <td className={`${td} font-medium text-heading`}>{round.company}</td>
              <td className={`${td} whitespace-nowrap text-secondary`}>{round.roundText || round.round}</td>
              <td className={`${td} whitespace-nowrap text-right font-mono`}>{round.amount}</td>
              <td className={td}>
                <span className="flex flex-wrap gap-x-sm gap-y-2xs">
                  {round.investors.map((investor, index) => (
                    <span key={investor.firmId}>
                      <Investor investor={investor} current={current} onOpen={onOpen} />
                      {index < round.investors.length - 1 ? <span className="text-muted">,</span> : null}
                    </span>
                  ))}
                </span>
                {round.others.length > 0 ? (
                  <span className="mt-2xs block text-muted" title="Named in the round; not in the database or not linked to it">
                    Also in the round: {round.others.join(", ")}
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ROUND_ORDER = ["Pre-Seed", "Pre-Seed/Seed", "Seed", "Series A", "Series B", "Series C and later", "Other round", "Undisclosed round"];
const months = (yyyymm: number) => Math.floor(yyyymm / 100) * 12 + Math.max(0, (yyyymm % 100) - 1);

function quantile(sorted: number[], share: number) {
  if (sorted.length === 0) return 0;
  const position = (sorted.length - 1) * share;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}
const money = (currency: string, millions: number) =>
  millions >= 1000
    ? `${currency}${(millions / 1000).toFixed(1)}b`
    : millions >= 10
      ? `${currency}${Math.round(millions)}m`
      : `${currency}${millions.toFixed(1)}m`;

export function DealsTab({ onOpen }: { onOpen: (firmId: string) => void }) {
  const [rounds, setRounds] = useState<DealRound[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [round, setRound] = useState("");
  const [year, setYear] = useState("");
  const [role, setRole] = useState("");
  const [fundType, setFundType] = useState("");
  const [fundHq, setFundHq] = useState("");
  const [period, setPeriod] = useState("24");
  const [currency, setCurrency] = useState("$");
  const [shown, setShown] = useState(100);

  useEffect(() => {
    let live = true;
    loadDbDeals().then((result) => {
      if (!live) return;
      if (result.ok) setRounds(result.rounds);
      else setError(result.error);
    });
    return () => {
      live = false;
    };
  }, []);

  const all = useMemo(() => rounds ?? [], [rounds]);
  const options = useMemo(() => {
    const count = (values: string[]) => {
      const map = new Map<string, number>();
      for (const value of values) if (value) map.set(value, (map.get(value) ?? 0) + 1);
      return map;
    };
    const kinds = count(all.map((item) => item.round));
    const years = count(all.map((item) => (item.when ? String(Math.floor(item.when / 100)) : "")));
    // A round counts once for each fund type or HQ country among its investors.
    const types = count(all.flatMap((item) => Array.from(new Set(item.investors.map((investor) => investor.fundType)))));
    const hqs = count(all.flatMap((item) => Array.from(new Set(item.investors.map((investor) => investor.fundHq)))));
    const currencies = count(all.map((item) => item.currency));
    const list = (map: Map<string, number>, order?: (a: string, b: string) => number) =>
      Array.from(map.entries())
        .sort(order ? (a, b) => order(a[0], b[0]) : (a, b) => b[1] - a[1])
        .map(([value, total]) => ({ value, label: `${value} (${n(total)})` }));
    return {
      rounds: list(kinds, (a, b) => ROUND_ORDER.indexOf(a) - ROUND_ORDER.indexOf(b)),
      years: list(years, (a, b) => b.localeCompare(a)),
      types: list(types),
      hqs: list(hqs),
      currencies: list(currencies),
    };
  }, [all]);

  const names = useMemo(
    () => Array.from(new Set(all.flatMap((item) => [item.company, ...item.investors.map((investor) => investor.fund)]))).filter(Boolean),
    [all],
  );
  const suggestNames = useMemo(
    () => async (q: string) => {
      const wanted = fold(q);
      return names
        .filter((name) => fold(name).includes(wanted))
        .sort((a, b) => Number(!fold(b).startsWith(wanted)) - Number(!fold(a).startsWith(wanted)) || a.length - b.length)
        .slice(0, 8);
    },
    [names],
  );

  // A fund filter keeps the rounds where one of the investors fits it; that investor is what Most Active counts.
  const fits = (investor: RoundInvestor) => (!fundType || investor.fundType === fundType) && (!fundHq || investor.fundHq === fundHq);
  const filtered = useMemo(() => {
    const wanted = fold(query);
    return all.filter((item) => {
      if (wanted && !fold(item.company).includes(wanted) && !item.investors.some((investor) => fold(investor.fund).includes(wanted)))
        return false;
      if (round && item.round !== round) return false;
      if (year && String(Math.floor(item.when / 100)) !== year) return false;
      const fitting = item.investors.filter(fits);
      if (fitting.length === 0) return false;
      if (role === "lead" && !fitting.some((investor) => investor.lead)) return false;
      if (role === "new" && fitting.every((investor) => investor.followOn)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, query, round, year, role, fundType, fundHq]);

  // Most active funds over the period, counted from the rounds shown.
  const active = useMemo(() => {
    const latest = Math.max(0, ...all.map((item) => item.when).filter((when) => when % 100 > 0));
    const span = period === "all" ? Infinity : Number(period);
    const funds = new Map<string, { firmId: string; fund: string; deals: number; led: number; rounds: Map<string, number> }>();
    for (const item of filtered) {
      if (span !== Infinity && (!item.when || months(latest) - months(item.when) >= span)) continue;
      for (const investor of item.investors.filter(fits)) {
        if (role === "lead" && !investor.lead) continue;
        if (role === "new" && investor.followOn) continue;
        const entry = funds.get(investor.firmId) ?? {
          firmId: investor.firmId,
          fund: investor.fund,
          deals: 0,
          led: 0,
          rounds: new Map<string, number>(),
        };
        entry.deals += 1;
        if (investor.lead) entry.led += 1;
        entry.rounds.set(item.round, (entry.rounds.get(item.round) ?? 0) + 1);
        funds.set(investor.firmId, entry);
      }
    }
    return {
      latest,
      rows: Array.from(funds.values())
        .sort((a, b) => b.deals - a.deals || b.led - a.led || a.fund.localeCompare(b.fund, "en"))
        .slice(0, 20)
        .map((entry) => ({ ...entry, usual: Array.from(entry.rounds.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "" })),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, period, all, role]);

  // Typical round size per round, in one currency: each round once, whatever the number of investors.
  const sizes = useMemo(() => {
    const byRound = new Map<string, number[]>();
    for (const item of filtered) {
      if (item.millions === null || item.currency !== currency) continue;
      const list = byRound.get(item.round) ?? [];
      list.push(item.millions);
      byRound.set(item.round, list);
    }
    return Array.from(byRound.entries())
      .sort((a, b) => ROUND_ORDER.indexOf(a[0]) - ROUND_ORDER.indexOf(b[0]))
      .map(([name, values]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return {
          round: name,
          deals: sorted.length,
          median: quantile(sorted, 0.5),
          low: quantile(sorted, 0.25),
          high: quantile(sorted, 0.75),
        };
      });
  }, [filtered, currency]);

  if (error)
    return (
      <p role="alert" className="text-body-sm text-error">
        {error}
      </p>
    );
  if (!rounds)
    return (
      <p role="status" className="text-body-sm text-muted">
        Loading deals… the first time takes up to a minute.
      </p>
    );

  const latestLabel = active.latest
    ? `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][(active.latest % 100) - 1]} ${Math.floor(active.latest / 100)}`
    : "";

  return (
    <div className="space-y-md">
      <section className="rounded-card border border-border bg-surface px-lg py-md">
        <h4 className="text-body-sm font-medium text-heading">Find a Deal</h4>
        <p className="mb-sm text-body-sm text-muted">
          One row per company and round, with every fund in the database that took part (leads first). Search by company or fund; the
          filters also apply to Most Active Funds and Round Sizes below.
        </p>
        <SuggestBox
          value={query}
          onChange={(value) => {
            setQuery(value);
            setShown(100);
          }}
          placeholder="Company or fund, e.g. Tano"
          suggest={suggestNames}
          label="Company or fund"
        />
        <div className="mt-sm grid grid-cols-2 gap-sm md:grid-cols-3 xl:grid-cols-5">
          <Filter label="Round" value={round} onChange={setRound} options={options.rounds} />
          <Filter label="Year" value={year} onChange={setYear} options={options.years} />
          <Filter
            label="Role"
            value={role}
            onChange={setRole}
            options={[
              { value: "lead", label: "Led the round" },
              { value: "new", label: "Not a follow-on" },
            ]}
          />
          <Filter label="Fund Type" value={fundType} onChange={setFundType} options={options.types} />
          <Filter label="Fund HQ Country" value={fundHq} onChange={setFundHq} options={options.hqs} />
        </div>
        <div className="mt-sm">
          <Shown total={filtered.length} shown={Math.min(shown, filtered.length)} busy={false} unit="rounds" />
          {filtered.length > 0 ? <RoundTable rounds={filtered.slice(0, shown)} onOpen={onOpen} /> : null}
          {filtered.length > shown ? (
            <button
              type="button"
              onClick={() => setShown((count) => count + 200)}
              className="mt-xs text-body-sm text-primary hover:underline"
            >
              Show more
            </button>
          ) : null}
        </div>
      </section>

      <div className="grid gap-md lg:grid-cols-2">
        <section className="rounded-card border border-border bg-surface px-lg py-md">
          <div className="flex flex-wrap items-center justify-between gap-sm">
            <h4 className="text-body-sm font-medium text-heading">Most Active Funds</h4>
            <select value={period} onChange={(event) => setPeriod(event.target.value)} className={select} aria-label="Period">
              <option value="12">Last 12 months</option>
              <option value="24">Last 24 months</option>
              <option value="all">All dated and undated deals</option>
            </select>
          </div>
          <p className="mb-sm text-body-sm text-muted">
            Deals in the period
            {latestLabel ? `, up to ${latestLabel} (the newest deal)` : ""}. Undated deals count only in “All”.
          </p>
          {active.rows.length === 0 ? (
            <p className="text-body-sm text-muted">No deals in this period.</p>
          ) : (
            <table className="w-full text-body-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className={th}>Fund</th>
                  <th className={`${th} text-right`}>Deals</th>
                  <th className={`${th} text-right`}>Led</th>
                  <th className={th}>Usual Round</th>
                </tr>
              </thead>
              <tbody>
                {active.rows.map((row) => (
                  <tr key={row.firmId} className="border-b border-border/60">
                    <td className={td}>
                      <button type="button" onClick={() => onOpen(row.firmId)} className="text-left text-primary hover:underline">
                        {row.fund}
                      </button>
                    </td>
                    <td className={`${td} text-right font-mono`}>{n(row.deals)}</td>
                    <td className={`${td} text-right font-mono`}>{row.led ? n(row.led) : ""}</td>
                    <td className={`${td} text-secondary`}>{row.usual}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="rounded-card border border-border bg-surface px-lg py-md">
          <div className="flex flex-wrap items-center justify-between gap-sm">
            <h4 className="text-body-sm font-medium text-heading">Round Sizes</h4>
            <select value={currency} onChange={(event) => setCurrency(event.target.value)} className={select} aria-label="Currency">
              {options.currencies.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <p className="mb-sm text-body-sm text-muted">
            The middle round size and the middle half of rounds, from rounds that give an amount in this currency (each round once). Pick a
            year above to see one year.
          </p>
          {sizes.length === 0 ? (
            <p className="text-body-sm text-muted">No amounts in this currency for these filters.</p>
          ) : (
            <table className="w-full text-body-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className={th}>Round</th>
                  <th className={`${th} text-right`}>Deals</th>
                  <th className={`${th} text-right`}>Typical</th>
                  <th className={`${th} text-right`}>Middle Half</th>
                </tr>
              </thead>
              <tbody>
                {sizes.map((row) => (
                  <tr key={row.round} className="border-b border-border/60">
                    <td className={`${td} text-heading`}>{row.round}</td>
                    <td className={`${td} text-right font-mono`}>{n(row.deals)}</td>
                    <td className={`${td} text-right font-mono`}>{money(currency, row.median)}</td>
                    <td className={`${td} text-right font-mono text-secondary`}>
                      {row.deals >= 4 ? `${money(currency, row.low)} to ${money(currency, row.high)}` : "Too few"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}
