import Link from "next/link";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { CARD, CARD_HEAD, COUNT, H2, NOTE, ROW, TABLE, TD, THEAD_ROW, TH } from "@/app/admin/war-room/ui";
import { SoftLaunchControls } from "@/app/admin/war-room/soft-launch/soft-launch-controls";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { dayText, goLiveEffect, releaseWait, resultsLines, summaryEffect, type Recommendation } from "@/lib/outreach/soft-launch";
import { loadSoftLaunch, type SoftLaunchRow } from "@/lib/outreach/soft-launch-server";
import type { CellState } from "@/lib/outreach/war-room";
import { createServiceClient } from "@/lib/supabase/admin";

// The Soft Launch gate (CEO, 2026-12-10): every live client in its first 10 sending days, or past them
// and awaiting a decision. The day, the gate's checks, the results, a recommendation, and Rupert's one
// action, "Release summary + Go Live" (CEO, 2026-12-11): Go Live at 30 a day and the client's summary
// email, previewed before confirming. Test Pilot clients are
// listed (marked) so Go Live can be approved for them; they never get a Soft Launch email. Without Go Live the
// campaign stays at 15. Rules in lib/outreach/soft-launch.ts; loading and approvals in soft-launch-server.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "Soft Launch" };

const REC_STATE: Record<Recommendation["kind"], CellState> = { go_live: "ok", go_live_with_note: "watch", hold: "problem" };

function dayLine(r: SoftLaunchRow) {
  const p = r.progress;
  if (p.today === 0) return `Starts ${dayText(r.start)}`;
  if (p.inSoftLaunch) return `Day ${Math.max(1, p.today)} of ${p.days}${p.completed < p.today ? " · sending today" : ""}`;
  if (r.live) return `Live since ${dayText(r.fullPaceFrom!)}`;
  return `Soft Launch over · day ${p.today} · ${r.softPace} a day until Go Live`;
}

function Client({ r, emailEnabled, tableReady }: { r: SoftLaunchRow; emailEnabled: boolean; tableReady: boolean }) {
  return (
    <section className={`${CARD} mb-md`}>
      <div className={CARD_HEAD}>
        <h2 className={H2}>
          <Link prefetch={false} href={r.href} className="hover:underline">
            {r.company}
          </Link>
          {r.testPilot ? <span className="ml-xs rounded-full border border-border px-[8px] py-[1px] text-[11px] font-normal text-secondary">Test Pilot</span> : null}
          <span className={COUNT}>{dayLine(r)}</span>
        </h2>
        <span className="inline-flex items-center gap-xs text-[13px] font-medium text-heading" title={r.recommendation.text}>
          <StateIcon state={REC_STATE[r.recommendation.kind]} size={16} /> Recommendation: {r.recommendation.label}
        </span>
      </div>
      <div className="grid gap-md px-md py-[10px] lg:grid-cols-[3fr_2fr]">
        <div>
          <table className={TABLE}>
            <thead>
              <tr className={THEAD_ROW}>
                <th className={TH}>Check</th>
                <th className={TH}>State</th>
                <th className={TH}>Detail</th>
              </tr>
            </thead>
            <tbody>
              {r.checks.map((c) => (
                <tr key={c.id} className={ROW}>
                  <td className={TD}>{c.label}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <span className="inline-flex items-center gap-xs">
                      <StateIcon state={c.cell.state} size={14} /> {c.cell.value}
                    </span>
                  </td>
                  <td className={`${TD} text-secondary`}>{c.cell.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-sm text-[13px] text-heading">{r.recommendation.text}</p>
          <div className="mt-sm text-[13px]">
            <p className="font-medium text-heading">Results so far</p>
            <ul className="text-secondary">
              {resultsLines(r.results).map((line) => (
                <li key={line}>{line.replace(/^- /, "")}</li>
              ))}
            </ul>
          </div>
        </div>
        <SoftLaunchControls
          clientId={r.clientId}
          company={r.company}
          tableReady={tableReady}
          testPilot={r.testPilot}
          wait={r.testPilot ? null : releaseWait(r.progress)}
          goLive={{
            approved: Boolean(r.fullPaceFrom),
            effect: goLiveEffect({ approvedFrom: r.fullPaceFrom, wouldStart: r.wouldStart, settings: r.settings, today: r.today }),
            undo: r.goLiveUndo.ok ? null : r.goLiveUndo.why,
            by: r.review.goLiveApprovedBy,
            continuingSent: Boolean(r.review.clientEmailSentAt) && r.review.clientEmailVariant === "continuing",
            from: r.fullPaceFrom ?? r.wouldStart,
          }}
          summary={{
            approved: Boolean(r.review.summaryApprovedAt),
            sent: Boolean(r.review.clientEmailSentAt),
            effect: summaryEffect({ review: r.review, progress: r.progress, enabled: emailEnabled, paused: r.paused, testPilot: r.testPilot }),
            undoable: r.summaryUndo,
            by: r.review.summaryApprovedBy,
            note: r.review.note,
          }}
        />
      </div>
    </section>
  );
}

export default async function SoftLaunchPage() {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The Soft Launch needs the service role key.</p>;
  }
  await requireAdmin();
  const page = await loadSoftLaunch(createServiceClient());
  return (
    <>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">The first 10 Send Days at 15 a day, then a decision</p>
          <h1>{page.rows.length === 0 ? "No client in its Soft Launch" : `${page.rows.length} ${page.rows.length === 1 ? "client" : "clients"} in the Soft Launch or awaiting a decision`}</h1>
        </div>
        <Link href="/admin/war-room/soft-launch" prefetch={false} className="text-[13px] text-secondary underline-offset-2 hover:text-heading hover:underline">
          Refresh
        </Link>
      </header>
      {page.tableError ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          {page.tableError} Until then nothing can be approved, every client stays at 15 a day after its Soft Launch, and no Soft Launch email is sent.
        </p>
      ) : null}
      {page.errors.length ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          Couldn&apos;t load: {page.errors.join("; ")}
        </p>
      ) : null}
      <p className={`mb-md ${NOTE}`}>
        Rupert gets the gate&apos;s email once Send Day 10&apos;s sending is done. One action, Release summary + Go Live, previews the client&apos;s email and then does both. Without it the campaign stays at 15 a day and the client gets no email: there is no deadline and nothing automatic. Test Pilot clients get Go Live only. The client&apos;s email is{" "}
        {page.emailEnabled ? "on" : "off (Forms → Emails, Soft Launch Summary)"}.
      </p>
      {page.rows.map((r) => (
        <Client key={r.clientId} r={r} emailEnabled={page.emailEnabled} tableReady={!page.tableError} />
      ))}
    </>
  );
}
