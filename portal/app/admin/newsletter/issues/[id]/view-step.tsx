"use client";

import { ProgressMeter } from "@/app/admin/newsletter/progress";
import { STAGES, type Stage } from "@/lib/newsletter/progress";
import { useEffect, useRef, useState } from "react";
import { findIssueDataIdeas, saveIssueDataChecks, saveIssuePoints, saveIssueView, suggestIssueAngles } from "@/app/admin/newsletter-write-actions";
import { fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { VIEW_MAX, VIEW_MIN, pointSourceShort, type DataIdea, type Point } from "@/lib/newsletter/flow";
import { specLabel } from "@/lib/newsletter/fund-data";
import type { NewsletterIssue } from "@/lib/newsletter/write";
import { ContinueBar, DataTable, Notes, Panel, Status, StepLayout } from "./flow-ui";

// Step 2 · Your View. Left: the points checked in step 1 and the admin's own
// view. Right: optional angle suggestions, and statistics from Rupert's fund
// database that would strengthen this letter.

const checksOf = (ideas: DataIdea[]) => ideas.map((idea) => ({ id: idea.id, checked: idea.checked }));

export function ViewStep({
  issue,
  ideaNote,
  busy,
  setBusy,
  onIssue,
  onDirty,
  onContinue,
}: {
  issue: NewsletterIssue;
  ideaNote: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onIssue: (issue: NewsletterIssue) => void;
  onDirty: (dirty: boolean) => void;
  onContinue: (saved: NewsletterIssue) => Promise<void>;
}) {
  // From an idea in the Idea Bank: its title and notes start the view, unsaved, for him to rewrite.
  const [view, setView] = useState(issue.view || ideaNote);
  const fromIdea = !issue.view && Boolean(ideaNote) && view === ideaNote;
  const [points, setPoints] = useState<Point[]>(issue.points);
  const [checks, setChecks] = useState(() => checksOf(issue.data_ideas));
  const [usedAngle, setUsedAngle] = useState<number | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [angleNotes, setAngleNotes] = useState<string[]>([]);
  const [dataNotes, setDataNotes] = useState<string[]>([]);
  const [dataEmpty, setDataEmpty] = useState<string | null>(null);
  const viewBox = useRef<HTMLTextAreaElement>(null);

  // Keep the checks in step with ideas saved by a new search.
  const ideasKey = JSON.stringify(issue.data_ideas.map((idea) => idea.id));
  const lastIdeas = useRef(ideasKey);
  useEffect(() => {
    if (lastIdeas.current === ideasKey) return;
    lastIdeas.current = ideasKey;
    setChecks(checksOf(issue.data_ideas));
  }, [ideasKey, issue.data_ideas]);

  const relevance = points.filter((p) => p.checked);
  const viewDirty = view.trim() !== issue.view;
  const pointsDirty = JSON.stringify(points) !== JSON.stringify(issue.points);
  const checksDirty = JSON.stringify(checks) !== JSON.stringify(checksOf(issue.data_ideas));
  const viewLength = view.trim().length;
  const viewReady = viewLength >= VIEW_MIN;

  useEffect(() => {
    onDirty(viewDirty || pointsDirty || checksDirty);
  }, [viewDirty, pointsDirty, checksDirty, onDirty]);

  /** Saves what changed here (points, view, checks). Returns the issue as saved, or null after showing the error. */
  async function save(): Promise<NewsletterIssue | null> {
    let latest = issue;
    const fail = (error: string) => {
      setMessage({ kind: "error", text: error });
      return null;
    };
    if (pointsDirty) {
      const result = await saveIssuePoints(issue.id, points);
      if (!result.ok) return fail(result.error);
      latest = result.issue;
      onIssue(latest);
    }
    if (viewDirty || usedAngle !== null) {
      const result = await saveIssueView(issue.id, view, usedAngle);
      if (!result.ok) return fail(result.error);
      setUsedAngle(null);
      latest = result.issue;
      onIssue(latest);
    }
    if (checksDirty) {
      const result = await saveIssueDataChecks(issue.id, checks);
      if (!result.ok) return fail(result.error);
      latest = result.issue;
      onIssue(latest);
    }
    return latest;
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

  async function angles() {
    await run(async () => {
      setAngleNotes([]);
      if (!(await save())) return;
      setMessage({ kind: "ok", text: "Writing angles from your points. This takes about a minute." });
      setWorking(STAGES.angles());
      const result = await suggestIssueAngles(issue.id);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      onIssue(result.issue);
      setAngleNotes(result.notes);
      setMessage({ kind: "ok", text: `${result.issue.angles.length} angles are ready on the right. Use one to start your view, then make it yours.` });
    }, "Saving…");
  }

  async function database() {
    await run(async () => {
      setDataNotes([]);
      setDataEmpty(null);
      if (!(await save())) return;
      setMessage({ kind: "ok", text: "Looking through Rupert's database. This takes about a minute." });
      setWorking(STAGES.database());
      const result = await findIssueDataIdeas(issue.id);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      onIssue(result.issue);
      setChecks(checksOf(result.issue.data_ideas));
      setDataNotes(result.notes);
      setDataEmpty(result.issue.data_ideas.length === 0 ? result.emptyNote || "" : null);
      setMessage(
        result.issue.data_ideas.length > 0
          ? { kind: "ok", text: `${result.issue.data_ideas.length} ${result.issue.data_ideas.length === 1 ? "table is" : "tables are"} ready on the right. Check the ones the letter should use.` }
          : { kind: "ok", text: "Nothing in the database adds to this letter." },
      );
    }, "Saving…");
  }

  async function next2() {
    await run(async () => {
      const saved = await save();
      if (!saved) return;
      setMessage(null);
      await onContinue(saved);
    }, "Saving…");
  }

  function applyAngle(index: number) {
    const angle = issue.angles[index];
    if (!angle) return;
    setView((current) => (current.trim() ? `${current.trimEnd()}\n\n${angle.angle}` : angle.angle).slice(0, VIEW_MAX));
    setUsedAngle(index);
    viewBox.current?.focus();
  }

  const reason = relevance.length === 0 ? "Check at least one point in step 1." : !viewReady ? `Write your view: at least ${VIEW_MIN} characters (${viewLength} so far).` : null;

  const left = (
    <>
      <Panel title="2 · Your View">
        <label className={labelClass}>
          What I Want to Say
          <textarea
            ref={viewBox}
            className={`${fieldClass} min-h-[220px] resize-y`}
            value={view}
            maxLength={VIEW_MAX}
            disabled={busy}
            placeholder="Your view on this topic: what you think, what founders should do about it."
            onChange={(event) => setView(event.target.value)}
          />
        </label>
        <p className="text-body-sm text-muted">
          Your view on this topic: what you think, what founders should do about it. The letter argues it.{" "}
          <span className={viewReady ? "text-success" : ""}>
            {viewLength.toLocaleString("en-US")} characters{viewReady ? "." : `, at least ${VIEW_MIN}.`}
          </span>
        </p>
        {fromIdea ? <p className="text-body-sm text-muted">Started from the idea in the Idea Bank. Rewrite it as your own view.</p> : null}
        <div className="flex flex-wrap items-center gap-sm">
          <button type="button" className={smallButton} disabled={busy || relevance.length === 0} onClick={angles}>
            Suggest Angles From My Points
          </button>
          {viewDirty || pointsDirty || checksDirty ? <span className="text-body-sm text-warning">Unsaved changes.</span> : null}
        </div>
        <Status message={message} />
      </Panel>
      <Panel title="Relevance Points" description={`The ${relevance.length} point${relevance.length === 1 ? "" : "s"} you checked in step 1. Remove one to leave it out of the letter.`}>
        {relevance.length === 0 ? <p className="text-body-sm text-muted">No points checked. Go back to step 1 and check some.</p> : null}
        <ul className="grid max-h-[420px] gap-xs overflow-y-auto pr-xs">
          {relevance.map((p) => (
            <li key={p.id} className="rounded-md border border-border bg-background p-sm">
              <div className="flex flex-wrap items-center justify-between gap-xs">
                <span className={`rounded-md px-xs text-label uppercase tracking-label ${p.layer === "article" ? "bg-surface text-secondary" : "bg-primary-tint text-primary"}`}>
                  {p.layer === "article" ? "Article" : "Audience"}
                </span>
                <button type="button" className={smallButton} disabled={busy} onClick={() => setPoints((all) => all.map((x) => (x.id === p.id ? { ...x, checked: false } : x)))}>
                  Remove
                </button>
              </div>
              <p className="mt-xs text-body-sm text-body">{p.text}</p>
              <p className="mt-xs text-body-sm text-muted">{pointSourceShort(p)}</p>
            </li>
          ))}
        </ul>
      </Panel>
      <ContinueBar reason={reason} busy={busy} onContinue={next2} />
    </>
  );

  const right = (
    <>
      <ProgressMeter stages={working} />
      {issue.angles.length > 0 ? (
        <Panel title="Suggested Angles" description="Built from your checked points. Use This adds the angle to your view for you to edit.">
          <Notes notes={angleNotes} />
          <ul className="grid gap-sm md:grid-cols-2">
            {issue.angles.map((angle, index) => (
              <li key={`${angle.title}|${index}`} className="flex flex-col rounded-md border border-border bg-background p-md">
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
                <div className="mt-auto pt-sm">
                  <button type="button" className={smallButton} disabled={busy} onClick={() => applyAngle(index)}>
                    Use This
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel
        title="From Rupert's Database"
        description="Statistics from Rupert's own fund database that would strengthen this letter: data nobody else has. Every number is counted from the database, never written by the AI. Funds and people are never named."
        actions={
          <button type="button" className={issue.data_ideas.length > 0 ? smallButton : primaryButton} disabled={busy || !viewReady || relevance.length === 0} onClick={database}>
            {issue.data_ideas.length > 0 ? "Look Again" : "Look for a Database Angle"}
          </button>
        }
      >
        {!viewReady ? <p className="text-body-sm text-muted">Write your view first, then look for a database angle: it is chosen to fit what you want to say.</p> : null}
        {viewReady && issue.data_ideas.length === 0 && dataEmpty === null ? <p className="text-body-sm text-muted">Your view is written. Look for a database angle if a statistic could back it up.</p> : null}
        {dataEmpty !== null ? (
          <div className="rounded-md border border-border bg-background p-sm text-body-sm text-body">
            <p>Nothing in the database adds to this letter.</p>
            {dataEmpty ? <p className="mt-xs text-muted">{dataEmpty}</p> : null}
          </div>
        ) : null}
        <Notes notes={dataNotes} />
        {issue.data_ideas.map((idea) => {
          const checked = checks.find((c) => c.id === idea.id)?.checked ?? false;
          return (
            <article key={idea.id} className={`grid gap-sm rounded-md border p-md ${checked ? "border-primary bg-primary-tint" : "border-border bg-background"}`}>
              <label className="flex items-start gap-sm">
                <input
                  type="checkbox"
                  className="mt-xs"
                  checked={checked}
                  disabled={busy}
                  onChange={(event) => setChecks((all) => all.map((c) => (c.id === idea.id ? { ...c, checked: event.target.checked } : c)))}
                />
                <span className="min-w-0">
                  <span className="block text-body text-heading">{idea.title}</span>
                  <span className="mt-xs block text-body-sm text-muted">{checked ? "Goes into the letter." : "Not in the letter. Check it to use it."}</span>
                </span>
              </label>
              {idea.why ? (
                <p className="text-body-sm text-body">
                  <span className="text-muted">Why it fits: </span>
                  {idea.why}
                </p>
              ) : null}
              {idea.placement ? (
                <p className="text-body-sm text-body">
                  <span className="text-muted">Where it goes: </span>
                  {idea.placement}
                </p>
              ) : null}
              <DataTable result={idea.result} />
              <p className="text-body-sm text-muted">
                Rupert&apos;s database, {idea.result.as_of}: {idea.result.total_funds.toLocaleString("en-US")} funds and {idea.result.total_contacts.toLocaleString("en-US")} contacts in this count. {specLabel(idea.spec)}.
              </p>
              {idea.result.note ? <p className="text-body-sm text-muted">{idea.result.note}</p> : null}
            </article>
          );
        })}
      </Panel>
    </>
  );

  return <StepLayout left={left} right={right} sticky />;
}
