"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { STATE_LABEL, StateIcon } from "@/app/admin/war-room/state-icon";
import { TABLE, THEAD_ROW, chip as chipClass } from "@/app/admin/war-room/ui";
import { TODAY_CHECKS, WEEK_CHECKS, type Cell, type CellState, type WeekDay } from "@/lib/outreach/war-room";
import type { WarRoomClient } from "@/lib/outreach/war-room-server";

const LEGEND: CellState[] = ["ok", "watch", "problem", "pending", "na"];
const weekdayOf = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

function CheckCell({ cell }: { cell: Cell }) {
  const loud = cell.state === "watch" || cell.state === "problem";
  return (
    <td className="px-xs py-[6px] text-center align-middle" title={cell.detail}>
      <span className="inline-flex flex-col items-center gap-[2px]">
        <StateIcon state={cell.state} size={16} />
        {loud ? <span className={`font-mono text-[10px] leading-none ${cell.state === "problem" ? "text-error" : "text-[#7A4E10]"}`}>{cell.value}</span> : null}
        <span className="sr-only">{cell.detail}</span>
      </span>
    </td>
  );
}

const shortDate = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** Why a day of the strip doesn't send, in a few words (the reason is live.ts dayStatus's). */
function offLabel(d: WeekDay): string {
  switch (d.reason) {
    case "holiday":
      return d.holiday ?? "Holiday";
    case "off":
      return "Off";
    case "before-start":
      return "Not started";
    case "break":
      return d.backDay ? `On a break until ${shortDate(d.backDay)}` : "On a break";
    case "paused":
      return "Paused";
    case "no-sends":
      return "Nothing was sent";
    case "weekend":
      return "Weekend";
    default:
      return d.holiday ?? (d.before ? "Not started" : "Weekend");
  }
}

