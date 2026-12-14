import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { VersionFiles } from "@/app/admin/fund-database/versions/version-files";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { DB_DECISIONS, FIELD_GROUPS, VERSION_NOTES, VERSION_RULES, VERSION_TERMS } from "@/lib/fund-db-versions";
import { listDbVersionFiles, type DbVersionFile } from "@/lib/fund-db-versions-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Database Versions Controls: the Fund Database's version files, how versions
// are numbered and which fields a record needs. Reference and file storage
// only: nothing here changes the live database or matching.
export const dynamic = "force-dynamic";
// Storing a version file runs in server actions on this page.
export const maxDuration = 120;

const backLink =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading";

async function load(): Promise<{ files: Record<string, DbVersionFile>; error: string | null; live: string | null }> {
  if (!isServiceRoleConfigured()) return { files: {}, error: "Service role key is not configured.", live: null };
  const supabase = createServiceClient();
  const [stored, { data }] = await Promise.all([
    listDbVersionFiles(supabase),
    supabase.from("fund_db_versions").select("file_name, contacts, applied_at").eq("status", "live").limit(1).maybeSingle(),
  ]);
  const live = data
    ? `${String(data.file_name)}${data.applied_at ? `, applied ${formatDate(String(data.applied_at))}` : ""}, ${Number(data.contacts).toLocaleString("en-US")} contacts`
    : null;
  return stored.ok ? { files: stored.files, error: null, live } : { files: {}, error: stored.error, live };
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-xl">
      <h2 id={id} className="text-h4 text-heading">
        {title}
      </h2>
      {note ? <p className="mb-md mt-xs max-w-prose text-body-sm text-muted">{note}</p> : <div className="mb-md" />}
      {children}
    </section>
  );
}

export default async function DatabaseVersionsPage() {
  await requireAdmin();
  const { files, error, live } = await load();

  return (
    <>
      <PageHeader
        title="Database Versions Controls"
        description="Every version of the Fund Database, how versions are numbered and what a record needs."
        actions={
          <Link prefetch={false} href="/admin/fund-database" className={backLink}>
            ← Fund Database
          </Link>
        }
      />
      <p className="rounded-card border border-border bg-surface px-lg py-md text-body-sm text-secondary">
        These versions are files for reference and download. None is applied here.{" "}
        {live ? `Matching still runs on the live database: ${live}.` : "Matching runs on the live database on the Fund Database page."}
      </p>

      <Section id="versions" title="Versions" note="Newest first. Each file's Changed In column names the version that last touched a record.">
        <VersionFiles files={files} error={error} />
      </Section>

      <Section id="versioning" title="How Versioning Works" note={VERSION_TERMS}>
        <div className="overflow-x-auto rounded-card border border-border bg-surface">
          <table className="w-full min-w-[640px] text-left text-body-sm">
            <thead>
              <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                <th className="px-lg py-sm font-medium">Change</th>
                <th className="px-lg py-sm font-medium">Version It Makes</th>
              </tr>
            </thead>
            <tbody>
              {VERSION_RULES.map((rule) => (
                <tr key={rule.change} className="border-b border-border align-top last:border-b-0">
                  <td className="px-lg py-sm text-heading">{rule.change}</td>
                  <td className="px-lg py-sm text-secondary">{rule.version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-md list-disc space-y-xs pl-lg text-body-sm text-secondary">
          {VERSION_NOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </Section>

      <Section id="fields" title="Fields" note="39 columns, all kept on import. Required fields first, then the ones that are not mandatory.">
        <div className="space-y-md">
          {FIELD_GROUPS.map((group) => (
            <div key={group.title} className="overflow-hidden rounded-card border border-border bg-surface">
              <div className="flex flex-wrap items-baseline justify-between gap-sm border-b border-border bg-background px-lg py-sm">
                <h3 className={`text-body-sm font-medium ${group.required ? "text-error" : "text-heading"}`}>{group.title}</h3>
                <p className="text-body-sm text-muted">{group.note}</p>
              </div>
              <dl>
                {group.fields.map((row) => (
                  <div
                    key={row.field}
                    className="grid gap-xs border-b border-border px-lg py-sm text-body-sm last:border-b-0 sm:grid-cols-[minmax(0,16rem)_1fr] sm:gap-md"
                  >
                    <dt className="font-medium text-heading">{row.field}</dt>
                    <dd className="text-secondary">{row.why}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </Section>

      <Section id="decisions" title="Standing Decisions">
        <ul className="list-disc space-y-xs rounded-card border border-border bg-surface py-md pl-xl pr-lg text-body-sm text-secondary">
          {DB_DECISIONS.map((decision) => (
            <li key={decision}>{decision}</li>
          ))}
        </ul>
      </Section>
    </>
  );
}
