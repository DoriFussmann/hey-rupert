"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createNewsletterIssue } from "@/app/admin/newsletter-write-actions";
import { cardClass, primaryButton } from "@/app/admin/newsletter/styles";
import { EmptyState } from "@/components/empty-state";
import { STEPS } from "@/lib/newsletter/flow";
import type { IssueStatus, IssueSummary } from "@/lib/newsletter/write";

export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = { draft: "Draft", ready: "Ready", published: "Published", sent: "Sent" };

function when(iso: string) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function IssuesSection({ issues, error }: { issues: IssueSummary[]; error: string | null }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function start() {
    setPending(true);
    setProblem(null);
    try {
      const result = await createNewsletterIssue({});
      if (!result.ok) {
        setProblem(result.error);
        setPending(false);
        return;
      }
      router.push(`/admin/newsletter/issues/${result.id}`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That didn't go through. Try again.");
      setPending(false);
    }
  }

  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-start justify-between gap-sm border-b border-border px-lg py-lg">
        <div>
          <h2 className="text-h4">Issues</h2>
          <p className="mt-xs text-body-sm text-muted">Each issue starts from a link, some text or a PDF. You check the points that matter, add your view, edit the draft, push it to Night Ventures to publish it on the site, then send the email.</p>
        </div>
        <button type="button" className={primaryButton} onClick={start} disabled={pending || Boolean(error)}>
          {pending ? "Starting…" : "New Issue"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="px-lg py-md text-body-sm text-error">
          {error}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="px-lg pt-md text-body-sm text-error">
          {problem}
        </p>
      ) : null}
      {!error && issues.length === 0 ? (
        <div className="p-lg">
          <EmptyState title="No Issues Yet" description="Start one with New Issue, or use Write This on an idea below." />
        </div>
      ) : null}
      {issues.length > 0 ? (
        <ul>
          {issues.map((issue) => (
            <li key={issue.id} className="border-b border-border last:border-b-0">
              <Link prefetch={false} href={`/admin/newsletter/issues/${issue.id}`} className="flex flex-wrap items-baseline justify-between gap-sm px-lg py-md no-underline hover:bg-background">
                <span className="min-w-0 flex-1">
                  <span className={`block text-body ${issue.title ? "text-heading" : "text-muted"}`}>{issue.title || "Untitled draft"}</span>
                  <span className="mt-xs block text-body-sm text-muted">For {issue.audience}</span>
                </span>
                <span className="text-body-sm text-muted">
                  {ISSUE_STATUS_LABEL[issue.status]}
                  {issue.status === "draft" ? ` · Step ${issue.step}, ${STEPS.find((s) => s.n === issue.step)?.label ?? ""}` : ""}
                  {when(issue.updated_at) ? ` · Updated ${when(issue.updated_at)}` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
