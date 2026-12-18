"use client";

import { useEffect, useState } from "react";
import { pickFirms } from "@/app/admin/fund-database/db/actions";
import { inputClass } from "@/app/admin/fund-database/db/ui";

export type PickedFirm = { id: string; name: string };

/** Type a name, pick a firm (published or staged). */
export function FirmPicker({ value, onChange, placeholder }: { value: PickedFirm | null; onChange: (firm: PickedFirm | null) => void; placeholder?: string }) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<{ id: string; name: string; country: string | null; domain: string | null; staged: boolean }[]>([]);

  useEffect(() => {
    if (query.trim().length < 2) {
      setOptions([]);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      const result = await pickFirms(query);
      if (live && result.ok) setOptions(result.firms);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  if (value) {
    return (
      <span className="flex items-center gap-sm text-body-sm">
        <span className="text-heading">{value.name}</span>
        <span className="font-mono text-muted">{value.id}</span>
        <button type="button" className="text-label text-secondary underline" onClick={() => onChange(null)}>
          change
        </button>
      </span>
    );
  }
  return (
    <span className="relative block">
      <input className={`${inputClass} w-full`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={placeholder ?? "Firm name, website or FirmID"} />
      {options.length ? (
        <ul className="absolute z-10 mt-xs max-h-64 w-full overflow-auto rounded-md border border-border bg-surface shadow-sm">
          {options.map((option) => (
            <li key={option.id}>
              <button
                type="button"
                className="block w-full px-sm py-xs text-left text-body-sm hover:bg-primary/5"
                onClick={() => {
                  onChange({ id: option.id, name: option.name });
                  setQuery("");
                  setOptions([]);
                }}
              >
                <span className="text-heading">{option.name}</span>{" "}
                <span className="text-muted">
                  {option.id}
                  {option.country ? ` · ${option.country}` : ""}
                  {option.domain ? ` · ${option.domain}` : ""}
                  {option.staged ? " · staged" : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}

export function Field({ label, required, children, hint }: { label: string; required?: boolean; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-xs text-body-sm">
      <span className="text-secondary">
        {label}
        {required ? <span className="text-error"> *</span> : null}
      </span>
      {children}
      {hint ? <span className="text-label text-muted">{hint}</span> : null}
    </label>
  );
}

export function Outcome({ result }: { result: { ok: boolean; error?: string; notes?: string[]; found?: { id: string; name: string; matchedBy: string; staged: boolean }[]; ids?: Record<string, string> } | null }) {
  if (!result) return null;
  if (result.ok) {
    return (
      <div className="mt-md rounded-md border border-success/40 bg-success/5 p-md text-body-sm text-secondary">
        <p className="text-heading">
          Staged{result.ids ? ` (${Object.entries(result.ids).filter(([key]) => key !== "updated").map(([key, id]) => `${key} ${id}`).join(", ")})` : ""}. It goes into the
          database at the next Publish.
        </p>
        {result.notes?.length ? (
          <ul className="mt-xs list-disc pl-lg">
            {result.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  return (
    <div className="mt-md rounded-md border border-error/40 bg-error/5 p-md text-body-sm">
      <p className="text-error">{result.error}</p>
      {result.found?.length ? (
        <ul className="mt-xs space-y-xs">
          {result.found.map((entry) => (
            <li key={entry.id}>
              <a className="text-heading underline" href={`/admin/fund-database/db/firm/${encodeURIComponent(entry.id)}`}>
                {entry.name}
              </a>{" "}
              <span className="text-muted">
                {entry.id} · matched by {entry.matchedBy}
                {entry.staged ? " · staged, not yet published" : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
