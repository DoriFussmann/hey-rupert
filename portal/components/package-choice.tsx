"use client";

import { PACKAGE_OPTIONS, type ClientPackage } from "@/lib/package";

/** The client's choice between Signal+ and Signal (Statement of Work and Service Order). */
export function PackageChoice({
  value,
  onChange,
  disabled = false,
}: {
  /** Null: nothing chosen yet. */
  value: ClientPackage | null;
  onChange: (value: ClientPackage) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="grid gap-sm" disabled={disabled}>
      <legend className="mb-sm text-label uppercase tracking-label text-muted">Choose Your Package</legend>
      {PACKAGE_OPTIONS.map((option) => (
        <label
          key={option.value}
          className={`flex items-start gap-sm rounded-card border bg-surface px-md py-sm text-body-sm ${
            value === option.value ? "border-primary" : "border-border"
          }`}
        >
          <input
            type="radio"
            name="package"
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            required
            className="mt-[3px] h-4 w-4 shrink-0 accent-primary"
          />
          <span>
            <span className="block text-heading">{option.text}</span>
            {option.note ? <span className="mt-xs block text-muted">{option.note}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
