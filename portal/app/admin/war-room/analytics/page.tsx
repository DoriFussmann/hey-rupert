import Link from "next/link";
import { CampaignAnalyticsView } from "@/components/campaign-analytics-view";
import { CARD, H2, NOTE, ROW, TABLE, TD, TD_NUM, TH, TH_NUM, THEAD_ROW, chip } from "@/app/admin/war-room/ui";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { percent } from "@/lib/outreach/analytics";
import { clientAnalytics, loadCampaignData } from "@/lib/outreach/analytics-server";
import { rangeFrom } from "@/lib/outreach/day-summary";
import { BOUNCE_PROBLEM, BOUNCE_WATCH, MIN_SENDS_FOR_RATES } from "@/lib/outreach/war-room";
import { HUB_RANGES, bounceRate, hubRange } from "@/lib/outreach/war-room-analytics";
import { liveClients, loadHubAnalytics } from "@/lib/outreach/war-room-analytics-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The War Room's Analytics tab. All Clients: one row of campaign numbers per live client, and their
// total. One client (?client=): that client's Campaign Analytics, as on their own page.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "War Room · Analytics" };

const BASE = "/admin/war-room/analytics";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shortDay = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** Bounce against the War Room's lines (3% watch, 5% problem), judged only from 30 sent. */
function bounceTone(sent: number, rate: number | null) {
  if (rate == null || sent < MIN_SENDS_FOR_RATES) return "";
  if (rate >= BOUNCE_PROBLEM) return "!text-error";
  if (rate >= BOUNCE_WATCH) return "!text-[#7A4E10]";
  return "";
}

function ClientChips({ clients, current }: { clients: { id: string; company: string }[]; current: string | null }) {
  return (
    <nav aria-label="Client" className="mb-md flex flex-wrap gap-xs">
      <Link href={BASE} prefetch={false} className={chip(!current)}>
        All Clients
      </Link>
      {clients.map((c) => (
        <Link key={c.id} href={`${BASE}?client=${c.id}`} prefetch={false} className={chip(current === c.id)}>
          {c.company}
        </Link>
      ))}
    </nav>
  );
}

