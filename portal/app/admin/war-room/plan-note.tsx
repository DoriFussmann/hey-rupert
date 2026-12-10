"use client";

import { useState } from "react";
import { savePlanNoteAction } from "@/app/admin/war-room/actions";
import { SMALL_BUTTON } from "@/app/admin/war-room/ui";

// Rupert's note on a client's plan ("December wave of 39 funds; pause after Fri Dec 18"). Shown with
// the client's next sending days; while it is set, the list running out and empty days aren't alarms.

export function PlanNote({ clientId, company, note }: { clientId: string; company: string; note: string | null }) {
  const [value, setValue] = useState(note ?? "");
  const [saved, setSaved] = useState(note ?? "");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const result = await savePlanNoteAction(clientId, value).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : "Couldn't save the note." }));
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
        className="mt-xs flex flex-wrap items-center gap-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor={`plan-${clientId}`} className="sr-only">
          Plan note for {company}
        </label>
        <input
          id={`plan-${clientId}`}
          value={value}
          maxLength={300}
          onChange={(e) => setValue(e.target.value)}
          placeholder="A wave, a pause: anything that makes a quiet day planned"
          className="min-w-[260px] flex-1 rounded-md border border-border bg-surface px-sm py-[4px] text-[12px] text-heading"
        />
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
      </form>
    );
  }

  return saved ? (
    <span className="mt-xs inline-flex flex-wrap items-center gap-xs">
      <span className="rounded-full bg-[#EAF1F7] px-[10px] py-[2px] text-[12px] text-[#3E5A73]">Plan: {saved}</span>
      <button type="button" onClick={() => setEditing(true)} className="text-[12px] text-secondary underline-offset-2 hover:text-heading hover:underline">
        Edit
      </button>
    </span>
  ) : (
    <button type="button" onClick={() => setEditing(true)} className="mt-xs text-[12px] text-secondary underline-offset-2 hover:text-heading hover:underline">
      Add a plan note
    </button>
  );
}
