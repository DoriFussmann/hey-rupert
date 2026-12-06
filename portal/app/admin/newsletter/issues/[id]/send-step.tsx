"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { cancelIssueSchedule, checkIssueArticleLive, saveIssueArticleUrl, scheduleIssue, sendIssueNow, sendIssueTest } from "@/app/admin/newsletter-send-actions";
import { cardClass, fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { askConfirm } from "@/components/confirm-dialog";
import {
  CONTACT_TAGS,
  MAX_RECIPIENTS,
  SEND_TIME_ZONE,
  STATUS_LABEL,
  TAG_LABEL,
  TEST_TOKEN,
  buildIssueEmail,
  contactsLeft,
  defaultScheduleTime,
  isArticleUrl,
  sendProblems,
  utcToZoned,
  zonedToUtc,
  type NewsletterContact,
  type SendSettings,
  type SendState,
} from "@/lib/newsletter/send";
import { NOT_LIVE_REFUSAL, NOT_LIVE_STATUS, PUBLISHING_NOTE, effectiveAddress } from "@/lib/newsletter/article-address";
import { uncertainNote, type RunResult } from "@/lib/newsletter/send-run";
import { PORTAL_URL } from "@/lib/portal-url";
import type { NewsletterIssue } from "@/lib/newsletter/write";
import { ProgressMeter } from "@/app/admin/newsletter/progress";
import { STAGES, type Stage } from "@/lib/newsletter/progress";
import { StepLayout } from "./flow-ui";

const laTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: SEND_TIME_ZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Status({ message }: { message: Message | null }) {
  if (!message) return null;
  return (
    <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}>
      {message.text}
    </p>
  );
}

function runSummary(result: Extract<RunResult, { ok: true }>, scheduled: boolean): Message {
  const parts: string[] = [];
  if (scheduled) parts.push(`Scheduled for ${result.scheduled}.`);
  else parts.push(`Sent to ${result.sent}.`);
  if (result.failed) parts.push(`${result.failed} failed${result.errors[0] ? ` (${result.errors[0]})` : ""}.`);
  if (result.alreadyHandled) parts.push(`${result.alreadyHandled} already had it, so were skipped.`);
  if (result.notSubscribed) parts.push(`${result.notSubscribed} not subscribed, so left out.`);
  if (result.remaining) parts.push(`${result.remaining} not reached before the time limit. Click again to continue with them.`);
  return { kind: result.failed || result.remaining ? "error" : "ok", text: parts.join(" ") };
}

/** Whether the letter is on the site: not asked yet, being asked, answered, or the question failed. */
type Live = { kind: "unchecked" | "checking" | "live" | "not_live" | "error"; reason: string };

type Group = { key: string; label: string; contacts: NewsletterContact[] };

