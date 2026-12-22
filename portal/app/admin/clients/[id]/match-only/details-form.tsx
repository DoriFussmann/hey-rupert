"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveMatchOnlyDetails } from "@/app/admin/match-only-actions";
import { flowButton } from "@/components/flow/flow-layout";

const fieldClass =
  "mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm normal-case tracking-normal text-body outline-none focus:border-primary";
const labelClass = "block text-label uppercase tracking-label text-muted";

/** The company name and the notes. The website is edited beside Build Profile, which reads it. */
export function DetailsForm({ clientId, companyName, notes }: { clientId: string; companyName: string; notes: string }) {
  const router = useRouter();
  const [form, setForm] = useState({ company_name: companyName, admin_notes: notes });
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = form.company_name.trim() !== companyName.trim() || form.admin_notes.trim() !== notes.trim();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const renamed = form.company_name.trim() !== companyName.trim();
    setPending(true);
    setNotice(null);
    try {
      const result = await saveMatchOnlyDetails(clientId, form);
      setNotice(
        result.ok
          ? { ok: true, text: renamed ? "Saved. Change the name in the company profile too, or build it again." : "Saved." }
          : { ok: false, text: result.error },
      );
      if (result.ok) router.refresh();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : "Unable to save." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="mt-lg grid gap-md rounded-card border border-border bg-surface px-lg py-md">
      <h2 className="text-h4 text-heading">Company Details</h2>
      <label className={labelClass}>
        Company Name
        <input className={fieldClass} required value={form.company_name} onChange={(event) => setForm({ ...form, company_name: event.target.value })} />
      </label>
      <label className={labelClass}>
        Admin Notes
        <textarea className={fieldClass} rows={4} value={form.admin_notes} onChange={(event) => setForm({ ...form, admin_notes: event.target.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-sm">
        <button type="submit" className={flowButton} disabled={pending || !changed}>
          {pending ? "Saving…" : "Save"}
        </button>
        {notice ? (
          <p role={notice.ok ? "status" : "alert"} className={`text-body-sm ${notice.ok ? "text-success" : "text-error"}`}>
            {notice.text}
          </p>
        ) : null}
      </div>
    </form>
  );
}
