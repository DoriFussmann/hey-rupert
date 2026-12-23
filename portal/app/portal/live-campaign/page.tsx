import { PageHeader } from "@/components/page-header";
import { getPortalClient } from "@/lib/data";
import { UpcomingDaysTable } from "@/components/upcoming-days-table";
import { loadStopState, loadUpcoming } from "@/lib/outreach/live-server";
import Link from "next/link";
import { stopReasonLabel } from "@/lib/outreach/stop";
import { formatDateTime } from "@/lib/format";
import { getPortalSetup } from "@/lib/portal-setup";
import { StopCampaignCard } from "@/app/portal/live-campaign/stop-campaign-card";
import { clockIn, EASTERN, isWeekendDay, localDate } from "@/lib/outreach/live";
import { returnDate } from "@/lib/outreach/evening-email";
import { DaySummaryCard } from "@/components/day-summary-card";
import { clientAnalytics, loadCampaignData } from "@/lib/outreach/analytics-server";
import { daySummary, rangeFrom } from "@/lib/outreach/day-summary";
import { createServiceClient } from "@/lib/supabase/admin";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { isSupabaseConfigured } from "@/lib/env";
import { LiveBanner } from "@/components/live-banner";
import { LiveViewToggle, liveViewFrom, liveViewPath } from "@/components/live-view-toggle";
import { CampaignAnalyticsView } from "@/components/campaign-analytics-view";
import { CampaignSummaryView } from "@/components/campaign-summary-view";
import { campaignSummary } from "@/lib/outreach/campaign-summary";
import { investorsReached } from "@/lib/outreach/evening-email";
import { InboxView } from "@/app/portal/(live)/inbox/inbox-view";
import { clientRepliesFor } from "@/lib/outreach/replies-server";
import { isLiveUnlocked } from "@/lib/checklists";
import { softLaunchReleased } from "@/lib/outreach/soft-launch-story-server";
import { redirectMatchOnly } from "@/lib/match-only-portal";

export const dynamic = "force-dynamic";

const note = "rounded-card border border-border bg-surface px-lg py-md text-body-sm text-muted";

/** Rupert's "Worth Knowing" note for the client (null: none, or the column isn't there yet). */
async function loadSummaryNote(supabase: ReturnType<typeof createServiceClient>, clientId: string): Promise<string | null> {
  const { data, error } = await supabase.from("outreach_campaigns").select("summary_note").eq("client_id", clientId).maybeSingle();
  if (error || !data) return null;
  const value = (data as { summary_note?: unknown }).summary_note;
  return typeof value === "string" && value.trim() ? value : null;
}

const BACK_DAY = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

/** The client's note for Rupert's holiday break: festive, when sending starts again, and no charge for the break. */
function holidayNote(note: string | null, stoppedAt: string) {
  const back = returnDate([note], localDate(stoppedAt, EASTERN));
  const when = back?.exact ? `on ${BACK_DAY.format(new Date(`${back.day}T12:00:00Z`))}` : "in the new year";
  return `Ho ho ho! 🎄 Your campaign is taking a holiday break, so no emails go out over the holidays. We're back to sending ${when}. You won't be charged for the break. Happy holidays from all of us at Rupert!`;
}

