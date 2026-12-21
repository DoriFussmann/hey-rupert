"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { saveSendDaysAction } from "@/app/admin/war-room/actions";
import { CARD, NOTE, ROW, TABLE, TD, TH, THEAD_ROW } from "@/app/admin/war-room/ui";
import { askConfirm } from "@/components/confirm-dialog";
import { changeLine, dayName, knockOn, turnOnNote } from "@/lib/outreach/send-day-guard";
import type { ThisWeek, WeekCell, WeekRow } from "@/lib/outreach/send-day-guard-server";

const PRIMARY = "rounded-md border border-primary bg-primary px-md py-[5px] text-[13px] text-white transition-colors duration-hover hover:opacity-90 disabled:opacity-40";
const BUTTON = "rounded-md border border-border bg-surface px-md py-[5px] text-[13px] text-secondary transition-colors duration-hover hover:border-secondary/40 hover:text-heading disabled:opacity-40";

const key = (clientId: string, day: string) => `${clientId}|${day}`;

/** The client's next sending day after `day` with the page's edits: later this week, else its first after Friday. */
function nextWith(row: WeekRow, day: string, value: (c: WeekCell) => boolean) {
  const later = row.cells.find((c) => c.day > day && value(c));
  return later ? later.day : row.nextAfterWeek;
}

