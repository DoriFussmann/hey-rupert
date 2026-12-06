"use client";

import { useCallback, useState } from "react";
import { checkIssueArticleLive } from "@/app/admin/newsletter-send-actions";
import { NOT_LIVE_STATUS } from "@/lib/newsletter/article-address";

// Whether the letter is on heyrupert.com yet: the check (step 4's "Check if It
// Is Live") and its status line, shared by steps 4 and 5. The check itself is
// on the server (checkArticleLive in send-server.ts), unchanged.

/** Not asked yet, being asked, answered, or the question failed. */
export type Live = { kind: "unchecked" | "checking" | "live" | "not_live" | "error"; reason: string };

export function useLiveCheck(issueId: string) {
  const [live, setLive] = useState<Live>({ kind: "unchecked", reason: "" });
  const check = useCallback(async () => {
    setLive({ kind: "checking", reason: "" });
    try {
      const result = await checkIssueArticleLive(issueId);
      if (!result.ok) setLive({ kind: "error", reason: result.error });
      // The site could not be read: that is not "not published", so it shows as an error.
      else if (result.unreachable) setLive({ kind: "error", reason: result.reason });
      else setLive({ kind: result.live ? "live" : "not_live", reason: result.reason });
    } catch (err) {
      setLive({ kind: "error", reason: err instanceof Error ? err.message : "That didn't go through. Try again." });
    }
  }, [issueId]);
  return { live, check };
}

export function LiveStatus({ live, url }: { live: Live; url: string | null }) {
  return (
    <div className="grid gap-xs" aria-live="polite">
      {live.kind === "live" ? (
        <span className="text-body-sm text-success">
          Live on the site.{" "}
          {url ? (
            <a href={url} target="_blank" rel="noopener noreferrer" className="underline">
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
      ) : (
        <span className="text-body-sm text-muted">Not checked yet.</span>
      )}
      {live.kind === "not_live" && live.reason ? <p className="text-body-sm text-muted">What the check found: {live.reason}</p> : null}
    </div>
  );
}
