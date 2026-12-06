"use client";

import { ProgressMeter } from "@/app/admin/newsletter/progress";
import { STAGES, type Stage } from "@/lib/newsletter/progress";
import { useEffect, useRef, useState } from "react";
import { saveIssuePoints, studyIssueSources, updateIssueSources } from "@/app/admin/newsletter-write-actions";
import { fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import { MAX_TITLE, MAX_URL } from "@/lib/newsletter/core";
import { POINT_LIMITS, newId, pointSourceShort, type Point, type PointLayer } from "@/lib/newsletter/flow";
import { MAX_ISSUE_SOURCES, PDF_MAX_BYTES, PDF_MAX_FILES, SOURCE_CHARS, sourceLabel, type IssueInput, type NewsletterIssue, type SubmittedSource } from "@/lib/newsletter/write";
import { ContinueBar, Notes, Panel, Status, StepLayout } from "./flow-ui";

// Step 1 · Sources. Left: the sources and the audience, Study the Sources.
// Right: what was read, then the points (from the sources, and for the
// audience), each with a checkbox.

// Server actions accept 4 MB in all; leave room for the rest of the form.
const UPLOAD_BUDGET = 3_800_000;

// `ref`: the row's place in the saved list, so its points follow it when the sources are edited.
type Row =
  | { key: number; kind: "link"; url: string; title: string; saved?: IssueInput; ref?: number }
  | { key: number; kind: "text"; text: string; title: string; ref?: number }
  | { key: number; kind: "pdf"; ref: number; saved: IssueInput };

function toRows(inputs: IssueInput[], next: () => number): Row[] {
  return inputs.map((input, index): Row => {
    if (input.kind === "pdf") return { key: next(), kind: "pdf", ref: index, saved: input };
    if (input.kind === "text") return { key: next(), kind: "text", text: input.text ?? "", title: input.title ?? "", ref: index };
    return { key: next(), kind: "link", url: input.url ?? "", title: input.title ?? "", saved: input, ref: index };
  });
}

/** What the form sends. Rows left blank are skipped. */
function fromRows(rows: Row[]): SubmittedSource[] {
  const out: SubmittedSource[] = [];
  for (const row of rows) {
    if (row.kind === "pdf") out.push({ kind: "pdf", ref: row.ref });
    else if (row.kind === "link") {
      if (!row.url.trim()) continue;
      out.push({ kind: "link", url: row.url.trim(), ...(row.title.trim() ? { title: row.title.trim() } : {}), ...(row.ref !== undefined ? { ref: row.ref } : {}) });
    } else {
      if (!row.text.trim()) continue;
      out.push({ kind: "text", text: row.text.trim(), ...(row.title.trim() ? { title: row.title.trim() } : {}), ...(row.ref !== undefined ? { ref: row.ref } : {}) });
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
  if (!input || linkChanged || input.status === "unread" || (!input.status && !input.text)) return { text: "Not read yet. It is read when you study the sources.", tone: "muted" };
  if (input.status === "failed") return { text: `Could not be read: ${input.problem ?? "unknown reason."}`, tone: "error" };
  const size = input.text ? `${input.text.length.toLocaleString("en-US")} characters` : "";
  if (input.status === "shortened") return { text: `Read, but shortened: ${input.problem ?? `kept the first ${SOURCE_CHARS.toLocaleString("en-US")} characters.`}`, tone: "warn" };
  return { text: `Read${size ? `: ${size}` : ""}.`, tone: "ok" };
}

const TONE = { muted: "text-muted", ok: "text-success", warn: "text-warning", error: "text-error" } as const;
const rowInput = "w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary";

function PointItem({
  point,
  label,
  busy,
  onChange,
  onRemove,
}: {
  point: Point;
  label: string;
  busy: boolean;
  onChange: (patch: Partial<Point>) => void;
  onRemove?: () => void;
}) {
  return (
    <li className={`flex gap-sm rounded-md border p-sm ${point.checked ? "border-primary bg-primary-tint" : "border-border bg-background"}`}>
      <input type="checkbox" className="mt-xs" checked={point.checked} disabled={busy} aria-label={`Use this point: ${point.text.slice(0, 60)}`} onChange={(event) => onChange({ checked: event.target.checked })} />
      <div className="min-w-0 flex-1">
        <textarea
          className="w-full resize-y rounded-md border border-transparent bg-transparent px-xs py-[2px] text-body-sm text-body outline-none hover:border-border focus:border-primary focus:bg-surface"
          rows={2}
          value={point.text}
          maxLength={POINT_LIMITS.text}
          disabled={busy}
          aria-label="Point text"
          placeholder="Write the point"
          onChange={(event) => onChange({ text: event.target.value })}
        />
        <div className="mt-xs flex flex-wrap items-center justify-between gap-xs">
          <span className="text-body-sm text-muted">{label}</span>
          {onRemove ? (
            <button type="button" className={smallButton} disabled={busy} onClick={onRemove}>
              Remove
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function PointList({
  layer,
  title,
  description,
  points,
  inputs,
  busy,
  empty,
  onPoints,
  groupBySource,
}: {
  layer: PointLayer;
  title: string;
  description: string;
  points: Point[];
  inputs: IssueInput[];
  busy: boolean;
  empty: string;
  onPoints: (update: (points: Point[]) => Point[]) => void;
  groupBySource?: boolean;
}) {
  const mine = points.filter((p) => p.layer === layer);
  const checked = mine.filter((p) => p.checked).length;
  const setAll = (on: boolean) => onPoints((all) => all.map((p) => (p.layer === layer ? { ...p, checked: on } : p)));
  const change = (id: string, patch: Partial<Point>) => onPoints((all) => all.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const remove = (id: string) => onPoints((all) => all.filter((p) => p.id !== id));
  const add = () => onPoints((all) => [...all, { id: newId(), layer, text: "", source: null, checked: true, own: true }]);
  const item = (p: Point) => (
    <PointItem key={p.id} point={p} label={pointSourceShort(p)} busy={busy} onChange={(patch) => change(p.id, patch)} onRemove={p.own ? () => remove(p.id) : undefined} />
  );

  // From the sources: grouped under each source, the admin's own points last.
  const groups: { key: string; label: string; points: Point[] }[] = [];
  if (groupBySource) {
    for (const p of mine) {
      const key = p.own || p.source === null ? "own" : String(p.source);
      let group = groups.find((g) => g.key === key);
      if (!group) {
        group = { key, label: key === "own" ? "Your Own Points" : sourceLabel(inputs[p.source!] ?? {}, p.source!), points: [] };
        groups.push(group);
      }
      group.points.push(p);
    }
    groups.sort((a, b) => (a.key === "own" ? 1 : b.key === "own" ? -1 : Number(a.key) - Number(b.key)));
  }

  return (
    <Panel
      title={title}
      description={description}
      actions={
        <>
          <button type="button" className={smallButton} disabled={busy || mine.length === 0 || checked === mine.length} onClick={() => setAll(true)}>
            Select All
          </button>
          <button type="button" className={smallButton} disabled={busy || checked === 0} onClick={() => setAll(false)}>
            Select None
          </button>
        </>
      }
    >
      <p className="text-body-sm text-muted">
        {checked} of {mine.length} checked.
      </p>
      {mine.length === 0 ? <p className="text-body-sm text-muted">{empty}</p> : null}
      {groupBySource ? (
        groups.map((group) => (
          <div key={group.key} className="grid gap-xs">
            <p className={labelClass}>{group.label}</p>
            <ul className="grid gap-xs">{group.points.map(item)}</ul>
          </div>
        ))
      ) : (
        <ul className="grid gap-xs">{mine.map(item)}</ul>
      )}
      <div>
        <button type="button" className={smallButton} disabled={busy || points.length >= POINT_LIMITS.total} onClick={add}>
          Add My Own Point
        </button>
      </div>
    </Panel>
  );
}

export function SourcesStep({
  issue,
  defaultAudience,
  busy,
  setBusy,
  onIssue,
  onDirty,
  onContinue,
}: {
  issue: NewsletterIssue;
  defaultAudience: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onIssue: (issue: NewsletterIssue) => void;
  onDirty: (dirty: boolean) => void;
  onContinue: (saved: NewsletterIssue) => Promise<void>;
}) {
  const counter = useRef(0);
  const next = () => (counter.current += 1);
  const [rows, setRows] = useState<Row[]>(() => toRows(issue.inputs, next));
  const [audience, setAudience] = useState(issue.audience || defaultAudience);
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [audienceNote, setAudienceNote] = useState("");
  const [points, setPoints] = useState<Point[]>(issue.points);

  // Saved data that changed elsewhere (a later step read links, or a save here) shows here too.
  const inputsKey = JSON.stringify(issue.inputs);
  const lastInputs = useRef(inputsKey);
  useEffect(() => {
    if (lastInputs.current === inputsKey) return;
    lastInputs.current = inputsKey;
    counter.current = 0;
    setRows(toRows(JSON.parse(inputsKey) as IssueInput[], () => (counter.current += 1)));
  }, [inputsKey]);
  const pointsKey = JSON.stringify(issue.points);
  const lastPoints = useRef(pointsKey);
  useEffect(() => {
    if (lastPoints.current === pointsKey) return;
    lastPoints.current = pointsKey;
    setPoints(JSON.parse(pointsKey) as Point[]);
  }, [pointsKey]);

  const submitted = fromRows(rows);
  const sourcesDirty = files.length > 0 || audience.trim() !== issue.audience || JSON.stringify(submitted) !== JSON.stringify(savedSources(issue.inputs));
  const pointsDirty = JSON.stringify(points) !== JSON.stringify(issue.points);
  const full = rows.length + files.length >= MAX_ISSUE_SOURCES;
  const studied = issue.points.some((p) => !p.own);
  const checkedCount = points.filter((p) => p.checked && p.text.trim().length >= POINT_LIMITS.minText).length;
  const emptyPoint = points.some((p) => p.text.trim().length < POINT_LIMITS.minText);

  useEffect(() => {
    onDirty(sourcesDirty || pointsDirty);
  }, [sourcesDirty, pointsDirty, onDirty]);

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

  /**
   * Saves the sources and audience when they changed, with any point edits in
   * the same request: the server moves the points with their sources, so
   * edits never bring back the points of a removed source. Returns the saved
   * issue, or null after showing the error.
   */
  async function saveSources(): Promise<NewsletterIssue | null> {
    if (!sourcesDirty) return issue;
    const form = new FormData();
    form.set("audience", audience);
    form.set("sources", JSON.stringify(submitted));
    if (pointsDirty) form.set("points", JSON.stringify(points));
    for (const file of files) form.append("pdf", file);
    const result = await updateIssueSources(issue.id, form);
    if (!result.ok) {
      setMessage({ kind: "error", text: result.error });
      return null;
    }
    setFiles([]);
    setNotes(result.notes);
    setPoints(result.issue.points);
    onIssue(result.issue);
    return result.issue;
  }

  /** Saves the points when they changed and the sources did not (with the sources, saveSources saves them). Returns the saved issue, or null after showing the error. */
  async function savePoints(base: NewsletterIssue): Promise<NewsletterIssue | null> {
    if (!pointsDirty || base !== issue) return base;
    const result = await saveIssuePoints(issue.id, points);
    if (!result.ok) {
      setMessage({ kind: "error", text: result.error });
      return null;
    }
    onIssue(result.issue);
    return result.issue;
  }

  const [working, setWorking] = useState<Stage[] | null>(null);

  async function run(work: () => Promise<void>, start: string) {
    setBusy(true);
    setMessage({ kind: "ok", text: start });
    try {
      await work();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  async function study() {
    if (studied) {
      const question = pointsDirty
        ? "Study the sources again? The points from the AI are replaced and their checks reset; your unsaved edits are lost. Your own points stay."
        : "Study the sources again? The points from the AI are replaced and their checks reset. Your own points stay.";
      if (!(await askConfirm(question, { confirmLabel: "Study Again" }))) return;
    }
    await run(async () => {
      setNotes([]);
      setAudienceNote("");
      // New PDFs are read while the sources are saved, so the meter starts here.
      setWorking(STAGES.study(submitted.filter((source) => source.kind === "link").length, files.length));
      const saved = await saveSources();
      if (!saved) return;
      setMessage({ kind: "ok", text: "Reading and studying the sources. This can take a minute or two." });
      const result = await studyIssueSources(issue.id);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      onIssue(result.issue);
      setPoints(result.issue.points);
      setNotes(result.notes);
      setAudienceNote(result.audienceNote);
      setMessage({ kind: "ok", text: "The points are ready on the right. Check the ones the letter should use." });
    }, files.length > 0 ? "Reading the PDF…" : "Saving…");
  }

  async function saveAll() {
    await run(async () => {
      const saved = await saveSources();
      if (!saved) return;
      const done = await savePoints(saved);
      if (done) setMessage({ kind: "ok", text: "Saved." });
    }, "Saving…");
  }

  async function next1() {
    await run(async () => {
      const saved = await saveSources();
      if (!saved) return;
      const done = await savePoints(saved);
      if (!done) return;
      setMessage(null);
      await onContinue(done);
    }, "Saving…");
  }

  const reason = !studied && points.length === 0
    ? "Study the sources first, or add a point of your own."
    : emptyPoint
      ? "A point is empty. Write it out or remove it."
      : checkedCount === 0
        ? "Check at least one point to continue."
        : null;

  const left = (
    <>
      <Panel title="1 · Sources" description="What this letter responds to: links, pasted text or PDFs, and who it is for.">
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
                return (
                  <li key={row.key} className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-border bg-background p-sm">
                    <span className="min-w-0 break-words text-body-sm text-body">
                      PDF: {row.saved.name}
                      {row.saved.title && row.saved.title !== row.saved.name ? ` (${row.saved.title})` : ""}
                    </span>
                    {remove}
                  </li>
                );
              }
              return (
                <li key={row.key} className="rounded-md border border-border bg-background p-sm">
                  <div className="flex flex-wrap items-center gap-sm">
                    <span className="text-label uppercase tracking-label text-muted">{row.kind === "link" ? "Link" : "Pasted Text"}</span>
                    <span className="flex-1" />
                    {remove}
                  </div>
                  <input
                    className={`${rowInput} mt-sm`}
                    value={row.title}
                    maxLength={MAX_TITLE}
                    placeholder="Title (optional)"
                    aria-label={`Source ${n} title`}
                    disabled={busy}
                    onChange={(event) => update(row.key, { title: event.target.value })}
                  />
                  {row.kind === "link" ? (
                    <input
                      className={`${rowInput} mt-sm`}
                      value={row.url}
                      maxLength={MAX_URL}
                      placeholder="https://"
                      aria-label={`Source ${n} link`}
                      disabled={busy}
                      onChange={(event) => update(row.key, { url: event.target.value })}
                    />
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
                <span className="min-w-0 break-words text-body-sm text-body">
                  PDF: {file.name} <span className="text-muted">({(file.size / 1_000_000).toFixed(1)} MB, read when you save or study)</span>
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

        <div className="flex flex-wrap items-center gap-sm">
          <button type="button" className={primaryButton} disabled={busy || (rows.length === 0 && files.length === 0)} onClick={study}>
            {studied ? "Study Again" : "Study the Sources"}
          </button>
          <button type="button" className={smallButton} disabled={busy || (!sourcesDirty && !pointsDirty)} onClick={saveAll}>
            Save
          </button>
          {(sourcesDirty || pointsDirty) && !busy ? <span className="text-body-sm text-warning">Unsaved changes.</span> : null}
        </div>
        <Status message={message} />
      </Panel>
      <ContinueBar reason={reason} busy={busy} onContinue={next1} />
    </>
  );

  const right = (
    <>
      <ProgressMeter stages={working} />
      <Panel title="What Was Read" description="Each source as it was read. Links are read when you study the sources.">
        {issue.inputs.length === 0 ? <p className="text-body-sm text-muted">Nothing yet. Add a source on the left.</p> : null}
        <ul className="grid gap-xs">
          {issue.inputs.map((input, index) => {
            const state = readState(input, false);
            return (
              <li key={index} className="text-body-sm">
                <span className="text-heading">{sourceLabel(input, index)}</span>
                <span className={`ml-xs ${TONE[state.tone]}`}>{state.text}</span>
              </li>
            );
          })}
        </ul>
        <Notes notes={notes} />
      </Panel>
      <PointList
        layer="article"
        title="From the Sources"
        description="What each source says, point by point. Check the ones the letter should use. Click a point to edit it."
        points={points}
        inputs={issue.inputs}
        busy={busy}
        empty={studied ? "No points from the sources." : "The points appear here after Study the Sources."}
        onPoints={(update) => setPoints(update)}
        groupBySource
      />
      <PointList
        layer="audience"
        title={`Relevant to ${issue.audience || audience || "the Audience"}`}
        description="What in the sources matters to this audience, and why. These start checked."
        points={points}
        inputs={issue.inputs}
        busy={busy}
        empty={audienceNote || (studied ? "Nothing in the sources speaks to this audience directly." : "These appear here after Study the Sources.")}
        onPoints={(update) => setPoints(update)}
      />
    </>
  );

  return <StepLayout left={left} right={right} />;
}
