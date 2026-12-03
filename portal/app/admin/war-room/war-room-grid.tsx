"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { STATE_LABEL, StateIcon } from "@/app/admin/war-room/state-icon";
import { TODAY_CHECKS, WEEK_CHECKS, type Cell, type CellState, type WeekDay } from "@/lib/outreach/war-room";
import type { WarRoomClient } from "@/lib/outreach/war-room-server";

const LEGEND: CellState[] = ["ok", "watch", "problem", "pending", "na"];
const weekdayOf = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

function CheckCell({ cell }: { cell: Cell }) {
  const loud = cell.state === "watch" || cell.state === "problem";
  return (
    <td className="border-t border-border px-xs py-sm text-center align-middle" title={cell.detail}>
      <span className="inline-flex flex-col items-center gap-[2px]">
        <StateIcon state={cell.state} />
        {loud ? <span className={`font-mono text-[11px] leading-none ${cell.state === "problem" ? "text-error" : "text-[#7A4E10]"}`}>{cell.value}</span> : null}
        <span className="sr-only">{cell.detail}</span>
      </span>
    </td>
  );
}

export function WeekStrip({ week }: { week: WeekDay[] }) {
  return (
    <div className="flex gap-[4px]">
      {week.map((d) => {
        const total = d.firsts + d.followups;
        const mostlyFollowups = d.sending && total > 0 && d.followups > d.firsts;
        return (
          <div key={d.day} className="text-center" title={d.sending ? `${d.firsts} new, ${d.followups} follow-ups, cap ${d.cap}` : d.holiday ?? (d.before ? "Not started" : "Weekend")}>
            <div className="mb-[4px] text-[11px] text-secondary">{weekdayOf(d.day)}</div>
            <div
              className={`grid h-[34px] w-[38px] place-items-center rounded-md font-mono text-[12px] ${
                !d.sending ? "bg-background text-secondary" : mostlyFollowups ? "bg-[#DFE5F0] text-[#34466B]" : "bg-primary-tint text-[#2F5A3F]"
              }`}
            >
              {d.sending ? total : "–"}
              <span className="sr-only">{d.sending ? ` emails: ${d.firsts} new, ${d.followups} follow-ups` : ` ${d.holiday ?? (d.before ? "not started" : "weekend")}`}</span>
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
  const chip = (active: boolean) => `rounded-full px-md py-xs text-body-sm ${active ? "bg-primary-tint text-[#2F5A3F]" : "bg-surface text-secondary hover:text-heading"} border border-border`;

  return (
    <section aria-label="Live campaigns">
      <div className="mb-sm flex flex-wrap items-center justify-between gap-sm">
        <div className="flex flex-wrap gap-md text-[12px] text-secondary">
          {LEGEND.map((state) => (
            <span key={state} className="inline-flex items-center gap-xs">
              <StateIcon state={state} size={16} />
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
        <table className="w-full min-w-[1080px] border-collapse text-left text-body-sm">
          <thead>
            <tr>
              <td />
              <th scope="colgroup" colSpan={TODAY_CHECKS.length} className="px-sm pt-sm text-center text-label uppercase tracking-label text-heading">
                Today
              </th>
              <th scope="colgroup" colSpan={WEEK_CHECKS.length} className="border-l border-border px-sm pt-sm text-center text-label uppercase tracking-label text-heading">
                Next 7 Days
              </th>
              <td />
            </tr>
            <tr className="whitespace-nowrap text-label uppercase tracking-label text-secondary">
              <th scope="col" className="px-md py-sm font-medium">Client</th>
              {TODAY_CHECKS.map((c) => (
                <th key={c.id} scope="col" className="px-xs py-sm text-center font-medium">{c.label}</th>
              ))}
              {WEEK_CHECKS.map((c, i) => (
                <th key={c.id} scope="col" className={`px-xs py-sm text-center font-medium ${i === 0 ? "border-l border-border" : ""}`}>{c.label}</th>
              ))}
              <th scope="col" className="px-md py-sm font-medium">What to Look At</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={columns} className="border-t border-border px-md py-lg text-secondary">
                  {clients.length === 0 ? "No campaign is live." : "Nothing needs a look: every check on every campaign is green."}
                </td>
              </tr>
            ) : null}
            {shown.map((client) => {
              const isOpen = open.has(client.id);
              return (
                <Fragment key={client.id}>
                  <tr>
                    <td className="whitespace-nowrap border-t border-border px-md py-sm">
                      <button type="button" aria-expanded={isOpen} onClick={() => toggle(client.id)} className="flex min-h-[44px] items-center gap-sm text-left">
                        <StateIcon state={client.state} />
                        <span>
                          <span className="block font-medium text-heading">{client.company}</span>
                          <span className="block text-[12px] text-secondary">{client.line}</span>
                        </span>
                      </button>
                    </td>
                    {TODAY_CHECKS.map((c) => (
                      <CheckCell key={c.id} cell={client.cells[c.id]} />
                    ))}
                    {WEEK_CHECKS.map((c) => (
                      <CheckCell key={c.id} cell={client.cells[c.id]} />
                    ))}
                    <td className={`border-t border-border px-md py-sm text-[13px] ${client.state === "ok" ? "text-secondary" : "text-body"}`}>{client.note}</td>
                  </tr>
                  {isOpen ? (
                    <tr>
                      <td colSpan={columns} className="border-t border-border bg-background px-md pb-md pt-sm">
                        <div className="grid grid-cols-2 gap-md md:grid-cols-5">
                          {client.numbers.map((n) => (
                            <div key={n.label}>
                              <div className="text-label uppercase tracking-label text-secondary">{n.label}</div>
                              <div className="mt-xs font-mono text-[15px] text-heading">{n.value}</div>
                              <div className="text-[12px] text-secondary">{n.sub}</div>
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
                          <Link href={client.href} className="text-body-sm text-primary hover:text-primary-hover">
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
