"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { finishVersionUpload, startVersionUpload, uploadVersionChunk } from "@/app/admin/fund-database/versions/actions";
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
