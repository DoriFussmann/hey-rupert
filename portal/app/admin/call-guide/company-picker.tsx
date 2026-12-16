"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import type { PickerOption } from "@/lib/call-guide/company";

const fieldClass =
  "w-full rounded-md border border-border bg-background px-sm py-sm font-sans text-body-sm text-body outline-none focus:border-primary disabled:opacity-60";

/** Pick the company on this call. The choice lives in the address (?prospect=), so it survives a reload and can be linked. */
export function CompanyPicker({ options, selected, selectedLabel }: { options: PickerOption[]; selected: string | null; selectedLabel: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const soon = options.filter((option) => option.group === "soon");
  const other = options.filter((option) => option.group === "other");
  // A prospect opened by link that the list leaves out (archived, not a fit) still shows as chosen.
  const missing = selected && !options.some((option) => option.id === selected);

  function choose(id: string) {
    start(() => router.push(id ? `/admin/call-guide?prospect=${id}` : "/admin/call-guide", { scroll: false }));
  }

  const line = (option: PickerOption) => (option.callLabel ? `${option.label} · ${option.callLabel}` : option.label);

  return (
    <div className="mb-lg flex max-w-prose flex-col gap-xs">
      <label htmlFor="call-guide-company" className="text-label uppercase tracking-label text-muted">
        Company on this call
      </label>
      <select id="call-guide-company" className={fieldClass} value={selected ?? ""} disabled={pending} onChange={(event) => choose(event.target.value)}>
        <option value="">No company: the script only</option>
        {missing ? <option value={selected}>{selectedLabel ?? "The chosen prospect"}</option> : null}
        {soon.length ? (
          <optgroup label="Calls today and coming up">
            {soon.map((option) => (
              <option key={option.id} value={option.id}>
                {line(option)}
              </option>
            ))}
          </optgroup>
        ) : null}
        {other.length ? (
          <optgroup label="Other open prospects">
            {other.map((option) => (
              <option key={option.id} value={option.id}>
                {line(option)}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      {pending ? <p className="text-body-sm text-muted">Loading…</p> : null}
    </div>
  );
}
