"use client";

import { ContactsSection } from "@/app/admin/newsletter/contacts-section";
import { IdeasSection } from "@/app/admin/newsletter/ideas-section";
import { IssuesSection } from "@/app/admin/newsletter/issues-section";
import { useScan } from "@/app/admin/newsletter/scan-control";
import { SettingsSection } from "@/app/admin/newsletter/settings-section";
import { SourcesSection } from "@/app/admin/newsletter/sources-section";
import type { NewsletterContact } from "@/lib/newsletter/send";
import type { NewsletterData } from "@/lib/newsletter/server";
import type { IssueSummary } from "@/lib/newsletter/write";

export function NewsletterView({
  data,
  issues,
  issuesError,
  contacts,
  contactsError,
  contactsCut,
}: {
  data: NewsletterData;
  issues: IssueSummary[];
  issuesError: string | null;
  contacts: NewsletterContact[];
  contactsError: string | null;
  contactsCut: boolean;
}) {
  // One scan at a time, whichever section started it.
  const scan = useScan();
  return (
    <div className="space-y-xl">
      <section id="issues" className="scroll-mt-lg">
        <IssuesSection issues={issues} error={issuesError} />
      </section>
      <section id="contacts" className="scroll-mt-lg">
        <ContactsSection contacts={contacts} error={contactsError} cut={contactsCut} />
      </section>
      <section id="ideas" className="scroll-mt-lg">
        <IdeasSection ideas={data.ideas} defaultAudience={data.settings.audience} scan={scan} />
      </section>
      <section id="sources" className="scroll-mt-lg">
        <SourcesSection sources={data.sources} areDefaults={data.sourcesAreDefaults} scan={scan} />
      </section>
      <section id="settings" className="scroll-mt-lg">
        <SettingsSection settings={data.settings} saved={data.settingsSaved} />
      </section>
    </div>
  );
}
