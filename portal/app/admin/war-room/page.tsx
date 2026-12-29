import { speedLog } from "@/lib/speed-log";
import Link from "next/link";
import { AttentionHeadline, AttentionProvider, NeedsYou, Watching, type Waiting } from "@/app/admin/war-room/attention";
import { readiness } from "@/app/admin/war-room/next-day";
import { PlanNote } from "@/app/admin/war-room/plan-note";
import { SummaryNote } from "@/app/admin/war-room/summary-note";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { CARD, CARD_HEAD, COUNT, H2, NOTE, ROW, TABLE, TD, THEAD_ROW, TH } from "@/app/admin/war-room/ui";
import { WarRoomGrid } from "@/app/admin/war-room/war-room-grid";
import { countUnreadNotifications } from "@/app/admin/actions";
import { requireAdmin } from "@/lib/auth";
import { listClients } from "@/lib/data";
import { countWaitingOnUs } from "@/lib/desk-server";
import { isServiceRoleConfigured } from "@/lib/env";
import { addDays, breakDayText } from "@/lib/outreach/live";
import type { WeekDay } from "@/lib/outreach/war-room";
import { currentClearedKeys } from "@/lib/outreach/war-room-cleared-server";
import { loadWarRoom, type WarRoomClient } from "@/lib/outreach/war-room-server";
import { nextTurn } from "@/lib/progress";
import { inAgreements } from "@/lib/relationship";
import { createServiceClient } from "@/lib/supabase/admin";

// The War Room: where every live campaign stands, in three questions (Dec 10, 2026 redesign).
// 1. Does anything need Rupert? (Needs you; trends under Watching.)
// 2. What happens on the next sending day, and the days after?
// 3. How is each client doing?
// Every check is still behind "Show all checks". It changes nothing in a campaign; it saves only
// which lines Rupert dismissed and a client's plan note. The rules are in lib/outreach/war-room.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "War Room" };