export default async function WarRoomAnalyticsPage({ searchParams }: { searchParams: { range?: string; client?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className={`${CARD} px-lg py-lg text-body-sm text-secondary`}>Analytics needs the service role key.</p>;
  }
  await requireAdmin();
  const supabase = createServiceClient();
  const clientId = searchParams.client && UUID.test(searchParams.client) ? searchParams.client : null;

  if (clientId) {
    const [clients, loaded] = await Promise.all([liveClients(supabase), loadCampaignData(supabase, clientId)]);
    const chips = <ClientChips clients={clients} current={clientId} />;
    const data = loaded.ok ? loaded.value : null;
    if (!data) {
      return (
        <>
          {chips}
          <p className={`${CARD} px-lg py-md text-body-sm text-secondary`}>{!loaded.ok ? `Analytics couldn't load: ${loaded.error}` : "Analytics start once the campaign is live."}</p>
        </>
      );
    }
    const range = rangeFrom(searchParams ?? {}, data.today, data.launchDay, "30d");
    return <CampaignAnalyticsView data={data} view={clientAnalytics(data, null, { allReplies: true, people: true, range })} basePath={`${BASE}?client=${clientId}`} people header={chips} />;
  }

  const range = hubRange(searchParams.range);
  const hub = await loadHubAnalytics(supabase, range);
  const label = HUB_RANGES.find((r) => r.value === range)?.label ?? "";
  const rows = [...hub.clients.map((c) => ({ key: c.id, id: c.id as string | null, launchDay: c.launchDay as string | null, waiting: c.waiting, row: c.row })), ...(hub.clients.length > 1 ? [{ key: "total", id: null, launchDay: null, waiting: hub.clients.reduce((n, c) => n + c.waiting, 0), row: hub.total }] : [])];

  return (
    <>
      <ClientChips clients={hub.live} current={null} />
      {hub.errors.map((e) => (
        <p key={e} role="alert" className="mb-sm rounded-card border border-error/30 bg-surface px-md py-sm text-[13px] text-error">
          Couldn&apos;t load: {e}
        </p>
      ))}
      <section aria-label="All clients" className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-md py-[10px]">
          <h2 className={H2}>
            All Clients <span className="ml-xs font-normal text-secondary">{label}</span>
          </h2>
          <nav aria-label="Period" className="flex flex-wrap gap-xs">
            {HUB_RANGES.map((r) => (
              <Link key={r.value} href={r.value === "30d" ? BASE : `${BASE}?range=${r.value}`} prefetch={false} className={chip(range === r.value)}>
                {r.label}
              </Link>
            ))}
          </nav>
        </div>
        {hub.clients.length === 0 ? (
          <p className="px-md py-md text-[13px] text-secondary">{hub.errors.length ? "Nothing could be loaded." : "No campaign is live."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[820px]`}>
              <thead>
                <tr className={THEAD_ROW}>
                  <th scope="col" className={TH}>Client</th>
                  <th scope="col" className={TH_NUM}>Sent</th>
                  <th scope="col" className={TH_NUM}>Delivered</th>
                  <th scope="col" className={TH_NUM}>Bounced</th>
                  <th scope="col" className={TH_NUM}>Opened</th>
                  <th scope="col" className={TH_NUM}>Replies</th>
                  <th scope="col" className={TH_NUM}>Waiting for You</th>
                  <th scope="col" className={TH_NUM}>Meetings</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ key, id, launchDay, waiting, row }) => {
                  const total = id === null;
                  const bounce = bounceRate(row);
                  return (
                    <tr key={key} className={total ? "border-t-2 border-border bg-background/60 font-medium" : ROW}>
                      <th scope="row" className={`${TD} whitespace-nowrap text-left font-medium`}>
                        {id ? (
                          <Link href={`${BASE}?client=${id}`} prefetch={false} className="text-heading hover:text-primary">
                            {row.name}
                          </Link>
                        ) : (
                          <span className="text-heading">{row.name}</span>
                        )}
                        {launchDay ? <span className={`ml-sm font-normal ${NOTE}`}>Live {shortDay(launchDay)}</span> : null}
                      </th>
                      <td className={TD_NUM}>{row.sent}</td>
                      <td className={TD_NUM}>
                        {percent(row.sent ? row.delivered / row.sent : null)}
                        <span className="ml-xs text-secondary">{row.delivered}</span>
                      </td>
                      <td className={`${TD_NUM} ${bounceTone(row.sent, bounce)}`}>
                        {percent(bounce)}
                        <span className="ml-xs text-secondary">{row.bounced}</span>
                      </td>
                      <td className={TD_NUM}>
                        {percent(row.openRate)}
                        <span className="ml-xs text-secondary">{row.opened}</span>
                      </td>
                      <td className={TD_NUM}>
                        {row.replies}
                        <span className="ml-xs text-secondary">{percent(row.replyRate)}</span>
                      </td>
                      <td className={TD_NUM}>
                        {waiting > 0 && id ? (
                          <Link href={`/admin/war-room/replies?client=${id}`} prefetch={false} className="text-primary hover:text-primary-hover">
                            {waiting}
                          </Link>
                        ) : (
                          <span className={waiting ? "" : "text-secondary"}>{waiting || "–"}</span>
                        )}
                      </td>
                      <td className={TD_NUM}>{row.meetings || <span className="text-secondary">–</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className={`border-t border-border px-md py-sm ${NOTE}`}>
          Rates are of delivered emails (bounced is of sent). Replies count every investor reply, passed to the client or not; automatic replies are left out. Pick a client for the full view.
        </p>
      </section>
    </>
  );
}
