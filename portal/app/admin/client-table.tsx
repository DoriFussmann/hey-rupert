"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ProgressBar } from "@/components/progress-bar";
import { StagePill } from "@/components/stage-pill";
import { ClientBadge } from "@/app/admin/client-badge";
import { NudgeButton } from "@/app/admin/clients/[id]/nudge-button";
import { panelTitle } from "@/app/admin/panel-title";
import { nextActionText, nextTurn, overallProgress } from "@/lib/progress";
import type { Client } from "@/lib/types";
import { contactName } from "@/lib/match-only";
import { PACKAGE_LABELS, packageOf } from "@/lib/package";
import { isKickoffReady } from "@/lib/service-order";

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
 * Setup Fee paid) come first, in three parts: Rupert's Turn, Client's Turn and
 * Matching Only. `children` (Follow Up Today and Prospects) come next. Clients
 * not signed or paid are in Prospects (`inPipeline`); any left over (a test
 * pilot) are listed as Not Signed Yet. Archived is folded away at the bottom.
 */
export function ClientTable({
  clients,
  nudgeable = [],
  inPipeline = [],
  children,
}: {
  clients: Client[];
  nudgeable?: string[];
  inPipeline?: string[];
  children?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  const groups = useMemo(() => {
    const shown = clients.filter((client) => matches(client, needle));
    return {
      active: shown.filter(
        (client) => !client.archived_at && !client.is_match_only && isKickoffReady(client),
      ),
      prospects: shown.filter(
        (client) => !client.archived_at && !client.is_match_only && !isKickoffReady(client) && !inPipeline.includes(client.id),
      ),
      matchOnly: shown.filter((client) => !client.archived_at && client.is_match_only),
      archived: shown.filter((client) => Boolean(client.archived_at)),
    };
  }, [clients, needle, inPipeline]);

  return (
    <div className="grid gap-lg">
      {clients.length > 0 ? (
        <ActiveClients
          active={groups.active}
          matchOnly={groups.matchOnly}
          searching={Boolean(needle)}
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
            <p className="text-body-sm text-muted">Not signed or paid, and not in Prospects: test pilots.</p>
          </div>
          <ClientRows clients={groups.prospects} nudgeable={nudgeable} />
        </section>
      ) : null}
      {groups.archived.length > 0 || (!needle && clients.length > 0) ? (
        <details
          className="group rounded-card border border-border bg-surface"
          open={Boolean(needle) && groups.archived.length > 0}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between px-lg py-sm">
            <span className={panelTitle}>
              Archived Clients <span className="text-muted">({groups.archived.length})</span>
            </span>
            <span className="text-body-sm text-muted group-open:hidden">Show</span>
            <span className="hidden text-body-sm text-muted group-open:inline">Hide</span>
          </summary>
          <div className="border-t border-border">
            {groups.archived.length === 0 ? <p className="px-lg py-md text-body-sm text-muted">No archived clients.</p> : <ClientRows clients={groups.archived} />}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** Company, Client, Stage, Campaign (what is left). One set for every table here, so the columns line up down the page. */
const COLUMN_WIDTHS = ["28%", "22%", "16%", undefined];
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
        <th className={th}>Stage</th>
        <th className={th}>Campaign</th>
        {nudge ? <th className={th} aria-label="Nudge" /> : null}
      </tr>
    </thead>
  );
}

/**
 * Active Clients: one table, so Rupert's Turn, Client's Turn and Matching Only
 * share their columns. Whose turn it is follows the same rule as the client
 * page's next step.
 */
function ActiveClients({ active, matchOnly, searching, search }: { active: Client[]; matchOnly: Client[]; searching: boolean; search: ReactNode }) {
  const owner = (client: Client) => nextTurn(client).owner;
  const parts = [
    { id: "rupert", label: "Rupert's Turn", clients: active.filter((c) => owner(c) === "admin"), empty: "Nothing on you here.", always: true },
    { id: "client", label: "Client's Turn", clients: active.filter((c) => owner(c) === "client"), empty: "Nothing waiting on clients here.", always: true },
    { id: "none", label: "Nothing Pending", clients: active.filter((c) => owner(c) === "none"), empty: "", always: false },
    { id: "match", label: "Matching Only", clients: matchOnly, empty: "", always: false },
  ]
    // Rupert's Turn and Client's Turn always show, so an empty one reads as "nothing to do"; the others only when used.
    .filter((part) => part.always || part.clients.length > 0);

  return (
    <section className="rounded-card border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-lg py-sm">
        <div className="flex flex-wrap items-baseline gap-x-md">
          <h2 className={panelTitle}>
            Active Clients <span className="text-muted">({active.length})</span>
          </h2>
          <p className="text-body-sm text-muted">Service Order signed and Setup Fee paid.</p>
        </div>
        {search}
      </div>
      {active.length === 0 && matchOnly.length === 0 ? (
        <p className="px-lg py-md text-body-sm text-muted">{searching ? "No clients match your search." : "No active clients yet."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] table-fixed text-left text-body-sm">
            <Columns />
            <ColumnHeads />
            {parts.map((part) => (
              <tbody key={part.id}>
                <tr className={`border-b border-border ${part.id === "rupert" ? "bg-primary-tint" : "bg-background"}`}>
                  <th scope="rowgroup" colSpan={COLUMN_WIDTHS.length} className={`px-lg py-xs text-left text-label uppercase tracking-label ${part.id === "rupert" ? "text-primary" : "text-secondary"}`}>
                    {part.label} <span className="font-normal text-muted">({part.clients.length})</span>
                  </th>
                </tr>
                {part.clients.length === 0 ? (
                  <tr className="border-b border-border">
                    <td colSpan={COLUMN_WIDTHS.length} className={`${td} text-muted`}>
                      {part.empty}
                    </td>
                  </tr>
                ) : (
                  part.clients.map((client) => <ClientRow key={client.id} client={client} />)
                )}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}

/** A table of clients outside Active Clients, with the same columns. */
function ClientRows({ clients, nudgeable }: { clients: Client[]; /** These rows get a Nudge button. */ nudgeable?: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] table-fixed text-left text-body-sm">
        <Columns nudge={Boolean(nudgeable)} />
        <ColumnHeads nudge={Boolean(nudgeable)} />
        <tbody>
          {clients.map((client) => (
            <ClientRow key={client.id} client={client} nudgeable={nudgeable} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Where a client's campaign stands. A live client is running its campaign:
 * there are no steps to count and no next action to name. Before Live, the
 * steps done and the next one are what matters.
 */
function Campaign({ client }: { client: Client }) {
  if (client.is_match_only) return <span className="text-muted">Matching only</span>;
  if (client.stage === "live") {
    return (
      <span className="text-heading">
        Live campaign <span className="text-muted">· {PACKAGE_LABELS[packageOf(client)]}</span>
      </span>
    );
  }
  const progress = overallProgress(client);
  const next = nextActionText(client);
  return (
    <span className="flex items-center gap-sm" title={`${progress.complete} of ${progress.total} complete. ${next}`}>
      <ProgressBar value={progress.complete} max={progress.total} className="w-20 shrink-0" />
      <span className="truncate text-muted">
        {progress.complete} of {progress.total} · {next}
      </span>
    </span>
  );
}

function ClientRow({ client, nudgeable }: { client: Client; nudgeable?: string[] }) {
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
        <StagePill stage={client.stage} />
      </td>
      <td className={td}>
        <Campaign client={client} />
      </td>
      {nudgeable ? (
        <td className={`${td} text-right`} onClick={(event) => event.stopPropagation()}>
          {nudgeable.includes(client.id) ? <NudgeButton clientId={client.id} /> : null}
        </td>
      ) : null}
    </tr>
  );
}
