import { PageHeader } from "@/components/page-header";
import { NewsletterView } from "@/app/admin/newsletter/newsletter-view";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { DEFAULT_SETTINGS } from "@/lib/newsletter/core";
import { DEFAULT_SOURCES } from "@/lib/newsletter/defaults";
import type { NewsletterContact } from "@/lib/newsletter/send";
import { loadContacts } from "@/lib/newsletter/send-server";
import { loadNewsletter, type NewsletterData } from "@/lib/newsletter/server";
import type { IssueSummary } from "@/lib/newsletter/write";
import { loadIssueList } from "@/lib/newsletter/write-server";
import { createServiceClient } from "@/lib/supabase/admin";

/** A scan reads up to a dozen sites and then waits for the AI. */
export const maxDuration = 300;

export default async function NewsletterPage() {
  let data: NewsletterData = {
    settings: DEFAULT_SETTINGS,
    settingsSaved: { audience: false, voice: false, ending: false, from_name: false, postal_address: false },
    sources: DEFAULT_SOURCES.map((source, index) => ({
      id: `default-${index}`,
      name: source.name,
      url: source.url,
      enabled: true,
      last_scanned_at: null,
      last_error: null,
      created_at: "",
    })),
    sourcesAreDefaults: true,
    ideas: [],
    error: null,
  };
  let issues: IssueSummary[] = [];
  let issuesError: string | null = "Service role key is not configured.";
  let contacts: NewsletterContact[] = [];
  let contactsError: string | null = "Service role key is not configured.";
  let contactsCut = false;
  if (isServiceRoleConfigured()) {
    await requireAdmin();
    const supabase = createServiceClient();
    const [loaded, list, contactList] = await Promise.all([loadNewsletter(supabase), loadIssueList(supabase), loadContacts(supabase)]);
    data = loaded;
    issues = list.issues;
    issuesError = list.error;
    contacts = contactList.contacts;
    contactsError = contactList.error;
    contactsCut = contactList.cut;
  }

  return (
    <>
      <PageHeader
        title="Newsletter"
        description="Write and send the weekly newsletter. Keep the contacts, the ideas for it, the sites to watch for topics, and how each issue should sound."
      />
      {data.error ? (
        <p role="alert" className="mb-lg rounded-card border border-error/30 bg-surface px-lg py-md text-body-sm text-error">
          {data.error} Until then, the defaults apply.
        </p>
      ) : null}
      <NewsletterView data={data} issues={issues} issuesError={issuesError} contacts={contacts} contactsError={contactsError} contactsCut={contactsCut} />
    </>
  );
}
