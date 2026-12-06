"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { addNewsletterIdea, deleteNewsletterIdea, updateNewsletterIdea } from "@/app/admin/newsletter-actions";
import { createNewsletterIssue } from "@/app/admin/newsletter-write-actions";
import { ScanButton, ScanProgress, ScanResultView, type ScanState } from "@/app/admin/newsletter/scan-control";
import { cardClass, fieldClass, labelClass, primaryButton, smallButton } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { MAX_IDEA_SOURCES, MAX_NOTES, MAX_SOURCE_TEXT, MAX_TITLE, MAX_URL, type IdeaSource, type IdeaStatus, type NewsletterIdea } from "@/lib/newsletter/core";

type Row = { key: number; kind: "link" | "text"; title: string; url: string; text: string };

function toRows(sources: IdeaSource[], next: () => number): Row[] {
  return sources.map((source) => ({ key: next(), kind: source.kind, title: source.title ?? "", url: source.url ?? "", text: source.text ?? "" }));
}

/** The form rows as idea sources. Rows left blank are skipped. */
function fromRows(rows: Row[]): IdeaSource[] {
  const out: IdeaSource[] = [];
  for (const row of rows) {
    const title = row.title.trim();
    if (row.kind === "link") {
      if (!row.url.trim()) continue;
      out.push(title ? { kind: "link", url: row.url.trim(), title } : { kind: "link", url: row.url.trim() });
    } else {
      if (!row.text.trim()) continue;
      out.push(title ? { kind: "text", text: row.text.trim(), title } : { kind: "text", text: row.text.trim() });
    }
  }
  return out;
}

type FormValue = { title: string; notes: string; audience: string; sources: IdeaSource[] };

function IdeaForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: FormValue;
  submitLabel: string;
  onSubmit: (value: FormValue) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const counter = useRef(0);
  const next = () => (counter.current += 1);
  const [title, setTitle] = useState(initial.title);
  const [notes, setNotes] = useState(initial.notes);
  const [audience, setAudience] = useState(initial.audience);
  const [rows, setRows] = useState<Row[]>(() => toRows(initial.sources, next));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateRow(key: number, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const problem = await onSubmit({ title, notes, audience, sources: fromRows(rows) });
      if (problem) setError(problem);
      else if (!onCancel) {
        setTitle("");
        setNotes("");
        setAudience(initial.audience);
        setRows([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-sm">
      <label className={labelClass}>
        Title
        <input className={fieldClass} value={title} maxLength={MAX_TITLE} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className={labelClass}>
        Notes
        <textarea className={`${fieldClass} min-h-[110px] resize-y`} value={notes} maxLength={MAX_NOTES} onChange={(event) => setNotes(event.target.value)} />
      </label>
      <label className={labelClass}>
        Audience
        <input className={fieldClass} value={audience} maxLength={200} onChange={(event) => setAudience(event.target.value)} />
      </label>
      <div>
        <p className={labelClass}>Sources</p>
        {rows.length === 0 ? <p className="mt-xs text-body-sm text-muted">No sources yet. Add a link or paste some text.</p> : null}
        <ul className="mt-sm grid gap-sm">
          {rows.map((row, index) => (
            <li key={row.key} className="rounded-md border border-border bg-background p-sm">
              <div className="flex flex-wrap items-center gap-sm">
                <select
                  className="rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary"
                  value={row.kind}
                  onChange={(event) => updateRow(row.key, { kind: event.target.value as "link" | "text" })}
                  aria-label={`Source ${index + 1} type`}
                >
                  <option value="link">Link</option>
                  <option value="text">Pasted Text</option>
                </select>
                <input
                  className="min-w-[160px] flex-1 rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary"
                  value={row.title}
                  maxLength={MAX_TITLE}
                  placeholder="Title (optional)"
                  aria-label={`Source ${index + 1} title`}
                  onChange={(event) => updateRow(row.key, { title: event.target.value })}
                />
                <button type="button" className={smallButton} onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}>
                  Remove
                </button>
              </div>
              {row.kind === "link" ? (
                <input
                  className="mt-sm w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary"
                  value={row.url}
                  maxLength={MAX_URL}
                  placeholder="https://"
                  aria-label={`Source ${index + 1} link`}
                  onChange={(event) => updateRow(row.key, { url: event.target.value })}
                />
              ) : (
                <textarea
                  className="mt-sm min-h-[90px] w-full resize-y rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary"
                  value={row.text}
                  maxLength={MAX_SOURCE_TEXT}
                  placeholder="Paste the text here"
                  aria-label={`Source ${index + 1} text`}
                  onChange={(event) => updateRow(row.key, { text: event.target.value })}
                />
              )}
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={`${smallButton} mt-sm`}
          disabled={rows.length >= MAX_IDEA_SOURCES}
          onClick={() => setRows((current) => [...current, { key: next(), kind: "link", title: "", url: "", text: "" }])}
        >
          Add a Source
        </button>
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

const STATUS_LABEL: Record<IdeaStatus, string> = { open: "Open", used: "Used", dismissed: "Dismissed" };

function IdeaCard({ idea }: { idea: NewsletterIdea }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!(await askConfirm(`Delete the idea "${idea.title}"?`))) return;
    await run(() => deleteNewsletterIdea(idea.id));
  }

  if (editing) {
    return (
      <li className="border-b border-border px-lg py-md last:border-b-0">
        <IdeaForm
          initial={{ title: idea.title, notes: idea.notes, audience: idea.audience ?? "", sources: idea.sources }}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (value) => {
            const result = await updateNewsletterIdea(idea.id, value);
            if (!result.ok) return result.error;
            setEditing(false);
            return null;
          }}
        />
      </li>
    );
  }

  const setStatus = (status: IdeaStatus) => run(() => updateNewsletterIdea(idea.id, { status }));

  /** Starts an issue from this idea (its sources and audience) and opens it. The idea is marked Used. */
  async function write() {
    setPending(true);
    setError(null);
    try {
      const result = await createNewsletterIssue({ ideaId: idea.id });
      if (!result.ok) {
        setError(result.error);
        setPending(false);
        return;
      }
      router.push(`/admin/newsletter/issues/${result.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through. Try again.");
      setPending(false);
    }
  }

  return (
    <li className="border-b border-border px-lg py-md last:border-b-0">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="min-w-0 flex-1">
          <h3 className={`text-h4 ${idea.status === "open" ? "text-heading" : "text-muted"}`}>{idea.title}</h3>
          <p className="mt-xs text-body-sm text-muted">
            {STATUS_LABEL[idea.status]}
            {idea.origin === "scan" ? " · From a scan" : ""}
            {idea.audience ? ` · For ${idea.audience}` : ""}
            {idea.score !== null ? ` · Score ${idea.score}` : ""}
          </p>
          {idea.score_reason ? <p className="mt-xs text-body-sm text-muted">{idea.score_reason}</p> : null}
        </div>
        <div className="flex flex-wrap gap-xs">
          <button type="button" className={smallButton} onClick={() => setEditing(true)} disabled={pending}>
            Edit
          </button>
          {idea.status === "open" ? (
            <>
              <button type="button" className={smallButton} onClick={write} disabled={pending}>
                Write This
              </button>
              <button type="button" className={smallButton} onClick={() => setStatus("used")} disabled={pending}>
                Mark Used
              </button>
              <button type="button" className={smallButton} onClick={() => setStatus("dismissed")} disabled={pending}>
                Dismiss
              </button>
            </>
          ) : (
            <button type="button" className={smallButton} onClick={() => setStatus("open")} disabled={pending}>
              Reopen
            </button>
          )}
          <button type="button" className={smallButton} onClick={remove} disabled={pending}>
            Delete
          </button>
        </div>
      </div>
      {idea.notes ? <p className="mt-sm whitespace-pre-line text-body-sm text-body">{idea.notes}</p> : null}
      {idea.sources.length > 0 ? (
        <ul className="mt-sm grid gap-xs text-body-sm">
          {idea.sources.map((source, index) => (
            <li key={index} className="text-muted">
              {source.kind === "link" ? (
                <a href={source.url} target="_blank" rel="noopener noreferrer" className="break-all underline">
                  {source.title || source.url}
                </a>
              ) : (
                <details>
                  <summary className="cursor-pointer">{source.title || "Pasted text"}</summary>
                  <p className="mt-xs whitespace-pre-line rounded-md border border-border bg-background p-sm text-body">{source.text}</p>
                </details>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="mt-xs text-body-sm text-error">
          {error}
        </p>
      ) : null}
    </li>
  );
}

type Filter = IdeaStatus | "all";

export function IdeasSection({ ideas, defaultAudience, scan }: { ideas: NewsletterIdea[]; defaultAudience: string; scan: ScanState }) {
  const [filter, setFilter] = useState<Filter>("all");
  const count = (status: IdeaStatus) => ideas.filter((idea) => idea.status === status).length;
  const shown = filter === "all" ? ideas : ideas.filter((idea) => idea.status === filter);
  const filters: { id: Filter; label: string; n: number }[] = [
    { id: "all", label: "All", n: ideas.length },
    { id: "open", label: "Open", n: count("open") },
    { id: "used", label: "Used", n: count("used") },
    { id: "dismissed", label: "Dismissed", n: count("dismissed") },
  ];

  return (
    <div className="space-y-lg">
      <div className={cardClass}>
        <div className="border-b border-border px-lg py-lg">
          <h2 className="text-h4">Add an Idea</h2>
          <p className="mt-xs text-body-sm text-muted">A topic you might write about. Add notes and the links or text it comes from.</p>
        </div>
        <div className="px-lg py-lg">
          <IdeaForm
            initial={{ title: "", notes: "", audience: defaultAudience, sources: [] }}
            submitLabel="Add Idea"
            onSubmit={async (value) => {
              const result = await addNewsletterIdea(value);
              return result.ok ? null : result.error;
            }}
          />
        </div>
      </div>

      <div className={cardClass}>
        <div className="border-b border-border px-lg py-lg">
          <div className="flex flex-wrap items-center justify-between gap-sm">
            <h2 className="text-h4">Idea Bank</h2>
            <ScanButton scan={scan} where="ideas" />
          </div>
          <p className="mt-xs text-body-sm text-muted">Reads the latest posts on your saved sources and adds scored ideas here.</p>
          <ScanProgress scan={scan} where="ideas" />
          <ScanResultView scan={scan} where="ideas" />
          <div role="group" aria-label="Filter by status" className="mt-md flex flex-wrap gap-xs">
            {filters.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
                className={`rounded-md border px-sm py-xs text-body-sm transition-colors duration-hover ${
                  filter === item.id ? "border-primary bg-primary-tint text-primary" : "border-border bg-surface text-secondary hover:text-heading"
                }`}
              >
                {item.label} ({item.n})
              </button>
            ))}
          </div>
        </div>
        {shown.length === 0 ? (
          <div className="p-lg">
            <EmptyState
              title={ideas.length === 0 ? "No ideas yet" : "Nothing here"}
              description={ideas.length === 0 ? "Add your first idea above. It will show up here." : "No ideas match this filter."}
            />
          </div>
        ) : (
          <ul>
            {shown.map((idea) => (
              <IdeaCard key={idea.id} idea={idea} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
