"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { StagePill } from "@/components/stage-pill";
import { ClientBadge } from "@/app/admin/client-badge";
import { NudgeButton } from "@/app/admin/clients/[id]/nudge-button";
import { panelTitle } from "@/app/admin/panel-title";
import { nextActionText, nextTurn } from "@/lib/progress";
import type { Client } from "@/lib/types";
import { contactName } from "@/lib/match-only";
import { adminLists, relationshipOf } from "@/lib/relationship";

function clientName(client: Client) {
  return contactName(
    client,
    [client.first_name, client.last_name].filter(Boolean).join(" ") || client.founder_name,
  );
}

function matches(client: Client, needle: string) {
  if (!needle) return true;
  return [
    client.company_name,
    client.first_name,
    client.last_name,
    client.founder_name,
    client.email,
    client.founder_email,
    client.raise_stage,
    client.vertical,
    client.sector,
    client.geography,
    client.stage,
    client.status,
  ]
    .filter(Boolean)
    .some((value) => value!.toLowerCase().includes(needle));
}

/**
 * The clients on Clients & Prospects. Active Clients (Service Order signed and
 * Setup Fee paid: the rule in lib/relationship.ts) come first, in parts: Live,
 * Rupert's Turn, Client's Turn and Matching Only. `children` (Prospects) come
 * next: a clients row not signed and paid is a prospect at Agreements and is
 * listed there, not here. Any left over (a test pilot, the demo client) are
 * listed as Not Signed Yet. Archived is folded away at the bottom.
 */
