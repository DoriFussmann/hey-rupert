"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ProgressBar } from "@/components/progress-bar";
import { StagePill } from "@/components/stage-pill";
import { ClientBadge } from "@/app/admin/client-badge";
import { NudgeButton } from "@/app/admin/clients/[id]/nudge-button";
import { nextActionText, nextTurn, overallProgress } from "@/lib/progress";
import type { Client } from "@/lib/types";
import { contactName } from "@/lib/match-only";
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
 * Clients in groups: Active (Service Order signed and Setup Fee paid) and
 * Archived, folded away at the bottom. Those not signed or paid yet are in the
 * Pipeline above (`inPipeline`); any left over (a test pilot) are listed as
 * Not Signed Yet. Matching Only clients have a group of their own.
 */
export function ClientTable({ clients, nudgeable = [], inPipeline = [] }: { clients: Client[]; nudgeable?: string[]; inPipeline?: string[] }) {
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

  const empty = needle ? "No clients match your search." : null;

  return (
    <div className="grid gap-lg">
      <label className="block max-w-md text-label uppercase tracking-label text-muted">
        Search
        <input
          className="mt-sm w-full rounded-md border border-border bg-surface px-sm py-sm text-body-sm text-body outline-none"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Company, founder"
        />
      </label>

      <ClientSection
        title="Active Clients"
        hint="Service Order signed and Setup Fee paid."
        clients={groups.active}
        empty={empty ?? "No active clients yet."}
      />
      {groups.prospects.length > 0 ? (
        <ClientSection
          title="Not Signed Yet"
          hint="Not signed or paid, and not in the Pipeline: test pilots."
          clients={groups.prospects}
          empty="No one here."
          nudgeable={nudgeable}
        />
      ) : null}
      {groups.matchOnly.length > 0 ? (
        <section className="rounded-card border border-border bg-surface">
          <div className="flex flex-wrap items-baseline justify-between gap-sm border-b border-border px-lg py-md">
            <h2 className="text-h4">
              Matching Only <span className="text-muted">({groups.matchOnly.length})</span>
            </h2>
            <p className="text-body-sm text-muted">Prospects and partners you only match. No client steps, no emails.</p>
          </div>
          <ClientRows clients={groups.matchOnly} empty="No one here." />
        </section>
      ) : null}
      {groups.archived.length > 0 || !needle ? (
        <details
          className="group rounded-card border border-border bg-surface"
          open={Boolean(needle) && groups.archived.length > 0}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between px-lg py-md">
            <span className="text-h4">
              Archived{" "}
              <span className="text-muted">({groups.archived.length})</span>
            </span>
            <span className="text-body-sm text-muted group-open:hidden">
              Show
            </span>
            <span className="hidden text-body-sm text-muted group-open:inline">
              Hide
            </span>
          </summary>
          <div className="border-t border-border">
            <ClientRows
              clients={groups.archived}
                    empty="No archived clients."
            />
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** Whose move it is on a client, by the same rule as the Next Action column. */
function splitByTurn(clients: Client[]) {
  const owner = (client: Client) => nextTurn(client).owner;
  return [
    { id: "rupert", label: "Rupert's Turn", hint: "You owe the next step.", clients: clients.filter((c) => owner(c) === "admin") },
    { id: "client", label: "Client's Turn", hint: "Waiting on the client.", clients: clients.filter((c) => owner(c) === "client") },
    { id: "none", label: "Nothing Pending", hint: "No next step on either side.", clients: clients.filter((c) => owner(c) === "none") },
  ];
}

function ClientSection({
  title,
  hint,
  clients,
  empty,
  nudgeable,
}: {
  title: string;
  hint: string;
  clients: Client[];
  empty: string;
  nudgeable?: string[];
}) {
  const parts = splitByTurn(clients);
  return (
    <section className="rounded-card border border-border bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-sm border-b border-border px-lg py-md">
        <h2 className="text-h4">
          {title} <span className="text-muted">({clients.length})</span>
        </h2>
        <p className="text-body-sm text-muted">{hint}</p>
      </div>
      {clients.length === 0 ? (
        <ClientRows clients={clients} empty={empty} nudgeable={nudgeable} />
      ) : (
        parts
          // Rupert's Turn and Client's Turn always show, so an empty one reads as "nothing to do"; Nothing Pending only when used.
          .filter((part) => part.id !== "none" || part.clients.length > 0)
          .map((part) => (
            <div key={part.id} className="border-b border-border last:border-b-0">
              <div className={`flex flex-wrap items-baseline justify-between gap-sm px-lg py-sm ${part.id === "rupert" ? "bg-primary-tint" : "bg-background"}`}>
                <h3 className={`text-label uppercase tracking-label ${part.id === "rupert" ? "text-primary" : "text-secondary"}`}>
                  {part.label} <span className="text-muted">({part.clients.length})</span>
                </h3>
                <p className="text-body-sm text-muted">{part.hint}</p>
              </div>
              <ClientRows
                clients={part.clients}
                empty={part.id === "rupert" ? "Nothing on you here." : "Nothing waiting on clients here."}
                nudgeable={nudgeable}
              />
            </div>
          ))
      )}
    </section>
  );
}

function ClientRows({
  clients,
  empty,
  nudgeable,
}: {
  clients: Client[];
  empty: string;
  /** Set on the Prospects table: these rows get a Nudge button. */
  nudgeable?: string[];
}) {
  const router = useRouter();
  if (clients.length === 0)
    return <p className="px-lg py-lg text-body-sm text-muted">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-left text-body-sm">
        <thead>
          <tr className="border-b border-border text-label uppercase tracking-label text-muted">
            <th className="px-lg py-sm font-medium">Company</th>
            <th className="px-lg py-sm font-medium">Client</th>
            <th className="px-lg py-sm font-medium">Stage</th>
            <th className="px-lg py-sm font-medium">Progress</th>
            <th className="px-lg py-sm font-medium">Next Action</th>
            {nudgeable ? <th className="px-lg py-sm font-medium" aria-label="Nudge" /> : null}
          </tr>
        </thead>
        <tbody>
          {clients.map((client) => {
            const href = `/admin/clients/${client.id}`;
            const company = client.company_name;
            const person = clientName(client);
            const heading = company || "No company yet";
            const progress = overallProgress(client);

            return (
              <tr
                key={client.id}
                className="cursor-pointer border-b border-border last:border-b-0 transition-colors duration-hover hover:bg-background"
                onClick={() => router.push(href)}
              >
                <td className="px-lg py-md">
                  <Link prefetch={false}
                    href={href}
                    onClick={(event) => event.stopPropagation()}
                    className="text-primary no-underline transition-colors duration-hover hover:text-primary-hover"
                  >
                    {heading}
                  </Link>
                  <ClientBadge client={client} />
                </td>
                <td className="px-lg py-md text-body">{person || <span className="text-muted">–</span>}</td>
                <td className="px-lg py-md">
                  <StagePill stage={client.stage} />
                </td>
                <td className="px-lg py-md">
                  {client.is_match_only ? (
                    <span className="text-muted">–</span>
                  ) : (
                    <>
                      <ProgressBar value={progress.complete} max={progress.total} />
                      <p className="mt-xs text-body-sm text-muted">
                        {progress.complete} of {progress.total} complete
                      </p>
                    </>
                  )}
                </td>
                <td className="px-lg py-md text-muted">
                  {nextActionText(client)}
                </td>
                {nudgeable ? (
                  <td className="px-lg py-md text-right">
                    {nudgeable.includes(client.id) ? <NudgeButton clientId={client.id} /> : null}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
