import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { NarrativeView } from "@/components/setup/narrative-view";
import { NarrativeReview } from "@/components/setup/narrative-review";
import { ReviewStatus } from "@/components/setup/review-status";
import { SummariesReview } from "@/app/portal/setup/investor-list/summaries-review";
import { EmailCopyReview } from "@/app/portal/setup/email-copy/email-copy-review";
import { GoLiveView } from "@/app/portal/setup/go-live/go-live-view";
import { LiveBanner } from "@/components/live-banner";
import { LiveViewToggle, liveViewFrom, liveViewPath } from "@/components/live-view-toggle";
import { CampaignAnalyticsView } from "@/components/campaign-analytics-view";
import { CampaignSummaryView } from "@/components/campaign-summary-view";
import { campaignSummary } from "@/lib/outreach/campaign-summary";
import { investorsReached } from "@/lib/outreach/evening-email";
import { InboxView } from "@/app/portal/(live)/inbox/inbox-view";
import { DaySummaryCard } from "@/components/day-summary-card";
import { UpcomingDaysTable } from "@/components/upcoming-days-table";
import { getPortalShell } from "@/lib/data";
import { DEFAULT_SIGNATURE } from "@/lib/email-templates";
import { adminFirstName } from "@/lib/investor-list-email";
import { narrativeBanner } from "@/lib/setup";
// The real page's pure analytics view; nothing is read here (the sample is passed in).
import { clientAnalytics } from "@/lib/outreach/analytics-server";
import { daySummary, rangeFrom } from "@/lib/outreach/day-summary";
import { SAMPLE_COMPANY, buildSample, sampleSetup, type Sample } from "@/lib/how-it-works/sample";
import { TOUR_PAGES, showHowItWorks, tourHref, tourNeighbours, tourPageFrom, type TourPage } from "@/lib/how-it-works/tour";
import { redirectMatchOnly } from "@/lib/match-only-portal";

// See How It Works: the real portal pages with a fictional company (lib/how-it-works/sample.ts).
// Only the shell is read (who is signed in, and whether the Statement of Work is confirmed).
// Every component gets its own read-only switch, so nothing here can call a server action, send
// anything or open a real step. Pieces that only make sense with real data (question threads,
// response history, viewer comments, Desk notes, the Stop Campaign card, invoice links) are left out.

export const dynamic = "force-dynamic";

const SOW_HREF = "/portal/statement-of-work";
const amber = "border-[#E0C48F] bg-[#FBF3E2] text-[#5E3F0E]";
const amberButton =
  "inline-flex min-h-[44px] items-center rounded-md border border-[#E0C48F] bg-surface px-md text-body-sm text-[#5E3F0E] no-underline transition-colors duration-hover hover:bg-[#F6E7C8]";

function SampleTag() {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-[#E0C48F] bg-surface px-sm py-[2px] text-label uppercase tracking-label text-[#5E3F0E]">
      Sample
    </span>
  );
}

function TourHeader({ page }: { page: TourPage }) {
  return (
    <section aria-label="See How It Works" className={`mb-xl rounded-card border px-lg py-md ${amber}`}>
      <div className="flex flex-wrap items-start justify-between gap-md">
        <p className="flex min-w-0 max-w-prose flex-wrap items-start gap-sm text-body-sm">
          <SampleTag />
          <span className="min-w-0 flex-1">
            These are the real portal pages, shown for {SAMPLE_COMPANY.name}, a fictional Seed-stage logistics software company raising{" "}
            {SAMPLE_COMPANY.raise}. Investors and numbers are made up.
          </span>
        </p>
        <Link prefetch={false} href={SOW_HREF} className="text-body-sm text-[#5E3F0E] underline underline-offset-2">
          Back to My Statement of Work
        </Link>
      </div>
      {/* One row of five from a laptop up, menu open or not: equal columns, short labels. */}
      <nav aria-label="Sample pages" className="mt-md grid grid-cols-2 gap-xs sm:grid-cols-3 lg:grid-cols-5">
        {TOUR_PAGES.map((entry) => {
          const on = entry.id === page.id;
          return (
            <Link
              prefetch={false}
              key={entry.id}
              href={tourHref(entry.id)}
              aria-current={on ? "page" : undefined}
              className={`flex min-h-[44px] min-w-0 flex-col justify-center rounded-md border px-sm py-xs no-underline transition-colors duration-hover ${
                on ? "border-[#5E3F0E] bg-[#5E3F0E] text-white" : "border-[#E0C48F] bg-surface text-[#5E3F0E] hover:bg-[#F6E7C8]"
              }`}
            >
              <span className={`truncate text-label uppercase tracking-label ${on ? "text-white/70" : "text-[#8A6A33]"}`}>{entry.phase}</span>
              <span className="text-body-sm leading-snug">{entry.title}</span>
            </Link>
          );
        })}
      </nav>
      <p className="mt-md max-w-prose text-body-sm">{page.line}</p>
    </section>
  );
}

