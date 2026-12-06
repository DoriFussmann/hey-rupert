"use client";

import { ProgressMeter } from "@/app/admin/newsletter/progress";
import { STAGES, type Stage } from "@/lib/newsletter/progress";
import { useEffect, useState } from "react";
import { writeIssueDraft } from "@/app/admin/newsletter-write-actions";
import { primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import { checkedPoints, draftIsStale, hasDraft, type IssueStep } from "@/lib/newsletter/flow";
import type { NewsletterIssue } from "@/lib/newsletter/write";
import { DraftEditor } from "./draft-editor";
import { ContinueBar, Notes, Panel, Status, StepLayout } from "./flow-ui";

// Step 3 · Draft. Left: what goes into the letter, with links back to edit
// it, and Write the Draft. Right: the draft editor (Article, Email, LinkedIn).

export function DraftStep({
  issue,
  busy,
  setBusy,
  onIssue,
  onDirty,
  onOpen,
  onContinue,
  writeNow,
  onWriteStarted,
}: {
  issue: NewsletterIssue;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onIssue: (issue: NewsletterIssue) => void;
  onDirty: (dirty: boolean) => void;
  onOpen: (step: IssueStep) => void;
  onContinue: (saved: NewsletterIssue) => Promise<void>;
  /** Set by the stale-draft notice's Write Again: write as soon as this step is open. */
  writeNow: boolean;
  onWriteStarted: () => void;
}) {
  const [message, setMessage] = useState<Message | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [working, setWorking] = useState<Stage[] | null>(null);
  const [version, setVersion] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const drafted = hasDraft(issue);
  const stale = draftIsStale(issue);
  const points = checkedPoints(issue.points);
  const fromSources = points.filter((p) => p.layer === "article").length;
  const tables = issue.data_ideas.filter((idea) => idea.checked);

  useEffect(() => {
    onDirty(editorDirty);
  }, [editorDirty, onDirty]);

  async function write() {
    if (drafted) {
      const question = editorDirty ? "Write the draft again? It replaces the current draft, and your unsaved edits are lost." : "Write the draft again? It replaces the current draft, including your edits.";
      if (!(await askConfirm(question, { confirmLabel: "Write Again" }))) return;
    }
    setBusy(true);
    setWorking(STAGES.draft());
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
      setEditorDirty(false);
      setMessage({ kind: "ok", text: "The draft is ready on the right. Edit it and save." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  // The stale-draft notice's Write Again opens this step and asks here.
  useEffect(() => {
    if (!writeNow) return;
    onWriteStarted();
    void write();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writeNow]);

  const reason = !drafted ? "Write the draft first." : editorDirty ? "Save your edits to the draft first." : null;
  const excerpt = issue.view.trim().length > 220 ? `${issue.view.trim().slice(0, 220)}…` : issue.view.trim();

  const left = (
    <>
      <Panel title="3 · Draft" description="What goes into the letter. The draft is written from your view, supported only by these.">
        <dl className="grid gap-sm text-body-sm">
          <div className="rounded-md border border-border bg-background p-sm">
            <div className="flex items-center justify-between gap-xs">
              <dt className="text-heading">
                {points.length} {points.length === 1 ? "Point" : "Points"}
              </dt>
              <button type="button" className={smallButton} disabled={busy} onClick={() => onOpen(1)}>
                Edit
              </button>
            </div>
            <dd className="mt-xs text-muted">
              {fromSources} from the sources, {points.length - fromSources} for the audience.
            </dd>
          </div>
          <div className="rounded-md border border-border bg-background p-sm">
            <div className="flex items-center justify-between gap-xs">
              <dt className="text-heading">Your View</dt>
              <button type="button" className={smallButton} disabled={busy} onClick={() => onOpen(2)}>
                Edit
              </button>
            </div>
            <dd className="mt-xs whitespace-pre-line text-body">{excerpt || "Not written yet."}</dd>
          </div>
          <div className="rounded-md border border-border bg-background p-sm">
            <div className="flex items-center justify-between gap-xs">
              <dt className="text-heading">
                {tables.length} Database {tables.length === 1 ? "Table" : "Tables"}
              </dt>
              <button type="button" className={smallButton} disabled={busy} onClick={() => onOpen(2)}>
                Edit
              </button>
            </div>
            <dd className="mt-xs text-muted">{tables.length > 0 ? tables.map((t) => t.title).join("; ") : "None. The letter does not use Rupert's database."}</dd>
          </div>
        </dl>
        {stale ? <p className="rounded-md border border-warning/40 bg-background p-sm text-body-sm text-body">The draft was written from earlier inputs. Write Again to use what is above.</p> : null}
        <div className="flex flex-wrap items-center gap-sm">
          <button type="button" className={drafted && !stale ? smallButton : primaryButton} disabled={busy} onClick={write}>
            {drafted ? "Write Again" : "Write the Draft"}
          </button>
        </div>
        <Status message={message} />
        <Notes notes={notes} />
      </Panel>
      <ContinueBar reason={reason} busy={busy} onContinue={() => void onContinue(issue)} />
    </>
  );

  const right = drafted ? (
    <section className="rounded-card border border-border bg-surface px-md py-md">
      <DraftEditor key={version} issue={issue} busy={busy} onIssue={onIssue} onDirty={setEditorDirty} />
    </section>
  ) : (
    <Panel title="The Draft" description="The article for the site, the email that links to it, and two LinkedIn posts appear here after Write the Draft." />
  );

  return (
    <StepLayout
      left={left}
      right={
        <>
          <ProgressMeter stages={working} />
          {right}
        </>
      }
      sticky
    />
  );
}
