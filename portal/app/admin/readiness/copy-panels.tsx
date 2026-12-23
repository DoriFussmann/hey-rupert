"use client";

import type { ReactNode } from "react";
import { ClientPanel, usePanels } from "@/app/admin/readiness/lead-table";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { copyDiff, copySummary, sanitizeEmailHtml, type DiffLine, type EmailCompare } from "@/lib/outreach/copy-diff";
import { stepKey } from "@/lib/outreach/readiness-flow";
import type { GuidedView } from "@/lib/outreach/readiness-server";

// The Copy step (internal 16): one collapsed panel per client whose title says whether Rupert's emails
// and Instantly's differ, and how. Inside, per campaign, each email that isn't a plain match side by
// side: Rupert on the left, Instantly on the right, the differing words marked. Read-only.

type StoredCampaign = { id: string | null; label: string; differ: number[] | null; note: string | null; emails?: EmailCompare[] };

function Chip({ label }: { label: string }) {
  return <span className="rounded-full bg-[#FBEFD9] px-sm py-[1px] text-[11px] text-[#7A4E10]">{label}</span>;
}

/** One side's text, line by line, the changed words marked (removed on the left, added on the right). */
function DiffText({ lines, side }: { lines: DiffLine[]; side: "left" | "right" }) {
  const mark = side === "left" ? "bg-[#F8DCDC] text-[#7A1F1F] line-through decoration-[#7A1F1F]/40" : "bg-[#DDEFE2] text-[#1F4D2C]";
  return (
    <div className="whitespace-pre-wrap break-words font-sans text-[13px] leading-[1.5] text-body">
      {lines.map((line, i) => (
        <div key={i} className="min-h-[1.5em]">
          {line.map((seg, j) =>
            seg.changed ? (
              <mark key={j} className={`rounded-sm px-[1px] ${mark}`}>
                {seg.text}
              </mark>
            ) : (
              <span key={j}>{seg.text}</span>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

/** A body as it looks (sanitised: basic formatting tags only, no scripts or handlers). */
export function Rendered({ body }: { body: string }) {
  return <div className="email-html" dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(body) }} />;
}

function Side({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-md border border-border p-sm">
      <p className="text-label uppercase tracking-label text-secondary">{title}</p>
      <div className="mt-xs">{children}</div>
    </div>
  );
}

/**
 * One email, Rupert's side and Instantly's: the differing words marked; a formatting-only difference
 * as both bodies look. `looks`: also show how each side looks under a difference in the words.
 */
export function EmailBlock({ e, looks = false }: { e: EmailCompare; looks?: boolean }) {
  const formattingOnly = e.labels.length === 1 && e.labels[0] === "Formatting differs";
  const diff = e.rupert && e.instantly ? copyDiff(e.rupert.text, e.instantly.text) : null;
  const subjectDiff = e.rupert && e.instantly ? copyDiff(e.rupert.subject, e.instantly.subject) : null;
  return (
    <div className="mt-sm">
      <div className="flex flex-wrap items-center gap-xs">
        <span className="text-[13px] font-medium text-heading">Email {e.n}</span>
        {e.labels.map((l) => (
          <Chip key={l} label={l} />
        ))}
        {e.instantly && e.instantly.variants > 1 ? <span className="text-[12px] text-secondary">{e.instantly.variants} active variants in Instantly; the first is shown, all were compared.</span> : null}
      </div>
      <div className="mt-xs grid grid-cols-1 gap-sm md:grid-cols-2">
        <Side title="Rupert">
          {!e.rupert ? (
            <p className="text-[13px] text-secondary">Rupert has no email {e.n}.</p>
          ) : (
            <>
              {subjectDiff ? (
                <div className="mb-xs flex gap-xs text-[13px]">
                  <span className="text-secondary">Subject:</span>
                  <DiffText lines={subjectDiff.left} side="left" />
                </div>
              ) : (
                <p className="mb-xs text-[13px] text-secondary">Subject: {e.rupert.subject || "(none: sent as a reply)"}</p>
              )}
              {formattingOnly ? <Rendered body={e.rupert.body} /> : diff ? <DiffText lines={diff.left} side="left" /> : <DiffText lines={e.rupert.text.split("\n").map((t) => [{ text: t, changed: false }])} side="left" />}
            </>
          )}
        </Side>
        <Side title="Instantly">
          {!e.instantly ? (
            <p className="text-[13px] text-secondary">Instantly has no email {e.n}.</p>
          ) : (
            <>
              {subjectDiff ? (
                <div className="mb-xs flex gap-xs text-[13px]">
                  <span className="text-secondary">Subject:</span>
                  <DiffText lines={subjectDiff.right} side="right" />
                </div>
              ) : (
                <p className="mb-xs text-[13px] text-secondary">Subject: {e.instantly.subject || "(none: sent as a reply)"}</p>
              )}
              {formattingOnly ? <Rendered body={e.instantly.body} /> : diff ? <DiffText lines={diff.right} side="right" /> : <DiffText lines={e.instantly.text.split("\n").map((t) => [{ text: t, changed: false }])} side="right" />}
            </>
          )}
        </Side>
      </div>
      {looks && !formattingOnly && e.rupert && e.instantly ? (
        <div className="mt-xs grid grid-cols-1 gap-sm md:grid-cols-2">
          <Side title="As it looks · Rupert">
            <Rendered body={e.rupert.body} />
          </Side>
          <Side title="As it looks · Instantly">
            <Rendered body={e.instantly.body} />
          </Side>
        </div>
      ) : null}
    </div>
  );
}

/** Copy: one panel per client, collapsed by default; the title names what differs. */
export function CopyPanels({ view }: { view: GuidedView }) {
  const { isOpen, toggle } = usePanels(null);
  const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, r: view.results[c.id]?.[stepKey(16)] }));
  if (rows.every((x) => !x.r)) return <p className="text-body-sm text-secondary">Not computed yet for this week.</p>;
  return (
    <div className="grid gap-sm">
      {rows.map(({ c, r }) => {
        if (!r) {
          return (
            <div key={c.id} className="flex items-center gap-sm rounded-md border border-border px-md py-sm text-[13px] text-secondary">
              <StateIcon state="pending" size={16} />
              <span className="font-medium text-heading">{c.company}</span>
              <span className="ml-auto">Not run for this client.</span>
            </div>
          );
        }
        const campaigns = ((r.data as { campaigns?: StoredCampaign[] } | undefined)?.campaigns ?? []) as StoredCampaign[];
        const compared = campaigns.filter((x) => x.emails);
        const all = compared.flatMap((x) => x.emails!);
        // A result stored before both sides were kept: its value (e.g. "Words differ") until the step re-reads.
        const summary = compared.length ? copySummary(all) : r.value;
        return (
          <ClientPanel key={c.id} company={c.company} state={r.state} open={isOpen(c.id)} onToggle={() => toggle(c.id)} summary={summary}>
            <p className="text-[13px] text-body">{r.detail}</p>
            {campaigns.map((x) => {
              const emails = x.emails;
              const shown = emails?.filter((e) => !(e.labels.length === 1 && e.labels[0] === "Matches")) ?? [];
              const matched = emails?.filter((e) => e.labels.length === 1 && e.labels[0] === "Matches").map((e) => e.n) ?? [];
              return (
                <div key={`${x.id}-${x.label}`} className="mt-sm border-t border-border pt-sm">
                  <p className="text-[13px] font-medium text-heading">{x.label}</p>
                  {x.note ? <p className="text-[13px] text-secondary">{x.note}</p> : null}
                  {!emails && !x.note ? (
                    <p className="text-[13px] text-secondary">
                      {x.differ?.length ? `Email ${x.differ.join(", ")} differ.` : "Words and links match."} Stored before both sides were kept: open the step again to re-read it.
                    </p>
                  ) : null}
                  {shown.map((e) => (
                    <EmailBlock key={e.n} e={e} />
                  ))}
                  {matched.length ? (
                    <p className="mt-xs text-[13px] text-secondary">
                      Email {matched.join(", ")}: match
                    </p>
                  ) : null}
                </div>
              );
            })}
          </ClientPanel>
        );
      })}
    </div>
  );
}
