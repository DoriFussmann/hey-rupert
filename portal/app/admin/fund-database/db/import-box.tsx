"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { importPieces, importReadPiece, importRecheck, importStage } from "@/app/admin/fund-database/db/actions";
import { buttonClass, card, inputClass, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";
import { recordLabel, type ImportCheck, type ImportKind, type ImportRecord, type ImportStatus } from "@/lib/fdb/import";

// Add › From a File or Text: drop a spreadsheet or paste text; the AI reads it
// into records, each is checked against the database, the person fixes or
// unticks rows, then the ticked ones are staged through the normal flows.

type Row = { record: ImportRecord; check: ImportCheck; ticked: boolean; result?: { ok: boolean; message: string } };

const STATUS_LABEL: Record<ImportStatus, string> = {
  new: "New",
  update: "Already in the database: fill empty fields",
  "name match": "Same name as a firm in the database",
  missing: "Missing required fields",
  blocked: "Can't be staged",
};
const STATUS_CLASS: Record<ImportStatus, string> = {
  new: "text-success",
  update: "text-secondary",
  "name match": "text-warning",
  missing: "text-warning",
  blocked: "text-error",
};

const NOUN: Record<ImportKind, string> = { firm: "firms", contact: "contacts", deal: "deals" };

function stageable(row: Row) {
  return row.check.status === "new" || row.check.status === "update" || row.check.status === "name match";
}

function summary(kind: ImportKind, record: ImportRecord): string {
  const r = record as Record<string, unknown>;
  const pick = (keys: string[]) => keys.map((key) => r[key]).filter((value) => typeof value === "string" && value).join(" · ");
  if (kind === "firm") return pick(["Website", "Type of Firm", "Stage", "HQ City", "HQ Country"]);
  if (kind === "contact") return pick(["Title", "Work Email", "Firm Name", "Firm Website"]);
  const investors = Array.isArray(r.Investors) ? (r.Investors as { name: string; lead?: boolean }[]).map((investor) => `${investor.name}${investor.lead ? " (lead)" : ""}`).join(", ") : "";
  return [pick(["Date", "Amount", "Currency", "Company Website"]), investors && `Investors: ${investors}`].filter(Boolean).join(" · ");
}

export function ImportBox({ kind }: { kind: ImportKind }) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [source, setSource] = useState("");
  const [dragging, setDragging] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function read() {
    setError(null);
    setRows([]);
    setBusy("Reading the input…");
    const form = new FormData();
    if (file) form.set("file", file);
    else form.set("text", text);
    const prepared = await importPieces(form);
    if (!prepared.ok) {
      setBusy(null);
      setError(prepared.error);
      return;
    }
    const collected: Row[] = [];
    for (let index = 0; index < prepared.pieces.length; index += 1) {
      setBusy(`AI is reading part ${index + 1} of ${prepared.pieces.length} and checking each record against the database…`);
      const result = await importReadPiece({ kind, piece: prepared.pieces[index] });
      if (!result.ok) {
        setError(result.error);
        break;
      }
      result.records.forEach((record, position) => {
        const check = result.checks[position];
        collected.push({ record, check, ticked: check.status === "new" || check.status === "update" });
      });
      setRows([...collected]);
    }
    setBusy(null);
    if (!collected.length) setError((current) => current ?? `The AI found no ${NOUN[kind]} in it.`);
  }

  function setField(index: number, field: string, value: string) {
    // "Industry or Vertical" is typed into Industry.
    const key = field === "Industry or Vertical" ? "Industry (self-declared)" : field;
    setRows((list) => list.map((row, position) => (position === index ? { ...row, record: { ...row.record, [key]: value } as ImportRecord } : row)));
  }

  async function recheck() {
    setBusy("Checking again…");
    const result = await importRecheck({ kind, records: rows.map((row) => row.record) });
    setBusy(null);
    if (!result.ok) return setError(result.error);
    setRows((list) => list.map((row, index) => ({ ...row, check: result.checks[index], ticked: row.ticked || result.checks[index].status === "new" })));
  }

  async function stage() {
    setError(null);
    const chosen = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.ticked && stageable(row) && !row.result?.ok);
    const done: Row[] = [...rows];
    for (let start = 0; start < chosen.length; start += 25) {
      const group = chosen.slice(start, start + 25);
      setBusy(`Staging ${start + 1}–${Math.min(start + 25, chosen.length)} of ${chosen.length}…`);
      const result = await importStage({
        kind,
        source,
        rows: group.map(({ row }) => ({ record: row.record, differentFund: row.check.status === "name match", firmId: row.check.firmId ?? null })),
      });
      if (!result.ok) {
        setError(result.error);
        break;
      }
      group.forEach(({ index }, position) => {
        done[index] = { ...done[index], result: result.results[position] };
      });
      setRows([...done]);
    }
    setBusy(null);
    router.refresh();
  }

  const ticked = rows.filter((row) => row.ticked && stageable(row) && !row.result?.ok).length;
  const counts = rows.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.check.status]: (acc[row.check.status] ?? 0) + 1 }), {});

  if (!open) {
    return (
      <div className={`${card} mb-lg flex flex-wrap items-center justify-between gap-sm p-md`}>
        <p className="text-body-sm text-secondary">Many {NOUN[kind]} at once: drop a CSV or Excel file, or paste text. AI reads it and checks each one first.</p>
        <button type="button" className={buttonClass} onClick={() => setOpen(true)}>
          From a File or Text
        </button>
      </div>
    );
  }

  return (
    <div className={`${card} mb-lg p-lg`}>
      <div className="mb-md flex items-baseline justify-between gap-sm">
        <h3 className="text-body-sm font-medium text-heading">Add {NOUN[kind]} From a File or Text</h3>
        <button type="button" className="text-label text-secondary underline" onClick={() => setOpen(false)}>
          close
        </button>
      </div>
      <div className="grid gap-md md:grid-cols-2">
        <div
          className={`flex min-h-[9rem] flex-col items-center justify-center rounded-md border-2 border-dashed p-md text-center text-body-sm ${dragging ? "border-primary bg-primary/5" : "border-border"}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const dropped = event.dataTransfer.files?.[0];
            if (dropped) {
              setFile(dropped);
              setText("");
            }
          }}
        >
          {file ? (
            <>
              <span className="text-heading">{file.name}</span>
              <button type="button" className="mt-xs text-label text-secondary underline" onClick={() => setFile(null)}>
                remove
              </button>
            </>
          ) : (
            <>
              <span className="text-secondary">Drop a .xlsx, .csv, .tsv or .txt file here</span>
              <button type="button" className={`${buttonClass} mt-sm`} onClick={() => fileInput.current?.click()}>
                Choose a File
              </button>
            </>
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.csv,.tsv,.txt"
            className="hidden"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen) {
                setFile(chosen);
                setText("");
              }
              event.target.value = "";
            }}
          />
        </div>
        <label className="flex flex-col gap-xs text-body-sm text-secondary">
          Or paste text: rows copied from a sheet, an email, an article
          <textarea
            className={`${inputClass} min-h-[9rem]`}
            value={text}
            disabled={!!file}
            onChange={(event) => setText(event.target.value)}
            placeholder={kind === "deal" ? "e.g. Acme raised a $4M seed led by …" : kind === "contact" ? "Name, title, email, firm…" : "Firm, website, stage, HQ…"}
          />
        </label>
      </div>
      <div className="mt-md flex flex-wrap items-end gap-md">
        <label className="flex min-w-[18rem] flex-col gap-xs text-body-sm text-secondary">
          Source <span className="text-label text-muted">Where it came from; written on every new row</span>
          <input className={inputClass} value={source} onChange={(event) => setSource(event.target.value)} placeholder="e.g. Client landscapes (client name), Dec 2026" />
        </label>
        <button type="button" className={primaryClass} disabled={!!busy || (!file && !text.trim())} onClick={() => void read()}>
          Read With AI
        </button>
      </div>
      {busy ? <p className="mt-md text-body-sm text-secondary">{busy}</p> : null}
      {error ? <p className="mt-md text-body-sm text-error">{error}</p> : null}

      {rows.length ? (
        <div className="mt-lg">
          <p className="mb-sm text-body-sm text-heading">
            {rows.length} {NOUN[kind]} read:{" "}
            {(Object.keys(STATUS_LABEL) as ImportStatus[])
              .filter((status) => counts[status])
              .map((status) => `${counts[status]} ${STATUS_LABEL[status].toLowerCase()}`)
              .join(" · ")}
            . Nothing is staged yet.
          </p>
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[860px] text-body-sm">
              <thead>
                <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                  <th className={th} />
                  <th className={th}>Record</th>
                  <th className={th}>Check</th>
                  <th className={th}>Missing (Type Them In)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={index} className="border-b border-border align-top last:border-b-0">
                    <td className={td}>
                      <input
                        type="checkbox"
                        aria-label="Stage this record"
                        checked={row.ticked}
                        disabled={!stageable(row) || !!row.result?.ok}
                        onChange={(event) => setRows((list) => list.map((item, position) => (position === index ? { ...item, ticked: event.target.checked } : item)))}
                      />
                    </td>
                    <td className={td}>
                      <span className="text-heading">{recordLabel(kind, row.record)}</span>
                      <span className="block text-label text-muted">{summary(kind, row.record)}</span>
                    </td>
                    <td className={td}>
                      <span className={STATUS_CLASS[row.check.status]}>{STATUS_LABEL[row.check.status]}</span>
                      {row.check.found ? <span className="block text-label text-muted">{row.check.found}</span> : null}
                      {row.check.notes.map((note) => (
                        <span key={note} className="block text-label text-muted">
                          {note}
                        </span>
                      ))}
                      {row.result ? <span className={`block text-label ${row.result.ok ? "text-success" : "text-error"}`}>{row.result.message}</span> : null}
                    </td>
                    <td className={td}>
                      {row.check.missing.map((field) => (
                        <label key={field} className="mb-xs flex flex-col gap-xs text-label text-muted">
                          {field}
                          <input
                            className={inputClass}
                            value={String((row.record as Record<string, unknown>)[field === "Industry or Vertical" ? "Industry (self-declared)" : field] ?? "")}
                            onChange={(event) => setField(index, field, event.target.value)}
                          />
                        </label>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-md flex flex-wrap items-center gap-sm">
            <button type="button" className={primaryClass} disabled={!!busy || !ticked || !source.trim()} onClick={() => void stage()}>
              Stage {ticked} Ticked
            </button>
            {rows.some((row) => row.check.status === "missing" || row.check.status === "blocked") ? (
              <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void recheck()}>
                Check Again
              </button>
            ) : null}
            {!source.trim() ? <span className="text-label text-muted">Fill in Source to stage.</span> : null}
          </div>
          <p className="mt-xs text-label text-muted">
            Staged records go into the database at the next Publish. Records found in the database only fill their empty fields; different values go to Review.
          </p>
        </div>
      ) : null}
    </div>
  );
}
