"use client";

import { useState } from "react";
import { searchNameOnly, stageLink, stageMerge, stageUpdateFirm } from "@/app/admin/fund-database/db/actions";
import { Field, FirmPicker, Outcome, type PickedFirm } from "@/app/admin/fund-database/db/pickers";
import { buttonClass, inputClass, primaryClass } from "@/app/admin/fund-database/db/ui";
import { FIRM_EDITABLE } from "@/lib/fdb/flows";
import { MANDATE_LABELS } from "@/lib/fdb/mandates";

import { columnName } from "@/lib/fdb/tabs";

/** What the three Mandate Match fields take (lib/fdb/mandates.ts). */
const MANDATE_HINTS: Record<string, string> = {
  Mandate: `One or more of, separated by "; ": ${MANDATE_LABELS.join("; ")}`,
  "Mandate Strength": "Exclusive (invests only in them) or Priority.",
  "Mandate Sectors": "Only when the fund says it backs them in certain sectors. Empty = any industry.",
};

type Outcomes = Parameters<typeof Outcome>[0]["result"];

/** Edit one or more fields: a person's edit replaces the value (logged) at the next publish. */
export function EditFirmFields({ firmId, firm }: { firmId: string; firm: Record<string, string | null> }) {
  const [field, setField] = useState<string>("");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);
  const current = field ? firm[columnName(field)] : null;

  async function submit() {
    setBusy(true);
    const outcome = await stageUpdateFirm({ firmId, fields: { [field]: value }, source: "Portal edit", asEdit: true, note });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) {
      setField("");
      setValue("");
      setNote("");
    }
  }

  return (
    <div className="space-y-sm">
      <Field label="Field">
        <select
          className={inputClass}
          value={field}
          onChange={(event) => {
            setField(event.target.value);
            setValue(firm[columnName(event.target.value)] ?? "");
          }}
        >
          <option value="">Choose a field</option>
          {FIRM_EDITABLE.map((header) => (
            <option key={header}>{header}</option>
          ))}
        </select>
      </Field>
      {field ? (
        <>
          {MANDATE_HINTS[field] ? <p className="text-label text-muted">{MANDATE_HINTS[field]}</p> : null}
          <Field label="New value" hint={current ? `Now: ${current.length > 120 ? `${current.slice(0, 120)}…` : current}` : "Now empty"}>
            <textarea className={`${inputClass} min-h-[3rem]`} value={value} onChange={(event) => setValue(event.target.value)} />
          </Field>
          <Field label="Why (kept with the change)">
            <input className={inputClass} value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <button type="button" className={primaryClass} disabled={busy || !value.trim() || value === (current ?? "")} onClick={() => void submit()}>
            Stage the Edit
          </button>
        </>
      ) : (
        <p className="text-label text-muted">FirmID, Source, derived and audit columns can&apos;t be edited.</p>
      )}
      <Outcome result={result} />
    </div>
  );
}

/** Merge this firm into another (Guide 8.5): contacts, deals and client links move; this row stays, marked. */
export function MergeFirm({ firmId, firmName }: { firmId: string; firmName: string }) {
  const [into, setInto] = useState<PickedFirm | null>(null);
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!into) return;
    if (!window.confirm(`Merge ${firmName} (${firmId}) into ${into.name} (${into.id}) at the next publish? ${firmName} stays in the database, marked “Merged into ${into.id}”.`)) return;
    setBusy(true);
    setResult(await stageMerge({ from: firmId, into: into.id, reason }));
    setBusy(false);
  }

  return (
    <div className="space-y-sm">
      <p className="text-label text-muted">Only when both rows are the same fund (offices sharing a website are not duplicates by themselves).</p>
      <Field label="Merge into (the firm that stays)">
        <FirmPicker value={into} onChange={setInto} />
      </Field>
      <Field label="How you checked they are the same fund" required>
        <input className={inputClass} value={reason} onChange={(event) => setReason(event.target.value)} />
      </Field>
      <button type="button" className={buttonClass} disabled={busy || !into || !reason.trim()} onClick={() => void submit()}>
        Stage the Merge
      </button>
      <Outcome result={result} />
    </div>
  );
}

/** Find name-only investor rows and link them to this firm. */
export function LinkInvestor({ firmId, firmName }: { firmId: string; firmName: string }) {
  const [query, setQuery] = useState(firmName);
  const [rows, setRows] = useState<{ id: number; name: string; company: string; type: string; date: string | null }[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);

  async function search() {
    setBusy(true);
    const found = await searchNameOnly(query);
    setRows(found.ok ? found.rows : []);
    setPicked([]);
    setBusy(false);
  }

  async function submit() {
    setBusy(true);
    setResult(await stageLink({ firmId, rows: picked }));
    setBusy(false);
  }

  return (
    <div>
      <div className="flex flex-wrap items-end gap-sm">
        <Field label="Investor name contains">
          <input className={inputClass} value={query} onChange={(event) => setQuery(event.target.value)} />
        </Field>
        <button type="button" className={buttonClass} disabled={busy || query.trim().length < 2} onClick={() => void search()}>
          Find Name-Only Rows
        </button>
      </div>
      {rows ? (
        rows.length ? (
          <>
            <ul className="mt-sm space-y-xs text-body-sm">
              {rows.slice(0, 50).map((row) => (
                <li key={row.id}>
                  <label className="flex items-center gap-sm text-secondary">
                    <input type="checkbox" checked={picked.includes(row.id)} onChange={(event) => setPicked((list) => (event.target.checked ? [...list, row.id] : list.filter((id) => id !== row.id)))} />
                    {row.name} · {row.company} {row.type} {row.date ? `(${row.date.slice(0, 7)})` : ""}
                  </label>
                </li>
              ))}
            </ul>
            <button type="button" className={`${primaryClass} mt-sm`} disabled={busy || !picked.length} onClick={() => void submit()}>
              Link {picked.length || ""} to {firmName}
            </button>
          </>
        ) : (
          <p className="mt-sm text-body-sm text-muted">No name-only rows with that name.</p>
        )
      ) : null}
      <Outcome result={result} />
    </div>
  );
}
