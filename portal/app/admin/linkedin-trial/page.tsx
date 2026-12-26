import { PageHeader } from "@/components/page-header";
import { LinkedInTrial } from "@/app/admin/linkedin-trial/linkedin-trial";
import { requireAdmin } from "@/lib/auth";
import { paths } from "@/lib/linkedin/core";
import { isUnipileConfigured, unipile } from "@/lib/linkedin/unipile";

// A throwaway page to evaluate Unipile. Not linked in the nav; admin only
// (middleware, the admin layout and the check below).

export const metadata = { title: "LinkedIn Trial" };
export const dynamic = "force-dynamic";
export const maxDuration = 90;

export default async function LinkedInTrialPage() {
  await requireAdmin();
  const accounts = isUnipileConfigured() ? await unipile(paths.accounts()) : null;

  return (
    <>
      <PageHeader title="LinkedIn Trial" />
      <p role="note" className="mb-lg rounded-card border border-border bg-surface p-md text-body-sm font-medium text-warning">
        Trial tool. Actions here act on a real LinkedIn account.
      </p>
      {accounts ? (
        <LinkedInTrial accounts={accounts} />
      ) : (
        <p role="alert" className="text-body-sm text-error">
          UNIPILE_API_KEY is not set in this environment. Add it in Vercel and redeploy.
        </p>
      )}
    </>
  );
}