const eastern = (at: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...options }).format(new Date(at));
const dayText = (day: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(new Date(`${day}T12:00:00Z`));
const weekday = (day: string) => dayText(day, { weekday: "short" });
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const pct = (n: number | null) => (n == null ? "–" : `${(Math.round(n * 1000) / 10).toFixed(1)}%`);

/** What a sending day holds, in words. */
function daySummary(d: Pick<WeekDay, "firsts" | "followups">) {
  const parts = [d.firsts ? `${d.firsts} new` : "", d.followups ? plural(d.followups, "follow-up") : ""].filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing to send";
}

/** The sending days after the next one (up to `n`), quiet days run together: "Tue–Wed: nothing to send". */
function laterDays(c: WarRoomClient, n = 4): string {
  const after = c.week.filter((d) => d.sending && (!c.nextDay || d.day > c.nextDay.day)).slice(0, n);
  const out: { from: string; to: string; text: string }[] = [];
  for (const d of after) {
    const text = daySummary(d);
    const last = out[out.length - 1];
    if (last && last.text === text && text === "nothing to send") last.to = d.day;
    else out.push({ from: d.day, to: d.day, text });
  }
  return out.map((g) => `${g.from === g.to ? weekday(g.from) : `${weekday(g.from)}–${weekday(g.to)}`}: ${g.text}`).join(" · ");
}

/** A week with no sending day because of a break: "On a break until Mon, Jan 4." Null: not that. */
function breakNote(c: WarRoomClient): string | null {
  const held = c.week.find((d) => d.reason === "break" && d.backDay);
  return held?.backDay ? `On a break until ${breakDayText(held.backDay)}: nothing goes out before then.` : null;
}

function bounceText(c: WarRoomClient) {
  const h = c.health;
  if (h.bounced === 0) return "None";
  const since = h.lastBounceDay ? `, none since ${dayText(h.lastBounceDay, { month: "short", day: "numeric" })}` : "";
  return `${h.bounced} · ${pct(h.sent ? h.bounced / h.sent : null)}${since}`;
}

export default async function WarRoomPage({ searchParams }: { searchParams?: { contacts?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The War Room needs the service role key.</p>;
  }
  await requireAdmin();
  const supabase = createServiceClient();
  const started = Date.now();
  const [room, deskCount, unread, allClients, pendingReplies] = await Promise.all([
    // The contacts are read without their email text when asked with ?contacts=slim (being checked
    // against the full read, 2026-12-14); `full` forces the full read once slim is the default.
    loadWarRoom(supabase, Date.now(), undefined, undefined, { slim: searchParams?.contacts === "slim" }),
    countWaitingOnUs(supabase),
    countUnreadNotifications(),
    listClients(),
    supabase.from("outreach_replies").select("id", { count: "exact", head: true }).eq("visibility", "pending"),
  ]);
  speedLog("admin/war-room", started);
  // Everything that waits on Rupert across the admin, each with its page.
  const waiting: Waiting[] = [
    { label: "Replies to review", count: pendingReplies.error ? 0 : (pendingReplies.count ?? 0), href: "/admin/war-room/replies" },
    { label: "Desk items on you", count: deskCount, href: "/admin/desk" },
    // Prospects at Agreements (a clients row, not signed and paid) are not clients: counted on their own line (lib/relationship.ts).
    { label: "Clients on your turn", count: allClients.filter((c) => !c.archived_at && !inAgreements(c) && nextTurn(c).owner === "admin").length, href: "/admin" },
    { label: "Prospects' agreements on your turn", count: allClients.filter((c) => inAgreements(c) && nextTurn(c).owner === "admin").length, href: "/admin" },
    { label: "Unread notifications", count: unread, href: "/admin/notifications" },
  ];
  // Lines Rupert dismissed. Ones whose condition is over are forgotten, unless something didn't load.
  const clearedKeys = await currentClearedKeys(supabase, room.attention, room.errors.length === 0 && !room.instantlyNote);

  // The next sending day, across clients (they share the calendar; the earliest one if not).
  const nextDays = room.clients.map((c) => c.nextDay?.day).filter((d): d is string => Boolean(d)).sort();
  const next = nextDays[0] ?? null;
  const onNext = room.clients.filter((c) => c.nextDay?.day === next);
  const nextTotal = onNext.reduce((sum, c) => sum + (c.nextDay ? c.nextDay.firsts + c.nextDay.followups : 0), 0);
  const nextLabel = next ? (next === addDays(room.today, 1) ? "Tomorrow" : dayText(next, { weekday: "long" })) : null;
  const nextHeadline = next && nextTotal > 0 ? `${nextLabel}, ${plural(nextTotal, "email")} go out across ${plural(onNext.length, "client")}.` : "";

  return (
    <AttentionProvider key={room.generatedAt} items={room.attention} clearedKeys={clearedKeys} live={room.clients.length}>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
            {eastern(room.generatedAt, { weekday: "long", month: "short", day: "numeric" })} · {eastern(room.generatedAt, { hour: "numeric", minute: "2-digit" })} ET
          </p>
          <AttentionHeadline waiting={waiting} tomorrow={nextHeadline} />
        </div>
        <Link href="/admin/war-room" prefetch={false} className="text-[12px] text-primary hover:text-primary-hover">
          Refresh
        </Link>
      </header>

      {room.instantlyNote ? (
        <p role="status" className="mb-md rounded-card border border-warning/40 bg-surface px-md py-sm text-[13px] text-[#7A4E10]">
          {room.instantlyNote}
        </p>
      ) : null}

      <div className="flex flex-wrap items-start gap-md">
        <NeedsYou waiting={waiting} />
        <Watching />
      </div>

      {room.clients.length === 0 ? (
        <p className={`mt-lg ${NOTE}`}>No campaign is live.</p>
      ) : (
        <>
          <section aria-labelledby="next-day" className="mt-lg">
            <div className="mb-sm flex flex-wrap items-baseline justify-between gap-sm">
              <h2 id="next-day" className="text-[17px] text-heading">
                {nextLabel ?? "Next Sending Day"}
                {next ? ` · ${dayText(next, { weekday: "short", month: "short", day: "numeric" })}` : ""}
              </h2>
            </div>
            <div className={`${CARD} overflow-x-auto`}>
              <table className={`${TABLE} min-w-[760px]`}>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>Client</th>
                    <th scope="col" className={TH}>Emails</th>
                    <th scope="col" className={TH}>New Investors</th>
                    <th scope="col" className={TH}>Follow-Ups</th>
                    <th scope="col" className={TH}>Ready?</th>
                  </tr>
                </thead>
                <tbody>
                  {room.clients.map((c) => {
                    const n = c.nextDay;
                    const r = readiness(c.nextDay, c.cells.running);
                    return (
                      <tr key={c.id} className={ROW}>
                        <th scope="row" className={`${TD} text-left font-medium`}>
                          <Link prefetch={false} href={c.href} className="text-heading hover:text-primary">{c.company}</Link>
                          {n && n.day !== next ? <span className={`block ${NOTE}`}>{dayText(n.day, { weekday: "short", month: "short", day: "numeric" })}</span> : null}
                        </th>
                        <td className={TD}>{n ? `${n.firsts + n.followups} of ${n.cap}` : "–"}</td>
                        <td className={TD}>{n ? n.firsts : "–"}</td>
                        <td className={TD}>{n ? n.followups : "–"}</td>
                        <td className={TD}>
                          <span className={r.ok ? "text-success" : "text-[#7A4E10]"}>{r.text}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <h3 className="mb-xs mt-md text-[13px] font-medium text-heading">The Sending Days After</h3>
            <ul className="flex flex-col gap-xs">
              {room.clients.map((c) => (
                <li key={c.id} className={`${CARD} flex flex-wrap gap-x-lg gap-y-[2px] px-md py-sm text-[13px]`}>
                  <span className="w-[140px] flex-none font-medium text-heading">{c.company}</span>
                  <span className="min-w-0 flex-[1_1_480px]">
                    <span className="text-[#2D2D2D]">{laterDays(c) || breakNote(c) || "No sending days in the rest of the week."}</span>
                    <span className="block">
                      <PlanNote clientId={c.id} company={c.company} note={c.planNote} />
                    </span>
                    <span className="block">
                      <SummaryNote clientId={c.id} company={c.company} note={c.summaryNote} />
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="health" className="mt-lg">
            <div className="mb-sm flex flex-wrap items-baseline justify-between gap-sm">
              <h2 id="health" className="text-[17px] text-heading">How Each Client Is Doing</h2>
              <span className={NOTE}>Since each client&apos;s first sending day</span>
            </div>
            <div className={`${CARD} overflow-x-auto`}>
              <table className={`${TABLE} min-w-[900px]`}>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>Client</th>
                    <th scope="col" className={TH}>Where</th>
                    <th scope="col" className={TH}>Delivered</th>
                    <th scope="col" className={TH}>Bounces</th>
                    <th scope="col" className={TH}>Opened</th>
                    <th scope="col" className={TH}>Replies</th>
                    <th scope="col" className={TH}>Meetings</th>
                  </tr>
                </thead>
                <tbody>
                  {room.clients.map((c) => {
                    const h = c.health;
                    const bounceWatch = c.cells.bounce.state === "watch" || c.cells.bounce.state === "problem";
                    return (
                      <tr key={c.id} className={ROW}>
                        <th scope="row" className={`${TD} text-left font-medium`}>
                          <Link prefetch={false} href={c.href} className="text-heading hover:text-primary">{c.company}</Link>
                        </th>
                        <td className={TD}>
                          {h.phase === "Soft Launch" ? (
                            <Link prefetch={false} href="/admin/war-room/soft-launch" className="text-primary hover:text-primary-hover">
                              Soft Launch, day {h.sendingDay}
                            </Link>
                          ) : h.phase === "Full pace" ? (
                            `Full pace, day ${h.sendingDay}`
                          ) : (
                            "Not started"
                          )}
                        </td>
                        <td className={TD}>{h.sent ? `${h.delivered} of ${h.sent} · ${pct(h.delivered / h.sent)}` : "–"}</td>
                        <td className={`${TD} ${bounceWatch ? "text-[#7A4E10]" : ""}`}>{bounceText(c)}</td>
                        <td className={TD}>{h.delivered ? `${h.opened} · ${pct(h.openRate)}` : "–"}</td>
                        <td className={TD}>{h.replies ? `${h.replies} · ${h.replyKinds}` : "None yet"}</td>
                        <td className={TD}>{h.meetings}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <details className="mt-md">
            <summary className="cursor-pointer text-[13px] text-secondary hover:text-heading">Show all checks (running, inbox, sending, copy, schedule)</summary>
            <div className="mt-sm">
              <WarRoomGrid clients={room.clients} />
            </div>
          </details>
        </>
      )}

      {room.launching.length > 0 ? (
        <section aria-label="Launching next" className={`mt-lg ${CARD}`}>
          <div className={CARD_HEAD}>
            <h2 className={H2}>
              Launching Next<span className={COUNT}>{room.launching.length}</span>
            </h2>
          </div>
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
        </section>
      ) : null}

      <section aria-label="Machinery" className="mt-lg flex flex-wrap gap-x-lg gap-y-xs text-[11px] text-secondary">
        {room.jobs.map((j) => (
          <span key={j.label} className="inline-flex items-center gap-xs" title={j.cell.detail}>
            <StateIcon state={j.cell.state} size={12} />
            {j.label}: {j.at ? eastern(j.at, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "no run recorded"}
          </span>
        ))}
        <span>Last Instantly event: {room.lastEventAt ? eastern(room.lastEventAt, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "none"}</span>
        <span>Times are Eastern.</span>
        <Link prefetch={false} href="/admin/war-room/soft-launch" className="hover:text-heading">Soft Launch</Link>
        <Link prefetch={false} href="/admin/war-room/timeline" className="hover:text-heading">Timeline</Link>
      </section>
    </AttentionProvider>
  );
}