export default async function LiveCampaignPage({
  searchParams,
}: {
  searchParams?: { view?: string; range?: string; tier?: string };
}) {
  await redirectMatchOnly();
  const client = await getPortalClient();
  const unlocked = isLiveUnlocked(client?.stage);
  const live = client?.stage === "live" && isSupabaseConfigured();
  const view = liveViewFrom(searchParams?.view);
  // The contact rows are read once and shared; everything that doesn't depend on something else loads together.
  const supabase = client && live ? createServiceClient() : null;
  const [messagesRead, stopRead, { viewAs }, replies] = await Promise.all([
    supabase && client ? loadOutreachMessages(supabase, client.id) : null,
    supabase && client ? loadStopState(supabase, client.id) : null,
    getPortalSetup(),
    // Only the chosen view's data is loaded.
    supabase && client && (view === "inbox" || view === "summary") ? clientRepliesFor(supabase, client.id) : { inbox: [], other: [] },
  ]);
  // A failed read leaves each loader to read (and report) for itself, as before.
  const messages = messagesRead?.ok ? messagesRead.value : undefined;
  const [upcoming, campaign, summaryNote, softLaunchOpen] = await Promise.all([
    supabase && client ? loadUpcoming(supabase, client.id, messages) : null,
    supabase && client ? loadCampaignData(supabase, client.id, messages) : null,
    supabase && client && view === "summary" ? loadSummaryNote(supabase, client.id) : null,
    supabase && client ? softLaunchReleased(supabase, client.id) : false,
  ]);
  const next = upcoming?.ok ? upcoming.value : null;
  const stopState = stopRead?.ok ? stopRead.value : null;
  const inboxDownEmail = stopState?.inboxDown ?? null;
  const data = campaign?.ok ? campaign.value : null;

  // The Day Summary is always the current sending day; other periods are in Campaign Analytics.
  const day = data ? rangeFrom({}, data.today, data.launchDay, "day") : null;
  const summary =
    data && day
      ? daySummary({
          messages: data.messages,
          events: data.events,
          replies: data.replies.filter((r) => r.visibility === "released"),
          timeZone: data.settings.timezone,
          windowTo: data.settings.to,
          period: { from: day.from, to: day.to },
        })
      : null;
  const clock = data ? clockIn(Date.now(), data.settings.timezone) : "";
  const sendingNow = data ? !isWeekendDay(data.today) && clock >= data.settings.from && clock < data.settings.to : false;

  // Analytics presets (Day, 7 Days, 30 Days, Week to Date, Month to Date); defaults to 30 Days.
  const analyticsRange = data && view === "analytics" ? rangeFrom(searchParams ?? {}, data.today, data.paceStart, "30d") : null;

  return (
    // Numbers on this page are set in Inter like the rest (CEO, 2026-12-03), not the mono face.
    <div className="[&_.font-mono]:font-sans [&_.font-mono]:tabular-nums">
      <PageHeader
        title="Live Campaign"
        description={unlocked ? undefined : "Opens once your campaign is live."}
        actions={client?.stage === "live" ? <LiveViewToggle view={view} /> : undefined}
      />
      {client?.stage === "live" ? (
        <div className="mb-lg">
          <LiveBanner since={client.live_at ?? null} />
        </div>
      ) : null}
      {softLaunchOpen ? (
        <Link
          prefetch={false}
          href="/portal/live-campaign/soft-launch"
          className="group mb-lg flex items-center justify-between gap-md rounded-card bg-primary px-lg py-md text-white transition-colors duration-hover hover:bg-primary-hover"
        >
          <span>
            <span className="block text-label uppercase text-white/60">Soft Launch complete</span>
            <span className="text-h4 font-normal">See your Soft Launch Summary</span>
          </span>
          <span aria-hidden className="text-h3 transition-transform duration-hover group-hover:translate-x-1">&rarr;</span>
        </Link>
      ) : null}
      {inboxDownEmail ? (
        <p role="alert" className="mb-lg rounded-card border border-error bg-surface px-lg py-md text-body-sm text-heading">
          Your sending inbox {inboxDownEmail} is no longer connected, so no emails are going out.{" "}
          <Link prefetch={false} href="/portal/setup/go-live" className="text-primary underline underline-offset-2 hover:text-primary-hover">
            Reconnect it
          </Link>{" "}
          (about a minute).
        </p>
      ) : null}
      {stopState?.stoppedAt && stopState.stop?.reason === "holiday" ? (
        <p role="status" className="mb-lg rounded-card border border-primary bg-surface px-lg py-md text-body-sm text-heading">
          {holidayNote(stopState.stop.note, stopState.stoppedAt)}
        </p>
      ) : stopState?.stoppedAt ? (
        <p role="status" className="mb-lg rounded-card border border-error bg-surface px-lg py-md text-body-sm text-heading">
          The campaign is stopped{stopState.stop ? ` (${stopState.stop.by === "client" ? "by you" : "by Rupert"}, ${formatDateTime(stopState.stoppedAt)})` : ` since ${formatDateTime(stopState.stoppedAt)}`}. No
          emails are going out.{stopState.stop ? ` Reason: ${stopReasonLabel(stopState.stop.reason)}.` : ""} Only Rupert can start it again.
        </p>
      ) : null}

      {client?.stage === "live" ? (
        <section aria-label="Chosen view" className="mb-lg min-w-0">
          {view === "analytics" ? (
            data && analyticsRange ? (
              <CampaignAnalyticsView
                data={data}
                view={clientAnalytics(data, null, { range: analyticsRange })}
                basePath={liveViewPath("analytics")}
                people={false}
                header={null}
              />
            ) : (
              <p className={note}>{campaign && !campaign.ok ? "Analytics couldn't load. Rupert has been told." : "Analytics start once your campaign is live."}</p>
            )
          ) : null}
          {view === "analytics" && data && analyticsRange ? (
            <p className="mt-sm max-w-prose text-body-sm text-muted">
              Replies count once Rupert passes them on. Opens are an estimate, since some email apps block them.
            </p>
          ) : null}
          {view === "inbox" ? <InboxView replies={replies} readOnly={viewAs} /> : null}
          {view === "summary" && data ? (
            <CampaignSummaryView
              summary={campaignSummary({
                replies: replies.inbox,
                reached: investorsReached(data.events, data.settings.timezone),
                meetingFirms: data.messages.filter((m) => m.meeting_at).map((m) => m.firm_id),
                now: Date.now(),
              })}
              note={summaryNote}
              inboxHref={liveViewPath("inbox")}
              readOnly={viewAs}
            />
          ) : view === "summary" ? (
            <p className={note}>{campaign && !campaign.ok ? "The summary couldn't load. Rupert has been told." : "Your summary starts once your campaign is live."}</p>
          ) : null}
        </section>
      ) : null}

      {data && day && summary ? (
        <DaySummaryCard summary={summary} dayLabel={day.label} live={day.to === data.today && sendingNow} isToday={day.to === data.today} />
      ) : null}
      {next ? (
        <UpcomingDaysTable days={next.days} today={localDate(Date.now(), next.timezone)} paused={next.paused} backDay={next.backDay} />
      ) : null}
      {stopState?.running ? (
        <div className="mt-lg">
          <StopCampaignCard readOnly={viewAs} />
        </div>
      ) : null}
    </div>
  );
}