export function WeekStrip({ week }: { week: WeekDay[] }) {
  return (
    <div className="flex gap-[4px]">
      {week.map((d) => {
        const total = d.firsts + d.followups;
        const mostlyFollowups = d.sending && total > 0 && d.followups > d.firsts;
        return (
          <div key={d.day} className="text-center" title={d.sending ? `${d.firsts} new, ${d.followups} follow-ups, cap ${d.cap}` : offLabel(d)}>
            <div className="mb-[2px] text-[10px] text-secondary">{weekdayOf(d.day)}</div>
            <div
              className={`grid h-[28px] w-[34px] place-items-center rounded-md font-mono text-[11px] ${
                !d.sending ? "bg-background text-secondary" : mostlyFollowups ? "bg-[#FBF3E2] text-[#7A4E10]" : "bg-primary-tint text-primary-hover"
              }`}
            >
              {d.sending ? total : "–"}
              <span className="sr-only">{d.sending ? ` emails: ${d.firsts} new, ${d.followups} follow-ups` : ` ${offLabel(d)}`}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function WarRoomGrid({ clients }: { clients: WarRoomClient[] }) {
  const [onlyLook, setOnlyLook] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const look = clients.filter((c) => c.state !== "ok");
  const shown = onlyLook ? look : clients;
  const columns = TODAY_CHECKS.length + WEEK_CHECKS.length + 3;
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const chip = chipClass;

  return (
    <section aria-label="Live campaigns">
      <div className="mb-sm flex flex-wrap items-center justify-between gap-sm">
        <div className="flex flex-wrap gap-md text-[11px] text-secondary">
          {LEGEND.map((state) => (
            <span key={state} className="inline-flex items-center gap-xs">
              <StateIcon state={state} size={13} />
              {STATE_LABEL[state]}
            </span>
          ))}
        </div>
        <div className="flex gap-xs">
          <button type="button" aria-pressed={!onlyLook} onClick={() => setOnlyLook(false)} className={chip(!onlyLook)}>
            All {clients.length}
          </button>
          <button type="button" aria-pressed={onlyLook} onClick={() => setOnlyLook(true)} className={chip(onlyLook)}>
            Needs a look {look.length}
          </button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-card border border-border bg-surface">
        <table className={`${TABLE} min-w-[1240px]`}>
          <thead>
            <tr className="bg-background">
              <td />
              <th scope="colgroup" colSpan={TODAY_CHECKS.length} className="px-sm pt-[7px] text-center text-[11px] font-semibold uppercase tracking-[0.06em] text-heading">
                Today
              </th>
              <th scope="colgroup" colSpan={WEEK_CHECKS.length} className="border-l border-border px-sm pt-[7px] text-center text-[11px] font-semibold uppercase tracking-[0.06em] text-heading">
                Next 7 Days
              </th>
              <td />
            </tr>
            <tr className={THEAD_ROW}>
              <th scope="col" className="px-md py-[6px] font-medium">Client</th>
              {TODAY_CHECKS.map((c) => (
                <th key={c.id} scope="col" className="px-xs py-[6px] text-center font-medium">{c.label}</th>
              ))}
              {WEEK_CHECKS.map((c, i) => (
                <th key={c.id} scope="col" className={`px-xs py-[6px] text-center font-medium ${i === 0 ? "border-l border-border" : ""}`}>{c.label}</th>
              ))}
              <th scope="col" className="px-md py-[6px] font-medium">What to Look At</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={columns} className="border-t border-border px-md py-md text-secondary">
                  {clients.length === 0 ? "No campaign is live." : "Nothing needs a look: every check on every campaign is green."}
                </td>
              </tr>
            ) : null}
            {shown.map((client) => {
              const isOpen = open.has(client.id);
              return (
                <Fragment key={client.id}>
                  <tr className={`border-t border-border transition-colors duration-hover hover:bg-background/60 ${isOpen ? "bg-background/60" : ""}`}>
                    <td className="whitespace-nowrap px-md py-[6px]">
                      <button type="button" aria-expanded={isOpen} onClick={() => toggle(client.id)} className="flex min-h-[34px] items-center gap-sm text-left">
                        <span aria-hidden className={`w-[8px] text-[10px] text-secondary transition-transform duration-hover ${isOpen ? "rotate-90" : ""}`}>▸</span>
                        <StateIcon state={client.state} size={16} />
                        <span>
                          <span className="block font-medium leading-tight text-heading">{client.company}</span>
                          <span className="block text-[11px] leading-tight text-secondary">{client.line}</span>
                        </span>
                      </button>
                    </td>
                    {TODAY_CHECKS.map((c) => (
                      <CheckCell key={c.id} cell={client.cells[c.id]} />
                    ))}
                    {WEEK_CHECKS.map((c) => (
                      <CheckCell key={c.id} cell={client.cells[c.id]} />
                    ))}
                    <td className={`min-w-[300px] px-md py-[6px] text-[12px] leading-snug ${client.state === "ok" ? "text-secondary" : "text-[#2D2D2D]"}`} title={client.note}>
                      <span className="line-clamp-2">{client.note}</span>
                    </td>
                  </tr>
                  {isOpen ? (
                    <tr>
                      <td colSpan={columns} className="border-t border-border bg-background px-md pb-md pt-sm">
                        <div className="grid grid-cols-2 gap-md md:grid-cols-5">
                          {client.numbers.map((n) => (
                            <div key={n.label}>
                              <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-secondary">{n.label}</div>
                              <div className="font-mono text-[14px] text-heading">{n.value}</div>
                              <div className="text-[11px] leading-snug text-secondary">{n.sub}</div>
                            </div>
                          ))}
                        </div>
                        <div className="mt-md flex flex-wrap items-end gap-md">
                          <WeekStrip week={client.week} />
                          <ul className="min-w-0 flex-1 text-[12px] text-secondary">
                            {[...TODAY_CHECKS, ...WEEK_CHECKS]
                              .filter((c) => client.cells[c.id].state !== "ok")
                              .map((c) => (
                                <li key={c.id}>
                                  <span className="text-heading">{c.label}:</span> {client.cells[c.id].detail}
                                </li>
                              ))}
                          </ul>
                          <Link prefetch={false} href={client.href} className="text-[12px] text-primary hover:text-primary-hover">
                            Open client
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
