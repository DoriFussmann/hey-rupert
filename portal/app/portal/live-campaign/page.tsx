import { PageHeader } from "@/components/page-header";
import { Checklist } from "@/components/checklist";
import { getPortalClient } from "@/lib/data";
import { UpcomingDaysTable } from "@/components/upcoming-days-table";
import { loadStopState, loadUpcoming } from "@/lib/outreach/live-server";
import Link from "next/link";
import { stopReasonLabel } from "@/lib/outreach/stop";
import { formatDateTime } from "@/lib/format";
import { getPortalSetup } from "@/lib/portal-setup";
import { StopCampaignCard } from "@/app/portal/live-campaign/stop-campaign-card";
import { clockIn, isWeekendDay, localDate } from "@/lib/outreach/live";
import { DaySummaryCard } from "@/components/day-summary-card";
import { loadCampaignData } from "@/lib/outreach/analytics-server";
import { daySummary, rangeFrom } from "@/lib/outreach/day-summary";
import { createServiceClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/env";
import { LiveBanner } from "@/components/live-banner";
import {
  LIVE_ITEMS,
  checklistProgress,
  isLiveUnlocked,
  parseChecklistStatus,
} from "@/lib/checklists";

export default async function LiveCampaignPage({ searchParams }: { searchParams?: { range?: string; start?: string; end?: string } }) {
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
  const inboxDownEmail = stopState?.inboxDown ?? null;
  const campaign = client?.stage === "live" && isSupabaseConfigured() ? await loadCampaignData(createServiceClient(), client.id) : null;
  const data = campaign?.ok ? campaign.value : null;
  const range = data ? rangeFrom(searchParams ?? {}, data.today, data.launchDay, "day") : null;
  const summary =
    data && range
      ? daySummary({
          messages: data.messages,
          events: data.events,
          replies: data.replies.filter((r) => r.visibility === "released"),
          timeZone: data.settings.timezone,
          windowTo: data.settings.to,
          period: { from: range.from, to: range.to },
        })
      : null;
  const clock = data ? clockIn(Date.now(), data.settings.timezone) : "";
  const sendingNow = data ? !isWeekendDay(data.today) && clock >= data.settings.from && clock < data.settings.to : false;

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
      {data && range && summary ? (
        <DaySummaryCard
          summary={summary}
          range={range}
          live={range.preset === "day" && range.to === data.today && sendingNow}
          basePath="/portal/live-campaign"
          launchDay={data.launchDay}
          today={data.today}
        />
      ) : null}
      {inboxDownEmail ? (
        <p role="alert" className="mb-lg max-w-prose rounded-card border border-error bg-surface px-lg py-md text-body-sm text-heading">
          Your sending inbox {inboxDownEmail} is no longer connected, so no emails are going out.{" "}
          <Link href="/portal/setup/go-live" className="text-primary underline underline-offset-2 hover:text-primary-hover">
            Reconnect it
          </Link>{" "}
          (about a minute).
        </p>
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
