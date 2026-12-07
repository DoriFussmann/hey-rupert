import Link from "next/link";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { WarRoomGrid } from "@/app/admin/war-room/war-room-grid";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { AttentionHeadline, AttentionList, AttentionProvider } from "@/app/admin/war-room/attention";
import { currentClearedKeys } from "@/lib/outreach/war-room-cleared-server";
import { loadWarRoom } from "@/lib/outreach/war-room-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The War Room: every live campaign on one page. A row of checks per client
// (today, and the next 7 days), what needs attention, and the week ahead. It
// changes nothing in a campaign; the only thing it saves is which "Needs
// attention" lines Rupert cleared. The rules are in lib/outreach/war-room.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "War Room" };

const eastern = (at: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...options }).format(new Date(at));
const dayHead = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export default async function WarRoomPage() {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The War Room needs the service role key.</p>;
  }
  await requireAdmin();
  const supabase = createServiceClient();
  const room = await loadWarRoom(supabase);
  // Lines Rupert cleared. Ones whose condition is over are forgotten, unless something didn't load.
  const clearedKeys = await currentClearedKeys(supabase, room.attention, room.errors.length === 0 && !room.instantlyNote);
  const days = room.clients[0]?.week.map((d) => d.day) ?? [];
  const totals = days.map((_, i) => room.clients.reduce((sum, c) => sum + (c.week[i].sending ? c.week[i].firsts + c.week[i].followups : 0), 0));
  const weekTotal = totals.reduce((a, b) => a + b, 0);
  const weekNew = room.clients.reduce((sum, c) => sum + c.week.reduce((n, d) => n + d.firsts, 0), 0);

  return (
    <AttentionProvider key={room.generatedAt} items={room.attention} clearedKeys={clearedKeys} live={room.clients.length}>
      <header className="mb-lg flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-label uppercase tracking-label text-secondary">
            War Room · {eastern(room.generatedAt, { weekday: "long", month: "short", day: "numeric" })} · {eastern(room.generatedAt, { hour: "numeric", minute: "2-digit" })} ET
          </p>
          <AttentionHeadline />
        </div>
        <div className="flex gap-md">
          <Link href="/admin/readiness" prefetch={false} className="text-body-sm text-primary hover:text-primary-hover">
            Weekly Readiness
          </Link>
          <Link href="/admin/war-room" prefetch={false} className="text-body-sm text-primary hover:text-primary-hover">
            Refresh
          </Link>
        </div>
      </header>

      {room.instantlyNote ? (
        <p role="status" className="mb-md rounded-card border border-warning/40 bg-surface px-lg py-sm text-body-sm text-[#7A4E10]">
          {room.instantlyNote}
        </p>
      ) : null}

      <WarRoomGrid clients={room.clients} />

      <section aria-label="Launching next" className="mt-lg overflow-x-auto rounded-card border border-border bg-surface">
        <div className="px-md pb-xs pt-md">
          <h2 className="text-h4">
            Launching Next <span className="text-secondary">({room.launching.length})</span>
          </h2>
        </div>
        {room.launching.length === 0 ? (
          <p className="px-md pb-md text-body-sm text-secondary">No client is at the Go Live step. A client appears here once they confirm their email copy, and moves up to the live table at Go Live.</p>
        ) : (
          <table className="w-full min-w-[900px] border-collapse text-left text-body-sm">
            <thead>
              <tr className="whitespace-nowrap text-label uppercase tracking-label text-secondary">
                <th scope="col" className="px-md py-sm font-medium">Client</th>
                {room.launching[0].gates.map((g) => (
                  <th key={g.label} scope="col" className="px-xs py-sm text-center font-medium">{g.label}</th>
                ))}
                <th scope="col" className="px-md py-sm font-medium">What Is Holding It</th>
              </tr>
            </thead>
            <tbody>
              {room.launching.map((c) => (
                <tr key={c.id}>
                  <td className="whitespace-nowrap border-t border-border px-md py-sm">
                    <Link href={c.href} className="font-medium text-primary hover:text-primary-hover">{c.company}</Link>
                  </td>
                  {c.gates.map((g) => (
                    <td key={g.label} className="border-t border-border px-xs py-sm text-center" title={g.cell.detail}>
                      <span className="inline-flex"><StateIcon state={g.cell.state} /></span>
                    </td>
                  ))}
                  <td className="border-t border-border px-md py-sm text-[13px]">{c.holding}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="mt-lg flex flex-wrap items-start gap-md">
        <AttentionList />

        <section aria-label="Week ahead" className="min-w-0 flex-[2_1_640px] rounded-card border border-border bg-surface p-md">
          <div className="flex flex-wrap items-baseline justify-between gap-sm">
            <h2 className="text-h4">Week Ahead</h2>
            <p className="text-[12px] text-secondary">
              {weekTotal} emails planned: {weekNew} new investors, {weekTotal - weekNew} follow-ups. An estimate: replies stop follow-ups.
            </p>
          </div>
          {room.clients.length === 0 ? (
            <p className="mt-sm text-body-sm text-secondary">No campaign is live.</p>
          ) : (
            <div className="mt-sm overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-left text-body-sm">
                <thead>
                  <tr className="whitespace-nowrap text-label uppercase tracking-label text-secondary">
                    <th scope="col" className="py-xs pr-sm font-medium">Client</th>
                    {days.map((day, i) => (
                      <th key={day} scope="col" className="px-[3px] py-xs text-center font-medium">
                        {dayHead(day)}
                        {i === 0 ? " · today" : ""}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {room.clients.map((c) => (
                    <tr key={c.id}>
                      <th scope="row" className="whitespace-nowrap py-[3px] pr-sm text-left font-medium text-heading">{c.company}</th>
                      {c.week.map((d) => {
                        const total = d.firsts + d.followups;
                        const tone = !d.sending ? "bg-background text-secondary" : d.followups > d.firsts ? "bg-[#DFE5F0] text-[#34466B]" : total === 0 ? "bg-warning/15 text-[#7A4E10]" : "bg-primary-tint text-[#2F5A3F]";
                        return (
                          <td key={d.day} className="p-[3px]">
                            <div className={`min-h-[52px] rounded-md px-sm py-xs ${tone}`}>
                              {d.sending ? (
                                <>
                                  <div className="font-mono text-[14px]">
                                    {total}
                                    <span className="text-[11px]"> / {d.cap}</span>
                                  </div>
                                  <div className="text-[11px] leading-tight">
                                    {d.firsts} new · {d.followups} f/u
                                  </div>
                                </>
                              ) : (
                                <div className="text-[11px] leading-tight">{d.holiday ?? (d.before ? "Not started" : "Weekend")}</div>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  <tr>
                    <th scope="row" className="border-t border-border py-sm pr-sm text-left text-label font-medium uppercase tracking-label text-secondary">All Clients</th>
                    {totals.map((t, i) => (
                      <td key={days[i]} className="border-t border-border px-sm py-sm font-mono text-[13px] text-heading">{room.clients[0].week[i].sending ? t : "–"}</td>
                    ))}
                  </tr>
                </tbody>
              </table>
              <p className="mt-xs flex flex-wrap gap-md text-[12px] text-secondary">
                <span className="inline-flex items-center gap-xs"><span className="inline-block h-[12px] w-[12px] rounded-sm bg-primary-tint" />Mostly new investors</span>
                <span className="inline-flex items-center gap-xs"><span className="inline-block h-[12px] w-[12px] rounded-sm bg-[#DFE5F0]" />Mostly follow-ups</span>
                <span>Each cell: emails planned / the day&apos;s cap.</span>
              </p>
            </div>
          )}
        </section>
      </div>

      <section aria-label="Machinery" className="mt-lg flex flex-wrap gap-x-lg gap-y-xs text-[12px] text-secondary">
        {room.jobs.map((j) => (
          <span key={j.label} className="inline-flex items-center gap-xs" title={j.cell.detail}>
            <StateIcon state={j.cell.state} size={14} />
            {j.label}: {j.at ? eastern(j.at, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "no run recorded"}
          </span>
        ))}
        <span>Last Instantly event: {room.lastEventAt ? eastern(room.lastEventAt, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "none"}</span>
        <span>Times are Eastern.</span>
      </section>
    </AttentionProvider>
  );
}
