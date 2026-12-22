import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page-header";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { materialsView } from "@/lib/materials-server";
import { fileExtension, formatBytes } from "@/lib/setup";
import { signFileLinks } from "@/lib/setup-server";
import { createServiceClient } from "@/lib/supabase/admin";
import type { Client } from "@/lib/types";

/** Company Files for a Matching Only company: the files Rupert added, to read and download. */
export async function MatchOnlyFiles({ client }: { client: Client }) {
  const { files } = materialsView(client.setup_steps?.find((row) => row.step === "materials"));
  const links = files.length > 0 && isServiceRoleConfigured() ? await signFileLinks(createServiceClient(), files) : {};
  return (
    <>
      <BackLink href="/portal" label="Portal Home" />
      <PageHeader title="Company Files" description="What the investor matching is based on." />
      <section className="rounded-card border border-border bg-surface">
        {files.length === 0 ? (
          <p className="px-lg py-md text-body-sm text-muted">No files yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {files.map((file) => (
              <li key={file.path} className="flex flex-wrap items-center gap-x-md gap-y-xs px-lg py-sm">
                <span className="shrink-0 rounded border border-border px-xs text-label uppercase tracking-label text-muted">
                  {fileExtension(file.name) || "file"}
                </span>
                {links[file.path] ? (
                  <a
                    href={links[file.path]}
                    className="min-w-0 flex-1 truncate text-body-sm text-heading no-underline hover:text-primary"
                    aria-label={`Download ${file.name}`}
                  >
                    {file.name}
                  </a>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-body-sm text-heading">{file.name}</span>
                )}
                <span className="text-body-sm text-muted">
                  {[formatBytes(file.size), file.uploaded_at ? formatDate(file.uploaded_at) : ""].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
