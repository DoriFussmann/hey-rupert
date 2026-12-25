"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { importFindMissing, importPieces, importReadPiece, importRecheck, importStage } from "@/app/admin/fund-database/db/actions";
import { FirmPicker } from "@/app/admin/fund-database/db/pickers";
import { buttonClass, card, inputClass, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";
import { recordLabel, type DealRecord, type ImportCheck, type ImportKind, type ImportRecord, type ImportStatus } from "@/lib/fdb/import";

// Add › From a File or Text: drop a spreadsheet or paste text; the AI reads it
// into records, each is checked against the database, the person fixes or
// unticks rows, then the ticked ones are staged through the normal flows.

// source: the Source the AI read for this record (a Source column, "Source: …"); empty = the box's.
// found: what Find Missing Fields looked up for this record (shown, and added to its Source when staged).
type Row = { record: ImportRecord; source: string; check: ImportCheck; ticked: boolean; result?: { ok: boolean; message: string }; found?: { text: string; source: string; ok: boolean } };

/** Takes the AI's Source out of the record (it is not a field of the record). */
function split(record: ImportRecord): { record: ImportRecord; source: string } {
  const { Source, ...rest } = record as Record<string, unknown>;
  return { record: rest as ImportRecord, source: typeof Source === "string" ? Source.trim() : "" };
}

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
  const stop = useRef(false);
  // Names of firms picked by hand, by FirmID, for display.
  const [names, setNames] = useState<Record<string, string>>({});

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
      result.records.forEach((raw, position) => {
        const check = result.checks[position];
        const { record, source: found } = split(raw);
        collected.push({ record, source: found, check, ticked: check.status === "new" || check.status === "update" });
      });
      setRows([...collected]);
    }
    // The box takes the first Source the AI read, when it is empty.
    const firstSource = collected.find((row) => row.source)?.source;
    if (firstSource) setSource((current) => current.trim() || firstSource);
    setBusy(null);
    if (!collected.length) setError((current) => current ?? `The AI found no ${NOUN[kind]} in it.`);
  }

  function setField(index: number, field: string, value: string) {
    // "Industry or Vertical" is typed into Industry.
    const key = field === "Industry or Vertical" ? "Industry (self-declared)" : field;
    setRows((list) => list.map((row, position) => (position === index ? { ...row, record: { ...row.record, [key]: value } as ImportRecord } : row)));
  }

  /** Changes one record (a firm picked by hand) and checks it again. */
  async function changeRecord(index: number, record: ImportRecord) {
    setRows((list) => list.map((row, position) => (position === index ? { ...row, record, result: undefined } : row)));
    setBusy("Checking again…");
    const result = await importRecheck({ kind, records: [record] });
    setBusy(null);
    if (!result.ok) return setError(result.error);
    const check = result.checks[0];
    setRows((list) => list.map((row, position) => (position === index ? { ...row, check, ticked: check.status === "new" || check.status === "update" } : row)));
  }

  function pickFirm(index: number, firm: { id: string; name: string } | null) {
    if (firm) setNames((current) => ({ ...current, [firm.id]: firm.name }));
    const record = { ...(rows[index].record as Record<string, string>) };
    if (firm) record.FirmID = firm.id;
    else delete record.FirmID;
    void changeRecord(index, record);
  }

  function pickInvestor(index: number, investor: number, firm: { id: string; name: string } | null) {
    if (firm) setNames((current) => ({ ...current, [firm.id]: firm.name }));
    const deal = rows[index].record as DealRecord;
    const investors = (deal.Investors ?? []).map((entry, position) => (position === investor ? { ...entry, firmId: firm?.id ?? null } : entry));
    void changeRecord(index, { ...deal, Investors: investors });
  }

  async function recheck() {
    setBusy("Checking again…");
    const result = await importRecheck({ kind, records: rows.map((row) => row.record) });
    setBusy(null);
    if (!result.ok) return setError(result.error);
    setRows((list) => list.map((row, index) => ({ ...row, check: result.checks[index], ticked: row.ticked || result.checks[index].status === "new" })));
  }

  /**
   * Looks up the required fields that firms are missing, three at a time, and
   * checks each again. A record still incomplete afterwards stays out.
   */
  async function findMissing() {
    setError(null);
    stop.current = false;
    const todo = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.check.status === "missing" && !row.found);
    const next: Row[] = [...rows];
    for (let start = 0; start < todo.length && !stop.current; start += 3) {
      const group = todo.slice(start, start + 3);
      setBusy(`Looking up missing fields on the web: ${start} of ${todo.length} done (each takes up to two minutes)…`);
      try {
        const answers = await Promise.all(group.map(({ row }) => importFindMissing({ record: row.record as Record<string, string>, missing: row.check.missing })));
        const changed: number[] = [];
        group.forEach(({ index }, position) => {
          const answer = answers[position];
          if (!answer.ok) {
            next[index] = { ...next[index], found: { text: `Lookup failed: ${answer.error}`, source: "", ok: false } };
            return;
          }
          const got = Object.entries(answer.values);
          next[index] = {
            ...next[index],
            record: { ...(next[index].record as Record<string, string>), ...answer.values } as ImportRecord,
            found: got.length ? { text: `Found: ${got.map(([header, value]) => `${header}: ${value}`).join(" · ")}`, source: `AI · ${answer.source}`, ok: true } : { text: "Looked up: nothing found for the missing fields.", source: "", ok: false },
          };
          if (got.length) changed.push(index);
        });
        if (changed.length) {
          const checked = await importRecheck({ kind, records: changed.map((index) => next[index].record) });
          if (checked.ok) changed.forEach((index, position) => {
            const check = checked.checks[position];
            next[index] = { ...next[index], check, ticked: check.status === "new" || check.status === "update" };
          });
        }
        setRows([...next]);
      } catch {
        setError("A lookup round didn't finish (the request was cut off). What was found so far is kept: press the button again to carry on.");
        break;
      }
    }
    setBusy(null);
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
        // A record with looked-up fields says so in its Source.
        rows: group.map(({ row }) => ({
          record: row.record,
          source: row.found?.ok ? `${row.source || source.trim()}; ${row.found.source}`.slice(0, 200) : row.source || null,
          differentFund: row.check.status === "name match",
          firmId: row.check.firmId ?? null,
        })),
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

  const chosen = rows.filter((row) => row.ticked && stageable(row) && !row.result?.ok);
  const ticked = chosen.length;
  const needSource = !source.trim() && chosen.some((row) => !row.source);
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
          Source <span className="text-label text-muted">Where it came from. Filled from the input when it says; a row&apos;s own Source wins.</span>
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
                  <th className={th}>{kind === "firm" ? "Same As a Firm in the Database" : kind === "contact" ? "Their Firm" : "Link Investors to Firms"}</th>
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
                      {row.source ? <span className="block text-label text-muted">Source: {row.source}</span> : null}
                      {row.found ? <span className={`block text-label ${row.found.ok ? "text-success" : "text-warning"}`}>{row.found.text}{row.found.ok ? ` (${row.found.source})` : ""}</span> : null}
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
                    <td className={`${td} min-w-[16rem]`}>
                      {row.result?.ok ? null : kind === "deal" ? (
                        ((row.record as DealRecord).Investors ?? []).map((investor, position) => (
                          <div key={position} className="mb-xs">
                            <span className="block text-label text-muted">{investor.name}</span>
                            <FirmPicker
                              value={investor.firmId ? { id: investor.firmId, name: names[investor.firmId] ?? investor.firmId } : null}
                              onChange={(firm) => pickInvestor(index, position, firm)}
                              placeholder="Pick its firm (optional)…"
                            />
                          </div>
                        ))
                      ) : (
                        <>
                          <FirmPicker
                            value={(row.record as Record<string, string>).FirmID ? { id: (row.record as Record<string, string>).FirmID, name: names[(row.record as Record<string, string>).FirmID] ?? "" } : null}
                            onChange={(firm) => pickFirm(index, firm)}
                            placeholder={kind === "firm" ? "It is this firm…" : "Pick their firm…"}
                          />
                          <span className="mt-xs block text-label text-muted">
                            {kind === "firm" ? "Pick one if this is a firm already in the database: it is updated instead." : "Pick one if the firm wasn't found, or is the wrong one."}
                          </span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-md flex flex-wrap items-center gap-sm">
            <button type="button" className={primaryClass} disabled={!!busy || !ticked || needSource} onClick={() => void stage()}>
              Stage {ticked} Ticked
            </button>
            {rows.some((row) => row.check.status === "missing" || row.check.status === "blocked") ? (
              <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void recheck()}>
                Check Again
              </button>
            ) : null}
            {kind === "firm" && rows.some((row) => row.check.status === "missing" && !row.found) ? (
              <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void findMissing()}>
                Find Missing Fields With AI ({rows.filter((row) => row.check.status === "missing" && !row.found).length})
              </button>
            ) : null}
            {busy && /Looking up/.test(busy) ? (
              <button type="button" className="text-label text-secondary underline" onClick={() => { stop.current = true; }}>
                stop after this round
              </button>
            ) : null}
            {needSource ? <span className="text-label text-muted">Fill in Source to stage: the input didn&apos;t say where it came from.</span> : null}
          </div>
          {kind === "firm" && rows.some((row) => row.check.status === "missing") ? (
            <p className="mt-xs text-label text-muted">
              Find Missing Fields looks up only the required fields a firm is missing, on the web, one lookup per firm. A firm still missing one afterwards
              stays out (required is required); you can also type a value in its box and press Check Again.
            </p>
          ) : null}
          <p className="mt-xs text-label text-muted">
            Staged records go into the database at the next Publish. Records found in the database only fill their empty fields; different values go to Review.
          </p>
        </div>
      ) : null}
    </div>
  );
}
