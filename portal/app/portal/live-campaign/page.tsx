import { PageHeader } from "@/components/page-header";
import { Checklist } from "@/components/checklist";
import { getPortalClient } from "@/lib/data";
import { UpcomingDaysTable } from "@/components/upcoming-days-table";
import { loadStopState, loadUpcoming } from "@/lib/outreach/live-server";
import { stopReasonLabel } from "@/lib/outreach/stop";
import { formatDateTime } from "@/lib/format";
import { getPortalSetup } from "@/lib/portal-setup";
import { StopCampaignCard } from "@/app/portal/live-campaign/stop-campaign-card";
import { localDate } from "@/lib/outreach/live";
import { createServiceClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/env";
import { LiveBanner } from "@/components/live-banner";
import {
  LIVE_ITEMS,
  checklistProgress,
  isLiveUnlocked,
  parseChecklistStatus,
} from "@/lib/checklists";

export default async function LiveCampaignPage() {
  const client = await getPortalClient();
  const unlocked = isLiveUnlocked(client?.stage);
  const { complete, total } = checklistProgress(LIVE_ITEMS, client);
  const upcoming =
    client?.stage === "live" && isSupabaseConfigured() ? await loadUpcoming(createServiceClient(), client.id) : null;
  const next = upcoming?.ok ? upcoming.value : null;
  const stopRead =
    client?.stage === "live" && isSupabaseConfigured() ? await loadStopState(createServiceClient(), client.id) : null;
  const stopState = stopRead?.ok ? stopRead.value : null;
  const { viewAs } = await getPortalSetup();

  return (
    <>
      <PageHeader
        title="Live Campaign"
        description={
          unlocked
            ? `${complete} of ${total} complete.`
            : `Opens once your campaign is live. ${complete} of ${total} complete.`
        }
      />
      {client?.stage === "live" ? (
        <div className="mb-lg">
          <LiveBanner since={client.live_at ?? null} />
        </div>
      ) : null}
      {stopState?.stoppedAt ? (
        <p role="status" className="mb-lg max-w-prose rounded-card border border-error bg-surface px-lg py-md text-body-sm text-heading">
          The campaign is stopped{stopState.stop ? ` (${stopState.stop.by === "client" ? "by you" : "by Rupert"}, ${formatDateTime(stopState.stoppedAt)})` : ` since ${formatDateTime(stopState.stoppedAt)}`}. No
          emails are going out.{stopState.stop ? ` Reason: ${stopReasonLabel(stopState.stop.reason)}.` : ""} Only Rupert can start it again.
        </p>
      ) : null}
      <Checklist
        items={LIVE_ITEMS.map((item) => ({
          id: item.column,
          title: item.title,
          href: item.href,
          status: parseChecklistStatus(client?.[item.column]),
          clickable: unlocked,
          dimmed: !unlocked,
        }))}
      />
      {stopState?.running ? (
        <div className="mt-lg">
          <StopCampaignCard readOnly={viewAs} />
        </div>
      ) : null}
      {next ? (
        <UpcomingDaysTable days={next.days} today={localDate(Date.now(), next.timezone)} paused={next.paused} left={next.left} />
      ) : null}
    </>
  );
}
