"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { carryCheck, carryFind, carrySend } from "@/app/admin/fund-database/db/actions";
import type { CarryClient, CarryItem, CarryOutcome } from "@/lib/fdb/carry-server";
import type { CarryStatus } from "@/lib/fdb/carry";
import { buttonClass, card, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";

// From Matching: the investors live matching added for a client and the rounds
// it recorded, on their way into the Funds Database. Nothing incomplete goes
// in: missing fields are looked up first, and what can't be found is held.

const STATUS_LABEL: Record<CarryStatus, string> = { ready: "Complete", needs: "Missing Fields", held: "Held", sending: "Sending", staged: "Sent", in_db: "In the Database" };
const ORDER: CarryStatus[] = ["held", "needs", "ready", "sending", "staged", "in_db"];

function counts(client: CarryClient) {
  const sum = (status: CarryStatus) => client.firms[status] + client.deals[status];
  return { ready: sum("ready"), needs: sum("needs"), held: sum("held"), staged: sum("staged") + sum("sending"), inDb: sum("in_db") };
}

export function CarryPanel({ clients, picked, items }: { clients: CarryClient[]; picked: string | null; items: CarryItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<CarryOutcome[]>([]);
  const [waiting, setWaiting] = useState(0);
  const stop = useRef(false);
  const client = clients.find((entry) => entry.clientId === picked) ?? null;

  if (!clients.length) {
    return (
      <p className="max-w-prose text-body-sm text-muted">
        No client&apos;s matching has been finalized since the Funds Database was loaded (18 Dec 2026). When one is, the investors and rounds its matching found
        are listed here, ready to be checked and sent to the database.
      </p>
    );
  }

  async function check() {
    if (!client) return;
    setError(null);
    setOutcomes([]);
    setWaiting(0);
    setBusy("Reading what matching found for this client…");
    try {
      const result = await carryCheck(client.clientId);
      if (!result.ok) setError(result.error);
    } catch {
      setError("The check didn't finish (the request was cut off). Press Check again.");
    }
    setBusy(null);
    router.refresh();
  }

  async function loop(step: (clientId: string) => Promise<{ ok: true; outcomes: CarryOutcome[]; left: number; waiting?: number } | { ok: false; error: string }>, label: (done: number, left: number) => string) {
    if (!client) return;
    setError(null);
    setOutcomes([]);
    setWaiting(0);
    stop.current = false;
    const all: CarryOutcome[] = [];
    const seen = new Set<string>();
    let left = 1;
    // A round that brings nothing new ends the run: no item is looked up or sent twice in one go.
    for (let round = 0; left > 0 && !stop.current && round < 200; round += 1) {
      setBusy(label(all.length, left));
      try {
        const result = await step(client.clientId);
        if (!result.ok) {
          setError(result.error);
          break;
        }
        const news = result.outcomes.filter((outcome) => !seen.has(outcome.id));
        for (const outcome of result.outcomes) seen.add(outcome.id);
        all.push(...result.outcomes);
        setOutcomes([...all]);
        setWaiting(result.waiting ?? 0);
        left = news.length ? result.left : 0;
      } catch {
        setError("This round didn't finish (the request was cut off). What was done is kept: press Check, then carry on.");
        break;
      }
    }
    setBusy(null);
    router.refresh();
  }

  // Send starts from a fresh Check, so what is sent is what live matching holds now.
  async function sendAll() {
    if (!client) return;
    setError(null);
    setBusy("Reading what matching found for this client…");
    try {
      const checked = await carryCheck(client.clientId);
      if (!checked.ok) {
        setError(checked.error);
        setBusy(null);
        return;
      }
    } catch {
      setError("The check before sending didn't finish (the request was cut off). Nothing was sent.");
      setBusy(null);
      return;
    }
    await loop(carrySend, (done, left) => `Staging: ${done} done${done ? `, ${left} to go` : ""}…`);
  }

  const total = client ? counts(client) : null;
  const sorted = [...items].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind === "firm" ? -1 : 1));
  return (
    <div>
      <p className="mb-md max-w-prose text-body-sm text-muted">
        What live matching learned for a client (the investors it added, with their contacts, and the rounds it recorded) goes into the Funds Database from
        here. Nothing incomplete goes in: an investor needs every required field and a round needs its date. Missing fields are looked up on the web first;
        what can&apos;t be found is held and listed below, not added. Sending stages the complete ones; they reach the database at Publish.
      </p>
      <div className="mb-md flex flex-wrap gap-xs">
        {clients.map((entry) => (
          <Link
            key={entry.clientId}
            prefetch={false}
            href={`/admin/fund-database/db?tab=carry&client=${entry.clientId}`}
            className={`rounded-md border px-md py-xs text-body-sm ${entry.clientId === picked ? "border-primary text-heading" : "border-border text-secondary hover:text-heading"}`}
          >
            {entry.name}
            <span className="ml-xs text-label text-muted">finalized {entry.finalizedAt.slice(0, 10)}</span>
          </Link>
        ))}
      </div>
      {client && total ? (
        <div className={`${card} mb-md p-lg`}>
          {client.checked ? (
            <p className="text-body-sm text-heading">
              {client.name}: {total.ready} complete · {total.needs} missing fields · {total.held} held · {total.staged} sent · {total.inDb} already in the database
            </p>
          ) : (
            <p className="text-body-sm text-heading">{client.name}: not checked yet. Check reads what matching found; it writes nothing to the database.</p>
          )}
          <div className="mt-md flex flex-wrap items-center gap-sm">
            <button type="button" className={client.checked ? buttonClass : primaryClass} disabled={!!busy} onClick={() => void check()}>
              {client.checked ? "Check Again" : "Check"}
            </button>
            <button
              type="button"
              className={total.needs ? primaryClass : buttonClass}
              disabled={!!busy || !total.needs}
              onClick={() => void loop(carryFind, (done, left) => `Looking up missing fields on the web: ${done} done${done ? `, ${left} to go` : ""} (each takes up to two minutes)…`)}
            >
              Find Missing Fields ({total.needs})
            </button>
            <button
              type="button"
              className={total.ready && !total.needs ? primaryClass : buttonClass}
              disabled={!!busy || !total.ready}
              onClick={() => void sendAll()}
            >
              Send Complete to the Funds Database ({total.ready})
            </button>
            {busy ? (
              <button type="button" className="text-label text-secondary underline" onClick={() => { stop.current = true; }}>
                stop after this round
              </button>
            ) : null}
            {total.staged ? (
              <Link prefetch={false} href="/admin/fund-database/db?tab=staged" className="text-body-sm text-primary underline">
                Staged &amp; Publish
              </Link>
            ) : null}
          </div>
          <p className="mt-sm text-label text-muted">
            Find Missing Fields uses the same AI web lookup as Fill With AI, one per item; a lookup that didn&apos;t search the web is not used. Investors are
            sent before rounds, and a round waits for its investors. An investor that is held is left out of its rounds until it is in the database.
          </p>
          {busy ? <p className="mt-sm text-body-sm text-secondary">{busy}</p> : null}
          {waiting && !busy ? (
            <p className="mt-sm text-body-sm text-secondary">
              {waiting} round{waiting === 1 ? " waits" : "s wait"} for an investor that still has missing fields: run Find Missing Fields, send the investors, then send again.
            </p>
          ) : null}
          {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
          {outcomes.length ? (
            <ul className="mt-md space-y-xs text-body-sm text-secondary">
              {outcomes.map((outcome, index) => (
                <li key={`${outcome.id}-${index}`} className={outcome.status === "held" ? "text-error" : ""}>
                  <span className="text-heading">{outcome.label}</span>: {STATUS_LABEL[outcome.status]}
                  {outcome.note ? ` · ${outcome.note}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {sorted.length ? (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full min-w-[820px] text-body-sm">
            <thead>
              <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                <th className={th}>Investor or Round</th>
                <th className={th}>Status</th>
                <th className={th}>Missing</th>
                <th className={th}>Note</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((item) => (
                <tr key={item.id} className="border-b border-border last:border-b-0">
                  <td className={td}>
                    <span className="text-heading">{item.label}</span>
                    <span className="block text-label text-muted">{item.kind === "firm" ? "Investor" : "Round"}</span>
                  </td>
                  <td className={`${td} ${item.status === "held" ? "text-error" : "text-secondary"}`}>{STATUS_LABEL[item.status]}</td>
                  <td className={`${td} text-secondary`}>{item.missing.join(", ")}</td>
                  <td className={`${td} max-w-[32rem] text-secondary`}>{item.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
