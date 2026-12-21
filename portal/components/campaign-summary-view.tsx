import Link from "next/link";
import { StageSelect } from "@/components/stage-select";
import { CLIENT_REPLY_STATUSES } from "@/lib/outreach/live";
import type { CampaignSummary } from "@/lib/outreach/campaign-summary";
import { pctText } from "@/lib/outreach/evening-email";

// The client's Campaign Summary tab: highlights since launch, what waits on them, the funds that
// answered with a stage they set, why funds passed, and Rupert's note. Rules in campaign-summary.ts.

const card = "rounded-card border border-border bg-surface";
const stageLabel = (value: string) => CLIENT_REPLY_STATUSES.find((s) => s.value === value)?.label ?? value;
const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
const days = (n: number) => (n === 0 ? "today" : `${n} day${n === 1 ? "" : "s"}`);

function Stat({ label, value, extra, sub }: { label: string; value: string; extra?: string; sub: string }) {
  return (
    <div className={`${card} px-lg py-md`}>
      <p className="text-body-sm text-muted">{label}</p>
      <p className="mt-xs text-h2 font-semibold text-heading">
        {value}
        {extra ? <span className="ml-xs text-body font-medium text-success">{extra}</span> : null}
      </p>
      <p className="mt-[2px] text-body-sm text-muted">{sub}</p>
    </div>
  );
}

