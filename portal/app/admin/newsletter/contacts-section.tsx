"use client";

import { useMemo, useState } from "react";
import { addNewsletterContact, setContactStatus, syncNewsletterContacts, updateNewsletterContact } from "@/app/admin/newsletter-send-actions";
import { cardClass, fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { ProgressMeter } from "@/app/admin/newsletter/progress";
import { askConfirm } from "@/components/confirm-dialog";
import { STAGES, type Stage } from "@/lib/newsletter/progress";
import {
  CONTACT_STATUSES,
  CONTACT_TAGS,
  MAX_CONTACT_NAME,
  MAX_EMAIL,
  SOURCE_LABEL,
  STATUS_LABEL,
  TAG_LABEL,
  contactActions,
  type ContactTag,
  type NewsletterContact,
} from "@/lib/newsletter/send";

function Status({ message }: { message: Message | null }) {
  if (!message) return null;
  return (
    <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}>
      {message.text}
    </p>
  );
}

function TagPicker({ value, onChange, disabled }: { value: ContactTag[]; onChange: (tags: ContactTag[]) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-sm">
      {CONTACT_TAGS.map((tag) => (
        <label key={tag} className="flex items-center gap-xs text-body-sm text-body">
          <input
            type="checkbox"
            checked={value.includes(tag)}
            disabled={disabled}
            onChange={(event) => onChange(event.target.checked ? CONTACT_TAGS.filter((t) => t === tag || value.includes(t)) : value.filter((t) => t !== tag))}
          />
          {TAG_LABEL[tag]}
        </label>
      ))}
    </div>
  );
}

const STATUS_TONE: Record<string, string> = { subscribed: "text-success", pending: "text-muted", unsubscribed: "text-muted", bounced: "text-error" };

