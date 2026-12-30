"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createDemoClient, type CreateDemoInput } from "@/app/admin/demo/actions";

const FIELDS: { name: keyof CreateDemoInput; label: string; optional?: boolean }[] = [
  { name: "company_name", label: "Company Name" },
  { name: "company_website", label: "Company Website", optional: true },
  { name: "first_name", label: "First Name" },
  { name: "last_name", label: "Last Name" },
];

export function CreateDemoForm() {
  const router = useRouter();
  const [form, setForm] = useState<CreateDemoInput>({ company_name: "Tallybird", company_website: "", first_name: "Maya", last_name: "Reyes" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const created = await createDemoClient(form);
      if (created.ok) router.refresh();
      else setError(created.error);
    } catch {
      setError("Unable to create the demo client. Reload the page to see whether it was created.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="max-w-prose rounded-card border border-border bg-surface p-lg">
      <div className="grid gap-md md:grid-cols-2">
        {FIELDS.map((field) => (
          <div key={field.name}>
            <label htmlFor={`demo-${field.name}`} className="block text-label uppercase tracking-label text-muted">
              {field.label}
              {field.optional ? " (optional)" : ""}
            </label>
            <input
              id={`demo-${field.name}`}
              className="mt-sm w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none focus:border-primary"
              value={form[field.name]}
              required={!field.optional}
              autoComplete="off"
              onChange={(event) => setForm((current) => ({ ...current, [field.name]: event.target.value }))}
            />
          </div>
        ))}
      </div>
      <button
        type="submit"
        disabled={pending}
        className="mt-lg rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40"
      >
        {pending ? "Creating…" : "Create Demo Client"}
      </button>
      {error ? (
        <p role="alert" className="mt-sm text-body-sm text-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}