export function ClientTable({
  clients,
  nudgeable = [],
  paused = [],
  actions,
  children,
}: {
  clients: Client[];
  nudgeable?: string[];
  /** Clients whose campaign is paused now: a live one reads Paused, not Live. */
  paused?: string[];
  /** Shown beside the search: Add Client. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  const groups = useMemo(() => {
    // Prospects at Agreements are left out here: the Prospects table lists them.
    const lists = adminLists(clients.filter((client) => matches(client, needle)));
    return { active: lists.active, prospects: lists.notSignedYet, matchOnly: lists.matchOnly, archived: lists.archived };
  }, [clients, needle]);

  return (
    <div className="grid gap-lg">
      {clients.length > 0 ? (
        <ActiveClients
          active={groups.active}
          matchOnly={groups.matchOnly}
          searching={Boolean(needle)}
          paused={paused}
          actions={actions}
          search={
            <input
              className="w-56 rounded-md border border-border bg-background px-sm py-xs text-body-sm text-body outline-none focus:border-primary"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search clients"
              aria-label="Search clients"
            />
          }
        />
      ) : null}
      {children}
      {groups.prospects.length > 0 ? (
        <section className="rounded-card border border-border bg-surface">
          <div className="flex flex-wrap items-baseline gap-x-md border-b border-border px-lg py-sm">
            <h2 className={panelTitle}>
              Not Signed Yet <span className="text-muted">({groups.prospects.length})</span>
            </h2>
            <p className="text-body-sm text-muted">
              {groups.prospects.some((client) => client.is_demo) ? "Not in Active Clients or Prospects: test pilots and the demo client." : "Not signed or paid, and not in Prospects: test pilots."}
            </p>
          </div>
          <ClientRows clients={groups.prospects} nudgeable={nudgeable} paused={paused} />
        </section>
      ) : null}
      {groups.archived.length > 0 || (!needle && clients.length > 0) ? (
        <details
          className="group rounded-card border border-border bg-surface"
          open={Boolean(needle) && groups.archived.length > 0}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between px-lg py-sm">
            <span className={panelTitle}>
              Archived <span className="text-muted">({groups.archived.length})</span>
            </span>
            <span className="text-body-sm text-muted group-open:hidden">Show</span>
            <span className="hidden text-body-sm text-muted group-open:inline">Hide</span>
          </summary>
          <div className="border-t border-border">
            {groups.archived.length === 0 ? <p className="px-lg py-md text-body-sm text-muted">Nothing archived.</p> : <ClientRows clients={groups.archived} paused={paused} />}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** Company, Client, Status (what is left). One set for every table here, so the columns line up down the page. */
const COLUMN_WIDTHS = ["36%", "30%", undefined];
const th = "px-lg py-sm font-medium";
const td = "px-lg py-sm";

function Columns({ nudge }: { nudge?: boolean }) {
  return (
    <colgroup>
      {COLUMN_WIDTHS.map((width, index) => (
        <col key={index} style={width ? { width } : undefined} />
      ))}
      {nudge ? <col style={{ width: "120px" }} /> : null}
    </colgroup>
  );
}

function ColumnHeads({ nudge }: { nudge?: boolean }) {
  return (
    <thead>
      <tr className="border-b border-border text-label uppercase tracking-label text-muted">
        <th className={th}>Company</th>
        <th className={th}>Client</th>
        <th className={th}>Status</th>
        {nudge ? <th className={th} aria-label="Nudge" /> : null}
      </tr>
    </thead>
  );
}

/**
 * Active Clients: one table, so its parts share their columns. Live clients
 * come first and have no turn: their campaign is running (or paused). The
 * others are split by whose move it is, by the same rule as the client page's
 * next step. Matching Only is last.
 */
function ActiveClients({
  active,
  matchOnly,
  searching,
  paused,
  search,
  actions,
}: {
  active: Client[];
  matchOnly: Client[];
  searching: boolean;
  paused: string[];
  search: ReactNode;
  actions?: ReactNode;
}) {
  const live = active.filter((c) => c.stage === "live");
  const before = active.filter((c) => c.stage !== "live");
  const owner = (client: Client) => nextTurn(client).owner;
  const parts = [
    { id: "live", label: "Live", clients: live },
    { id: "rupert", label: "Rupert's Turn", clients: before.filter((c) => owner(c) === "admin") },
    { id: "client", label: "Client's Turn", clients: before.filter((c) => owner(c) === "client") },
    { id: "none", label: "Nothing Pending", clients: before.filter((c) => owner(c) === "none") },
    { id: "match", label: "Matching Only", clients: matchOnly },
  ].filter((part) => part.clients.length > 0);

  return (
    <section className="rounded-card border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-lg py-sm">
        <h2 className={panelTitle}>
          Active Clients <span className="text-muted">({active.length})</span>
        </h2>
        <div className="flex flex-wrap items-center gap-sm">
          {search}
          {actions}
        </div>
      </div>
      {parts.length === 0 ? (
        <p className="px-lg py-md text-body-sm text-muted">{searching ? "No clients match your search." : "No active clients yet."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] table-fixed text-left text-body-sm">
            <Columns />
            <ColumnHeads />
            {parts.map((part) => (
              <tbody key={part.id}>
                <tr className={`border-b border-border ${part.id === "rupert" ? "bg-primary-tint" : "bg-background"}`}>
                  <th scope="rowgroup" colSpan={COLUMN_WIDTHS.length} className={`px-lg py-xs text-left text-label uppercase tracking-label ${part.id === "rupert" ? "text-primary" : "text-secondary"}`}>
                    {part.label} <span className="font-normal text-muted">({part.clients.length})</span>
                  </th>
                </tr>
                {part.clients.map((client) => (
                  <ClientRow key={client.id} client={client} paused={paused} />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}

/** A table of clients outside Active Clients, with the same columns. */
function ClientRows({ clients, nudgeable, paused }: { clients: Client[]; /** These rows get a Nudge button. */ nudgeable?: string[]; paused: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] table-fixed text-left text-body-sm">
        <Columns nudge={Boolean(nudgeable)} />
        <ColumnHeads nudge={Boolean(nudgeable)} />
        <tbody>
          {clients.map((client) => (
            <ClientRow key={client.id} client={client} nudgeable={nudgeable} paused={paused} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

const pill = "inline-flex whitespace-nowrap rounded-full px-sm py-xs text-body-sm";

/**
 * One word for where a client stands. A live client is Live, or Paused while
 * its campaign is paused. Before Live it is the stage, with the next step in
 * the hover text. A Matching Only client has no steps.
 */
function Status({ client, paused }: { client: Client; paused: boolean }) {
  if (client.is_match_only) return <span className="text-muted">–</span>;
  // Only archived rows get here as prospects: open ones are in the Prospects table.
  if (relationshipOf(client) === "prospect") {
    return (
      <span className="text-secondary" title={nextActionText(client)}>
        Prospect · Agreements
      </span>
    );
  }
  if (client.stage === "live") {
    return paused ? <span className={`${pill} bg-warning/10 text-warning`}>Paused</span> : <span className={`${pill} bg-success/10 text-success`}>Live</span>;
  }
  return (
    <span title={nextActionText(client)}>
      <StagePill stage={client.stage} />
    </span>
  );
}

function ClientRow({ client, nudgeable, paused }: { client: Client; nudgeable?: string[]; paused: string[] }) {
  const router = useRouter();
  const href = `/admin/clients/${client.id}`;
  const person = clientName(client);
  return (
    <tr className="cursor-pointer border-b border-border last:border-b-0 transition-colors duration-hover hover:bg-background" onClick={() => router.push(href)}>
      <td className={`${td} truncate`}>
        <Link
          prefetch={false}
          href={href}
          onClick={(event) => event.stopPropagation()}
          className="text-primary no-underline transition-colors duration-hover hover:text-primary-hover"
        >
          {client.company_name || "No company yet"}
        </Link>
        <ClientBadge client={client} />
      </td>
      <td className={`${td} truncate text-secondary`}>{person || <span className="text-muted">–</span>}</td>
      <td className={td}>
        <Status client={client} paused={paused.includes(client.id)} />
      </td>
      {nudgeable ? (
        <td className={`${td} text-right`} onClick={(event) => event.stopPropagation()}>
          {nudgeable.includes(client.id) ? <NudgeButton clientId={client.id} /> : null}
        </td>
      ) : null}
    </tr>
  );
}
