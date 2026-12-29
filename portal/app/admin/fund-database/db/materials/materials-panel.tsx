"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { uploadMaterial } from "@/app/admin/fund-database/db/materials/upload";
import { buttonClass, card, inputClass, n, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";
import { STATUS_LABEL, type FileStatus } from "@/lib/fdb/intake";
import type { FileListItem } from "@/lib/fdb/intake-server";

// Materials: files collected for the Funds Database, kept here until they are
// clean enough to go in. Upload → scan → to-do list → new versions → audit.

const KIND_LABEL = { firms: "Firms", contacts: "Contacts", deals: "Deals" } as const;
export const STATUS_TONE: Record<FileStatus, string> = {
  new: "bg-primary/10 text-primary",
  in_work: "bg-warning/10 text-warning",
  ready: "bg-success/5 text-success",
  sent: "bg-success/5 text-success",
  archived: "bg-border text-muted",
};

export function StatusPill({ status }: { status: FileStatus }) {
  return <span className={`whitespace-nowrap rounded-full px-sm py-[2px] text-label ${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function day(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
}

export function MaterialsPanel({ files }: { files: FileListItem[] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  async function upload(list: FileList | null) {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    setError(null);
    setNotice(null);
    const problems: string[] = [];
    const splits: string[] = [];
    let last: string | null = null;
    for (const [index, file] of Array.from(picked.entries())) {
      setBusy(`Uploading and scanning ${file.name} (${index + 1} of ${picked.length})…`);
      try {
        const result = await uploadMaterial(file, { source });
        if (!result.ok) problems.push(`${file.name}: ${result.error}`);
        else if (result.split) splits.push(result.line);
        else last = result.fileId;
      } catch {
        problems.push(`${file.name}: that took too long or the connection dropped.`);
      }
    }
    setBusy(null);
    if (input.current) input.current.value = "";
    if (problems.length) setError(problems.join(" "));
    if (splits.length) setNotice(splits.join(" "));
    if (picked.length === 1 && last && !problems.length) router.push(`/admin/fund-database/db/materials/${last}`);
    else router.refresh();
  }

  const archived = files.filter((file) => file.status === "archived");
  // Ready first, then what is being worked on, then what is already in the database.
  const order: Record<FileStatus, number> = { ready: 0, in_work: 1, new: 2, sent: 3, archived: 4 };
  const shown = (showArchived ? files : files.filter((file) => file.status !== "archived")).slice().sort((a, b) => order[a.status] - order[b.status]);
  const ready = files.filter((file) => file.status === "ready").length;

  return (
    <>
      <div
        className={`${card} p-lg`}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (!busy) void upload(event.dataTransfer.files);
        }}
      >
        <h2 className="text-h4 text-heading">Add a Material</h2>
        <p className="mt-xs max-w-prose text-body-sm text-muted">
          Drop a .xlsx or .csv here as you found it. It is stored, scanned, and given a to-do list; nothing reaches the database until the file passes its audit.
        </p>
        <p className="mt-xs max-w-prose text-body-sm text-muted">
          Each file added here becomes its own material, with its own page, versions and to-do list. A workbook with several tabs of data is split: one material per tab. To continue a file you already added, open it and use Upload Version there.
        </p>
        <div className="mt-md flex flex-wrap items-end gap-sm">
          <label className="text-body-sm text-secondary">
            <span className="mb-xs block">Source (where it came from, optional)</span>
            <input className={`${inputClass} w-72`} value={source} onChange={(event) => setSource(event.target.value)} placeholder="e.g. OpenVC export, Dec 2026" maxLength={300} />
          </label>
          <input ref={input} type="file" accept=".xlsx,.csv,.tsv" multiple className="hidden" onChange={(event) => void upload(event.target.files)} />
          <button type="button" className={primaryClass} disabled={!!busy} onClick={() => input.current?.click()}>
            Choose Files
          </button>
        </div>
        {busy ? <p className="mt-sm text-body-sm text-secondary" role="status">{busy}</p> : null}
        {notice ? <p className="mt-sm text-body-sm text-success" role="status">{notice}</p> : null}
        {error ? <p className="mt-sm text-body-sm text-error" role="alert">{error}</p> : null}
      </div>

      <div className="mt-lg flex items-baseline justify-between gap-sm">
        <p className="text-body-sm text-muted">
          {n(shown.length)} material{shown.length === 1 ? "" : "s"}
          {ready ? ` · ${n(ready)} ready to send to the database` : ""}
        </p>
        {archived.length ? (
          <button type="button" className={buttonClass} onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? "Hide Archived" : `Show Archived (${archived.length})`}
          </button>
        ) : null}
      </div>
      {shown.length ? (
        <div className={`${card} mt-sm overflow-x-auto`}>
          <table className="w-full text-body-sm">
            <thead className="border-b border-border text-muted">
              <tr>
                <th className={th}>Material</th>
                <th className={th}>Holds</th>
                <th className={th}>Status</th>
                <th className={th}>Audit</th>
                <th className={th}>To-Do</th>
                <th className={th}>Version</th>
                <th className={th}>Updated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((file) => (
                <tr key={file.id} className="border-b border-border last:border-0">
                  <td className={td}>
                    <Link prefetch={false} href={`/admin/fund-database/db/materials/${file.id}`} className="font-medium text-heading hover:underline">
                      {file.title}
                    </Link>
                    {file.source ? <div className="text-muted">{file.source}</div> : null}
                  </td>
                  <td className={td}>{file.verdict?.kind ? KIND_LABEL[file.verdict.kind] : "Not recognised"}</td>
                  <td className={td}>
                    <StatusPill status={file.status} />
                  </td>
                  <td className={td}>{file.verdict ? `${n(file.verdict.ok)} of ${n(file.verdict.total)} rows pass` : "Not scanned"}</td>
                  <td className={td}>{file.openTasks ? `${file.openTasks} open` : "None open"}{file.doneTasks ? ` · ${file.doneTasks} ticked` : ""}</td>
                  <td className={td}>v{file.latest}</td>
                  <td className={`${td} whitespace-nowrap`}>{day(file.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={`${card} mt-sm p-lg text-body-sm text-muted`}>No materials yet.</p>
      )}
    </>
  );
}