function TourFooter({ page }: { page: TourPage }) {
  const { previous, next } = tourNeighbours(page.id);
  return (
    <nav aria-label="Sample pages, back and next" className={`mt-xl flex flex-wrap items-center justify-between gap-md rounded-card border px-lg py-md ${amber}`}>
      {previous ? (
        <Link prefetch={false} href={tourHref(previous.id)} className={amberButton}>
          Back
        </Link>
      ) : (
        <span />
      )}
      {next ? (
        <Link prefetch={false} href={tourHref(next.id)} className={amberButton}>
          Next: {next.title}
        </Link>
      ) : (
        <Link prefetch={false} href={SOW_HREF} className={amberButton}>
          Review My Statement of Work
        </Link>
      )}
    </nav>
  );
}

function NarrativePage({ sample }: { sample: Sample }) {
  const { item, row } = sampleSetup("framing", sample.now);
  return (
    <>
      <PageHeader
        title="Outreach Narrative"
        description="How Rupert will present your company to investors. With it, his feedback on your materials."
      />
      <ReviewStatus item={item} row={row} clientTitle={narrativeBanner(sample.narrative)} />
      <NarrativeView
        narrative={sample.narrative}
        fileLinks={{}}
        feedback={null}
        actions={<NarrativeReview version={row.version} hasFeedback={Boolean(sample.narrative.feedback)} readOnly />}
      />
    </>
  );
}

function MatchingPage({ sample }: { sample: Sample }) {
  const { row } = sampleSetup("investor_list", sample.now);
  return (
    <SummariesReview
      summaries={sample.matching.summaries}
      version={row.version}
      open
      company={SAMPLE_COMPANY.name}
      adminName={adminFirstName(DEFAULT_SIGNATURE)}
      publishedAt={row.published_at}
      readOnly
    />
  );
}

function CopyPage({ sample }: { sample: Sample }) {
  const { item, row } = sampleSetup("email_copy", sample.now);
  return (
    <>
      <PageHeader
        title="Email Copy"
        description="Your investor emails, grouped by why each fund is on your list: a short first email and one follow-up for each group. The highlighted parts, like the investor's name and the company their fund backed, are filled in for every recipient."
      />
      <ReviewStatus item={item} row={row} clientTitle="Review the emails, then confirm them or ask Rupert a question." />
      <EmailCopyReview
        copy={sample.copy.copy}
        counts={[]}
        version={row.version}
        open
        more={false}
        sentNotes={{}}
        readOnly
        coreEmails={[]}
        previewLeads={{}}
      />
    </>
  );
}

function GoLivePage({ sample }: { sample: Sample }) {
  const g = sample.goLive;
  return (
    <>
      <PageHeader
        title="Go Live"
        description="Three steps, then Rupert starts your investor emails from your own inbox, in your name. You see every reply that needs you in your Investor Inbox."
      />
      <GoLiveView
        readOnly
        campaignReady
        inbox={{ email: SAMPLE_COMPANY.inbox, healthy: true, down: false }}
        warmup={false}
        invoice={{ url: null, paidAt: g.paidAt }}
        live={null}
        gaps={[]}
        consentText={g.consentText}
        counts={g.counts}
        testSentAt={null}
        requested={null}
        plan={g.plan}
        inboxEmail={SAMPLE_COMPANY.inbox}
        company={SAMPLE_COMPANY.name}
        contactEmail={SAMPLE_COMPANY.inbox}
        contactName={SAMPLE_COMPANY.founder}
        confirmation={g.confirmation}
      />
    </>
  );
}

