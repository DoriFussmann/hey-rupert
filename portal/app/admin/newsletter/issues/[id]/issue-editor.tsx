"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  chooseIssueAngle,
  deleteNewsletterIssue,
  saveAngleToIdeaBank,
  suggestIssueAngles,
  updateIssueSources,
  writeIssueDraft,
} from "@/app/admin/newsletter-write-actions";
import { cardClass, fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import { MAX_TITLE, MAX_URL } from "@/lib/newsletter/core";
import {
  ANGLE_LIMITS,
  MAX_ISSUE_NOTE,
  MAX_ISSUE_SOURCES,
  PDF_MAX_BYTES,
  PDF_MAX_FILES,
  SOURCE_CHARS,
  type Angle,
  type IssueInput,
  type NewsletterIssue,
  type SubmittedSource,
} from "@/lib/newsletter/write";
import { issueFileName, issueMarkdown } from "@/lib/newsletter/export";
import type { SendSettings, SendState } from "@/lib/newsletter/send";
import { DraftEditor } from "./draft-editor";
import { SendStep } from "./send-step";

// Server actions accept 4 MB in all; leave room for the rest of the form.
const UPLOAD_BUDGET = 3_800_000;

type Row =
  | { key: number; kind: "link"; url: string; title: string; saved?: IssueInput }
  | { key: number; kind: "text"; text: string; title: string }
  | { key: number; kind: "pdf"; ref: number; saved: IssueInput };

function toRows(inputs: IssueInput[], next: () => number): Row[] {
  return inputs.map((input, index): Row => {
    if (input.kind === "pdf") return { key: next(), kind: "pdf", ref: index, saved: input };
    if (input.kind === "text") return { key: next(), kind: "text", text: input.text ?? "", title: input.title ?? "" };
    return { key: next(), kind: "link", url: input.url ?? "", title: input.title ?? "", saved: input };
  });
}

/** What the form sends. Rows left blank are skipped. */
function fromRows(rows: Row[]): SubmittedSource[] {
  const out: SubmittedSource[] = [];
  for (const row of rows) {
    if (row.kind === "pdf") out.push({ kind: "pdf", ref: row.ref });
    else if (row.kind === "link") {
      if (!row.url.trim()) continue;
      out.push(row.title.trim() ? { kind: "link", url: row.url.trim(), title: row.title.trim() } : { kind: "link", url: row.url.trim() });
    } else {
      if (!row.text.trim()) continue;
      out.push(row.title.trim() ? { kind: "text", text: row.text.trim(), title: row.title.trim() } : { kind: "text", text: row.text.trim() });
    }
  }
  return out;
}

function savedSources(inputs: IssueInput[]): SubmittedSource[] {
  let counter = 0;
  return fromRows(toRows(inputs, () => (counter += 1)));
}

/** What happened when a source was read, in plain words. */
function readState(input: IssueInput | undefined, linkChanged: boolean): { text: string; tone: "muted" | "ok" | "warn" | "error" } {
  if (!input || linkChanged || input.status === "unread" || (!input.status && !input.text)) return { text: "Not read yet. It is read when you suggest angles.", tone: "muted" };
  if (input.status === "failed") return { text: `Could not be read: ${input.problem ?? "unknown reason."}`, tone: "error" };
  const size = input.text ? `${input.text.length.toLocaleString("en-US")} characters` : "";
  if (input.status === "shortened") return { text: `Read, but shortened: ${input.problem ?? `kept the first ${SOURCE_CHARS.toLocaleString("en-US")} characters.`}`, tone: "warn" };
  return { text: `Read${size ? `: ${size}` : ""}.`, tone: "ok" };
}

const TONE = { muted: "text-muted", ok: "text-success", warn: "text-warning", error: "text-error" } as const;

function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="mt-sm grid gap-xs rounded-md border border-border bg-background p-sm text-body-sm text-body">
      {notes.map((note, index) => (
        <li key={index}>{note}</li>
      ))}
    </ul>
  );
}

