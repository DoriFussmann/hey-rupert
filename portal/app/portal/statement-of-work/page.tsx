import { redirect } from "next/navigation";
import { StatementOfWorkPanel } from "@/app/portal/statement-of-work/statement-of-work-panel";
import { HowItWorksCard } from "@/app/portal/how-it-works/how-it-works-card";
import { showHowItWorks } from "@/lib/how-it-works/tour";
import { getPortalShell } from "@/lib/data";
import { isSupabaseConfigured } from "@/lib/env";
import { sowOffersPackage } from "@/lib/package";
import { isEngagementStage } from "@/lib/types";
import { redirectMatchOnly } from "@/lib/match-only-portal";

export default async function StatementOfWorkPage() {
  await redirectMatchOnly();
  const { client, viewAs } = await getPortalShell();

  if (
    isSupabaseConfigured() &&
    client?.stage &&
    !isEngagementStage(client.stage)
  ) {
    redirect("/portal/onboarding");
  }

  return (
    <StatementOfWorkPanel
      content={client?.statement_of_work_content ?? ""}
      acknowledgedAt={client ? (client.sow_confirmed_at ?? null) : undefined}
      readOnly={viewAs}
      choosePackage={Boolean(client && !client.sow_confirmed_at) && sowOffersPackage(client?.statement_of_work_content)}
      intro={showHowItWorks(client) ? <HowItWorksCard /> : undefined}
    />
  );
}