function LivePage({ sample, params }: { sample: Sample; params: { view?: string; range?: string; tier?: string } }) {
  const base = tourHref("live");
  const view = liveViewFrom(params.view);
  const { data, replies, upcoming, sendingNow } = sample.live;
  const day = rangeFrom({}, data.today, data.launchDay, "day");
  const summary = day
    ? daySummary({
        messages: data.messages,
        events: data.events,
        replies: data.replies.filter((r) => r.visibility === "released"),
        timeZone: data.settings.timezone,
        windowTo: data.settings.to,
        period: { from: day.from, to: day.to },
      })
    : null;
  const analyticsRange = view === "analytics" ? rangeFrom(params, data.today, data.paceStart, "30d") : null;
  return (
    // As on the real page: numbers in Inter, not the mono face.
    <div className="[&_.font-mono]:font-sans [&_.font-mono]:tabular-nums">
      <PageHeader title="Live Campaign" actions={<LiveViewToggle view={view} basePath={base} />} />
      <div className="mb-lg">
        <LiveBanner since={data.liveAt} />
      </div>
      <section aria-label="Chosen view" className="mb-lg min-w-0">
        {view === "analytics" && analyticsRange ? (
          <>
            <CampaignAnalyticsView
              data={data}
              view={clientAnalytics(data, null, { range: analyticsRange })}
              basePath={liveViewPath("analytics", base)}
              people={false}
              header={null}
            />
            <p className="mt-sm max-w-prose text-body-sm text-muted">
              Replies count once Rupert passes them on. Opens are an estimate, since some email apps block them.
            </p>
          </>
        ) : null}
        {view === "inbox" ? <InboxView replies={replies} readOnly /> : null}
        {view === "summary" ? (
          <CampaignSummaryView
            summary={campaignSummary({
              replies: replies.inbox,
              reached: investorsReached(data.events, data.settings.timezone),
              meetingFirms: data.messages.filter((m) => m.meeting_at).map((m) => m.firm_id),
              now: Date.parse(`${data.today}T20:00:00Z`),
            })}
            note={"Answer interested funds within a day: replies cool fast.\nA fund that says \"not now\" is worth a short update when your numbers move."}
            inboxHref={liveViewPath("inbox", base)}
            readOnly
          />
        ) : null}
      </section>
      {day && summary ? (
        <DaySummaryCard summary={summary} dayLabel={day.label} live={day.to === data.today && sendingNow} isToday={day.to === data.today} />
      ) : null}
      <UpcomingDaysTable days={upcoming.days} today={upcoming.today} paused={upcoming.paused} />
    </div>
  );
}

export default async function HowItWorksPage({
  searchParams,
}: {
  searchParams?: { page?: string; view?: string; range?: string; tier?: string };
}) {
  await redirectMatchOnly();
  const { client } = await getPortalShell();
  // Gone once the Statement of Work is confirmed (and for an admin not viewing as a client).
  if (!showHowItWorks(client)) redirect("/portal");

  const page = tourPageFrom(searchParams?.page);
  const sample = buildSample();

  return (
    <>
      <TourHeader page={page} />
      {page.id === "narrative" ? <NarrativePage sample={sample} /> : null}
      {page.id === "matching" ? <MatchingPage sample={sample} /> : null}
      {page.id === "copy" ? <CopyPage sample={sample} /> : null}
      {page.id === "go-live" ? <GoLivePage sample={sample} /> : null}
      {page.id === "live" ? <LivePage sample={sample} params={searchParams ?? {}} /> : null}
      <TourFooter page={page} />
    </>
  );
}