export function WeekGrid({ week }: { week: ThisWeek }) {
  const router = useRouter();
  const [edits, setEdits] = useState<Map<string, boolean>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ lines: string[]; note?: string } | null>(null);
  const readOnly = Boolean(week.tableNote);

  const valueOf = (row: WeekRow, c: WeekCell) => edits.get(key(row.id, c.day)) ?? c.sending;
  const changes = useMemo(
    () =>
      week.rows.flatMap((r) =>
        r.cells
          .filter((c) => edits.has(key(r.id, c.day)) && edits.get(key(r.id, c.day)) !== c.sending)
          .map((c) => ({ clientId: r.id, company: r.company, day: c.day, sending: edits.get(key(r.id, c.day))! })),
      ),
    [edits, week.rows],
  );

  function toggle(row: WeekRow, c: WeekCell, sending: boolean) {
    setDone(null);
    setError(null);
    setEdits((prev) => {
      const next = new Map(prev);
      if (sending === c.sending) next.delete(key(row.id, c.day));
      else next.set(key(row.id, c.day), sending);
      return next;
    });
  }

  async function submit() {
    if (!changes.length) return;
    const list = changes.map((c) => changeLine(c.company, c));
    if (!(await askConfirm(`Save these send days? ${list.join("; ")}. The Send Day Guard acts on each at 10:00 UTC that day (changes close at 09:55 UTC), and you'll get an email with the list.`))) return;
    setBusy(true);
    setError(null);
    try {
      const result = await saveSendDaysAction(
        week.weekStart,
        changes.map(({ clientId, day, sending }) => ({ clientId, day, sending })),
      );
      if (!result.ok) setError(result.error);
      else {
        setDone({ lines: result.changes, note: result.note });
        setEdits(new Map());
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const perDay = week.days.map((day) =>
    week.rows.reduce((n, r) => {
      const c = r.cells.find((x) => x.day === day);
      return n + (c && c.sending && c.planned && !r.stopped ? c.planned.total : 0);
    }, 0),
  );

  return (
    <>
      {done ? (
        <div role="status" className="mb-sm rounded-card border border-primary/30 bg-primary-tint px-md py-sm text-[13px] text-primary-hover">
          <p className="font-medium">Saved. The admin was emailed this list:</p>
          <ul className="mt-xs list-disc pl-lg">
            {done.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {done.note ? <p className="mt-xs text-[#7A4E10]">{done.note}</p> : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          {error}
        </p>
      ) : null}
      <section className={CARD} aria-label="Send days">
        <div className="overflow-x-auto">
          <table className={`${TABLE} min-w-[860px]`}>
            <thead>
              <tr className={THEAD_ROW}>
                <th scope="col" className={TH}>
                  Client
                </th>
                {week.days.map((d) => (
                  <th key={d} scope="col" className={`${TH} text-center`}>
                    {dayName(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {week.rows.length === 0 ? (
                <tr className={ROW}>
                  <td className={`${TD} text-secondary`} colSpan={6}>
                    No live client.
                  </td>
                </tr>
              ) : null}
              {week.rows.map((r) => (
                <tr key={r.id} className={`${ROW} align-top`}>
                  <th scope="row" className={`${TD} text-left font-medium`}>
                    <Link prefetch={false} href={r.href} className="text-heading hover:text-primary">
                      {r.company}
                    </Link>
                    {r.stopped ? <span className="block text-[11px] font-normal text-[#7A4E10]">Campaign Stopped: Nothing Sends</span> : null}
                  </th>
                  {r.cells.map((c) => {
                    const value = valueOf(r, c);
                    const changed = value !== c.sending;
                    const disabled = busy || readOnly || Boolean(c.lock);
                    const moved = !value && c.day >= week.today ? knockOn({ day: c.day, loaded: c.loaded, followups: c.followupsDue, next: nextWith(r, c.day, (x) => valueOf(r, x)), weekStart: week.weekStart }) : null;
                    const onNote = value && changed ? turnOnNote({ day: c.day, wasSending: c.sending, pushRan: c.pushRan }) : null;
                    const title = [c.lock, c.planned && value && !changed ? `${c.planned.fresh} new + ${c.planned.followups} follow-ups, cap ${c.planned.cap}` : null].filter(Boolean).join(" ") || undefined;
                    return (
                      <td key={c.day} className={`${TD} min-w-[150px] ${changed ? "bg-[#FFF6E5]" : ""}`} title={title}>
                        <label className="flex items-center gap-[6px]">
                          <input
                            type="checkbox"
                            aria-label={`${r.company} sends on ${dayName(c.day)}`}
                            checked={value}
                            disabled={disabled}
                            onChange={(e) => toggle(r, c, e.target.checked)}
                          />
                          <span className={`font-mono text-[12px] tabular-nums ${value ? "text-heading" : "text-muted line-through"}`}>
                            {value && !changed && c.planned ? `${c.planned.total}` : value && changed ? "on" : "off"}
                          </span>
                          {value && !changed && c.planned ? <span className="text-[11px] text-secondary">/ {c.planned.cap}</span> : null}
                          {changed ? <span className="text-[11px] text-[#7A4E10]">not saved</span> : null}
                        </label>
                        {c.reason && !changed ? <span className="block text-[11px] text-secondary">{c.reason}</span> : null}
                        {moved ? <span className="mt-[2px] block text-[11px] leading-snug text-[#7A4E10]">{moved}</span> : null}
                        {onNote ? <span className="mt-[2px] block text-[11px] leading-snug text-[#7A4E10]">{onNote}</span> : null}
                        {c.lock && c.day >= week.today ? <span className="mt-[2px] block text-[11px] leading-snug text-secondary">Locked</span> : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {week.rows.length ? (
                <tr className="border-t border-border">
                  <th scope="row" className={`${TD} text-left text-[11px] font-medium uppercase tracking-[0.06em] text-secondary`}>
                    Planned, All Clients
                  </th>
                  {perDay.map((n, i) => (
                    <td key={week.days[i]} className={`${TD} font-mono text-[12px] tabular-nums text-heading`}>
                      {n}
                    </td>
                  ))}
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-sm border-t border-border px-md py-sm">
          <p className={NOTE}>
            Numbers are the day&apos;s planned emails (new + follow-ups) over its cap, as Weekly Readiness plans them; hover a day for the split. {changes.length ? `${changes.length} change${changes.length === 1 ? "" : "s"} not saved.` : ""}
          </p>
          <div className="flex gap-xs">
            <button type="button" className={BUTTON} disabled={busy || changes.length === 0} onClick={() => setEdits(new Map())}>
              Reset
            </button>
            <button type="button" className={PRIMARY} disabled={busy || readOnly || changes.length === 0} onClick={submit}>
              {busy ? "Saving…" : "Submit"}
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