function Status({ message }: { message: Message | null }) {
  if (!message) return null;
  return (
    <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-muted"}`}>
      {message.text}
    </p>
  );
}

function StepHeader({ n, title, description }: { n: number; title: string; description: string }) {
  return (
    <div className="border-b border-border px-lg py-lg">
      <h2 className="text-h4">
        {n} · {title}
      </h2>
      <p className="mt-xs text-body-sm text-muted">{description}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1 · Source

function SourceStep({
  issue,
  defaultAudience,
  ideaNote,
  busy,
  setBusy,
  onIssue,
}: {
  issue: NewsletterIssue;
  defaultAudience: string;
  ideaNote: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onIssue: (issue: NewsletterIssue) => void;
}) {
  const counter = useRef(0);
  const next = () => (counter.current += 1);
  const [rows, setRows] = useState<Row[]>(() => toRows(issue.inputs, next));
  const [audience, setAudience] = useState(issue.audience || defaultAudience);
  const [note, setNote] = useState(ideaNote);
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [notes, setNotes] = useState<string[]>([]);

  // Links read by another step (Write the Draft reads any not read yet) show here too.
  const savedKey = JSON.stringify(issue.inputs);
  const lastKey = useRef(savedKey);
  useEffect(() => {
    if (lastKey.current === savedKey) return;
    lastKey.current = savedKey;
    counter.current = 0;
    setRows(toRows(JSON.parse(savedKey) as IssueInput[], () => (counter.current += 1)));
  }, [savedKey]);

  const submitted = fromRows(rows);
  const dirty = files.length > 0 || audience.trim() !== issue.audience || JSON.stringify(submitted) !== JSON.stringify(savedSources(issue.inputs));
  const full = rows.length + files.length >= MAX_ISSUE_SOURCES;

  function update(key: number, patch: Partial<{ url: string; title: string; text: string }>) {
    setRows((current) => current.map((row) => (row.key === key ? ({ ...row, ...patch } as Row) : row)));
  }

  function addFiles(list: FileList | null) {
    if (!list) return;
    const picked = Array.from(list);
    const problems: string[] = [];
    const ok: File[] = [];
    for (const file of picked) {
      if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") problems.push(`${file.name} is not a PDF.`);
      else if (file.size > PDF_MAX_BYTES) problems.push(`${file.name} is over ${(PDF_MAX_BYTES / 1_000_000).toFixed(0)} MB. Paste its text instead.`);
      else ok.push(file);
    }
    const all = [...files, ...ok];
    if (all.length > PDF_MAX_FILES) problems.push(`Attach at most ${PDF_MAX_FILES} PDFs at a time. Save, then attach more.`);
    else if (all.reduce((n, f) => n + f.size, 0) > UPLOAD_BUDGET) problems.push("Together these PDFs are too large to send at once. Attach one, save, then the next.");
    else setFiles(all);
    setMessage(problems.length ? { kind: "error", text: problems.join(" ") } : null);
    if (fileInput.current) fileInput.current.value = "";
  }

  /** Saves the sources and audience when they changed. Returns the saved issue, or null after showing the error. */
  async function save(): Promise<NewsletterIssue | null> {
    if (!dirty) return issue;
    const form = new FormData();
    form.set("audience", audience);
    form.set("sources", JSON.stringify(submitted));
    for (const file of files) form.append("pdf", file);
    const result = await updateIssueSources(issue.id, form);
    if (!result.ok) {
      setMessage({ kind: "error", text: result.error });
      return null;
    }
    setFiles([]);
    counter.current = 0;
    setRows(toRows(result.issue.inputs, next));
    setNotes(result.notes);
    onIssue(result.issue);
    return result.issue;
  }

  async function run(withAngles: boolean) {
    setBusy(true);
    setNotes([]);
    setMessage({ kind: "ok", text: files.length > 0 ? "Reading the PDF…" : withAngles ? "Reading the sources and writing angles. This can take a minute or two." : "Saving…" });
    try {
      const saved = await save();
      if (!saved) return;
      if (!withAngles) {
        setMessage({ kind: "ok", text: "Saved." });
        return;
      }
      setMessage({ kind: "ok", text: "Reading the sources and writing angles. This can take a minute or two." });
      const result = await suggestIssueAngles(issue.id, note);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      counter.current = 0;
      setRows(toRows(result.issue.inputs, next));
      setNotes(result.notes);
      onIssue(result.issue);
      setMessage({ kind: "ok", text: `${result.issue.angles.length} angles are ready below.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const rowInput = "w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary";

  return (
    <section id="source" className={`${cardClass} scroll-mt-lg`}>
      <StepHeader n={1} title="Source" description="What the issue responds to: a link, pasted text or a PDF. Add a note if you already know what you want to say." />
      <div className="grid gap-md px-lg py-lg">
        <div>
          <p className={labelClass}>Sources</p>
          {rows.length === 0 && files.length === 0 ? <p className="mt-xs text-body-sm text-muted">No sources yet.</p> : null}
          <ul className="mt-sm grid gap-sm">
            {rows.map((row, index) => {
              const n = index + 1;
              const remove = (
                <button type="button" className={smallButton} disabled={busy} onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}>
                  Remove
                </button>
              );
              if (row.kind === "pdf") {
                const state = readState(row.saved, false);
                return (
                  <li key={row.key} className="rounded-md border border-border bg-background p-sm">
                    <div className="flex flex-wrap items-center justify-between gap-sm">
                      <span className="text-body-sm text-body">
                        PDF: {row.saved.name}
                        {row.saved.title && row.saved.title !== row.saved.name ? ` (${row.saved.title})` : ""}
                      </span>
                      {remove}
                    </div>
                    <p className={`mt-xs text-body-sm ${TONE[state.tone]}`}>{state.text}</p>
                  </li>
                );
              }
              const state = row.kind === "link" ? readState(row.saved, !row.saved || row.saved.url !== row.url.trim()) : null;
              return (
                <li key={row.key} className="rounded-md border border-border bg-background p-sm">
                  <div className="flex flex-wrap items-center gap-sm">
                    <span className="text-label uppercase tracking-label text-muted">{row.kind === "link" ? "Link" : "Pasted Text"}</span>
                    <input
                      className={`${rowInput} min-w-[160px] flex-1`}
                      value={row.title}
                      maxLength={MAX_TITLE}
                      placeholder="Title (optional)"
                      aria-label={`Source ${n} title`}
                      disabled={busy}
                      onChange={(event) => update(row.key, { title: event.target.value })}
                    />
                    {remove}
                  </div>
                  {row.kind === "link" ? (
                    <>
                      <input
                        className={`${rowInput} mt-sm`}
                        value={row.url}
                        maxLength={MAX_URL}
                        placeholder="https://"
                        aria-label={`Source ${n} link`}
                        disabled={busy}
                        onChange={(event) => update(row.key, { url: event.target.value })}
                      />
                      {state && row.url.trim() ? <p className={`mt-xs text-body-sm ${TONE[state.tone]}`}>{state.text}</p> : null}
                    </>
                  ) : (
                    <textarea
                      className={`${rowInput} mt-sm min-h-[110px] resize-y`}
                      value={row.text}
                      maxLength={SOURCE_CHARS}
                      placeholder="Paste the text here"
                      aria-label={`Source ${n} text`}
                      disabled={busy}
                      onChange={(event) => update(row.key, { text: event.target.value })}
                    />
                  )}
                </li>
              );
            })}
            {files.map((file, index) => (
              <li key={`file-${index}`} className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-dashed border-border bg-background p-sm">
                <span className="text-body-sm text-body">
                  PDF: {file.name} <span className="text-muted">({(file.size / 1_000_000).toFixed(1)} MB, read when you save or suggest angles)</span>
                </span>
                <button type="button" className={smallButton} disabled={busy} onClick={() => setFiles((current) => current.filter((f) => f !== file))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-sm flex flex-wrap gap-xs">
            <button type="button" className={smallButton} disabled={busy || full} onClick={() => setRows((current) => [...current, { key: next(), kind: "link", url: "", title: "" }])}>
              Add a Link
            </button>
            <button type="button" className={smallButton} disabled={busy || full} onClick={() => setRows((current) => [...current, { key: next(), kind: "text", text: "", title: "" }])}>
              Paste Text
            </button>
            <button type="button" className={smallButton} disabled={busy || full} onClick={() => fileInput.current?.click()}>
              Attach a PDF
            </button>
            <input ref={fileInput} type="file" accept="application/pdf,.pdf" multiple className="hidden" onChange={(event) => addFiles(event.target.files)} />
          </div>
          <p className="mt-xs text-body-sm text-muted">
            Up to {MAX_ISSUE_SOURCES} sources. PDFs up to {(PDF_MAX_BYTES / 1_000_000).toFixed(0)} MB each; the file itself is not kept, only its text.
          </p>
        </div>

        <label className={labelClass}>
          Audience
          <input className={fieldClass} value={audience} maxLength={200} disabled={busy} onChange={(event) => setAudience(event.target.value)} />
        </label>

        <label className={labelClass}>
          Note (optional)
          <textarea
            className={`${fieldClass} min-h-[90px] resize-y`}
            value={note}
            maxLength={MAX_ISSUE_NOTE}
            disabled={busy}
            placeholder="What you want to say, or what to focus on. Used for the angles; not saved."
            onChange={(event) => setNote(event.target.value)}
          />
        </label>

        <div className="flex flex-wrap items-center gap-sm">
          <button type="button" className={primaryButton} disabled={busy} onClick={() => run(true)}>
            {issue.angles.length > 0 ? "Suggest Angles Again" : "Suggest Angles"}
          </button>
          <button type="button" className={smallButton} disabled={busy || !dirty} onClick={() => run(false)}>
            Save Sources
          </button>
          {dirty && !busy ? <span className="text-body-sm text-muted">Unsaved changes.</span> : null}
          <Status message={message} />
        </div>
        <Notes notes={notes} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 2 · Angle

function sameAngle(a: Angle | null, b: Angle) {
  return Boolean(a && a.title === b.title && a.angle === b.angle);
}

function AngleStep({ issue, busy, setBusy, onIssue }: { issue: NewsletterIssue; busy: boolean; setBusy: (busy: boolean) => void; onIssue: (issue: NewsletterIssue) => void }) {
  const [message, setMessage] = useState<Message | null>(null);
  const [savedToBank, setSavedToBank] = useState<Set<string>>(() => new Set());
  const [own, setOwn] = useState({ title: "", angle: "", points: "" });
  const chosenIsOwn = Boolean(issue.chosen_angle && !issue.angles.some((a) => sameAngle(issue.chosen_angle, a)));

  async function act(work: () => Promise<{ ok: true; issue?: NewsletterIssue } | { ok: false; error: string }>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await work();
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return false;
      }
      if (result.issue) onIssue(result.issue);
      setMessage({ kind: "ok", text: done });
      return true;
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function useOwn(event: React.FormEvent) {
    event.preventDefault();
    const points = own.points
      .split("\n")
      .map((line) => line.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);
    const ok = await act(() => chooseIssueAngle(issue.id, { title: own.title, angle: own.angle, points }), "Your angle is chosen. Write the draft below.");
    if (ok) setOwn({ title: "", angle: "", points: "" });
  }

  return (
    <section id="angle" className={`${cardClass} scroll-mt-lg`}>
      <StepHeader n={2} title="Angle" description="Your point of view for this audience. Pick one of the suggestions or write your own." />
      <div className="grid gap-md px-lg py-lg">
        {issue.chosen_angle ? (
          <div className="rounded-md border border-primary bg-primary-tint p-md">
            <p className="text-label uppercase tracking-label text-primary">Chosen Angle{chosenIsOwn ? " (Your Own)" : ""}</p>
            <p className="mt-xs text-body text-heading">{issue.chosen_angle.title}</p>
            <p className="mt-xs text-body-sm text-body">{issue.chosen_angle.angle}</p>
          </div>
        ) : null}

        {issue.angles.length === 0 ? (
          <p className="text-body-sm text-muted">Suggested angles appear here after Suggest Angles.</p>
        ) : (
          <ul className="grid gap-sm md:grid-cols-2">
            {issue.angles.map((angle, index) => {
              const chosen = sameAngle(issue.chosen_angle, angle);
              const key = `${angle.title}|${angle.angle}`;
              return (
                <li key={key} className={`flex flex-col rounded-md border p-md ${chosen ? "border-primary" : "border-border"} bg-background`}>
                  <h3 className="text-body text-heading">{angle.title}</h3>
                  <p className="mt-xs text-body-sm text-body">{angle.angle}</p>
                  {angle.why_now ? <p className="mt-xs text-body-sm text-muted">Why now: {angle.why_now}</p> : null}
                  {angle.points.length > 0 ? (
                    <ul className="mt-xs list-disc pl-lg text-body-sm text-body">
                      {angle.points.map((point, i) => (
                        <li key={i}>{point}</li>
                      ))}
                    </ul>
                  ) : null}
                  {angle.source_refs.length > 0 ? <p className="mt-xs text-body-sm text-muted">Draws on source {angle.source_refs.join(", ")}.</p> : null}
                  <div className="mt-auto flex flex-wrap items-center gap-xs pt-sm">
                    {chosen ? (
                      <span className="text-body-sm text-primary">Chosen</span>
                    ) : (
                      <button type="button" className={primaryButton} disabled={busy} onClick={() => act(() => chooseIssueAngle(issue.id, index), "Angle chosen. Write the draft below.")}>
                        Use This Angle
                      </button>
                    )}
                    {savedToBank.has(key) ? (
                      <span className="text-body-sm text-muted">Saved to the Idea Bank.</span>
                    ) : (
                      <button
                        type="button"
                        className={smallButton}
                        disabled={busy}
                        onClick={async () => {
                          const ok = await act(async () => saveAngleToIdeaBank(issue.id, index), "Saved to the Idea Bank.");
                          if (ok) setSavedToBank((current) => new Set(current).add(key));
                        }}
                      >
                        Save to Idea Bank
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <details className="rounded-md border border-border bg-background p-md">
          <summary className="cursor-pointer text-body-sm text-heading">Write my own angle</summary>
          <form onSubmit={useOwn} className="mt-sm grid gap-sm">
            <label className={labelClass}>
              Title
              <input className={fieldClass} value={own.title} maxLength={ANGLE_LIMITS.title} disabled={busy} onChange={(event) => setOwn({ ...own, title: event.target.value })} />
            </label>
            <label className={labelClass}>
              The Angle
              <textarea
                className={`${fieldClass} min-h-[80px] resize-y`}
                value={own.angle}
                maxLength={ANGLE_LIMITS.angle}
                disabled={busy}
                placeholder="The point of view the issue takes, in 2 or 3 sentences."
                onChange={(event) => setOwn({ ...own, angle: event.target.value })}
              />
            </label>
            <label className={labelClass}>
              Points (optional, one per line)
              <textarea className={`${fieldClass} min-h-[80px] resize-y`} value={own.points} disabled={busy} onChange={(event) => setOwn({ ...own, points: event.target.value })} />
            </label>
            <div>
              <button type="submit" className={primaryButton} disabled={busy || !own.title.trim() || !own.angle.trim()}>
                Use My Angle
              </button>
            </div>
          </form>
        </details>
        <Status message={message} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3 · Draft

function DraftStep({ issue, busy, setBusy, onIssue }: { issue: NewsletterIssue; busy: boolean; setBusy: (busy: boolean) => void; onIssue: (issue: NewsletterIssue) => void }) {
  const [message, setMessage] = useState<Message | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const hasDraft = Boolean(issue.article || issue.email || issue.linkedin);

  async function write() {
    if (hasDraft) {
      const question = editorDirty ? "Write the draft again? It replaces the current draft, and your unsaved edits are lost." : "Write the draft again? It replaces the current draft, including your edits.";
      if (!(await askConfirm(question, { confirmLabel: "Write Again" }))) return;
    }
    setBusy(true);
    setNotes([]);
    setMessage({ kind: "ok", text: "Writing the draft. This takes a minute or two." });
    try {
      const result = await writeIssueDraft(issue.id);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      onIssue(result.issue);
      setNotes(result.notes);
      setVersion((v) => v + 1);
      setMessage({ kind: "ok", text: "The draft is ready. Edit it below and save." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="draft" className={`${cardClass} scroll-mt-lg`}>
      <StepHeader n={3} title="Draft" description="The article for the site, the email that links to it, and two LinkedIn posts. Save your edits to the email before you send it in step 4." />
      <div className="grid gap-md px-lg py-lg">
        {!issue.chosen_angle ? (
          <p className="text-body-sm text-muted">Choose an angle first.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-sm">
            <button type="button" className={hasDraft ? smallButton : primaryButton} disabled={busy} onClick={write}>
              {hasDraft ? "Write Again" : "Write the Draft"}
            </button>
            <Status message={message} />
          </div>
        )}
        <Notes notes={notes} />
        {hasDraft ? <DraftEditor key={version} issue={issue} busy={busy} onIssue={onIssue} onDirty={setEditorDirty} /> : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

export function IssueEditor({
  initial,
  defaultAudience,
  ideaNote,
  sendState,
  sendSettings,
}: {
  initial: NewsletterIssue;
  defaultAudience: string;
  ideaNote: string;
  sendState: SendState;
  sendSettings: SendSettings;
}) {
  const router = useRouter();
  const [issue, setIssue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (!(await askConfirm("Delete this issue and its draft? The idea it came from stays in the Idea Bank."))) return;
    setBusy(true);
    try {
      const result = await deleteNewsletterIssue(issue.id);
      if (!result.ok) {
        setError(result.error);
        setBusy(false);
        return;
      }
      router.push("/admin/newsletter#issues");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through. Try again.");
      setBusy(false);
    }
  }

  /** The issue as saved, as a Markdown file. Built in the browser; nothing is sent anywhere. */
  function download() {
    const url = URL.createObjectURL(new Blob([issueMarkdown(issue)], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = issueFileName(issue);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-xl">
      <SourceStep issue={issue} defaultAudience={defaultAudience} ideaNote={ideaNote} busy={busy} setBusy={setBusy} onIssue={setIssue} />
      <AngleStep issue={issue} busy={busy} setBusy={setBusy} onIssue={setIssue} />
      <DraftStep issue={issue} busy={busy} setBusy={setBusy} onIssue={setIssue} />
      <SendStep issue={issue} state={sendState} settings={sendSettings} busy={busy} setBusy={setBusy} />
      <div className="flex flex-wrap items-center gap-sm">
        <button type="button" className={smallButton} disabled={busy} onClick={remove}>
          Delete Issue
        </button>
        <button type="button" className={smallButton} onClick={download} title="Everything saved on this issue, as one Markdown file. Save your edits first: unsaved changes are not in the file.">
          Download .md
        </button>
        {error ? (
          <p role="alert" className="text-body-sm text-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
