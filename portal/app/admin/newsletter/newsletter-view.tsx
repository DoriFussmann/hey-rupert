import { IdeasSection } from "@/app/admin/newsletter/ideas-section";
import { IssuesSection } from "@/app/admin/newsletter/issues-section";
import { SettingsSection } from "@/app/admin/newsletter/settings-section";
import { SourcesSection } from "@/app/admin/newsletter/sources-section";
import type { NewsletterData } from "@/lib/newsletter/server";
import type { IssueSummary } from "@/lib/newsletter/write";

export function NewsletterView({ data, issues, issuesError }: { data: NewsletterData; issues: IssueSummary[]; issuesError: string | null }) {
  return (
    <div className="space-y-xl">
      <section id="issues" className="scroll-mt-lg">
        <IssuesSection issues={issues} error={issuesError} />
      </section>
      <section id="ideas" className="scroll-mt-lg">
        <IdeasSection ideas={data.ideas} defaultAudience={data.settings.audience} />
      </section>
      <section id="sources" className="scroll-mt-lg">
        <SourcesSection sources={data.sources} areDefaults={data.sourcesAreDefaults} />
      </section>
      <section id="settings" className="scroll-mt-lg">
        <SettingsSection settings={data.settings} saved={data.settingsSaved} />
      </section>
    </div>
  );
}
