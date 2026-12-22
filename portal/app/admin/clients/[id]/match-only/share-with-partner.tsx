"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { getShareLink, removeSharedAccess, sendShareEmail, shareMatching, type SharedLink } from "@/app/admin/match-only-actions";
import { SetupLinkResult } from "@/app/admin/setup-link-result";
import { askConfirm } from "@/components/confirm-dialog";
import { flowSmallButton } from "@/components/flow/flow-layout";
import { TEAM_MAX } from "@/lib/welcome-team";

const primaryButton =
  "inline-flex min-h-[40px] items-center justify-center rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const inputClass =
  "mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm normal-case tracking-normal text-body outline-none focus:border-primary";
const labelClass = "block text-label uppercase tracking-label text-muted";

export type SharedPerson = { id: string; name: string; email: string; status: string; hasPassword: boolean };

const empty = { first_name: "", last_name: "", email: "" };

/** Portal access for the partner: their own login, a link to send them, and who has access already. */
export function ShareWithPartner({
  clientId,
  company,
  onPortal,
  warning,
  people,
  loadError,
}: {
  clientId: string;
  company: string;
  /** The matching was pushed: there is something for them to see. */
  onPortal: boolean;
  /** What sharing would give away, when boxes are ticked. */
  warning: string | null;
  people: SharedPerson[];
  loadError: string | null;
}) {
  const router = useRouter();
  const [form, setForm] = useState(empty);
  /** "add", or the person being worked on. */
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [shared, setShared] = useState<SharedLink | null>(null);
  const [draft, setDraft] = useState("");

  async function run(key: string, action: () => Promise<{ ok: true; shared?: SharedLink; note?: string } | { ok: false; error: string }>) {
    setPending(key);
    setError(null);
    setNote(null);
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        // The person may have come off the list.
        router.refresh();
        return false;
      }
      setNote(result.note ?? null);
      setShared(result.shared ?? null);
      setDraft(result.shared?.body ?? "");
      router.refresh();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
      return false;
    } finally {
      setPending(null);
    }
  }

  async function onShare(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run("add", () => shareMatching(clientId, form))) setForm(empty);
  }

  async function onLink(person: SharedPerson) {
    if (
      person.hasPassword &&
      !(await askConfirm(`${person.name} already set a password. Make a new link so they can set another one? The current password works until then.`))
    ) {
      return;
    }
    await run(person.id, () => getShareLink(clientId, person.id));
  }

  async function onRemove(person: SharedPerson) {
    if (!(await askConfirm(`Remove ${person.name}'s access? Their login is deleted and they can no longer open this portal.`))) return;
    await run(person.id, () => removeSharedAccess(clientId, person.id));
  }

  const full = people.length >= TEAM_MAX;

  return (
    <div className="px-lg pb-lg">
      <p className="text-body-sm text-muted">
        Gives them their own login to this portal: the investor matching and the company files, to read. They can leave a
        comment on the matching. No email goes out unless you send it.
      </p>
      {warning ? <p className="mt-sm text-body-sm text-warning">{warning}</p> : null}
      {!onPortal ? (
        <p className="mt-sm text-body-sm text-warning">
          The matching is not on the portal yet, so they would only see the files. Push it from Matching first.
        </p>
      ) : null}
      {loadError ? (
        <p role="alert" className="mt-sm text-body-sm text-error">
          {loadError}
        </p>
      ) : null}

      {people.length > 0 ? (
        <ul className="mt-md divide-y divide-border rounded-md border border-border" aria-label="Shared with">
          {people.map((person) => (
            <li key={person.id} className="flex flex-wrap items-center justify-between gap-sm px-md py-sm">
              <span className="min-w-0">
                <span className="block break-all text-body-sm text-heading">
                  {person.name} <span className="text-muted">· {person.email}</span>
                </span>
                <span className="block text-body-sm text-muted">{person.status}</span>
              </span>
              <span className="flex flex-wrap gap-sm">
                <button type="button" className={flowSmallButton} disabled={pending !== null} onClick={() => void onLink(person)}>
                  {pending === person.id ? "Working…" : person.hasPassword ? "New Link" : "Get Link"}
                </button>
                <button
                  type="button"
                  className="rounded-md px-sm py-xs text-body-sm text-error transition-colors duration-hover hover:bg-error/10 disabled:opacity-40"
                  disabled={pending !== null}
                  onClick={() => void onRemove(person)}
                >
                  Remove Access
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {full ? (
        <p className="mt-md text-body-sm text-muted">Shared with {TEAM_MAX} people, the most for one company.</p>
      ) : (
        <form onSubmit={(event) => void onShare(event)} className="mt-md grid items-end gap-sm sm:grid-cols-[1fr_1fr_1.4fr_auto]">
          <label className={labelClass}>
            First Name
            <input className={inputClass} required value={form.first_name} onChange={(event) => setForm({ ...form, first_name: event.target.value })} />
          </label>
          <label className={labelClass}>
            Last Name
            <input className={inputClass} required value={form.last_name} onChange={(event) => setForm({ ...form, last_name: event.target.value })} />
          </label>
          <label className={labelClass}>
            Email
            <input className={inputClass} type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          </label>
          <button type="submit" className={primaryButton} disabled={pending !== null}>
            {pending === "add" ? "Creating…" : "Create Link"}
          </button>
        </form>
      )}
      {note ? (
        <p role="status" className="mt-sm text-body-sm text-secondary">
          {note}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-sm text-body-sm text-error">
          {error}
        </p>
      ) : null}

      {shared ? (
        <div className="mt-lg border-t border-border pt-md">
          <p role="status" className="mb-md text-body-sm text-success">
            {shared.firstName} has a login to {company}&apos;s portal. Copy the link, or send the email below.
          </p>
          <SetupLinkResult
            key={shared.setupUrl}
            details={shared}
            subject={shared.subject}
            emailDraft={draft}
            setEmailDraft={setDraft}
            onSend={(subject, body) => sendShareEmail(clientId, shared.viewerId, subject, body)}
          />
        </div>
      ) : null}
    </div>
  );
}
