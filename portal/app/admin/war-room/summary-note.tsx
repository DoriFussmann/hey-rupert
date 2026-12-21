"use client";

import { useState } from "react";
import { saveSummaryNoteAction } from "@/app/admin/war-room/actions";
import { SMALL_BUTTON } from "@/app/admin/war-room/ui";

// Rupert's "Worth Knowing" note for a client: shown on their Campaign Summary, one point per line.
// The client reads it, so it is written for them.

export function SummaryNote({ clientId, company, note }: { clientId: string; company: string; note: string | null }) {
  const [value, setValue] = useState(note ?? "");
  const [saved, setSaved] = useState(note ?? "");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const result = await saveSummaryNoteAction(clientId, value).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : "Couldn't save the note." }));
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSaved(value.trim());
    setEditing(false);
  }

  if (editing) {
    return (
      <form
        className="mt-xs flex flex-col gap-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor={`summary-${clientId}`} className="text-[12px] text-secondary">
          Worth Knowing for {company} (the client sees it on Campaign Summary; one point per line)
        </label>
        <textarea
          id={`summary-${clientId}`}
          value={value}
          rows={4}
          maxLength={1500}
          onChange={(e) => setValue(e.target.value)}
          placeholder={"Two funds said come back with more traction: write to them when you pass $1M ARR."}
          className="w-full rounded-md border border-border bg-surface px-sm py-xs text-[13px] text-heading"
        />
        <span className="flex flex-wrap items-center gap-xs">
          <button type="submit" disabled={busy} className={SMALL_BUTTON}>
            Save
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setValue(saved);
              setEditing(false);
              setError(null);
            }}
            className={SMALL_BUTTON}
          >
            Cancel
          </button>
          {error ? (
            <span role="alert" className="text-[12px] text-error">
              {error}
            </span>
          ) : null}
        </span>
      </form>
    );
  }

  return (
    <span className="mt-xs inline-flex flex-wrap items-center gap-xs">
      {saved ? <span className="rounded-full bg-[#EAF1F7] px-[10px] py-[2px] text-[12px] text-[#3E5A73]">Worth Knowing: {saved.split("\n").filter(Boolean).length} point{saved.split("\n").filter(Boolean).length === 1 ? "" : "s"}</span> : null}
      <button type="button" onClick={() => setEditing(true)} className="text-[12px] text-secondary underline-offset-2 hover:text-heading hover:underline">
        {saved ? "Edit" : "Add a Worth Knowing note for the client"}
      </button>
    </span>
  );
}
