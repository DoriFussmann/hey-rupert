"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { acceptDirectChanges, approveVertical, discardBatch, exportVersionAgain, publishStep, rejectVertical, resolveConflict } from "@/app/admin/fund-database/db/actions";
import type { SectorLists } from "@/lib/fdb/lists";
import type { VerticalProposal } from "@/lib/fdb/read-server";
import type { BatchView, ConflictView, VersionView } from "@/lib/fdb/staging-server";
import type { PublishState } from "@/lib/fdb/publish";
import { FirmLink, buttonClass, card, inputClass, n, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";

const TAB_LABEL: Record<string, string> = {
  fdb_firms: "Firm",
  fdb_contacts: "Contact",
  fdb_companies: "Company",
  fdb_rounds: "Round",
  fdb_round_investors: "Round investor",
};

function describeRow(row: BatchView["rows"][number]): string {
  const values = Object.entries(row.values).filter(([, value]) => value != null && value !== "");
  const what = values.map(([key, value]) => `${key}: ${String(value).length > 60 ? `${String(value).slice(0, 60)}…` : value}`).join(" · ");
  if (row.action === "merge") return `Merge ${row.targetKey} into ${row.values.survivor}`;
  if (row.action === "link") return `Link name-only row ${row.targetKey} to ${row.values.firm_id}`;
  if (row.action === "update") return `${row.mode === "set" ? "Edit" : "Fill empty fields of"} ${TAB_LABEL[row.tab] ?? row.tab} ${row.targetKey}: ${what}`;
  return `New ${TAB_LABEL[row.tab] ?? row.tab}: ${what}`;
}

export function PublishPanel({ batches, latest, publishing }: { batches: BatchView[]; latest: string | null; publishing: string | null }) {
  // `latest` is the last version of any status: the next one is numbered after it.
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<PublishState | null>(null);

  async function publish() {
    setError(null);
    const labels = ["Applying staged changes and recomputing derived fields…", "Recomputing siblings and running the integrity checks…", "Exporting the workbook and recording the version…"];
    for (let step = 0; step < 6; step += 1) {
      setBusy(labels[Math.min(step, 2)]);
      const result = await publishStep();
      if (!result.ok) {
        setBusy(null);
        setError(result.error);
        router.refresh();
        return;
      }
      setState(result.state);
      if (result.done) break;
    }
    setBusy(null);
    router.refresh();
  }

  async function discard(id: string) {
    if (!window.confirm("Discard this staged batch? It is kept, marked discarded, and never published.")) return;
    const result = await discardBatch(id);
    if (!result.ok) setError(result.error);
    router.refresh();
  }

  return (
    <>
      <div className={`${card} mb-lg p-lg`}>
        <p className="max-w-prose text-body-sm text-secondary">
          Publish applies every staged batch below in order (fill empty fields, different values to Review, never delete), recomputes the derived fields and the
          siblings of the firms it touched, runs the integrity checks, and records v{latest ? nextLabel(latest) : "13.1"} with a Changelog row and an exported
          workbook. Live matching does not read these tables.
        </p>
        <div className="mt-md flex flex-wrap items-center gap-sm">
          <button type="button" className={primaryClass} disabled={!!busy || (!batches.length && !publishing)} onClick={() => void publish()}>
            {publishing
              ? `Finish Publishing v${publishing}${batches.length ? ` (with ${n(batches.length)} more)` : ""}`
              : `Publish ${n(batches.length)} Batch${batches.length === 1 ? "" : "es"} as v${latest ? nextLabel(latest) : "13.1"}`}
          </button>
          {busy ? <span className="text-body-sm text-secondary">{busy}</span> : null}
        </div>
        {error ? <p className="mt-md text-body-sm text-error">{error}</p> : null}
        {state ? <PublishResult state={state} /> : null}
      </div>
      {batches.length ? (
        <ul className="space-y-md">
          {batches.map((batch) => (
            <li key={batch.id} className={`${card} p-md`}>
              <div className="flex flex-wrap items-baseline justify-between gap-sm">
                <p className="text-body-sm text-heading">{batch.title}</p>
                <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void discard(batch.id)}>
                  Discard
                </button>
              </div>
              <p className="text-label text-muted">
                Source: {batch.source} · {batch.createdBy ?? ""} · {batch.createdAt.slice(0, 16).replace("T", " ")}
              </p>
              <ul className="mt-sm space-y-xs text-body-sm text-secondary">
                {batch.rows.map((row) => (
                  <li key={row.id} className="break-words">
                    {describeRow(row)}
                    {row.note ? <span className="text-muted"> ({row.note})</span> : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-body-sm text-muted">Nothing is staged.</p>
      )}
    </>
  );
}

function nextLabel(latest: string) {
  const [major, minor] = latest.split(".").map(Number);
  return `${major}.${(minor || 0) + 1}`;
}

function PublishResult({ state }: { state: PublishState }) {
  return (
    <div className="mt-md text-body-sm">
      <p className={state.step === "failed" ? "text-error" : "text-heading"}>
        {state.step === "published"
          ? `v${state.version} published.`
          : state.step === "failed"
            ? `v${state.version} did not pass its checks, so it is not published yet. Its changes are applied and logged; fix what is listed, then press Finish Publishing.`
            : `v${state.version}: ${state.step}.`}
      </p>
      {state.what ? <p className="mt-xs text-secondary">{state.what}</p> : null}
      {state.integrity?.some((check) => !check.ok && check.check.startsWith("Every non-empty value")) ? (
        <p className="mt-sm text-secondary">
          Values were changed outside the portal. Check them (sample below), then{" "}
          <button
            type="button"
            className="underline"
            onClick={async () => {
              if (window.confirm("Accept every value changed outside the portal since it was last checked?")) await acceptDirectChanges();
            }}
          >
            accept them
          </button>{" "}
          and publish again.
        </p>
      ) : null}
      {state.integrity ? (
        <ul className="mt-sm space-y-xs">
          {state.integrity.map((check) => (
            <li key={check.check} className={check.ok ? "text-secondary" : "text-error"}>
              {check.ok ? "✓" : "✗"} {check.check}
              {check.ok ? "" : `: ${n(check.found)} (${(check.sample ?? []).slice(0, 3).join(" · ")})`}
            </li>
          ))}
        </ul>
      ) : null}
      {state.file ? (
        <a className={`${buttonClass} mt-md inline-block`} href={`/admin/fund-database/versions/fdb-file?path=${encodeURIComponent(state.file)}&name=${encodeURIComponent(`Hey Rupert Funds Database v${state.version}.xlsx`)}`}>
          Download v{state.version}
        </a>
      ) : null}
    </div>
  );
}

/** Verticals that matched nothing, waiting for approval (brief 4.1). Approve: created in the taxonomy. Reject: its companies move to an existing vertical. */
function VerticalProposals({ proposals, lists }: { proposals: VerticalProposal[]; lists: SectorLists }) {
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const [into, setInto] = useState<Record<number, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  if (!proposals.length) return null;
  const active = lists.verticals.filter((vertical) => vertical.status === "active");
  async function decide(id: number, approve: boolean) {
    setBusy(id);
    const result = approve ? await approveVertical({ id }) : await rejectVertical({ id, into: into[id] ?? "" });
    setBusy(null);
    setMessage(result.ok ? result.message : result.error);
    router.refresh();
  }
  return (
    <div className={`${card} mb-xl p-lg`}>
      <h3 className="mb-xs text-body-sm font-medium text-heading">New Verticals Proposed</h3>
      <p className="mb-md max-w-prose text-body-sm text-muted">
        A company&apos;s vertical that matched nothing in the list. Approve adds it to the sector list (the taxonomy, under its sector). Reject moves the
        companies using it to an existing vertical you pick (staged as edits).
      </p>
      {message ? <p className="mb-md text-body-sm text-secondary">{message}</p> : null}
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-border text-label uppercase tracking-label text-muted">
            <th className={th}>Vertical</th>
            <th className={th}>Sector</th>
            <th className={`${th} text-right`}>Companies</th>
            <th className={th}>First Seen</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody>
          {proposals.map((proposal) => (
            <tr key={proposal.id} className="border-b border-border align-top last:border-b-0">
              <td className={`${td} text-heading`}>{proposal.label}</td>
              <td className={`${td} text-secondary`}>{proposal.sector}</td>
              <td className={`${td} text-right font-mono`}>{proposal.companies}</td>
              <td className={`${td} text-secondary`}>
                {proposal.example ?? ""} · {proposal.uses} use{proposal.uses === 1 ? "" : "s"}
              </td>
              <td className={`${td} whitespace-nowrap`}>
                <span className="flex flex-wrap items-center gap-sm">
                  <button type="button" className={buttonClass} disabled={busy === proposal.id} onClick={() => void decide(proposal.id, true)}>
                    Approve
                  </button>
                  <select className={inputClass} value={into[proposal.id] ?? ""} onChange={(event) => setInto((current) => ({ ...current, [proposal.id]: event.target.value }))}>
                    <option value="">Reject: Move Its Companies To…</option>
                    {active.map((vertical) => (
                      <option key={vertical.id} value={vertical.label}>
                        {vertical.sector} · {vertical.label}
                      </option>
                    ))}
                  </select>
                  <button type="button" className={buttonClass} disabled={busy === proposal.id || !into[proposal.id]} onClick={() => void decide(proposal.id, false)}>
                    Reject
                  </button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReviewPanel({ conflicts, proposals, lists }: { conflicts: ConflictView[]; proposals: VerticalProposal[]; lists: SectorLists }) {
  return (
    <>
      <VerticalProposals proposals={proposals} lists={lists} />
      <ConflictsPanel conflicts={conflicts} />
    </>
  );
}

function ConflictsPanel({ conflicts }: { conflicts: ConflictView[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(id: number, choice: "kept" | "replaced") {
    setBusy(id);
    const result = await resolveConflict({ id, choice });
    setBusy(null);
    if (!result.ok) setError(result.error);
    router.refresh();
  }

  if (!conflicts.length) return <p className="text-body-sm text-muted">Nothing to review.</p>;
  return (
    <>
      <p className="mb-md max-w-prose text-body-sm text-muted">
        A publish found these fields already filled with a different value, so it kept the current one. Keep it, or write the proposed value (logged, effective at
        once).
      </p>
      {error ? <p className="mb-md text-body-sm text-error">{error}</p> : null}
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full min-w-[820px] text-body-sm">
          <thead>
            <tr className="border-b border-border text-label uppercase tracking-label text-muted">
              <th className={th}>Record</th>
              <th className={th}>Field</th>
              <th className={th}>Current</th>
              <th className={th}>Proposed</th>
              <th className={th}>From</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>
            {conflicts.map((conflict) => (
              <tr key={conflict.id} className="border-b border-border align-top last:border-b-0">
                <td className={td}>
                  {conflict.tab === "fdb_firms" ? <FirmLink id={conflict.targetKey} name={conflict.label ?? conflict.targetKey} /> : `${TAB_LABEL[conflict.tab] ?? conflict.tab} ${conflict.targetKey}`}
                </td>
                <td className={`${td} text-secondary`}>{conflict.column}</td>
                <td className={`${td} text-secondary`}>{conflict.current}</td>
                <td className={`${td} text-heading`}>{conflict.proposed}</td>
                <td className={`${td} text-muted`}>
                  {conflict.source}
                  {conflict.version ? ` · v${conflict.version}` : ""}
                  {conflict.note ? <span className="block">{conflict.note}</span> : null}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                  <button type="button" className={buttonClass} disabled={busy === conflict.id} onClick={() => void decide(conflict.id, "kept")}>
                    Keep Current
                  </button>{" "}
                  <button type="button" className={buttonClass} disabled={busy === conflict.id} onClick={() => void decide(conflict.id, "replaced")}>
                    Use Proposed
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function VersionsPanel({ versions }: { versions: VersionView[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  if (!versions.length) return <p className="text-body-sm text-muted">No version yet: load v13 on Database Versions Controls.</p>;
  return (
    <>
      {error ? <p className="mb-md text-body-sm text-error">{error}</p> : null}
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full min-w-[820px] text-body-sm">
          <thead>
            <tr className="border-b border-border text-label uppercase tracking-label text-muted">
              <th className={th}>Version</th>
              <th className={th}>Date</th>
              <th className={th}>What</th>
              <th className={`${th} text-right`}>Firms</th>
              <th className={`${th} text-right`}>Contacts</th>
              <th className={`${th} text-right`}>Rounds</th>
              <th className={th}>File</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((version, index) => (
              <tr key={version.version} className="border-b border-border align-top last:border-b-0">
                <td className={`${td} font-mono text-heading`}>
                  v{version.version}
                  <span className="block font-sans text-label text-muted">
                    {version.kind}
                    {version.status !== "published" ? ` · ${version.status}` : ""}
                  </span>
                </td>
                <td className={`${td} whitespace-nowrap text-secondary`}>{version.buildDate}</td>
                <td className={`${td} text-secondary`}>{version.what}</td>
                <td className={`${td} text-right font-mono`}>{n(version.counts.Firms)}</td>
                <td className={`${td} text-right font-mono`}>{n(version.counts.Contacts)}</td>
                <td className={`${td} text-right font-mono`}>{n(version.counts.Rounds)}</td>
                <td className={`${td} whitespace-nowrap`}>
                  {version.file ? (
                    <a className={buttonClass} href={`/admin/fund-database/versions/fdb-file?path=${encodeURIComponent(version.file)}&name=${encodeURIComponent(`Hey Rupert Funds Database v${version.version}.xlsx`)}`}>
                      Download
                    </a>
                  ) : version.status === "published" && index === 0 ? (
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={async () => {
                        const result = await exportVersionAgain(version.version);
                        if (!result.ok) setError(result.error);
                        router.refresh();
                      }}
                    >
                      Export
                    </button>
                  ) : (
                    <span className="text-muted">–</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
