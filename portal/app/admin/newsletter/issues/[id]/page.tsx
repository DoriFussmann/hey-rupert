import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadSendState } from "@/lib/newsletter/send-server";
import { loadNewsletter } from "@/lib/newsletter/server";
import { loadIssue } from "@/lib/newsletter/write-server";
import { createServiceClient } from "@/lib/supabase/admin";
import { IssueEditor } from "./issue-editor";

// Study the Sources, Suggest Angles, Look for a Database Angle and Write the
// Draft read web pages, the fund database or call the AI in server actions on
// this page; Check if It Is Live reads the site; Send Now sends about two
// emails a second. Each stops in time for
// the 300 seconds.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const STATUS_LABEL = { draft: "Draft", ready: "Ready", published: "Published", sent: "Sent" } as const;

export default async function IssuePage({ params }: { params: { id: string } }) {
  if (!isServiceRoleConfigured() || !/^[0-9a-f-]{36}$/i.test(params.id)) notFound();
  await requireAdmin();
  const supabase = createServiceClient();
  const [loaded, newsletter, sendState] = await Promise.all([loadIssue(supabase, params.id), loadNewsletter(supabase), loadSendState(supabase, params.id)]);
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

  // From an idea: its title and notes start the view in step 2, for the admin to rewrite.
  let ideaNote = "";
  if (issue.idea_id) {
    const idea = await supabase.from("newsletter_ideas").select("title, notes").eq("id", issue.idea_id).maybeSingle();
    if (idea.data) ideaNote = [String(idea.data.title ?? ""), String(idea.data.notes ?? "")].filter((part) => part.trim()).join("\n\n");
  }

  const title = issue.article?.title || issue.chosen_angle?.title || "Untitled draft";
  return (
    <>
      <BackLink href="/admin/newsletter#issues" label="← Newsletter" />
      <PageHeader title={title} description={`For ${issue.audience} · ${STATUS_LABEL[issue.status]}. Study the sources, add your view, write the draft, push it to Night Ventures to publish it on the site, then send the email.`} />
      <IssueEditor
        initial={issue}
        defaultAudience={newsletter.settings.audience}
        ideaNote={ideaNote.slice(0, 4000)}
        sendState={sendState}
        sendSettings={{ ending: newsletter.settings.ending, from_name: newsletter.settings.from_name, postal_address: newsletter.settings.postal_address }}
      />
    </>
  );
}
