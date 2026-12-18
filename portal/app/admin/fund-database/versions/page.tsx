import Link from "next/link";
import { Disclosure } from "@/components/disclosure";
import { PageHeader } from "@/components/page-header";
import { VersionFiles } from "@/app/admin/fund-database/versions/version-files";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { DbOverview } from "@/app/admin/fund-database/versions/db-overview";
import { UpdateDb } from "@/app/admin/fund-database/versions/update-db";
import { DB_DECISIONS, DB_VERSIONS, FIELDS_NOTE, FIELD_GROUPS, VERSION_NOTES, VERSION_RULES, VERSION_TERMS } from "@/lib/fund-db-versions";
import { loadVersions } from "@/lib/fund-db/store-server";
import { loadOpenUpdate } from "@/lib/fund-db/view-server";
import { listDbVersionFiles, type DbVersionFile } from "@/lib/fund-db-versions-server";
import { createServiceClient } from "@/lib/supabase/admin";
import { FdbLoad } from "@/app/admin/fund-database/versions/fdb-load";
import { latestLoad, type LoadState } from "@/app/admin/fund-database/versions/fdb-load-actions";
import { fdbReady } from "@/lib/fdb/server";

// Database Versions Controls: the Fund Database's version files, how versions
// are numbered and which fields a record needs. Reference and file storage
// only: nothing here changes the live database or matching.
export const dynamic = "force-dynamic";
// Storing a version file runs in server actions on this page.
export const maxDuration = 300;

const backLink =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading";

/** The Funds Database tables: ready (SQL run), loaded (a version recorded), and the latest upload. */
async function loadTables(): Promise<{ ready: boolean; loaded: boolean; upload: LoadState | null }> {
  if (!isServiceRoleConfigured()) return { ready: false, loaded: false, upload: null };
  const supabase = createServiceClient();
  if (!(await fdbReady(supabase))) return { ready: false, loaded: false, upload: null };
  const [{ data }, upload] = await Promise.all([
    supabase.from("fdb_versions").select("version").eq("status", "published").limit(1),
    latestLoad(),
  ]);
  return { ready: true, loaded: (data ?? []).length > 0, upload: upload.ok ? upload.load : null };
}

async function load() {
  if (!isServiceRoleConfigured()) {
    return { versions: [...DB_VERSIONS], files: {}, error: "Service role key is not configured.", ready: false, update: null, updateError: null };
  }
  const supabase = createServiceClient();
  const { versions, ready } = await loadVersions(supabase);
  const [stored, open] = await Promise.all([
    listDbVersionFiles(supabase, versions),
    ready ? loadOpenUpdate(supabase) : Promise.resolve({ ok: true as const, update: null }),
  ]);
  return {
    versions,
    ready,
    files: stored.ok ? stored.files : ({} as Record<string, DbVersionFile>),
    error: stored.ok ? null : stored.error,
    update: open.ok ? open.update : null,
    updateError: open.ok ? null : open.error,
  };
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
  const [{ versions, files, error, ready, update, updateError }, tables] = await Promise.all([load(), loadTables()]);

  return (
    <>
      <PageHeader
        title="Database Versions Controls"
        actions={
          <div className="flex flex-wrap items-center gap-sm">
            {tables.loaded ? (
              <Link prefetch={false} href="/admin/fund-database/db" className={backLink}>
                DB Overview
              </Link>
            ) : (
              <DbOverview latest={versions[versions.length - 1].label} />
            )}
            <Link prefetch={false} href="/admin/fund-database" className={backLink}>
              ← Fund Database
            </Link>
          </div>
        }
      />
      <Section
        id="fdb"
        title="Funds Database Tables"
        note="The master copy of the fund data: v13's twelve linked tabs as tables. Upload v13 once; after that, firms, contacts and deals are added in the Funds Database and published as v13.1, v13.2… Live matching does not read these tables."
      >
        {tables.ready ? (
          <>
            <FdbLoad initial={tables.upload} loaded={tables.loaded} />
            {tables.loaded ? (
              <Link prefetch={false} href="/admin/fund-database/db" className={`${backLink} mt-md inline-block`}>
                Open the Funds Database →
              </Link>
            ) : null}
          </>
        ) : (
          <p className="rounded-card border border-border bg-surface p-lg text-body-sm text-secondary">
            Not set up yet: run supabase/fdb_tables.sql, then supabase/fdb_functions.sql.
          </p>
        )}
      </Section>

      <Section id="update" title="Update the DB">
        <UpdateDb update={update} latest={versions[versions.length - 1].label} ready={ready} error={updateError} />
      </Section>

      <Section id="versions" title="Versions">
        <VersionFiles versions={versions} files={files} error={error} />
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

      <Section id="fields" title="Fields" note={FIELDS_NOTE}>
        {FIELD_GROUPS.map((group) => (
          <Disclosure key={group.title} title={group.title} meta={group.note}>
            <dl className="mt-md overflow-hidden rounded-card border border-border bg-surface">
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
          </Disclosure>
        ))}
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