export function CampaignSummaryView({
  summary,
  note,
  inboxHref,
  readOnly,
}: {
  summary: CampaignSummary;
  /** Rupert's "Worth Knowing" note: one point per line. */
  note: string | null;
  inboxHref: string;
  readOnly?: boolean;
}) {
  const s = summary;
  const points = (note ?? "").split("\n").map((l) => l.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);
  const waiting = s.todo.length;
  return (
    <div className="flex flex-col gap-lg">
      <section aria-labelledby="since-launch" className="flex flex-col gap-sm">
        <h2 id="since-launch" className="text-h4">Since Launch</h2>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-sm">
          <Stat label="Investors Reached" value={s.reached.toLocaleString("en-US")} sub="first emails that arrived" />
          <Stat label="Replied" value={String(s.repliedInvestors)} extra={s.reached ? pctText(s.repliedInvestors, s.reached) : undefined} sub={`at ${s.repliedFunds} fund${s.repliedFunds === 1 ? "" : "s"}`} />
          <Stat label="Want to Hear More" value={String(s.interested.length)} sub={s.interested.length ? s.interested.join(", ") : "none yet"} />
          <Stat label="Meetings" value={String(s.meetings)} sub="set a fund to Meeting below" />
        </div>
        <p className="max-w-prose text-body-sm text-secondary">
          {s.repliedFunds
            ? `${s.repliedFunds} fund${s.repliedFunds === 1 ? " has" : "s have"} answered and ${s.interested.length} want${s.interested.length === 1 ? "s" : ""} to hear more.${waiting ? ` ${waiting} ${waiting === 1 ? "is" : "are"} waiting on you.` : " None is waiting on you."}`
            : "No replies yet. They usually start within the first week of sending."}
        </p>
      </section>

      <section aria-labelledby="next-steps" className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-baseline gap-sm px-lg pb-sm pt-md">
          <h2 id="next-steps" className="text-h4">Your Next Steps</h2>
          <span className="text-body-sm text-muted">{waiting ? `${waiting} waiting on you, oldest first` : "Nothing waiting on you."}</span>
        </div>
        {s.todo.map((t) => (
          <div key={t.replyId} className="flex flex-wrap items-center gap-x-lg gap-y-sm border-t border-border px-lg py-md">
            <div className="min-w-0 flex-[999_1_420px]">
              <p className="text-body font-semibold text-heading">
                {t.fund} <span className="font-normal text-muted">· {t.investor}</span>
              </p>
              <p className="mt-[2px] text-body-sm text-secondary">{t.next || t.said}</p>
            </div>
            <div className="flex flex-none items-center gap-sm">
              <span className={`whitespace-nowrap text-body-sm ${t.waiting != null && t.waiting >= 3 ? "text-error" : "text-muted"}`}>
                {days(t.waiting ?? 0)}
                {t.unread ? " · not opened" : ""}
              </span>
              <Link prefetch={false} href={inboxHref} className="inline-flex min-h-[40px] items-center rounded-md bg-primary px-md text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover">
                Open Reply
              </Link>
            </div>
          </div>
        ))}
      </section>

      <section aria-labelledby="fund-tracker" className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-baseline justify-between gap-sm px-lg pb-sm pt-md">
          <div className="flex flex-wrap items-baseline gap-sm">
            <h2 id="fund-tracker" className="text-h4">Fund Tracker</h2>
            <span className="text-body-sm text-muted">Every fund that answered. Move each one along as it progresses.</span>
          </div>
          <span className="text-[12px] text-muted">Only you and Rupert see this.</span>
        </div>
        <div className="flex flex-wrap gap-xs px-lg pb-md">
          {s.funnel.map((f) => (
            <div key={f.status} className={`min-w-[110px] flex-1 rounded-md border border-border px-sm py-xs ${f.status === "new" && f.count ? "bg-[#FBF3E2]" : "bg-surface"}`}>
              <p className="text-[12px] text-muted">{stageLabel(f.status)}</p>
              <p className="text-h4 font-semibold text-heading">{f.count}</p>
            </div>
          ))}
        </div>
        {s.active.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-body-sm">
              <thead>
                <tr className="bg-background text-label uppercase tracking-label text-muted">
                  <th scope="col" className="px-lg py-xs font-medium">Fund</th>
                  <th scope="col" className="px-sm py-xs font-medium">What They Said</th>
                  <th scope="col" className="px-sm py-xs font-medium">Stage</th>
                  <th scope="col" className="px-lg py-xs font-medium">Your Next Step</th>
                </tr>
              </thead>
              <tbody>
                {s.active.map((t) => (
                  <tr key={t.replyId} className="border-t border-border align-top">
                    <td className="whitespace-nowrap px-lg py-sm">
                      <span className="font-semibold text-heading">{t.fund}</span>
                      <br />
                      <span className="text-[12px] text-muted">
                        {t.investor} · {SHORT.format(new Date(t.day))}
                      </span>
                    </td>
                    <td className="max-w-[340px] px-sm py-sm text-secondary">{t.said || "–"}</td>
                    <td className="px-sm py-sm">
                      <StageSelect replyId={t.replyId} fund={t.fund} status={t.status} readOnly={readOnly} />
                    </td>
                    <td className="px-lg py-sm text-heading">
                      {t.next || "–"}
                      {t.waiting != null ? (
                        <>
                          <br />
                          <span className="text-[12px] text-muted">
                            {t.unread ? "Not opened yet" : `Waiting ${days(t.waiting)}`}
                          </span>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="border-t border-border px-lg py-md text-body-sm text-muted">No fund in play yet.</p>
        )}
        {s.passed.length ? (
          <details className="border-t border-border">
            <summary className="cursor-pointer px-lg py-sm text-body-sm text-secondary">
              Passed ({s.passed.length}): {s.passed.map((p) => p.fund).join(", ")}
            </summary>
            <p className="px-lg pb-md text-body-sm text-muted">Their own words are under Why Funds Passed. To bring one back, set its stage in the Investor Inbox.</p>
          </details>
        ) : null}
      </section>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-sm">
        <section aria-labelledby="why-passed" className={`${card} px-lg py-md`}>
          <h2 id="why-passed" className="text-h4">Why Funds Passed</h2>
          <p className="mt-[2px] text-body-sm text-muted">{s.passed.length ? `${s.passed.length} so far, in their own words.` : "No fund has passed yet."}</p>
          <ul className="mt-sm">
            {s.passed.map((p) => (
              <li key={p.fund} className="border-t border-border py-xs text-body-sm">
                <span className="font-medium text-heading">{p.fund}</span>
                {p.notNow ? <span className="text-muted"> · not now</span> : null}
                <span className="text-secondary">{p.said ? `: “${p.said}”` : ": marked Passed by you"}</span>
              </li>
            ))}
          </ul>
        </section>
        {points.length ? (
          <section aria-labelledby="worth-knowing" className={`${card} px-lg py-md`}>
            <h2 id="worth-knowing" className="text-h4">Worth Knowing</h2>
            <p className="mt-[2px] text-body-sm text-muted">Rupert&apos;s read on your campaign.</p>
            <ul className="mt-sm list-disc space-y-xs pl-md text-body-sm text-heading">
              {points.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
