import { PageHeader } from "@/components/page-header";
import { NewsletterView } from "@/app/admin/newsletter/newsletter-view";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { DEFAULT_SETTINGS } from "@/lib/newsletter/core";
import { DEFAULT_SOURCES } from "@/lib/newsletter/defaults";
import { loadNewsletter, type NewsletterData } from "@/lib/newsletter/server";
import { createServiceClient } from "@/lib/supabase/admin";

export default async function NewsletterPage() {
  let data: NewsletterData = {
    settings: DEFAULT_SETTINGS,
    settingsSaved: { audience: false, voice: false, ending: false },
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
  if (isServiceRoleConfigured()) {
    await requireAdmin();
    data = await loadNewsletter(createServiceClient());
  }

  return (
    <>
      <PageHeader
        title="Newsletter"
        description="Keep the ideas for the weekly newsletter, the sites to watch for topics, and how each issue should sound."
      />
      {data.error ? (
        <p role="alert" className="mb-lg rounded-card border border-error/30 bg-surface px-lg py-md text-body-sm text-error">
          {data.error} Until then, the defaults apply.
        </p>
      ) : null}
      <NewsletterView data={data} />
    </>
  );
}
