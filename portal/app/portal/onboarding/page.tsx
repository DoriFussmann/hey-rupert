import { PageHeader } from "@/components/page-header";
import { OnboardingChecklist } from "@/app/portal/onboarding/checklist";
import { getPortalClient } from "@/lib/data";
import { getOnboardingItems, onboardingProgress } from "@/lib/onboarding";
import { redirectMatchOnly } from "@/lib/match-only-portal";

export default async function OnboardingPage() {
  await redirectMatchOnly();
  const client = await getPortalClient();
  const items = getOnboardingItems(client);
  const { complete, total } = onboardingProgress(client);

  return (
    <>
      <PageHeader
        title="Onboarding"
        description={`${complete} of ${total} complete. Work through each step below — Rupert will handle the rest.`}
      />
      <OnboardingChecklist items={items} />
    </>
  );
}
