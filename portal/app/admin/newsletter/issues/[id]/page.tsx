import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadNewsletter } from "@/lib/newsletter/server";
import { loadIssue } from "@/lib/newsletter/write-server";
import { createServiceClient } from "@/lib/supabase/admin";
import { IssueEditor } from "./issue-editor";

// Suggest Angles and Write the Draft read web pages and call the AI in server
// actions on this page.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const STATUS_LABEL = { draft: "Draft", ready: "Ready", published: "Published", sent: "Sent" } as const;

export default async function IssuePage({ params }: { params: { id: string } }) {
  if (!isServiceRoleConfigured() || !/^[0-9a-f-]{36}$/i.test(params.id)) notFound();
  await requireAdmin();
  const supabase = createServiceClient();
  const [loaded, newsletter] = await Promise.all([loadIssue(supabase, params.id), loadNewsletter(supabase)]);
  if (!loaded.ok) {
    if (loaded.error === "Issue not found.") notFound();
    return (
      <>
        <BackLink href="/admin/newsletter#issues" label="← Newsletter" />
        <p role="alert" className="rounded-card border border-error/30 bg-surface px-lg py-md text-body-sm text-error">
          {loaded.error}
        </p>
      </>
    );
  }
  const issue = loaded.issue;

  // From an idea: its title and notes start the note for the angles.
  let ideaNote = "";
  if (issue.idea_id) {
    const idea = await supabase.from("newsletter_ideas").select("title, notes").eq("id", issue.idea_id).maybeSingle();
    if (idea.data) ideaNote = [String(idea.data.title ?? ""), String(idea.data.notes ?? "")].filter((part) => part.trim()).join("\n\n");
  }

  const title = issue.article?.title || issue.chosen_angle?.title || "Untitled draft";
  return (
    <>
      <BackLink href="/admin/newsletter#issues" label="← Newsletter" />
      <PageHeader title={title} description={`For ${issue.audience} · ${STATUS_LABEL[issue.status]}. Publishing and sending arrive in the next step; for now this makes and edits the draft.`} />
      <IssueEditor initial={issue} defaultAudience={newsletter.settings.audience} ideaNote={ideaNote.slice(0, 4000)} />
    </>
  );
}
