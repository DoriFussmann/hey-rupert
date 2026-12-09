import Link from "next/link";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { WarRoomGrid } from "@/app/admin/war-room/war-room-grid";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { CARD, CARD_HEAD, COUNT, H2, NOTE, ROW, TABLE, THEAD_ROW } from "@/app/admin/war-room/ui";
import { countUnreadNotifications } from "@/app/admin/actions";
import { listClients } from "@/lib/data";
import { countWaitingOnUs } from "@/lib/desk-server";
import { nextTurn } from "@/lib/progress";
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
  const [room, deskCount, unread, allClients, pendingReplies] = await Promise.all([
    loadWarRoom(supabase),
    countWaitingOnUs(supabase),
    countUnreadNotifications(),
    listClients(),
    supabase.from("outreach_replies").select("id", { count: "exact", head: true }).eq("visibility", "pending"),
  ]);
  // Everything that waits on Rupert across the admin, each with its page.
  const waiting = [
    { label: "Replies to Review", count: pendingReplies.error ? 0 : (pendingReplies.count ?? 0), href: "/admin/war-room/replies" },
    { label: "Desk Items on You", count: deskCount, href: "/admin/desk" },
    { label: "Clients on Your Turn", count: allClients.filter((c) => !c.archived_at && nextTurn(c).owner === "admin").length, href: "/admin" },
    { label: "Unread Notifications", count: unread, href: "/admin/notifications" },
  ];
  // Lines Rupert cleared. Ones whose condition is over are forgotten, unless something didn't load.
  const clearedKeys = await currentClearedKeys(supabase, room.attention, room.errors.length === 0 && !room.instantlyNote);
  const days = room.clients[0]?.week.map((d) => d.day) ?? [];
  const totals = days.map((_, i) => room.clients.reduce((sum, c) => sum + (c.week[i].sending ? c.week[i].firsts + c.week[i].followups : 0), 0));
  const weekTotal = totals.reduce((a, b) => a + b, 0);
  const weekNew = room.clients.reduce((sum, c) => sum + c.week.reduce((n, d) => n + d.firsts, 0), 0);

  return (
    <AttentionProvider key={room.generatedAt} items={room.attention} clearedKeys={clearedKeys} live={room.clients.length}>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
            {eastern(room.generatedAt, { weekday: "long", month: "short", day: "numeric" })} · {eastern(room.generatedAt, { hour: "numeric", minute: "2-digit" })} ET
          </p>
          <AttentionHeadline />
        </div>
        <Link href="/admin/war-room" prefetch={false} className="text-[12px] text-primary hover:text-primary-hover">
          Refresh
        </Link>
      </header>

      <section aria-label="Waiting on you" className="mb-md grid grid-cols-2 gap-sm md:grid-cols-4">
        {waiting.map((w) => (
          <Link
            key={w.label}
            href={w.href}
            prefetch={false}
            className={`flex items-baseline gap-sm rounded-card border px-md py-[9px] transition-colors duration-hover hover:border-primary/40 ${w.count > 0 ? "border-border bg-surface" : "border-border bg-background/60"}`}
          >
            <span className={`font-mono text-[18px] leading-none tabular-nums ${w.count > 0 ? "text-heading" : "text-secondary"}`}>{w.count}</span>
            <span className={`text-[12px] leading-tight ${w.count > 0 ? "text-[#2D2D2D]" : "text-secondary"}`}>{w.label}</span>
          </Link>
        ))}
      </section>

      {room.instantlyNote ? (
        <p role="status" className="mb-md rounded-card border border-warning/40 bg-surface px-md py-sm text-[13px] text-[#7A4E10]">
          {room.instantlyNote}
        </p>
      ) : null}

      <WarRoomGrid clients={room.clients} />

      <section aria-label="Launching next" className={`mt-md ${CARD}`}>
        <div className={CARD_HEAD}>
          <h2 className={H2}>
            Launching Next<span className={COUNT}>{room.launching.length}</span>
          </h2>
        </div>
        {room.launching.length === 0 ? (
          <p className={`px-md py-sm ${NOTE}`}>No client is at the Go Live step. A client appears here once they confirm their email copy, and moves up to the live table at Go Live.</p>
        ) : (
          <div className="overflow-x-auto">
          <table className={`${TABLE} min-w-[860px]`}>
            <thead>
              <tr className={THEAD_ROW}>
                <th scope="col" className="px-md py-[6px] font-medium">Client</th>
                {room.launching[0].gates.map((g) => (
                  <th key={g.label} scope="col" className="px-xs py-[6px] text-center font-medium">{g.label}</th>
                ))}
                <th scope="col" className="px-md py-[6px] font-medium">What Is Holding It</th>
              </tr>
            </thead>
            <tbody>
              {room.launching.map((c) => (
                <tr key={c.id} className={ROW}>
                  <td className="whitespace-nowrap px-md py-[6px]">
                    <Link prefetch={false} href={c.href} className="font-medium text-heading hover:text-primary">{c.company}</Link>
                  </td>
                  {c.gates.map((g) => (
                    <td key={g.label} className="px-xs py-[6px] text-center" title={g.cell.detail}>
                      <span className="inline-flex"><StateIcon state={g.cell.state} size={16} /></span>
                    </td>
                  ))}
                  <td className="px-md py-[6px] text-[12px] text-[#2D2D2D]">{c.holding}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>

      <div className="mt-md flex flex-wrap items-start gap-md">
        <AttentionList />

        <section aria-label="Week ahead" className={`min-w-0 flex-[2_1_600px] ${CARD}`}>
          <div className={CARD_HEAD}>
            <h2 className={H2}>Week Ahead</h2>
            <p className="text-[11px] text-secondary">
              {weekTotal} emails planned: {weekNew} new investors, {weekTotal - weekNew} follow-ups. An estimate: replies stop follow-ups.
            </p>
          </div>
          {room.clients.length === 0 ? (
            <p className={`px-md py-sm ${NOTE}`}>No campaign is live.</p>
          ) : (
            <div className="overflow-x-auto px-md py-sm">
              <table className="w-full min-w-[580px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="whitespace-nowrap text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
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
                          <td key={d.day} className="p-[2px]">
                            <div className={`min-h-[40px] rounded-md px-sm py-[3px] ${tone}`}>
                              {d.sending ? (
                                <>
                                  <div className="font-mono text-[13px] leading-tight">
                                    {total}
                                    <span className="text-[10px]"> / {d.cap}</span>
                                  </div>
                                  <div className="text-[10px] leading-tight">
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
                    <th scope="row" className="border-t border-border py-[6px] pr-sm text-left text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">All Clients</th>
                    {totals.map((t, i) => (
                      <td key={days[i]} className="border-t border-border px-sm py-[6px] font-mono text-[12px] text-heading">{room.clients[0].week[i].sending ? t : "–"}</td>
                    ))}
                  </tr>
                </tbody>
              </table>
              <p className="mt-xs flex flex-wrap gap-md text-[11px] text-secondary">
                <span className="inline-flex items-center gap-xs"><span className="inline-block h-[10px] w-[10px] rounded-sm bg-primary-tint" />Mostly new investors</span>
                <span className="inline-flex items-center gap-xs"><span className="inline-block h-[10px] w-[10px] rounded-sm bg-[#DFE5F0]" />Mostly follow-ups</span>
                <span>Each cell: emails planned / the day&apos;s cap.</span>
              </p>
            </div>
          )}
        </section>
      </div>

      <section aria-label="Machinery" className="mt-md flex flex-wrap gap-x-lg gap-y-xs text-[11px] text-secondary">
        {room.jobs.map((j) => (
          <span key={j.label} className="inline-flex items-center gap-xs" title={j.cell.detail}>
            <StateIcon state={j.cell.state} size={12} />
            {j.label}: {j.at ? eastern(j.at, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "no run recorded"}
          </span>
        ))}
        <span>Last Instantly event: {room.lastEventAt ? eastern(room.lastEventAt, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "none"}</span>
        <span>Times are Eastern.</span>
      </section>
    </AttentionProvider>
  );
}
