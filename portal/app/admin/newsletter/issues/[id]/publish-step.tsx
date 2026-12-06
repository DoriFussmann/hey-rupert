"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { pushIssueToNightVentures } from "@/app/admin/newsletter-write-actions";
import { saveIssueArticleUrl } from "@/app/admin/newsletter-send-actions";
import { fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { effectiveAddress } from "@/lib/newsletter/article-address";
import { articleFingerprint } from "@/lib/newsletter/push";
import { SEND_TIME_ZONE, isArticleUrl } from "@/lib/newsletter/send";
import { siteRuleProblems } from "@/lib/newsletter/site-rules";
import type { NewsletterIssue } from "@/lib/newsletter/write";
import { ContinueBar, Panel, Status, StepLayout } from "./flow-ui";
import { LiveStatus, useLiveCheck } from "./live-check";
import { SiteRulesChecklist } from "./site-rules-ui";
import { SitePreview } from "./site-preview";

// Step 4 · Publish. Left: the Site Rules (all must pass), the letter's
// address, Push to Night Ventures, what to do there, the live check and
// Continue (once live). Right: the saved draft "As on the Site", read-only,
// so the admin sees exactly what is pushed. Night Ventures publishes; the
// portal only hands the letter over (a single-use link, see push.ts).

const laTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: SEND_TIME_ZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function PublishStep({
  issue,
  savedArticleUrl,
  busy,
  setBusy,
  onIssue,
  onContinue,
}: {
  issue: NewsletterIssue;
  /** The address saved by hand on the issue, if any (otherwise the slug's address is used). */
  savedArticleUrl: string | null;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onIssue: (issue: NewsletterIssue) => void;
  onContinue: (saved: NewsletterIssue) => Promise<void>;
}) {
  const router = useRouter();
  const { live, check } = useLiveCheck(issue.id);
  const [message, setMessage] = useState<Message | null>(null);
  const [openUrl, setOpenUrl] = useState<string | null>(null);
  const [savedUrl, setSavedUrl] = useState(savedArticleUrl);
  const [articleUrl, setArticleUrl] = useState(savedArticleUrl ?? "");
  const [changing, setChanging] = useState(false);

  const article = issue.article;
  const problems = siteRuleProblems(article);
  const basis = articleFingerprint(article);
  const address = effectiveAddress(savedUrl, article?.slug);
  const editedSincePush = Boolean(issue.pushed_at) && issue.pushed_basis !== "" && issue.pushed_basis !== basis;
  const urlDirty = changing && articleUrl.trim() !== (savedUrl ?? "");

  async function push() {
    setBusy(true);
    setMessage(null);
    setOpenUrl(null);
    try {
      const result = await pushIssueToNightVentures(issue.id, basis);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      onIssue(result.issue);
      setOpenUrl(result.url);
      // "noopener" makes window.open return null even when the tab opened, so a
      // blocked popup cannot be detected: the link below is always shown as well.
      window.open(result.url, "_blank", "noopener");
      setMessage({ kind: "ok", text: "Night Ventures should open in a new tab. The link works once, for ten minutes." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
    }
  }

  async function saveAddress(value: string) {
    if (value && !isArticleUrl(value)) {
      setMessage({ kind: "error", text: "The article's web address must start with https://www.heyrupert.com/ or https://heyrupert.com/." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await saveIssueArticleUrl(issue.id, value);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      setSavedUrl(result.article_url);
      setArticleUrl(result.article_url ?? "");
      setChanging(false);
      setMessage({ kind: "ok", text: result.article_url ? "Address saved." : "Using the address from the slug." });
      // Step 5 reads the saved address from the page's data.
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const continueReason = !issue.pushed_at
    ? "Push the letter to Night Ventures first."
    : live.kind !== "live"
      ? "Continue opens once the letter is live on the site. Publish it in Night Ventures, then click Check if It Is Live."
      : null;

  const left = (
    <>
      <Panel title="4 · Publish" description="Night Ventures publishes the letter on heyrupert.com. Push it there, publish it, then check it is live.">
        <SiteRulesChecklist article={article} />

        <div className="grid gap-xs">
          <p className={labelClass}>The Letter&apos;s Address</p>
          {changing ? (
            <div>
              <input
                className={fieldClass}
                aria-label="The letter's web address"
                value={articleUrl}
                maxLength={2000}
                disabled={busy}
                placeholder="https://www.heyrupert.com/articles/…"
                onChange={(event) => setArticleUrl(event.target.value)}
              />
              <p className="mt-xs text-body-sm text-muted">Only if the letter is published at a different address than its slug gives.</p>
              <div className="mt-sm flex flex-wrap items-center gap-sm">
                <button type="button" className={smallButton} disabled={busy || !urlDirty} onClick={() => void saveAddress(articleUrl.trim())}>
                  Save Address
                </button>
                {savedUrl ? (
                  <button type="button" className={smallButton} disabled={busy} onClick={() => void saveAddress("")}>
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
        </div>

        <div className="grid gap-xs">
          <button type="button" className={`${primaryButton} w-full`} disabled={busy || !article || problems.length > 0} onClick={push}>
            Push to Night Ventures
          </button>
          {problems.length > 0 && article ? <p className="text-body-sm text-muted">Fix the Site Rules above first: edit the draft in step 3.</p> : null}
          {issue.pushed_at ? <p className="text-body-sm text-muted">Last pushed {laTime(issue.pushed_at)} (Los Angeles time).</p> : null}
          {editedSincePush ? (
            <p role="status" className="rounded-md border border-warning/40 bg-background p-sm text-body-sm text-body">
              Edited since the last push. Push again so Night Ventures has this version.
            </p>
          ) : null}
          <Status message={message} />
          {openUrl ? (
            <p className="text-body-sm text-body">
              If no new tab opened,{" "}
              <a href={openUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                open Night Ventures here
              </a>
              .
            </p>
          ) : null}
        </div>

        <div className="grid gap-xs">
          <p className={labelClass}>In Night Ventures</p>
          <ol className="grid gap-xs text-body-sm text-body">
            <li>1. Click Get the letter.</li>
            <li>2. Check the Related Pillar, then click Import. The image is made for you; it takes about a minute.</li>
            <li>3. Click Open it, read the letter, then click Publish.</li>
            <li>4. Come back here and check it is live.</li>
          </ol>
        </div>

        <div className="grid gap-xs">
          <div>
            <button type="button" className={smallButton} disabled={busy || live.kind === "checking" || urlDirty} onClick={() => void check()}>
              {live.kind === "checking" ? "Checking…" : "Check if It Is Live"}
            </button>
          </div>
          <LiveStatus live={live} url={address?.url ?? null} />
        </div>
      </Panel>
      <ContinueBar reason={continueReason} busy={busy} onContinue={() => void onContinue(issue)} />
    </>
  );

  const right = article ? (
    <Panel title="As on the Site" description="The saved draft, exactly as it will be pushed. To change it, go back to step 3, Draft.">
      <SitePreview article={article} />
    </Panel>
  ) : (
    <Panel title="As on the Site" description="Write the draft in step 3 first." />
  );

  return <StepLayout left={left} right={right} sticky />;
}