export function SendStep({
  issue,
  state,
  settings,
  busy,
  setBusy,
}: {
  issue: NewsletterIssue;
  state: SendState;
  settings: SendSettings;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const router = useRouter();
  const [articleUrl, setArticleUrl] = useState(state.article_url ?? "");
  const [savedUrl, setSavedUrl] = useState(state.article_url);
  const [changing, setChanging] = useState(false);
  const [live, setLive] = useState<Live>({ kind: "unchecked", reason: "" });
  const [message, setMessage] = useState<Message | null>(null);
  const [working, setWorking] = useState<Stage[] | null>(null);
  // The review of a send that has been asked for and not yet confirmed.
  const [review, setReview] = useState<{ mode: "now" | "schedule"; at: string | null; ids: string[] } | null>(null);
  const [reviewChecked, setReviewChecked] = useState(false);
  const [showText, setShowText] = useState(false);
  const [when, setWhen] = useState({ date: "", time: "08:00" });

  // The address: the one saved by hand when there is one, otherwise the one worked out from the slug.
  const address = effectiveAddress(savedUrl, issue.article?.slug);

  async function checkLive() {
    setLive({ kind: "checking", reason: "" });
    try {
      const result = await checkIssueArticleLive(issue.id);
      if (!result.ok) setLive({ kind: "error", reason: result.error });
      else setLive({ kind: result.live ? "live" : "not_live", reason: result.reason });
    } catch (err) {
      setLive({ kind: "error", reason: err instanceof Error ? err.message : "That didn't go through. Try again." });
    }
  }

  // Step 4 opens with a check, so the status is there without a click.
  useEffect(() => {
    void checkLive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The default schedule is worked out in the browser, after the first render, so server and browser agree.
  useEffect(() => {
    setWhen(utcToZoned(defaultScheduleTime(new Date()), SEND_TIME_ZONE));
  }, []);

  // Contacts already sent or scheduled for this issue (a certain failure can be chosen again).
  const handled = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of state.recipients) if (row.contact_id && !row.retryable) map.set(row.contact_id, row.status);
    return map;
  }, [state.recipients]);
  const selectable = (c: NewsletterContact) => c.status === "subscribed" && !handled.has(c.id);

  const [selected, setSelected] = useState<Set<string>>(() => new Set(state.contacts.filter(selectable).map((c) => c.id)));
  // After a send the page reloads its data: drop anyone no longer selectable.
  const selectableKey = state.contacts.filter(selectable).map((c) => c.id).join(",");
  useEffect(() => {
    const allowed = new Set(selectableKey ? selectableKey.split(",") : []);
    setSelected((current) => new Set(Array.from(current).filter((id) => allowed.has(id))));
  }, [selectableKey]);

  const groups: Group[] = useMemo(() => {
    const list: Group[] = CONTACT_TAGS.map((tag) => ({ key: tag, label: TAG_LABEL[tag], contacts: state.contacts.filter((c) => c.tags.includes(tag)) }));
    list.push({ key: "none", label: "No Tag", contacts: state.contacts.filter((c) => c.tags.length === 0) });
    return list.filter((g) => g.contacts.length > 0);
  }, [state.contacts]);

  const sendIssueShape = { id: issue.id, email: issue.email, article_url: address?.url ?? null, sent_at: state.sent_at, scheduled_for: state.scheduled_for };
  const problems = sendProblems({ issue: sendIssueShape, settings, recipients: selected.size, baseUrl: PORTAL_URL });
  const testProblems = sendProblems({ issue: sendIssueShape, settings, recipients: 1, baseUrl: PORTAL_URL, test: true });
  const urlDirty = changing && articleUrl.trim() !== (savedUrl ?? "");
  // Send Now and Schedule wait for the letter to be on the site; a test does not.
  const notLive = live.kind !== "live";

  const preview = useMemo(() => {
    try {
      return { ok: true as const, email: buildIssueEmail({ issue: sendIssueShape, settings, contact: { token: TEST_TOKEN }, baseUrl: PORTAL_URL }) };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue.id, issue.email, address?.url, settings]);

  const scheduledAhead = state.scheduled_for && Date.parse(state.scheduled_for) > Date.now();
  const left = contactsLeft(state.contacts, state.recipients).length;
  const hasScheduledRows = state.recipients.some((r) => r.status === "scheduled");

  async function act<T>(work: () => Promise<T>, after: (result: T) => Message, stages: Stage[] | null = null) {
    setBusy(true);
    setWorking(stages);
    setMessage(null);
    try {
      const result = await work();
      setMessage(after(result));
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  async function saveUrl() {
    const value = articleUrl.trim();
    if (value && !isArticleUrl(value)) {
      setMessage({ kind: "error", text: "The article's web address must start with https://www.heyrupert.com/ or https://heyrupert.com/." });
      return;
    }
    await act(
      () => saveIssueArticleUrl(issue.id, value),
      (result) => {
        if (!result.ok) return { kind: "error", text: result.error };
        setSavedUrl(result.article_url);
        setArticleUrl(result.article_url ?? "");
        setChanging(false);
        void checkLive();
        return { kind: "ok", text: "Saved." };
      },
    );
  }

  async function useStandardAddress() {
    await act(
      () => saveIssueArticleUrl(issue.id, ""),
      (result) => {
        if (!result.ok) return { kind: "error", text: result.error };
        setSavedUrl(null);
        setArticleUrl("");
        setChanging(false);
        void checkLive();
        return { kind: "ok", text: "Using the address from the slug." };
      },
    );
  }

  async function sendTest() {
    await act(
      () => sendIssueTest(issue.id),
      (result) => (result.ok ? { kind: "ok", text: `Test sent to ${result.to.join(", ")}.` } : { kind: "error", text: result.error }),
      STAGES.testSend(),
    );
  }

  /** First confirmation: open the review of exactly what will go out and to whom. Nothing is sent here. */
  function reviewNow() {
    setMessage(null);
    setReviewChecked(false);
    setReview({ mode: "now", at: null, ids: Array.from(selected) });
  }

  function reviewSchedule() {
    const at = zonedToUtc(when.date, when.time, SEND_TIME_ZONE);
    if (!at) {
      setMessage({ kind: "error", text: "Choose a date and time." });
      return;
    }
    setMessage(null);
    setReviewChecked(false);
    setReview({ mode: "schedule", at: at.toISOString(), ids: Array.from(selected) });
  }

  /** Second confirmation: the final yes. Only then does the request go to the server, carrying both. */
  async function confirmAndSend() {
    if (!review || !reviewChecked) return;
    const n = review.ids.length;
    const people = `${n} ${n === 1 ? "person" : "people"}`;
    const question =
      review.mode === "now"
        ? `Final confirmation. Send "${issue.email?.subject ?? ""}" to ${people} now? This cannot be undone.`
        : `Final confirmation. Schedule "${issue.email?.subject ?? ""}" for ${laTime(review.at!)} (Los Angeles time) to ${people}?`;
    if (!(await askConfirm(question, { confirmLabel: review.mode === "now" ? `Yes, Send to ${n}` : `Yes, Schedule for ${n}`, cancelLabel: "Go Back" }))) return;
    const confirmed = { reviewed: true, final: true, count: n };
    const pending = review;
    setReview(null);
    await act(
      () => (pending.mode === "now" ? sendIssueNow(issue.id, pending.ids, confirmed) : scheduleIssue(issue.id, pending.ids, pending.at!, confirmed)),
      (result) => (result.ok ? runSummary(result, pending.mode === "schedule") : { kind: "error", text: result.error }),
      STAGES.send(n, pending.mode === "schedule"),
    );
  }

  async function cancelSchedule() {
    if (!(await askConfirm("Cancel the schedule? Nobody gets this issue unless you send or schedule it again.", { confirmLabel: "Cancel Schedule", cancelLabel: "Keep It" }))) return;
    await act(
      () => cancelIssueSchedule(issue.id),
      (result) => {
        if (!result.ok) return { kind: "error", text: result.error };
        const parts = [`Cancelled ${result.cancelled}.`];
        if (result.failed) parts.push(`${result.failed} could not be cancelled${result.errors[0] ? ` (${result.errors[0]})` : ""}.`);
        if (result.remaining) parts.push(`${result.remaining} not reached yet. Click Cancel Schedule again.`);
        if (result.uncertain) parts.push(uncertainNote(result.uncertain));
        return { kind: result.failed || result.remaining || result.uncertain ? "error" : "ok", text: parts.join(" ") };
      },
    );
  }

  function setGroup(group: Group, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (const c of group.contacts) {
        if (!selectable(c)) continue;
        if (on) next.add(c.id);
        else next.delete(c.id);
      }
      return next;
    });
  }

  const recipientProblem = problems.find((p) => p.startsWith("Choose at least") || p.startsWith("Send to at most"));
  const otherProblems = problems.filter((p) => p !== recipientProblem);
  const stats = state.stats;

  const inputsColumn = (
    <section className={`${cardClass} grid gap-lg px-md py-md`}>
      <div>
        <h2 className="text-h4">4 · Send</h2>
        <p className="mt-xs text-body-sm text-muted">The email that links to the article. Send yourself a test, then send it or schedule it. Each person gets their own email.</p>
      </div>
      {state.error ? (
        <p role="alert" className="text-body-sm text-error">
          {state.error}
        </p>
      ) : null}

      {state.sent_at ? (
        <p className="rounded-md border border-primary bg-primary-tint p-md text-body-sm text-heading">
          Sent {laTime(state.sent_at)} (Los Angeles time).{" "}
          {left === 0 ? "Every subscribed contact has had it." : `${left} subscribed ${left === 1 ? "contact has" : "contacts have"} not had it yet. You can send it to them below.`}
        </p>
      ) : scheduledAhead ? (
        <div className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-primary bg-primary-tint p-md">
          <p className="text-body-sm text-heading">Scheduled for {laTime(state.scheduled_for!)} (Los Angeles time).</p>
        </div>
      ) : null}
      {hasScheduledRows ? (
        <div>
          <button type="button" className={smallButton} disabled={busy} onClick={cancelSchedule}>
            Cancel Schedule
          </button>
        </div>
      ) : null}
      <div className="grid gap-sm">
        <p className={labelClass}>The Article&apos;s Web Address</p>
        {changing ? (
          <div>
            <input
              className={fieldClass}
              aria-label="The article's web address"
              value={articleUrl}
              maxLength={2000}
              disabled={busy}
              placeholder="https://www.heyrupert.com/articles/…"
              onChange={(event) => setArticleUrl(event.target.value)}
            />
            <p className="mt-xs text-body-sm text-muted">Only if the letter is published at a different address than its slug gives.</p>
            <div className="mt-sm flex flex-wrap items-center gap-sm">
              <button type="button" className={smallButton} disabled={busy || !urlDirty} onClick={saveUrl}>
                Save Address
              </button>
              {savedUrl ? (
                <button type="button" className={smallButton} disabled={busy} onClick={useStandardAddress}>
                  Use the Address From the Slug
                </button>
              ) : null}
              <button
                type="button"
                className={smallButton}
                disabled={busy}
                onClick={() => {
                  setArticleUrl(savedUrl ?? "");
                  setChanging(false);
                }}
              >
                Cancel
              </button>
              {urlDirty ? <span className="text-body-sm text-muted">Not saved yet.</span> : null}
            </div>
          </div>
        ) : (
          <p className="text-body-sm text-body">
            {address ? <span className="break-all font-mono">{address.url}</span> : <span className="text-muted">None yet. The draft needs a slug (Draft, Article).</span>}{" "}
            <button
              type="button"
              className="text-primary underline disabled:opacity-40"
              disabled={busy}
              onClick={() => {
                setArticleUrl(savedUrl ?? address?.url ?? "");
                setChanging(true);
              }}
            >
              Change
            </button>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-sm" aria-live="polite">
          <button type="button" className={smallButton} disabled={busy || live.kind === "checking" || urlDirty} onClick={checkLive}>
            {live.kind === "checking" ? "Checking…" : "Check if It Is Live"}
          </button>
          {live.kind === "live" ? (
            <span className="text-body-sm text-success">
              Live on the site.{" "}
              {address ? (
                <a href={address.url} target="_blank" rel="noopener noreferrer" className="underline">
                  Open the letter
                </a>
              ) : null}
            </span>
          ) : live.kind === "not_live" ? (
            <span className="text-body-sm text-warning">{NOT_LIVE_STATUS}</span>
          ) : live.kind === "error" ? (
            <span role="alert" className="text-body-sm text-error">
              {live.reason}
            </span>
          ) : live.kind === "checking" ? (
            <span className="text-body-sm text-muted">Checking the site…</span>
          ) : null}
        </div>
        {live.kind === "not_live" && live.reason ? <p className="text-body-sm text-muted">What the check found: {live.reason}</p> : null}
        <p className="text-body-sm text-muted">{PUBLISHING_NOTE}</p>
      </div>
      {otherProblems.length > 0 ? (
        <ul className="grid gap-xs rounded-md border border-border bg-background p-sm text-body-sm text-body">
          {otherProblems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-sm">
        <button type="button" className={smallButton} disabled={busy || testProblems.length > 0 || state.testTo.length === 0} onClick={sendTest}>
          Send a Test to Me
        </button>
        <span className="text-body-sm text-muted">{state.testTo.length ? `Goes to ${state.testTo.join(", ")} only, marked [Test].` : "No admin address is configured."}</span>
      </div>
      <div>
        <p className={labelClass}>Recipients</p>
        <p className="mt-xs text-body-sm text-muted">
          {selected.size} chosen. Subscribed contacts who have not had this issue are chosen by default; anyone who unsubscribed or bounced is listed but cannot be chosen. Someone in two groups is one person and gets one email.
          {state.pendingCount > 0 ? ` ${state.pendingCount} sign-ups from the site have not confirmed yet; they are not listed here.` : ""}
        </p>
        {state.contacts.length === 0 ? <p className="mt-sm text-body-sm text-muted">No contacts yet. Add them in Newsletter, Contacts.</p> : null}
        <div className="mt-sm grid gap-sm">
          {groups.map((group) => {
            const choosable = group.contacts.filter(selectable);
            const chosen = choosable.filter((c) => selected.has(c.id)).length;
            return (
              <details key={group.key} className="rounded-md border border-border bg-background p-sm" open={group.contacts.length <= 20}>
                <summary className="cursor-pointer text-body-sm text-heading">
                  {group.label} · {chosen} of {choosable.length} chosen{group.contacts.length > choosable.length ? ` · ${group.contacts.length - choosable.length} cannot be chosen` : ""}
                </summary>
                <div className="mt-sm flex flex-wrap gap-xs">
                  <button type="button" className={smallButton} disabled={busy || choosable.length === 0} onClick={() => setGroup(group, true)}>
                    Select All
                  </button>
                  <button type="button" className={smallButton} disabled={busy || chosen === 0} onClick={() => setGroup(group, false)}>
                    Select None
                  </button>
                </div>
                <ul className="mt-sm grid gap-xs">
                  {group.contacts.map((c) => {
                    const can = selectable(c);
                    const done = handled.get(c.id);
                    return (
                      <li key={c.id}>
                        <label className={`flex items-baseline gap-xs text-body-sm ${can ? "text-body" : "text-muted"}`}>
                          <input
                            type="checkbox"
                            checked={can && selected.has(c.id)}
                            disabled={busy || !can}
                            onChange={(event) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) next.add(c.id);
                                else next.delete(c.id);
                                return next;
                              })
                            }
                          />
                          <span className="min-w-0 break-all">
                            {c.email}
                            {c.name ? ` · ${c.name}` : ""}
                            {done ? ` · ${done === "scheduled" ? "Scheduled" : done === "failed" ? "Failed" : "Already sent"}` : c.status !== "subscribed" ? ` · ${STATUS_LABEL[c.status]}` : ""}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </details>
            );
          })}
        </div>
      </div>
      <div className="grid gap-sm">
        {recipientProblem && state.contacts.length > 0 ? <p className="text-body-sm text-muted">{recipientProblem}</p> : null}
        {notLive ? <p className="text-body-sm text-muted">{NOT_LIVE_REFUSAL}</p> : null}
        {review ? (
          <div className="grid gap-sm rounded-lg border border-primary bg-primary-tint p-md" role="group" aria-label="Review before sending">
            <p className="text-body font-medium text-heading">Review Before {review.mode === "now" ? "Sending" : "Scheduling"}</p>
            <dl className="grid gap-xs text-body-sm text-body">
              <div>
                <dt className="text-muted">Subject</dt>
                <dd>{issue.email?.subject}</dd>
              </div>
              <div>
                <dt className="text-muted">From</dt>
                <dd>{settings.from_name}</dd>
              </div>
              <div>
                <dt className="text-muted">When</dt>
                <dd>{review.mode === "now" ? "Now, as soon as you confirm" : `${laTime(review.at!)} (Los Angeles time)`}</dd>
              </div>
              <div>
                <dt className="text-muted">
                  To {review.ids.length} {review.ids.length === 1 ? "person" : "people"}
                </dt>
                <dd>
                  <ul className="mt-xs max-h-[180px] overflow-y-auto rounded-md border border-border bg-surface p-sm">
                    {state.contacts
                      .filter((c) => review.ids.includes(c.id))
                      .map((c) => (
                        <li key={c.id}>
                          {c.email}
                          {c.name ? ` (${c.name})` : ""}
                        </li>
                      ))}
                  </ul>
                </dd>
              </div>
            </dl>
            <label className="flex items-start gap-xs text-body-sm text-body">
              <input type="checkbox" className="mt-[3px]" checked={reviewChecked} disabled={busy} onChange={(e) => setReviewChecked(e.target.checked)} />
              <span>I have read the test email, and this list is who should get it.</span>
            </label>
            <div className="flex flex-wrap gap-sm">
              <button type="button" className={primaryButton} disabled={busy || !reviewChecked} onClick={confirmAndSend}>
                {review.mode === "now" ? `Confirm and Send to ${review.ids.length}` : `Confirm and Schedule for ${review.ids.length}`}
              </button>
              <button type="button" className={smallButton} disabled={busy} onClick={() => setReview(null)}>
                Back
              </button>
            </div>
            <p className="text-body-sm text-muted">Nothing is sent yet. One more confirmation follows.</p>
          </div>
        ) : (
          <>
        <div className="flex flex-wrap items-end gap-sm">
            <button type="button" className={primaryButton} disabled={busy || problems.length > 0 || urlDirty || notLive} onClick={reviewNow}>
              Send Now
            </button>
            <label className={labelClass}>
              Date
              <input type="date" className={fieldClass} value={when.date} disabled={busy} onChange={(e) => setWhen({ ...when, date: e.target.value })} />
            </label>
            <label className={labelClass}>
              Time (Los Angeles)
              <input type="time" className={fieldClass} value={when.time} disabled={busy} onChange={(e) => setWhen({ ...when, time: e.target.value })} />
            </label>
            <button type="button" className={smallButton} disabled={busy || problems.length > 0 || urlDirty || notLive || !when.date} onClick={reviewSchedule}>
              Schedule
            </button>
          </div>
          <p className="text-body-sm text-muted">
            Up to {MAX_RECIPIENTS} people per click, about two emails a second. Scheduling can be up to 30 days ahead. If a send stops before everyone is reached, click again. After the issue is sent you can send it again to people who have not had it, such as new subscribers: nobody gets it twice.
          </p>
          </>
        )}
        <ProgressMeter stages={working} />
        <Status message={message} />
      </div>
    </section>
  );

  const resultsColumn = (
    <section className={`${cardClass} grid gap-lg px-md py-md`}>
      <div>
        <p className={labelClass}>Preview</p>
        {preview.ok ? (
          <div className="mt-sm grid gap-sm">
            <dl className="grid gap-xs text-body-sm">
              <div>
                <dt className="inline text-muted">Subject: </dt>
                <dd className="inline text-heading">{preview.email.subject}</dd>
              </div>
              <div>
                <dt className="inline text-muted">Preview line: </dt>
                <dd className="inline text-body">{preview.email.preview || "None"}</dd>
              </div>
            </dl>
            <iframe
              title="Email preview"
              sandbox=""
              srcDoc={preview.email.html}
              className="h-[640px] w-full rounded-md border border-border bg-white"
            />
            <p className="text-body-sm text-muted">The links in the preview are a test person&apos;s. Each recipient gets their own unsubscribe and feedback links.</p>
            <div>
              <button type="button" className={smallButton} onClick={() => setShowText((v) => !v)}>
                {showText ? "Hide Plain Text" : "Show Plain Text"}
              </button>
              {showText ? <pre className="mt-sm max-h-[480px] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-sm font-mono text-body-sm text-body">{preview.email.text}</pre> : null}
            </div>
          </div>
        ) : (
          <p className="mt-xs text-body-sm text-muted">The preview appears when the email can be built: {preview.error}</p>
        )}
      </div>
      {state.recipients.length > 0 ? (
        <div className="grid gap-sm">
          <p className={labelClass}>Results</p>
          <p className="text-body-sm text-body">
            Sent {stats.sent} · Scheduled {stats.scheduled} · Failed {stats.failed} · Delivered {stats.delivered} · Opened {stats.opened} · Clicked {stats.clicked} · Bounced {stats.bounced} · Marked as spam {stats.complained} · Useful {stats.useful} · Not useful {stats.not_useful}
          </p>
          <p className="text-body-sm text-muted">Opens are estimates: some mail apps load images for everyone, others never do.</p>
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-left text-body-sm">
              <thead>
                <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                  <th className="px-sm py-xs font-normal">Recipient</th>
                  <th className="px-sm py-xs font-normal">Status</th>
                  <th className="px-sm py-xs font-normal">Delivered</th>
                  <th className="px-sm py-xs font-normal">Opened</th>
                  <th className="px-sm py-xs font-normal">Clicked</th>
                  <th className="px-sm py-xs font-normal">Feedback</th>
                </tr>
              </thead>
              <tbody>
                {state.recipients.map((row) => (
                  <tr key={row.id} className="border-b border-border last:border-b-0">
                    <td className="px-sm py-xs text-body">{row.email}</td>
                    <td className={`px-sm py-xs ${row.status === "failed" || row.bounced ? "text-error" : "text-body"}`} title={row.error ?? undefined}>
                      {row.bounced ? "Bounced" : row.status === "queued" ? "Sending" : row.status.charAt(0).toUpperCase() + row.status.slice(1)}
                    </td>
                    <td className="px-sm py-xs text-body">{row.delivered ? "Yes" : ""}</td>
                    <td className="px-sm py-xs text-body">{row.opened ? "Yes" : ""}</td>
                    <td className="px-sm py-xs text-body">{row.clicked ? "Yes" : ""}</td>
                    <td className="px-sm py-xs text-body">{row.feedback === "useful" ? "Useful" : row.feedback === "not_useful" ? "Not useful" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );

  return <StepLayout left={inputsColumn} right={resultsColumn} />;
}
