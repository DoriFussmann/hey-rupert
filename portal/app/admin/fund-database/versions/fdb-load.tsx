"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  checkFdbUpload,
  discardFdbUpload,
  exportFdbWorkbook,
  loadFdbStep,
  startFdbUpload,
  uploadFdbPart,
  verifyFdbLoad,
  type LoadState,
} from "@/app/admin/fund-database/versions/fdb-load-actions";
import { FUND_UPLOAD_CHUNK_BYTES } from "@/lib/match/shared";

const button =
  "rounded-md border border-border bg-surface px-md py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-50";
const primary =
  "rounded-md bg-primary px-md py-xs text-body-sm font-medium text-white transition-opacity duration-hover hover:opacity-90 disabled:opacity-50";

function n(value: number) {
  return value.toLocaleString("en-US");
}

// Groups of tabs compared per call, so each call stays short.
const VERIFY_GROUPS = [
  ["README", "Firms", "Companies", "Rounds", "Round Investors", "Clients", "Client Comparables", "Match Log", "Outcomes", "Changelog"],
  ["Contacts"],
  ["Firm Similarity"],
];

/** Upload v13 into the tables: check, preview, load, compare. */
export function FdbLoad({ initial, loaded }: { initial: LoadState | null; loaded: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [load, setLoad] = useState<LoadState | null>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportPath, setExportPath] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    setBusy("Starting…");
    const start = await startFdbUpload({ name: file.name, size: file.size });
    if (!start.ok) return finish(start.error);
    const parts = Math.max(1, Math.ceil(file.size / FUND_UPLOAD_CHUNK_BYTES));
    for (let index = 0; index < parts; index += 1) {
      setBusy(`Uploading ${Math.round((index / parts) * 100)}%`);
      const form = new FormData();
      form.set("id", start.id);
      form.set("index", String(index));
      form.set("chunk", file.slice(index * FUND_UPLOAD_CHUNK_BYTES, (index + 1) * FUND_UPLOAD_CHUNK_BYTES));
      const sent = await uploadFdbPart(form);
      if (!sent.ok) return finish(sent.error);
    }
    setBusy("Reading and checking the workbook (about a minute)…");
    const checked = await checkFdbUpload({ id: start.id, parts, size: file.size });
    if (!checked.ok) return finish(checked.error);
    setLoad(checked.load);
    finish(null);
  }

  function finish(message: string | null) {
    setBusy(null);
    setError(message);
  }

  async function runLoad() {
    if (!load) return;
    setError(null);
    for (;;) {
      setBusy(`Loading… ${n(load.piecesDone)} of ${n(load.pieces)} pieces`);
      const step = await loadFdbStep(load.id);
      if (!step.ok) return finish(step.error);
      setLoad(step.load);
      setBusy(`Loading… ${n(step.load.piecesDone)} of ${n(step.load.pieces)} pieces`);
      if (step.finished) break;
    }
    await runVerify();
  }

  async function runVerify() {
    if (!load) return;
    setError(null);
    let current: LoadState | null = null;
    for (let index = 0; index < VERIFY_GROUPS.length; index += 1) {
      const tabs = VERIFY_GROUPS[index];
      setBusy(`Comparing the tables with the file, cell by cell (${index + 1} of ${VERIFY_GROUPS.length})…`);
      const result = await verifyFdbLoad({ id: load.id, tabs });
      if (!result.ok) return finish(result.error);
      current = result.load;
      setLoad(result.load);
    }
    finish(null);
    if (current) router.refresh();
  }

  async function runExport() {
    setError(null);
    setBusy("Exporting the tables as a workbook (up to a minute)…");
    const result = await exportFdbWorkbook();
    if (!result.ok) return finish(result.error);
    setExportPath(result.path);
    finish(null);
  }

  async function discard() {
    if (!load) return;
    const result = await discardFdbUpload(load.id);
    if (!result.ok) return setError(result.error);
    setLoad(null);
    router.refresh();
  }

  const checksOk = !!load && load.shape.length === 0 && load.checks.length > 0 && load.checks.every((check) => check.ok);
  const verifyCells = (load?.verify ?? []).reduce((sum, tab) => sum + tab.cells, 0);
  const verifyDiffs = (load?.verify ?? []).reduce((sum, tab) => sum + tab.differences + Math.abs(tab.fileRows - tab.tableRows), 0);

  return (
    <div className="rounded-card border border-border bg-surface p-lg">
      {!load || load.status === "discarded" ? (
        loaded ? (
          <p className="text-body-sm text-secondary">The tables are loaded. A workbook loads only into empty tables.</p>
        ) : (
          <div>
            <p className="mb-md max-w-prose text-body-sm text-secondary">
              Drop the v13 workbook (all 12 tabs). It is checked and compared with the tables first; nothing is written until you
              press Load.
            </p>
            <input
              ref={input}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = "";
              }}
            />
            <button type="button" className={primary} disabled={!!busy} onClick={() => input.current?.click()}>
              Choose the Workbook
            </button>
          </div>
        )
      ) : (
        <div className="space-y-lg">
          <div className="flex flex-wrap items-baseline justify-between gap-sm">
            <p className="text-body-sm text-heading">
              <span className="font-medium">{load.fileName}</span>
              <span className="text-muted"> · v{load.version ?? "?"} · {load.status}</span>
            </p>
            {["checked", "failed"].includes(load.status) ? (
              <button type="button" className={button} disabled={!!busy} onClick={() => void discard()}>
                Discard
              </button>
            ) : null}
          </div>

          {load.shape.length ? (
            <ul className="list-disc pl-lg text-body-sm text-error">
              {load.shape.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}

          {load.checks.length ? (
            <div>
              <h3 className="mb-xs text-body-sm font-medium text-heading">Integrity Checks on the File (Guide Section 9)</h3>
              <ul className="space-y-xs text-body-sm">
                {load.checks.map((check) => (
                  <li key={check.check} className={check.ok ? "text-secondary" : "text-error"}>
                    {check.ok ? "✓" : "✗"} {check.check}
                    {check.ok ? "" : `: ${n(check.found)} found`}
                    {!check.ok && check.sample?.length ? <span className="block pl-md text-muted">{check.sample.join(" · ")}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {load.preview.length ? (
            <div>
              <h3 className="mb-xs text-body-sm font-medium text-heading">What Will Change</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-body-sm">
                  <thead>
                    <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                      <th className="py-xs pr-md font-medium">Tab</th>
                      <th className="px-md py-xs text-right font-medium">Rows in File</th>
                      <th className="px-md py-xs text-right font-medium">Rows in Tables Now</th>
                      <th className="px-md py-xs text-right font-medium">To Add</th>
                      <th className="py-xs pl-md text-right font-medium">Changed or Removed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {load.preview.map((row) => (
                      <tr key={row.tab} className="border-b border-border last:border-b-0">
                        <td className="py-xs pr-md text-heading">{row.tab}</td>
                        <td className="px-md py-xs text-right font-mono">{n(row.inFile)}</td>
                        <td className="px-md py-xs text-right font-mono">{n(row.inTables)}</td>
                        <td className="px-md py-xs text-right font-mono">{n(row.toAdd)}</td>
                        <td className="py-xs pl-md text-right font-mono">0</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-sm max-w-prose text-body-sm text-muted">
                {load.tablesEmpty
                  ? "The tables are empty, so every row is added and nothing is changed or removed. Live matching, its Oct 31 data and the stored version files are not touched."
                  : "The tables already hold data, so this file can't be loaded. New firms, contacts and deals go in through the add flows."}
              </p>
            </div>
          ) : null}

          {["checked", "loading"].includes(load.status) ? (
            <div className="flex flex-wrap items-center gap-sm">
              <button type="button" className={primary} disabled={!!busy || !checksOk || (load.status === "checked" && !load.tablesEmpty)} onClick={() => void runLoad()}>
                {load.status === "loading" ? "Continue the Load" : "Load into the Tables"}
              </button>
              {load.status === "loading" ? (
                <span className="text-body-sm text-muted">
                  {n(load.piecesDone)} of {n(load.pieces)} pieces written
                </span>
              ) : null}
            </div>
          ) : null}

          {["loaded", "verified"].includes(load.status) ? (
            <div>
              <h3 className="mb-xs text-body-sm font-medium text-heading">Tables Compared With the File, Cell by Cell</h3>
              {load.verify?.length ? (
                <>
                  <table className="w-full text-left text-body-sm">
                    <thead>
                      <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                        <th className="py-xs pr-md font-medium">Tab</th>
                        <th className="px-md py-xs text-right font-medium">Rows (File / Tables)</th>
                        <th className="px-md py-xs text-right font-medium">Cells Compared</th>
                        <th className="py-xs pl-md text-right font-medium">Differences</th>
                      </tr>
                    </thead>
                    <tbody>
                      {load.verify.map((tab) => (
                        <tr key={tab.tab} className="border-b border-border last:border-b-0">
                          <td className="py-xs pr-md text-heading">{tab.tab}</td>
                          <td className="px-md py-xs text-right font-mono">
                            {n(tab.fileRows)} / {n(tab.tableRows)}
                          </td>
                          <td className="px-md py-xs text-right font-mono">{n(tab.cells)}</td>
                          <td className={`py-xs pl-md text-right font-mono ${tab.differences ? "text-error" : ""}`}>{n(tab.differences)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className={`mt-sm text-body-sm ${verifyDiffs ? "text-error" : "text-heading"}`}>
                    {load.status === "verified" && !verifyDiffs
                      ? `Zero loss: all ${n(verifyCells)} cells of the file are in the tables, unchanged.`
                      : `${n(verifyDiffs)} differences. Nothing more is written; send this to Claude.`}
                  </p>
                  {load.verify.some((tab) => tab.sample.length) ? (
                    <ul className="mt-xs text-body-sm text-muted">
                      {load.verify.flatMap((tab) => tab.sample).slice(0, 20).map((diff) => (
                        <li key={`${diff.tab}-${diff.row}-${diff.column}`}>
                          {diff.tab} row {diff.row} · {diff.column}: “{diff.file ?? ""}” vs “{diff.tables ?? ""}”
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : null}
              <div className="mt-md flex flex-wrap gap-sm">
                <button type="button" className={button} disabled={!!busy} onClick={() => void runVerify()}>
                  {load.verify?.length ? "Compare Again" : "Compare Cell by Cell"}
                </button>
                <button type="button" className={button} disabled={!!busy} onClick={() => void runExport()}>
                  Export the Tables as a Workbook
                </button>
                {exportPath ? (
                  <a className={button} href={`/admin/fund-database/versions/fdb-file?path=${encodeURIComponent(exportPath)}&name=Funds%20Database%20export.xlsx`}>
                    Download the Export
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      )}
      {busy ? <p className="mt-md text-body-sm text-secondary">{busy}</p> : null}
      {error ? <p className="mt-md text-body-sm text-error">{error}</p> : null}
    </div>
  );
}
