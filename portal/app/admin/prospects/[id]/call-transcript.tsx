"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { askConfirm } from "@/components/confirm-dialog";
import { formatDay } from "@/lib/pipeline/core";
import type { MeetStatusView } from "@/lib/calls/meet";
import { FACT_LABEL, type AnalysisStatus, type CallReview, type FactDecision, type FactView, type Quoted } from "@/lib/prospects/call-review";
import { addPromisesNote, analyzeCallTranscript, checkMeetTranscript, decideCallFacts, saveCallTranscript, setFollowUpFromCall } from "./transcript-actions";

/** One saved transcript as the page shows it. Dates arrive formatted from the server. */
export type TranscriptView = {
  id: string;
  body: string;
  words: number;
  source: "paste" | "google_meet";
  added: string;
  status: AnalysisStatus;
  error: string | null;
  analyzed: string | null;
  review: CallReview | null;
  facts: FactView[];
  /** Facts accepted from an earlier review that the latest one doesn't list. */
  earlierAccepted: FactDecision[];
  followUpSet: { text: string; day: string; when: string } | null;
  promisesNoted: string | null;
};

export type CallTranscriptProps = {
  prospectId: string;
  callId: string;
  callWhen: string;
  today: string;
  transcript: TranscriptView | null;
  /** The person's open follow-up, which "Set as Follow-Up" replaces. */
  openFollowUp: { text: string; day: string } | null;
  /** Google Meet fetch state, for a call with no transcript yet. */
  meet?: MeetStatusView | null;
};

const card = "rounded-card border border-border bg-surface px-lg py-md";
const label = "text-label uppercase tracking-label text-muted";
const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondary = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const small = "whitespace-nowrap rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const field = "mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none";

function Quote({ quote, found }: { quote: string; found: boolean }) {
  if (!quote) return null;
  return (
    <p className="mt-xs text-body-sm italic text-muted">
      “{quote}”{found ? null : <span className="ml-sm not-italic text-warning">Not found word for word in the transcript.</span>}
    </p>
  );
}

function QuotedList({ items }: { items: Quoted[] }) {
  if (!items.length) return <p className="mt-xs text-body-sm text-muted">None.</p>;
  return (
    <ul className="mt-xs grid gap-sm">
      {items.map((item, i) => (
        <li key={i} className="text-body-sm text-body">
          {item.text}
          <Quote quote={item.quote} found={item.quoteFound} />
        </li>
      ))}
    </ul>
  );
}

