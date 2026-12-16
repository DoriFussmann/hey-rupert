import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { createServiceClient } from "@/lib/supabase/admin";
import { CALL_GUIDE_MIGRATION_MISSING } from "@/lib/call-guide/core";
import { loadCallGuide } from "@/lib/call-guide/server";
import { CallGuideView } from "./call-guide-view";

export const dynamic = "force-dynamic";

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="max-w-prose rounded-card border border-border bg-surface p-lg text-body-sm text-secondary">{children}</p>;
}

export default async function CallGuidePage() {
  let body: React.ReactNode;

  if (!isServiceRoleConfigured()) {
    body = <Notice>The Call Guide needs the database connection, which is not configured here.</Notice>;
  } else {
    await requireAdmin();
    const loaded = await loadCallGuide(createServiceClient());
    if (!loaded.ok) {
      body = <Notice>{loaded.error}</Notice>;
    } else if (!loaded.value.content) {
      // The tables exist but the guide has not been seeded.
      body = <Notice>{CALL_GUIDE_MIGRATION_MISSING}</Notice>;
    } else {
      const { content, version, updatedAt, versions } = loaded.value;
      const active = versions.find((entry) => entry.version === version) ?? versions[0] ?? null;
      body = (
        <CallGuideView
          content={content}
          version={version}
          changedOn={updatedAt ? formatDate(updatedAt) : null}
          changedBy={active?.createdBy ?? null}
          history={versions.map((entry) => ({
            version: entry.version,
            note: entry.note,
            by: entry.createdBy,
            on: entry.createdAt ? formatDate(entry.createdAt) : "",
          }))}
        />
      );
    }
  }

  return (
    <>
      <PageHeader
        title="Call Guide"
        description="The script for the 30-minute call: what to say, in what order, the questions to ask and the answers to common questions. Keep it open during the call. Edits apply at once, with no deploy."
      />
      {body}
    </>
  );
}
