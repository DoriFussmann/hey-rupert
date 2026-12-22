import { AppShell } from "@/components/app-shell";
import { BookCallLink } from "@/components/book-call-link";
import { MatchOnlyNav } from "@/components/match-only-nav";
import { PageHeader } from "@/components/page-header";
import { PortalNav } from "@/components/portal-nav";
import { ViewAsBanner, ViewerBanner } from "@/components/view-as-banner";
import { requirePortalUser } from "@/lib/auth";
import { bookCallHref } from "@/lib/book-call";
import { getPortalShell } from "@/lib/data";
import { countWaitingOnClient } from "@/lib/desk-server";
import { isServiceRoleConfigured, isSupabaseConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { isMatchOnly } from "@/lib/match-only";
import { getSetupItems } from "@/lib/setup";
import { showHowItWorks } from "@/lib/how-it-works/tour";
import type { Client } from "@/lib/types";

export const metadata = {
  title: "Portal",
  description: "Your Rupert engagement, tracked in one place.",
};

function portalGreeting(client: Client | null, viewerFirstName?: string) {
  const firstName =
    viewerFirstName?.trim() ||
    client?.first_name?.trim() ||
    client?.founder_name?.trim().split(/\s+/)[0] ||
    "";
  return firstName ? `Hey ${firstName}` : "Rupert";
}

function viewAsLabel(client: Client) {
  if (client.is_match_only) return client.company_name?.trim() || "client";
  const person = client.founder_name?.trim();
  const company = client.company_name?.trim();
  if (person && company && person !== company) return `${person} · ${company}`;
  return company || person || "client";
}

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (isSupabaseConfigured()) {
    await requirePortalUser();
  }

  const { client, viewAs, viewer } = await getPortalShell();
  // A viewer with no company to see (an archived Matching Only one, or their access just ended).
  if (viewer && !client) {
    return (
      <AppShell brand={portalGreeting(null, viewer.firstName)} eyebrow="Portal" navigation={null}>
        <PageHeader
          title="This Portal Is Closed"
          description="You no longer have access to it. If you think that's a mistake, contact the person who shared it with you."
        />
      </AppShell>
    );
  }
  const setupItems = getSetupItems(client);
  const matchOnly = isMatchOnly(client);
  const deskWaiting =
    client && !matchOnly && isServiceRoleConfigured() ? await countWaitingOnClient(createServiceClient(), client.id) : 0;

  return (
    <AppShell
      brand={viewer ? portalGreeting(null, viewer.firstName) : matchOnly ? client?.company_name?.trim() || "Rupert" : portalGreeting(client)}
      eyebrow="Portal"
      defaultCollapsed={client?.stage === "live"}
      navigation={
        matchOnly ? (
          <MatchOnlyNav />
        ) : (
        <>
          <PortalNav
            stage={client?.stage}
            onboarding={client}
            setup={{
              complete: setupItems.filter((item) => item.status === "done").length,
              total: setupItems.length,
            }}
            setupYourTurn={setupItems.some((item) => item.status === "your_turn")}
            checklists={
              client
                ? {
                    campaign_analytics_status: client.campaign_analytics_status,
                    investor_inbox_status: client.investor_inbox_status,
                    engagement_tracker_status: client.engagement_tracker_status,
                  }
                : null
            }
            deskWaiting={deskWaiting}
            howItWorks={showHowItWorks(client)}
          />
          <BookCallLink href={bookCallHref(client)} disabled={viewAs} />
        </>
        )
      }
    >
      {viewer ? (
        client ? (
          <ViewerBanner company={client.company_name?.trim() || "this portal"} />
        ) : null
      ) : viewAs && client ? (
        <ViewAsBanner label={viewAsLabel(client)} />
      ) : null}
      {children}
    </AppShell>
  );
}
