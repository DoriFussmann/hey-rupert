"use client";

import { useState } from "react";
import {
  addNewsletterSource,
  deleteNewsletterSource,
  saveDefaultSources,
  updateNewsletterSource,
} from "@/app/admin/newsletter-actions";
import { ScanButton, ScanProgress, ScanResultView, type ScanState } from "@/app/admin/newsletter/scan-control";
import { cardClass, fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import type { NewsletterSource } from "@/lib/newsletter/core";

function Switch({ on, label, disabled, onClick }: { on: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-hover disabled:opacity-40 ${on ? "bg-primary" : "bg-border"}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all duration-hover ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

function SourceForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: { name: string; url: string };
  submitLabel: string;
  onSubmit: (value: { name: string; url: string }) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [url, setUrl] = useState(initial.url);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const problem = await onSubmit({ name, url });
      if (problem) setError(problem);
      else if (!onCancel) {
        setName("");
        setUrl("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-sm">
      <div className="grid gap-sm md:grid-cols-[1fr_2fr]">
        <label className={labelClass}>
          Name
          <input className={fieldClass} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className={labelClass}>
          Web Address
          <input className={fieldClass} value={url} maxLength={2000} placeholder="https://" onChange={(event) => setUrl(event.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-sm">
        <button type="submit" className={primaryButton} disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
        {onCancel ? (
          <button type="button" className={smallButton} onClick={onCancel} disabled={pending}>
            Cancel
          </button>
        ) : null}
        {error ? (
          <p role="alert" className="text-body-sm text-error">
            {error}
          </p>
        ) : null}
      </div>
    </form>
  );
}

function SourceRow({ source }: { source: NewsletterSource }) {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    setPending(true);
    setError(null);
    try {
      const result = await updateNewsletterSource(source.id, { name: source.name, url: source.url, enabled: !source.enabled });
      if (!result.ok) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save.");
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!(await askConfirm(`Delete ${source.name} from the list?`))) return;
    setPending(true);
    setError(null);
    try {
      const result = await deleteNewsletterSource(source.id);
      if (!result.ok) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to delete.");
    } finally {
      setPending(false);
    }
  }

  if (editing) {
    return (
      <li className="border-b border-border px-lg py-md last:border-b-0">
        <SourceForm
          initial={{ name: source.name, url: source.url }}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (value) => {
            const result = await updateNewsletterSource(source.id, { ...value, enabled: source.enabled });
            if (!result.ok) return result.error;
            setEditing(false);
            return null;
          }}
        />
      </li>
    );
  }

  return (
    <li className="border-b border-border px-lg py-md last:border-b-0">
      <div className="flex flex-wrap items-center gap-md">
        <Switch on={source.enabled} label={`${source.name} on or off`} disabled={pending} onClick={toggle} />
        <div className="min-w-0 flex-1">
          <p className={`text-body-sm ${source.enabled ? "text-heading" : "text-muted"}`}>{source.name}</p>
          <a href={source.url} target="_blank" rel="noopener noreferrer" className="break-all text-body-sm text-muted underline">
            {source.url}
          </a>
          <p className="mt-xs text-body-sm text-muted">{source.last_scanned_at ? `Last scanned ${new Date(source.last_scanned_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC` : "Not scanned yet"}</p>
          {source.last_error ? <p className="mt-xs text-body-sm text-error">{source.last_error}</p> : null}
        </div>
        <button type="button" className={smallButton} onClick={() => setEditing(true)} disabled={pending}>
          Edit
        </button>
        <button type="button" className={smallButton} onClick={remove} disabled={pending}>
          Delete
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-xs text-body-sm text-error">
          {error}
        </p>
      ) : null}
    </li>
  );
}

export function SourcesSection({ sources, areDefaults, scan }: { sources: NewsletterSource[]; areDefaults: boolean; scan: ScanState }) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  async function saveList() {
    setSaving(true);
    setMessage(null);
    try {
      const result = await saveDefaultSources();
      if (!result.ok) setMessage({ kind: "error", text: result.error });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to save." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={cardClass}>
      <div className="border-b border-border px-lg py-lg">
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <h2 className="text-h4">Sources</h2>
          <ScanButton scan={scan} where="sources" />
        </div>
        <p className="mt-xs text-body-sm text-muted">
          The sites to watch for newsletter topics. A scan reads each site that is turned on: its feed when it has one, otherwise the headlines on its page.
        </p>
        <ScanProgress scan={scan} where="sources" sources={sources.filter((source) => source.enabled).length} />
        <ScanResultView scan={scan} where="sources" />
      </div>
      {areDefaults ? (
        <div className="border-b border-border bg-background px-lg py-md">
          <p className="text-body-sm text-body">Nothing is saved yet. This is a suggested list. Save it to start from here. If you add a source of your own first, your list starts with that one alone.</p>
          <div className="mt-sm flex flex-wrap items-center gap-sm">
            <button type="button" className={primaryButton} onClick={saveList} disabled={saving}>
              {saving ? "Saving…" : "Save This List"}
            </button>
            {message ? (
              <p role="alert" className="text-body-sm text-error">
                {message.text}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      <ul>
        {areDefaults
          ? sources.map((source) => (
              <li key={source.id} className="border-b border-border px-lg py-md last:border-b-0">
                <p className="text-body-sm text-heading">{source.name}</p>
                <a href={source.url} target="_blank" rel="noopener noreferrer" className="break-all text-body-sm text-muted underline">
                  {source.url}
                </a>
              </li>
            ))
          : sources.map((source) => <SourceRow key={source.id} source={source} />)}
      </ul>
      <div className="border-t border-border px-lg py-lg">
        <h3 className="mb-sm text-h4">Add a Source</h3>
        <SourceForm
          initial={{ name: "", url: "" }}
          submitLabel="Add Source"
          onSubmit={async (value) => {
            const result = await addNewsletterSource(value);
            return result.ok ? null : result.error;
          }}
        />
      </div>
    </div>
  );
}
