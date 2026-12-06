"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { deleteNewsletterIssue, setIssueStep } from "@/app/admin/newsletter-write-actions";
import { primaryButton, smallButton } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import { issueFileName, issueMarkdown } from "@/lib/newsletter/export";
import { canOpenStep, draftIsStale, startStep, stepsDone, type IssueStep } from "@/lib/newsletter/flow";
import type { SendSettings, SendState } from "@/lib/newsletter/send";
import type { NewsletterIssue } from "@/lib/newsletter/write";
import { DraftStep } from "./draft-step";
import { Stepper } from "./flow-ui";
import { PublishStep } from "./publish-step";
import { SendStep } from "./send-step";
import { SourcesStep } from "./sources-step";
import { ViewStep } from "./view-step";

// An issue, one step at a time: 1 Sources, 2 Your View, 3 Draft, 4 Publish,
// 5 Send.
// The step is saved on the issue, so a reload returns to it.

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
  const [step, setStep] = useState<IssueStep>(() => startStep(initial));
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writeNow, setWriteNow] = useState(false);
  const done = useMemo(() => stepsDone(issue), [issue]);
  const stale = draftIsStale(issue);
  const onDirty = useCallback((value: boolean) => setDirty(value), []);

  // Steps 1 and 2 hold edits until Continue or Save: warn before a reload or close loses them,
  // as the draft editor does for step 3.
  useEffect(() => {
    if (!dirty || step > 2) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, step]);

  /** Opens a step and saves it on the issue. */
  async function open(target: IssueStep, after?: NewsletterIssue): Promise<boolean> {
    const current = after ?? issue;
    if (!canOpenStep(stepsDone(current), target)) return false;
    setError(null);
    setDirty(false);
    setStep(target);
    try {
      const result = await setIssueStep(current.id, target);
      if (result.ok) setIssue(result.issue);
      else setError(result.error);
    } catch {
      // Opening the step worked; only saving where he is failed. A reload starts from the saved step.
    }
    return true;
  }

  async function openFromStepper(target: IssueStep) {
    if (dirty && !(await askConfirm("Leave this step? Your unsaved changes here are lost.", { confirmLabel: "Leave", cancelLabel: "Stay" }))) return;
    await open(target);
  }

  /** Continue: the next step, once this one is saved. The step's own save has updated `issue` through onIssue. */
  const continueTo = (target: IssueStep) => async (saved: NewsletterIssue) => {
    await open(target, saved);
  };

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

  async function writeAgain() {
    if (step !== 3 && dirty && !(await askConfirm("Leave this step? Your unsaved changes here are lost.", { confirmLabel: "Leave", cancelLabel: "Stay" }))) return;
    if (step !== 3 && !(await open(3))) return;
    setWriteNow(true);
  }

  return (
    <div className="space-y-lg">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <Stepper current={step} done={done} canOpen={(n) => canOpenStep(done, n)} busy={busy} onOpen={openFromStepper} />
        <div className="flex flex-wrap items-center gap-xs">
          <button type="button" className={smallButton} onClick={download} title="Everything saved on this issue, as one Markdown file. Save your edits first: unsaved changes are not in the file.">
            Download .md
          </button>
          <button type="button" className={smallButton} disabled={busy} onClick={remove}>
            Delete Issue
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      ) : null}

      {stale && step !== 3 ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-warning/40 bg-surface px-md py-sm">
          <p className="text-body-sm text-body">The draft was written from earlier inputs: the points, your view or the database tables have changed since.</p>
          <button type="button" className={primaryButton} disabled={busy} onClick={writeAgain}>
            Write Again
          </button>
        </div>
      ) : null}

      {step === 1 ? (
        <SourcesStep issue={issue} defaultAudience={defaultAudience} busy={busy} setBusy={setBusy} onIssue={setIssue} onDirty={onDirty} onContinue={continueTo(2)} />
      ) : null}
      {step === 2 ? <ViewStep issue={issue} ideaNote={ideaNote} busy={busy} setBusy={setBusy} onIssue={setIssue} onDirty={onDirty} onContinue={continueTo(3)} /> : null}
      {step === 3 ? (
        <DraftStep
          issue={issue}
          busy={busy}
          setBusy={setBusy}
          onIssue={setIssue}
          onDirty={onDirty}
          onOpen={(n) => void openFromStepper(n)}
          onContinue={continueTo(4)}
          writeNow={writeNow}
          onWriteStarted={() => setWriteNow(false)}
        />
      ) : null}
      {step === 4 ? (
        <PublishStep issue={issue} savedArticleUrl={sendState.article_url} busy={busy} setBusy={setBusy} onIssue={setIssue} onContinue={continueTo(5)} />
      ) : null}
      {step === 5 ? <SendStep issue={issue} state={sendState} settings={sendSettings} busy={busy} setBusy={setBusy} /> : null}
    </div>
  );
}