function ContactRow({ contact, busy, run }: { contact: NewsletterContact; busy: boolean; run: (work: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [tags, setTags] = useState<ContactTag[]>(contact.tags);
  const [name, setName] = useState(contact.name ?? "");
  const actions = contactActions(contact);
  const unsubscribedOn = contact.unsubscribed_at ? new Date(contact.unsubscribed_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";

  async function save() {
    const ok = await run(() => updateNewsletterContact(contact.id, { name, tags }), "Saved.");
    if (ok) setEditing(false);
  }

  async function resubscribe() {
    if (actions.needsConfirm) {
      const yes = await askConfirm(`${contact.email} unsubscribed themselves. Resubscribe them only if they asked you to. Resubscribe?`, { confirmLabel: "Resubscribe" });
      if (!yes) return;
      await run(() => setContactStatus(contact.id, "subscribed", true), "Resubscribed.");
      return;
    }
    await run(() => setContactStatus(contact.id, "subscribed"), "Resubscribed.");
  }

  async function unsubscribe() {
    if (!(await askConfirm(`Unsubscribe ${contact.email}? They will not get the newsletter until resubscribed.`, { confirmLabel: "Unsubscribe" }))) return;
    await run(() => setContactStatus(contact.id, "unsubscribed"), "Unsubscribed.");
  }

  return (
    <tr className="border-b border-border align-top last:border-b-0">
      <td className="px-lg py-sm text-body-sm text-heading">{contact.email}</td>
      <td className="px-sm py-sm text-body-sm text-body">
        {editing ? (
          <input className="w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm" value={name} maxLength={MAX_CONTACT_NAME} onChange={(e) => setName(e.target.value)} aria-label="Name" />
        ) : (
          contact.name || <span className="text-muted">None</span>
        )}
      </td>
      <td className="px-sm py-sm text-body-sm text-body">
        {editing ? <TagPicker value={tags} onChange={setTags} disabled={busy} /> : contact.tags.length ? contact.tags.map((t) => TAG_LABEL[t]).join(", ") : <span className="text-muted">None</span>}
      </td>
      <td className={`px-sm py-sm text-body-sm ${STATUS_TONE[contact.status] ?? "text-body"}`}>
        {STATUS_LABEL[contact.status]}
        {contact.status === "unsubscribed" ? <span className="block text-muted">{unsubscribedOn ? `Asked to stop on ${unsubscribedOn}` : "By you"}</span> : null}
      </td>
      <td className="px-sm py-sm text-body-sm text-muted">{SOURCE_LABEL[contact.source]}</td>
      <td className="px-lg py-sm">
        <div className="flex flex-wrap justify-end gap-xs">
          {editing ? (
            <>
              <button type="button" className={primaryButton} disabled={busy} onClick={save}>
                Save
              </button>
              <button
                type="button"
                className={smallButton}
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setTags(contact.tags);
                  setName(contact.name ?? "");
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className={smallButton} disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {actions.canUnsubscribe ? (
            <button type="button" className={smallButton} disabled={busy} onClick={unsubscribe}>
              Unsubscribe
            </button>
          ) : actions.canResubscribe ? (
            <button type="button" className={smallButton} disabled={busy} onClick={resubscribe}>
              Resubscribe
            </button>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

export function ContactsSection({ contacts, error, cut = false }: { contacts: NewsletterContact[]; error: string | null; cut?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<Stage[] | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState({ email: "", name: "", tags: [] as ContactTag[] });

  const counts = useMemo(() => {
    const byTag = Object.fromEntries(CONTACT_TAGS.map((tag) => [tag, contacts.filter((c) => c.tags.includes(tag)).length])) as Record<ContactTag, number>;
    const byStatus = Object.fromEntries(CONTACT_STATUSES.map((status) => [status, contacts.filter((c) => c.status === status).length])) as Record<string, number>;
    return { byTag, byStatus };
  }, [contacts]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter((c) => c.email.toLowerCase().includes(q) || (c.name ?? "").toLowerCase().includes(q) || c.tags.some((t) => t.includes(q)) || c.status.includes(q));
  }, [contacts, filter]);

  async function run(work: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await work();
      setMessage(result.ok ? { kind: "ok", text: done } : { kind: "error", text: result.error });
      return result.ok;
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    setBusy(true);
    setWorking(STAGES.sync());
    setMessage(null);
    try {
      const result = await syncNewsletterContacts();
      setMessage(
        result.ok
          ? { kind: "ok", text: result.added || result.updated ? `Added ${result.added}, updated tags on ${result.updated}.` : "Already up to date." }
          : { kind: "error", text: result.error },
      );
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const ok = await run(() => addNewsletterContact(adding), `Added ${adding.email.trim()}.`);
    if (ok) setAdding({ email: "", name: "", tags: [] });
  }

  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-start justify-between gap-sm border-b border-border px-lg py-lg">
        <div>
          <h2 className="text-h4">Contacts</h2>
          <p className="mt-xs text-body-sm text-muted">
            Who the newsletter can go to. Refresh adds clients and prospects and updates their tags. It never changes anyone&apos;s subscription: an unsubscribed or bounced address stays that way.
          </p>
        </div>
        <button type="button" className={primaryButton} disabled={busy || Boolean(error)} onClick={sync}>
          {busy ? "Working…" : "Refresh from Clients and Prospects"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="px-lg py-md text-body-sm text-error">
          {error}
        </p>
      ) : (
        <>
          <div className="grid gap-xs border-b border-border px-lg py-md text-body-sm text-body">
            <p>
              {contacts.length} contacts. {CONTACT_STATUSES.map((s) => `${STATUS_LABEL[s]}: ${counts.byStatus[s]}`).join(" · ")}
            </p>
            <p className="text-muted">{CONTACT_TAGS.map((t) => `${TAG_LABEL[t]}: ${counts.byTag[t]}`).join(" · ")}</p>
            {cut ? (
              <p role="status" className="text-warning">
                The list is cut at {contacts.length.toLocaleString("en-US")} contacts. Sign-ups from the site that have not confirmed are listed last, so some of them are not shown.
              </p>
            ) : null}
          </div>
          <form onSubmit={add} className="grid gap-sm border-b border-border px-lg py-md md:grid-cols-[2fr_1.5fr_auto] md:items-end">
            <label className={labelClass}>
              Email
              <input className={fieldClass} type="email" value={adding.email} maxLength={MAX_EMAIL} disabled={busy} onChange={(e) => setAdding({ ...adding, email: e.target.value })} />
            </label>
            <label className={labelClass}>
              Name (optional)
              <input className={fieldClass} value={adding.name} maxLength={MAX_CONTACT_NAME} disabled={busy} onChange={(e) => setAdding({ ...adding, name: e.target.value })} />
            </label>
            <button type="submit" className={smallButton} disabled={busy || !adding.email.trim()}>
              Add Contact
            </button>
            <div className="md:col-span-3">
              <TagPicker value={adding.tags} onChange={(tags) => setAdding({ ...adding, tags })} disabled={busy} />
              <p className="mt-xs text-body-sm text-muted">A contact you add is subscribed. Add only people who expect the newsletter.</p>
            </div>
          </form>
          <div className="flex flex-wrap items-center gap-sm px-lg py-sm">
            <input
              className="min-w-[200px] flex-1 rounded-md border border-border bg-surface px-sm py-xs text-body-sm"
              placeholder="Filter by email, name, tag or status"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter contacts"
            />
            <ProgressMeter stages={working} />
            <Status message={message} />
          </div>
          {contacts.length === 0 ? (
            <p className="px-lg pb-lg text-body-sm text-muted">No contacts yet. Refresh from Clients and Prospects to start the list.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-y border-border text-label uppercase tracking-label text-muted">
                    <th className="px-lg py-sm font-normal">Email</th>
                    <th className="px-sm py-sm font-normal">Name</th>
                    <th className="px-sm py-sm font-normal">Tags</th>
                    <th className="px-sm py-sm font-normal">Status</th>
                    <th className="px-sm py-sm font-normal">Source</th>
                    <th className="px-lg py-sm font-normal" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((contact) => (
                    <ContactRow key={`${contact.id}:${contact.tags.join(",")}:${contact.name ?? ""}:${contact.status}`} contact={contact} busy={busy} run={run} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
