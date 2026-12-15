"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { addPotentialProspect } from "@/app/admin/prospect-actions";
import { POTENTIAL_SOURCES, type PotentialSource } from "@/lib/prospects/core";

const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondary = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const label = "text-label uppercase tracking-label text-muted";
const field = "mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none";

const empty = { name: "", email: "", companyName: "", website: "", source: "instantly" as PotentialSource, note: "", checkBackOn: "" };

/** Adds someone to the Pipeline by hand, as a lead with no call. */
export function AddPotentialButton() {
  const router = useRouter();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(empty);

  function close() {
    if (pending) return;
    setOpen(false);
    setError(null);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function save() {
    setError(null);
    start(async () => {
      const r = await addPotentialProspect(form);
      if (!r.ok) return setError(r.error);
      setOpen(false);
      setForm(empty);
      router.refresh();
    });
  }

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <>
      <button
        type="button"
        className={secondary}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Add Person
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-heading/40 p-md" onClick={close} role="presentation">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="animate-slide-in max-h-[85vh] w-full max-w-lg overflow-auto rounded-card border border-border bg-surface px-lg py-md text-left shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <h3 id={titleId} className="text-h4 text-heading">
                  Add Person to the Sales Pipeline
                </h3>
                <div className="mt-md grid gap-md sm:grid-cols-2">
                  <label className="block">
                    <span className={label}>Name</span>
                    <input className={field} value={form.name} onChange={set("name")} />
                  </label>
                  <label className="block">
                    <span className={label}>Email</span>
                    <input className={field} type="email" value={form.email} onChange={set("email")} />
                  </label>
                  <label className="block">
                    <span className={label}>Company</span>
                    <input className={field} value={form.companyName} onChange={set("companyName")} />
                  </label>
                  <label className="block">
                    <span className={label}>Website</span>
                    <input className={field} value={form.website} onChange={set("website")} placeholder="From the email when left empty" />
                  </label>
                  <label className="block">
                    <span className={label}>Source</span>
                    <select className={field} value={form.source} onChange={set("source")}>
                      {POTENTIAL_SOURCES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className={label}>Follow up on</span>
                    <input className={field} type="date" value={form.checkBackOn} onChange={set("checkBackOn")} />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className={label}>Next step</span>
                    <textarea className={`${field} min-h-[96px]`} value={form.note} onChange={set("note")} placeholder="Where it stands and what to do on that day." />
                  </label>
                </div>
                <p className="mt-sm text-body-sm text-muted">Nothing is sent to them. No brief is written until you ask for one on their page.</p>
                {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
                <div className="mt-md flex justify-end gap-sm">
                  <button type="button" className={secondary} onClick={close} disabled={pending}>
                    Cancel
                  </button>
                  <button type="button" className={primary} onClick={save} disabled={pending || !form.email.trim()}>
                    {pending ? "Adding…" : "Add"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
