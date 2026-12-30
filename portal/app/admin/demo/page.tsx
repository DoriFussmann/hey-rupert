import Link from "next/link";
import { ClientBadge } from "@/app/admin/client-badge";
import { CreateDemoForm } from "@/app/admin/demo/create-demo-form";
import { ViewAsClientLink } from "@/components/eye-icon";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { currentDemo } from "@/lib/demo-create-server";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";

// The one demo client, a mock company shown to prospects on sales calls (lib/demo.ts).

export const metadata = { title: "Demo" };
export const dynamic = "force-dynamic";

export default async function DemoPage() {
  await requireAdmin();
  const loaded = isServiceRoleConfigured() ? await currentDemo(createServiceClient()) : { ok: false as const, error: "Service role key is not configured." };

  return (
    <>
      <PageHeader title="Demo" description="A mock company to show prospects on sales calls. One at a time." />
      {!loaded.ok ? (
        <p role="alert" className="text-body-sm text-error">
          {loaded.error}
        </p>
      ) : loaded.demo ? (
        <>
          <section className="rounded-card border border-border bg-surface p-lg">
            <div className="flex flex-wrap items-center justify-between gap-md">
              <h2 className="text-h4 text-heading">
                <Link prefetch={false} href={`/admin/clients/${loaded.demo.id}`} className="text-primary no-underline hover:text-primary-hover">
                  {loaded.demo.companyName}
                </Link>
                <ClientBadge client={{ is_demo: true }} />
              </h2>
              <ViewAsClientLink clientId={loaded.demo.id} label={loaded.demo.companyName} variant="button" />
            </div>
            <p className="mt-sm text-body-sm text-secondary">Nothing is ever sent for this client. Its campaign activity is sample data.</p>
            {loaded.demo.problem ? (
              <p role="alert" className="mt-sm text-body-sm text-error">
                {loaded.demo.problem}
              </p>
            ) : null}
          </section>
          {/* Filled by the sample activity work package. */}
          <section className="mt-lg rounded-card border border-border bg-surface p-lg">
            <h2 className="text-h4 text-heading">Sample Activity</h2>
            <p className="mt-sm text-body-sm text-muted">Nothing here yet.</p>
          </section>
        </>
      ) : (
        <CreateDemoForm />
      )}
    </>
  );
}