export function CallTranscript({ prospectId, callId, callWhen, today, transcript, openFollowUp, meet }: CallTranscriptProps) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(!transcript);
  const [showBody, setShowBody] = useState(false);

  const running = transcript?.status === "running" || busy === "analyze";

  function run(what: string, work: () => Promise<string | null>) {
    setError(null);
    setNotice(null);
    setBusy(what);
    start(async () => {
      try {
        const message = await work();
        if (message) setNotice(message);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      } finally {
        setBusy(null);
        router.refresh();
      }
    });
  }

  async function analyze(id: string) {
    setBusy("analyze");
    const r = await analyzeCallTranscript(prospectId, id);
    if (!r.ok) setError(`The review failed: ${r.error}`);
    return r.ok ? "Review ready." : null;
  }

  async function save() {
    if (transcript && !(await askConfirm("Replace the saved transcript? Its review is cleared and run again on the new text. Facts already accepted stay.", { confirmLabel: "Replace" }))) return;
    run("save", async () => {
      const r = await saveCallTranscript(prospectId, callId, text);
      if (!r.ok) {
        setError(r.error);
        return null;
      }
      setText("");
      setEditing(false);
      // Saved first, then reviewed: a failed review never loses the text.
      return analyze(r.id);
    });
  }

  function checkNow() {
    run("meet", async () => {
      const r = await checkMeetTranscript(prospectId, callId);
      if (!r.ok) {
        setError(r.error);
        return null;
      }
      if (!r.transcriptId) return r.message;
      setEditing(false);
      // Fetched and saved first, then reviewed, as after a paste.
      return analyze(r.transcriptId);
    });
  }

  return (
    <section className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-sm">
        <h2 className="text-h4">Call Transcript</h2>
        <span className="text-body-sm text-muted">{callWhen}</span>
      </div>

      {!transcript && meet ? (
        <div className="mt-sm flex flex-wrap items-center gap-sm">
          <p className={`mr-auto text-body-sm ${meet.kind === "access_failed" ? "text-error" : meet.kind === "not_found" ? "text-warning" : "text-muted"}`}>{meet.text}</p>
          {meet.kind === "waiting" || meet.kind === "not_found" || meet.kind === "access_failed" ? (
            <button type="button" className={small} disabled={pending} onClick={checkNow}>
              {busy === "meet" ? "Checking…" : "Check Now"}
            </button>
          ) : null}
        </div>
      ) : null}

      {transcript ? (
        <div className="mt-sm flex flex-wrap items-center gap-sm">
          <p className="mr-auto text-body-sm text-muted">
            {transcript.source === "google_meet" ? "From Google Meet" : "Pasted"} {transcript.added} · {transcript.words.toLocaleString("en-US")} words
          </p>
          <button type="button" className={small} onClick={() => setShowBody((v) => !v)}>
            {showBody ? "Hide Transcript" : "Show Transcript"}
          </button>
          <button type="button" className={small} disabled={pending} onClick={() => setEditing((v) => !v)}>
            {editing ? "Cancel Replace" : "Replace"}
          </button>
          <button type="button" className={small} disabled={pending || running} onClick={() => run("analyze", () => analyze(transcript.id))}>
            {running ? "Reviewing… (1–2 Min)" : transcript.review ? "Analyze Again" : "Analyze"}
          </button>
        </div>
      ) : null}

      {transcript && showBody ? (
        <pre className="mt-sm max-h-[480px] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background px-md py-sm font-sans text-body-sm text-body">{transcript.body}</pre>
      ) : null}

      {editing ? (
        <div className="mt-sm">
          <label className="block">
            <span className={label}>{transcript ? "New Transcript" : "Paste the Transcript"}</span>
            <textarea
              className={`${field} min-h-[180px]`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste the Google Meet transcript (or any transcript of the call). Long calls are fine."
            />
          </label>
          <div className="mt-sm flex items-center gap-sm">
            <button type="button" className={primary} disabled={pending || !text.trim()} onClick={() => void save()}>
              {busy === "save" ? "Saving…" : busy === "analyze" ? "Reviewing… (1–2 Min)" : transcript ? "Replace and Analyze" : "Save and Analyze"}
            </button>
            <span className="text-body-sm text-muted">The review runs right after saving. Nothing is sent to anyone.</span>
          </div>
        </div>
      ) : null}

      {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
      {notice ? <p className="mt-sm text-body-sm text-success">{notice}</p> : null}
      {transcript && !running && transcript.status === "failed" && !error ? (
        <p className="mt-sm text-body-sm text-error">The last review failed{transcript.error ? `: ${transcript.error}` : "."} Click Analyze to try again.</p>
      ) : null}
      {transcript?.status === "running" && busy !== "analyze" ? <p className="mt-sm text-body-sm text-muted">The review is running. Reload the page in a minute.</p> : null}

      {transcript?.review ? (
        <ReviewPanel prospectId={prospectId} transcript={transcript} review={transcript.review} today={today} openFollowUp={openFollowUp} pending={pending} run={run} setError={setError} />
      ) : null}
    </section>
  );
}

function ReviewPanel({
  prospectId,
  transcript,
  review,
  today,
  openFollowUp,
  pending,
  run,
  setError,
}: {
  prospectId: string;
  transcript: TranscriptView;
  review: CallReview;
  today: string;
  openFollowUp: CallTranscriptProps["openFollowUp"];
  pending: boolean;
  run: (what: string, work: () => Promise<string | null>) => void;
  setError: (message: string | null) => void;
}) {
  const [day, setDay] = useState(review.nextStep?.dueOn ?? "");
  const open = transcript.facts.filter((f) => f.status === "open");
  const ready = open.filter((f) => !f.conflict);

  function decide(choices: { key: string; decision: "accept" | "dismiss"; choice?: "keep" | "replace" }[]) {
    run("facts", async () => {
      const r = await decideCallFacts(prospectId, transcript.id, choices);
      if (!r.ok) {
        setError(r.error);
        return null;
      }
      return r.conflicts ? `${r.decided} saved. ${r.conflicts} ${r.conflicts === 1 ? "differs" : "differ"} from what is on record: choose for each.` : null;
    });
  }

  return (
    <div className="mt-md border-t border-border pt-md">
      <p className="text-body-sm text-muted">
        Reviewed {transcript.analyzed ?? ""} · {review.guideUsed ? "graded against the Call Guide" : "no Call Guide found: graded against good practice"}
      </p>
      {review.speakerNote ? <p className="mt-xs text-body-sm text-warning">{review.speakerNote}</p> : null}

      {/* Facts */}
      <div className="mt-md">
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <p className={label}>Facts From the Call</p>
          {ready.length > 1 ? (
            <button type="button" className={small} disabled={pending} onClick={() => decide(ready.map((f) => ({ key: f.key, decision: "accept" })))}>
              Accept All ({ready.length})
            </button>
          ) : null}
        </div>
        {transcript.facts.length === 0 ? <p className="mt-xs text-body-sm text-muted">No facts found.</p> : null}
        <ul className="mt-xs grid gap-md">
          {transcript.facts.map((fact) => (
            <li key={fact.key} className="text-body-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-sm">
                <p className="text-body">
                  <span className="text-muted">{FACT_LABEL[fact.field]}:</span> {fact.value}
                  {fact.column && fact.status === "open" && !fact.conflict ? <span className="ml-sm text-muted">(saved to the prospect when accepted)</span> : null}
                </p>
                {fact.status === "open" ? (
                  fact.conflict ? null : (
                    <span className="flex gap-xs">
                      <button type="button" className={small} disabled={pending} onClick={() => decide([{ key: fact.key, decision: "accept" }])}>
                        Accept
                      </button>
                      <button type="button" className={small} disabled={pending} onClick={() => decide([{ key: fact.key, decision: "dismiss" }])}>
                        Dismiss
                      </button>
                    </span>
                  )
                ) : (
                  <span className={fact.status === "accepted" ? "text-success" : "text-muted"}>{fact.status === "accepted" ? "Accepted" : "Dismissed"}</span>
                )}
              </div>
              <Quote quote={fact.quote} found={fact.quoteFound} />
              {fact.status === "open" && fact.conflict ? (
                <div className="mt-xs rounded-md border border-border bg-background px-sm py-sm">
                  <p className="text-body-sm text-body">
                    On record: <span className="text-heading">{fact.conflict}</span>. From the call: <span className="text-heading">{fact.value}</span>.
                  </p>
                  <div className="mt-xs flex flex-wrap gap-xs">
                    <button type="button" className={small} disabled={pending} onClick={() => decide([{ key: fact.key, decision: "accept", choice: "replace" }])}>
                      Use From the Call
                    </button>
                    <button type="button" className={small} disabled={pending} onClick={() => decide([{ key: fact.key, decision: "accept", choice: "keep" }])}>
                      Keep On Record
                    </button>
                    <button type="button" className={small} disabled={pending} onClick={() => decide([{ key: fact.key, decision: "dismiss" }])}>
                      Dismiss
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {transcript.earlierAccepted.length ? (
          <div className="mt-md">
            <p className={label}>Accepted From an Earlier Review</p>
            <ul className="mt-xs list-disc pl-lg text-body-sm text-body">
              {transcript.earlierAccepted.map((f) => (
                <li key={f.key}>
                  <span className="text-muted">{FACT_LABEL[f.field]}:</span> {f.value}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {/* Next step */}
      <div className="mt-lg">
        <p className={label}>Next Step</p>
        {review.nextStep ? (
          <>
            <p className="mt-xs text-body-sm text-body">{review.nextStep.text}</p>
            <p className="text-body-sm text-muted">{review.nextStep.dueOn ? `Day agreed: ${formatDay(review.nextStep.dueOn, today)}` : "No day was agreed: pick one."}</p>
            {review.nextStep.quote ? <p className="mt-xs text-body-sm italic text-muted">“{review.nextStep.quote}”</p> : null}
            {transcript.followUpSet ? (
              <p className="mt-xs text-body-sm text-success">
                Set as the follow-up for {transcript.followUpSet.day} ({transcript.followUpSet.when}).
              </p>
            ) : null}
            <div className="mt-sm flex flex-wrap items-end gap-sm">
              <label className="block">
                <span className={label}>Day</span>
                <input type="date" className={field} min={today} value={day} onChange={(e) => setDay(e.target.value)} />
              </label>
              <button
                type="button"
                className={secondary}
                disabled={pending || !day}
                onClick={() =>
                  run("follow-up", async () => {
                    const r = await setFollowUpFromCall(prospectId, transcript.id, day);
                    if (!r.ok) {
                      setError(r.error);
                      return null;
                    }
                    return `Follow-up set for ${formatDay(r.dueOn, today)}.`;
                  })
                }
              >
                {transcript.followUpSet ? "Set Again" : "Set as Follow-Up"}
              </button>
            </div>
            {openFollowUp ? (
              <p className="mt-xs text-body-sm text-muted">
                Replaces the open follow-up: {openFollowUp.text || "no next step"} ({openFollowUp.day}).
              </p>
            ) : null}
          </>
        ) : (
          <p className="mt-xs text-body-sm text-muted">No next step was agreed on the call. Set one in Notes &amp; Follow-Up.</p>
        )}
      </div>

      {/* Promises */}
      <div className="mt-lg">
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <p className={label}>What You Promised</p>
          {review.promises.length ? (
            transcript.promisesNoted ? (
              <span className="text-body-sm text-success">Added to Notes ({transcript.promisesNoted})</span>
            ) : (
              <button
                type="button"
                className={small}
                disabled={pending}
                onClick={() =>
                  run("promises", async () => {
                    const r = await addPromisesNote(prospectId, transcript.id);
                    if (!r.ok) {
                      setError(r.error);
                      return null;
                    }
                    return "Added to Notes & Follow-Up.";
                  })
                }
              >
                Add as a Note
              </button>
            )
          ) : null}
        </div>
        <QuotedList items={review.promises} />
      </div>

      {/* Scorecard */}
      <div className="mt-lg">
        <p className={label}>Scorecard</p>
        <div className="mt-xs overflow-x-auto">
          <table className="w-full text-left text-body-sm">
            <thead>
              <tr className="border-b border-border text-muted">
                <th className="py-xs pr-md font-normal">Criterion</th>
                <th className="py-xs pr-md font-normal">Score</th>
                <th className="py-xs pr-md font-normal">Evidence</th>
                <th className="py-xs font-normal">Advice</th>
              </tr>
            </thead>
            <tbody>
              {review.scorecard.map((line) => (
                <tr key={line.key} className="border-b border-border align-top">
                  <td className="py-sm pr-md text-heading">{line.label}</td>
                  <td className="whitespace-nowrap py-sm pr-md text-body">{line.score ? `${line.score}/5` : "–"}</td>
                  <td className="py-sm pr-md italic text-muted">{line.evidence}</td>
                  <td className="py-sm text-body">{line.advice}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-md grid gap-md md:grid-cols-2">
          <div>
            <p className={label}>Went Well</p>
            <QuotedList items={review.wentWell} />
          </div>
          <div>
            <p className={label}>Do Differently</p>
            <QuotedList items={review.doDifferently} />
          </div>
        </div>
      </div>

      {/* Objections and questions */}
      {review.objections.length || review.questions.length ? (
        <details className="mt-lg">
          <summary className={`${label} cursor-pointer`}>
            Objections ({review.objections.length}) and Questions ({review.questions.length})
          </summary>
          {[
            { title: "Objections", items: review.objections },
            { title: "Questions", items: review.questions },
          ].map((group) =>
            group.items.length ? (
              <div key={group.title} className="mt-sm">
                <p className="text-body-sm text-heading">{group.title}</p>
                <ul className="mt-xs grid gap-sm">
                  {group.items.map((item, i) => (
                    <li key={i} className="text-body-sm">
                      <Quote quote={item.quote} found={item.quoteFound} />
                      <p className="text-body">{item.answer ? `Answered: ${item.answer}` : "Not answered."}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </details>
      ) : null}
    </div>
  );
}
