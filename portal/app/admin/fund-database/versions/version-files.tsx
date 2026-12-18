"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addNewVersion,
  checkNewVersion,
  discardNewVersion,
  finishVersionUpload,
  startNewVersion,
  startVersionUpload,
  uploadVersionChunk,
  type NewVersionCheck,
} from "@/app/admin/fund-database/versions/actions";
import { Disclosure } from "@/components/disclosure";
import { formatDate } from "@/lib/format";
import type { DbVersion } from "@/lib/fund-db-versions";
import type { DbVersionFile } from "@/lib/fund-db-versions-server";
import { FUND_UPLOAD_CHUNK_BYTES } from "@/lib/match/shared";

const downloadLink =
  "rounded-md border border-border bg-surface px-md py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading";

type Outcome = { name: string; ok: boolean; text: string };

function n(value: number) {
  return value.toLocaleString("en-US");
}

function megabytes(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** One line per version; the full text of What Changed shows on hover. Fixed columns so the two tables line up. */
function VersionTable({
  versions,
  files,
  latest,
}: {
  versions: readonly DbVersion[];
  files: Record<string, DbVersionFile>;
  latest: string;
}) {
  return (
    <div className="overflow-x-auto rounded-card border border-border bg-surface">
      <table className="w-full min-w-[860px] table-fixed text-left text-body-sm">
        <colgroup>
          <col className="w-[8.5rem]" />
          <col className="w-[13rem]" />
          <col />
          <col className="w-[6rem]" />
          <col className="w-[15rem]" />
        </colgroup>
        <thead>
          <tr className="border-b border-border text-label uppercase tracking-label text-muted">
            <th className="px-lg py-sm font-medium">Version</th>
            <th className="px-md py-sm font-medium">Type</th>
            <th className="px-md py-sm font-medium">What Changed</th>
            <th className="px-md py-sm text-right font-medium">Records</th>
            <th className="px-lg py-sm text-right font-medium">File</th>
          </tr>
        </thead>
        <tbody>
          {versions.map((version) => {
            const file = files[version.label];
            return (
              <tr key={version.label} className="border-b border-border last:border-b-0">
                <td className="whitespace-nowrap px-lg py-sm font-mono text-heading">
                  v{version.label}
                  {version.label === latest ? (
                    <span className="ml-sm rounded-full bg-primary/10 px-sm py-[2px] font-sans text-label text-primary">Latest</span>
                  ) : null}
                </td>
                <td className="truncate px-md py-sm text-secondary">
                  {version.kind} <span className="text-muted">· {version.change}</span>
                </td>
                <td className="truncate px-md py-sm text-secondary" title={version.what}>
                  {version.what}
                </td>
                <td className="px-md py-sm text-right font-mono">{n(version.records)}</td>
                <td className="whitespace-nowrap px-lg py-sm text-right">
                  {file ? (
                    <>
                      <span
                        className="mr-sm text-muted"
                        title={file.storedAt ? `Stored ${formatDate(file.storedAt)}` : undefined}
                      >
                        {megabytes(file.bytes)}
                      </span>
                      <a href={`/admin/fund-database/versions/file?v=${version.label}`} className={downloadLink}>
                        Download
                      </a>
                    </>
                  ) : (
                    <span className="text-warning">Not stored</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The latest version, the earlier ones in a closed panel, whether every file is stored, and the drop area for missing files. */
export function VersionFiles({
  versions,
  files,
  error,
}: {
  /** Oldest first; the last is the latest. */
  versions: readonly DbVersion[];
  files: Record<string, DbVersionFile>;
  error: string | null;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [dragging, setDragging] = useState(false);

  const latest = versions[versions.length - 1];
  const missing = versions.filter((version) => !files[version.label]);
  const earlier = versions.slice(0, -1).reverse();

  async function store(file: File): Promise<Outcome> {
    const ticket = await startVersionUpload({ name: file.name, size: file.size });
    if (!ticket.ok) return { name: file.name, ok: false, text: ticket.error };
    const parts = Math.ceil(file.size / FUND_UPLOAD_CHUNK_BYTES);
    for (let index = 0; index < parts; index += 1) {
      setBusy(`Storing v${ticket.label}… ${index + 1} of ${parts}`);
      const form = new FormData();
      form.append("ticket", ticket.ticket);
      form.append("index", String(index));
      form.append("chunk", file.slice(index * FUND_UPLOAD_CHUNK_BYTES, (index + 1) * FUND_UPLOAD_CHUNK_BYTES));
      const sent = await uploadVersionChunk(form);
      if (!sent.ok) return { name: file.name, ok: false, text: sent.error };
    }
    setBusy(`Saving v${ticket.label}…`);
    const done = await finishVersionUpload({ ticket: ticket.ticket, label: ticket.label, parts, size: file.size });
    return done.ok
      ? { name: file.name, ok: true, text: `Stored as v${done.label}.` }
      : { name: file.name, ok: false, text: done.error };
  }

  async function storeAll(list: FileList | null) {
    const chosen = Array.from(list ?? []);
    if (chosen.length === 0 || busy) return;
    setOutcomes([]);
    const results: Outcome[] = [];
    try {
      // One at a time: each file is sent in pieces through the website.
      for (const file of chosen) {
        setBusy(`Checking ${file.name}…`);
        try {
          results.push(await store(file));
        } catch (err) {
          results.push({ name: file.name, ok: false, text: err instanceof Error ? err.message : "Upload failed." });
        }
        setOutcomes([...results]);
      }
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
      router.refresh();
    }
  }

  return (
    <>
      {error ? (
        <p role="alert" className="mb-md rounded-card border border-error/40 bg-surface px-lg py-md text-body-sm text-error">
          {error}
        </p>
      ) : null}
      {error ? null : (
        <p className={`mb-md flex items-center gap-sm text-body-sm ${missing.length === 0 ? "text-success" : "text-warning"}`}>
          <span aria-hidden className={`h-2 w-2 rounded-full ${missing.length === 0 ? "bg-success" : "bg-warning"}`} />
          {missing.length === 0
            ? `All ${versions.length} version files are stored.`
            : `${versions.length - missing.length} of ${versions.length} version files stored. Missing: ${missing.map((version) => `v${version.label}`).join(", ")}.`}
        </p>
      )}
      <VersionTable versions={[latest]} files={files} latest={latest.label} />
      <Disclosure title="Earlier Versions" meta={`${earlier.length} versions, newest first`}>
        <div className="mt-md">
          <VersionTable versions={earlier} files={files} latest={latest.label} />
        </div>
      </Disclosure>

      {missing.length > 0 ? (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void storeAll(event.dataTransfer.files);
          }}
          className={`mt-md rounded-card border border-dashed px-lg py-md text-body-sm ${
            dragging ? "border-primary bg-primary/5" : "border-border bg-surface"
          }`}
        >
          <p className="text-muted">
            Drop the missing .xlsx files here, several at once. Each goes to its version by the “v7.2” in its name. A stored file is
            kept as it is: nothing is imported and matching does not change.
          </p>
          <div className="mt-sm flex flex-wrap items-center gap-sm">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => inputRef.current?.click()}
              className="rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40"
            >
              Choose Files
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx"
              multiple
              className="sr-only"
              aria-label="Version files"
              onChange={(event) => void storeAll(event.target.files)}
            />
            {busy ? (
              <span role="status" className="text-muted">
                {busy}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      <NewVersion latest={latest.label} />

      {outcomes.length > 0 ? (
        <ul className="mt-sm space-y-xs text-body-sm" aria-live="polite">
          {outcomes.map((outcome, index) => (
            <li key={`${outcome.name}-${index}`} className={outcome.ok ? "text-success" : "text-error"}>
              {outcome.name}: {outcome.text}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

const primaryButton =
  "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondaryButton =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

function Fact({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-label uppercase tracking-label text-muted">{label}</dt>
      <dd className={warn ? "text-warning" : "text-heading"}>{value}</dd>
    </div>
  );
}

/**
 * Add a Version From a File: a workbook named for a version after the latest
 * ("…v11.xlsx") is sent in pieces, read and compared with the latest version.
 * The admin sees what it adds, changes and drops, says what changed, and adds it.
 */
function NewVersion({ latest }: { latest: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<{ ticket: string; check: NewVersionCheck } | null>(null);
  const [what, setWhat] = useState("");
  const [seen, setSeen] = useState(false);

  async function send(file: File) {
    if (busy) return;
    setError(null);
    setDone(null);
    setPending(null);
    try {
      setBusy(`Checking ${file.name}…`);
      const ticket = await startNewVersion({ name: file.name, size: file.size });
      if (!ticket.ok) return setError(ticket.error);
      const parts = Math.ceil(file.size / FUND_UPLOAD_CHUNK_BYTES);
      for (let index = 0; index < parts; index += 1) {
        setBusy(`Sending v${ticket.label}… ${index + 1} of ${parts}`);
        const form = new FormData();
        form.append("ticket", ticket.ticket);
        form.append("index", String(index));
        form.append("chunk", file.slice(index * FUND_UPLOAD_CHUNK_BYTES, (index + 1) * FUND_UPLOAD_CHUNK_BYTES));
        const sent = await uploadVersionChunk(form);
        if (!sent.ok) return setError(sent.error);
      }
      setBusy(`Reading v${ticket.label} and comparing it with v${latest}… this takes up to a minute.`);
      const checked = await checkNewVersion({ ticket: ticket.ticket, label: ticket.label, parts, size: file.size, fileName: file.name });
      if (!checked.ok) return setError(checked.error);
      setPending({ ticket: ticket.ticket, check: checked.check });
      setWhat(checked.check.suggested);
      setSeen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The file could not be checked.");
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function add() {
    if (!pending || busy) return;
    setError(null);
    setBusy(`Adding v${pending.check.label}…`);
    try {
      const result = await addNewVersion({
        ticket: pending.ticket,
        label: pending.check.label,
        what,
        change: pending.check.columnsAdded.length > 0 ? "Schema and records" : "Records",
        fileName: pending.check.fileName,
      });
      if (!result.ok) return setError(result.error);
      setDone(`v${result.label} added as the latest version.`);
      setPending(null);
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    if (!pending) return;
    const ticket = pending.ticket;
    setPending(null);
    await discardNewVersion(ticket);
  }

  const check = pending?.check;
  const losses = check ? check.columnsLost.length + check.emailsLost.count + check.firmsLost.count + check.noEmailLost : 0;

  return (
    <div className="mt-lg">
      <h3 className="text-body font-medium text-heading">Add a Version From a File</h3>
      {!check ? (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const file = event.dataTransfer.files?.[0];
            if (file) void send(file);
          }}
          className={`mt-sm rounded-card border border-dashed px-lg py-md text-body-sm ${
            dragging ? "border-primary bg-primary/5" : "border-border bg-surface"
          }`}
        >
          <p className="text-muted">
            Drop a workbook named for the next version, e.g. “Hey Rupert Funds Database v{Number(latest.split(".")[0]) + 1}.xlsx”. It is
            compared with v{latest} first: you see what it adds, changes and drops before anything is recorded. Matching does not change.
          </p>
          <div className="mt-sm flex flex-wrap items-center gap-sm">
            <button type="button" disabled={Boolean(busy)} onClick={() => inputRef.current?.click()} className={primaryButton}>
              Choose File
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx"
              className="sr-only"
              aria-label="New version file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void send(file);
              }}
            />
            {busy ? (
              <span role="status" className="text-muted">
                {busy}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-sm rounded-card border border-border bg-surface px-lg py-md text-body-sm">
          <p className="text-heading">
            <span className="font-mono">v{check.label}</span> from {check.fileName}, compared with <span className="font-mono">v{check.latest}</span>.
          </p>
          <dl className="mt-sm grid grid-cols-2 gap-x-lg gap-y-xs sm:grid-cols-4">
            <Fact label="Records" value={n(check.records)} />
            <Fact label="Contacts" value={n(check.contacts)} />
            <Fact label="Fund overview rows" value={n(check.overviews)} />
            <Fact label="Funds" value={n(check.firms)} />
            <Fact label="Columns" value={`${n(check.columns)} (${n(check.columnsAdded.length)} new)`} />
            <Fact label="Contacts unchanged" value={n(check.contactsUnchanged)} />
            <Fact label="Contacts changed" value={n(check.contactsChanged)} />
            <Fact label="Contacts added" value={n(check.emailsAdded)} />
            <Fact label="Funds added" value={n(check.firmsAdded)} />
            <Fact label="Columns dropped" value={n(check.columnsLost.length)} warn={check.columnsLost.length > 0} />
            <Fact label="Contacts dropped" value={n(check.emailsLost.count + check.noEmailLost)} warn={check.emailsLost.count + check.noEmailLost > 0} />
            <Fact label="Funds dropped" value={n(check.firmsLost.count)} warn={check.firmsLost.count > 0} />
          </dl>
          {check.columnsAdded.length > 0 ? (
            <p className="mt-sm text-muted" title={check.columnsAdded.join(", ")}>
              New fields: {check.columnsAdded.join(", ")}.
            </p>
          ) : null}
          {losses > 0 ? (
            <div className="mt-sm text-warning">
              {check.columnsLost.length > 0 ? <p>Fields dropped: {check.columnsLost.join(", ")}.</p> : null}
              {check.emailsLost.count > 0 ? (
                <p>
                  Emails in v{check.latest} not in this file ({n(check.emailsLost.count)}): {check.emailsLost.sample.join(", ")}
                  {check.emailsLost.count > check.emailsLost.sample.length ? "…" : ""}
                </p>
              ) : null}
              {check.noEmailLost > 0 ? <p>Contacts with no email in v{check.latest} not found in this file: {n(check.noEmailLost)}.</p> : null}
              {check.firmsLost.count > 0 ? (
                <p>
                  FirmIDs in v{check.latest} not in this file ({n(check.firmsLost.count)}): {check.firmsLost.sample.join(", ")}
                  {check.firmsLost.count > check.firmsLost.sample.length ? "…" : ""}
                </p>
              ) : null}
              <label className="mt-xs flex items-center gap-sm text-secondary">
                <input type="checkbox" checked={seen} onChange={(event) => setSeen(event.target.checked)} />
                These are meant to go: add the version anyway.
              </label>
            </div>
          ) : (
            <p className="mt-sm text-success">Nothing in v{check.latest} is dropped.</p>
          )}
          <label className="mt-md flex flex-col gap-xs">
            <span className="text-label uppercase tracking-label text-muted">What Changed</span>
            <textarea
              value={what}
              maxLength={1000}
              onChange={(event) => setWhat(event.target.value)}
              className="min-h-[5rem] rounded-md border border-border bg-background px-md py-sm text-body-sm text-heading"
            />
          </label>
          <div className="mt-md flex flex-wrap items-center gap-sm">
            <button type="button" className={primaryButton} disabled={Boolean(busy) || !what.trim() || (losses > 0 && !seen)} onClick={add}>
              Add v{check.label}
            </button>
            <button type="button" className={secondaryButton} disabled={Boolean(busy)} onClick={cancel}>
              Cancel
            </button>
            {busy ? (
              <span role="status" className="text-muted">
                {busy}
              </span>
            ) : null}
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-sm text-body-sm text-error">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="mt-sm text-body-sm text-success">
          {done}
        </p>
      ) : null}
    </div>
  );
}
