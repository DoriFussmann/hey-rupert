import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadFile } from "@/lib/fdb/intake-server";
import { errorText } from "@/lib/fdb/server";
import { createServiceClient } from "@/lib/supabase/admin";
import { FileView } from "@/app/admin/fund-database/db/materials/[id]/file-view";
import { DbNav } from "@/app/admin/fund-database/db/ui";

// One material: its summary, to-do list, options, columns and versions.
export const dynamic = "force-dynamic";
// Uploads are scanned and audited in server actions on this page.
export const maxDuration = 300;

export default async function MaterialPage({ params }: { params: { id: string } }) {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return <p className="text-body-sm text-error">Service role key is not configured.</p>;
  let data;
  try {
    data = await loadFile(createServiceClient(), params.id);
  } catch (err) {
    return <p className="text-body-sm text-error">{errorText(err)}</p>;
  }
  if (!data) notFound();
  return (
    <>
      <PageHeader
        title={data.file.title}
        description={data.file.source ? `Material · Source: ${data.file.source}` : "Material"}
        actions={
          <Link
            prefetch={false}
            href="/admin/fund-database/db?tab=materials"
            className="rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading"
          >
            ← Materials
          </Link>
        }
      />
      <DbNav active="materials" />
      <FileView file={data.file} versions={data.versions} tasks={data.tasks} />
    </>
  );
}
