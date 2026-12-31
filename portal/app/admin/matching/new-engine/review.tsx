"use client";
/* eslint-disable @next/next/no-img-element -- small favicons from Google, not worth next/image config */

import { useMemo, useState } from "react";
import { askConfirm } from "@/components/confirm-dialog";
import { MANDATES, MANDATE_LABELS } from "@/lib/fdb/mandates";
import type { RunProfile } from "@/lib/mx/profile";
import type { ProposedComparable } from "@/lib/mx/research";
import type { ProposedDeal } from "@/lib/mx/server";
import { confirmComparablesAction, confirmDealsAction, saveProfileAction } from "./actions";
import { btn, primary, ResearchRounds, useAction as useRun } from "./controls";

// The new engine's review screens (steps 1–3): forms and tables in place of
// raw JSON. What they send is the same shape the actions take.

type Opt = { id: string; label: string; group?: string };

const field = "w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm";
const lab = "text-label font-normal uppercase text-secondary";
const TIERS: Record<number, string> = { 1: "Direct", 2: "Adjacent", 3: "Analog", 4: "Up/downstream" };

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

// ---------------------------------------------------------------------------
// Step 1

export function ProfileForm({
  runId,
  initial,
  sectors,
  verticals,
  stages,
  geographies,
  confirmed,
}: {
  runId: string;
  initial: RunProfile;
  sectors: Opt[];
  verticals: Opt[];
  stages: Opt[];
  geographies: Opt[];
  confirmed: boolean;
}) {
  const [p, setP] = useState<RunProfile>(initial);
  const [marketPick, setMarketPick] = useState("");
  const a = useRun();
  const set = <K extends keyof RunProfile>(k: K, v: RunProfile[K]) => setP((x) => ({ ...x, [k]: v }));
  const save = (confirm: boolean) => a.run(() => saveProfileAction(runId, JSON.stringify({ ...p, mandates: p.mandates ?? [] }), confirm));
  const text = (k: "description" | "niche" | "buyer" | "businessModel" | "technology" | "foundersBackground", label: string, rows = 1) => (
    <label className="block">
      <span className={lab}>{label}</span>
      {rows > 1 ? (
        <textarea className={field} rows={rows} value={p[k]} onChange={(e) => set(k, e.target.value)} />
      ) : (
        <input className={field} value={p[k]} onChange={(e) => set(k, e.target.value)} />
      )}
    </label>
  );
  return (
    <div className="space-y-md">
      <div className="grid gap-md md:grid-cols-2">
        <label className="block">
          <span className={lab}>Sector *</span>
          <select className={field} value={p.sector?.nodeId ?? ""} onChange={(e) => {
            const o = sectors.find((s) => s.id === e.target.value);
            set("sector", o ? { nodeId: o.id, label: o.label } : null);
          }}>
            <option value="">Choose…</option>
            {sectors.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={lab}>Vertical * (from the list)</span>
          <select className={field} value={p.vertical?.status === "listed" ? p.vertical.nodeId ?? "" : ""} onChange={(e) => {
            const o = verticals.find((v) => v.id === e.target.value);
            set("vertical", o ? { nodeId: o.id, label: o.label, status: "listed" } : null);
          }}>
            <option value="">{p.vertical?.status === "proposed" ? `Proposed: ${p.vertical.label} (choose one, or approve it in Review)` : "Choose…"}</option>
            {verticals.map((v) => <option key={v.id} value={v.id}>{v.group ? `${v.group} · ` : ""}{v.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={lab}>Stage *</span>
          <select className={field} value={p.stage?.nodeId ?? ""} onChange={(e) => {
            const o = stages.find((s) => s.id === e.target.value);
            set("stage", o ? { nodeId: o.id, label: o.label } : null);
          }}>
            <option value="">Choose…</option>
            {stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={lab}>Financing</span>
          <select className={field} value={p.financing} onChange={(e) => set("financing", e.target.value as RunProfile["financing"])}>
            <option value="equity">Equity</option>
            <option value="debt">Debt</option>
          </select>
        </label>
      </div>

      <div>
        <span className={lab}>Markets * (where it sells now or plans to; matched against funds&apos; geography)</span>
        <div className="mt-xs flex flex-wrap gap-xs">
          {p.markets.map((m) => (
            <span key={m.nodeId} className="flex items-center gap-xs rounded-full border border-border px-sm py-[2px] text-body-sm">
              {m.label}
              <button className="text-secondary underline" onClick={() => set("markets", p.markets.map((x) => (x.nodeId === m.nodeId ? { ...x, planned: !x.planned } : x)))}>
                {m.planned ? "planned" : "now"}
              </button>
              <button aria-label={`Remove ${m.label}`} className="text-secondary" onClick={() => set("markets", p.markets.filter((x) => x.nodeId !== m.nodeId))}>×</button>
            </span>
          ))}
          <select className="rounded-md border border-border px-sm py-[2px] text-body-sm" value={marketPick} onChange={(e) => {
            const o = geographies.find((g) => g.id === e.target.value);
            if (o && !p.markets.some((m) => m.nodeId === o.id)) set("markets", [...p.markets, { nodeId: o.id, label: o.label, planned: false }]);
            setMarketPick("");
          }}>
            <option value="">Add a market…</option>
            {geographies.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
        </div>
      </div>

      {text("description", "Short description *", 3)}
      <div className="grid gap-md md:grid-cols-2">
        {text("niche", "Niche")}
        {text("buyer", "Buyer")}
        {text("businessModel", "Business model")}
        {text("technology", "Technology")}
        <label className="block">
          <span className={lab}>Round size (blank = no cheque filter)</span>
          <input className={field} value={p.roundSize.text} onChange={(e) => set("roundSize", { text: e.target.value, gbp: p.roundSize.gbp })} />
          <span className="text-body-sm text-muted">Read as GBP when saved</span>
        </label>
        <label className="block">
          <span className={lab}>Needs a lead?</span>
          <select className={field} value={p.needsLead === null ? "" : p.needsLead ? "yes" : "no"} onChange={(e) => set("needsLead", e.target.value === "" ? null : e.target.value === "yes")}>
            <option value="">Not said (neutral)</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
      </div>
      <MandateBoxes
        ticked={p.mandates ?? []}
        suggestions={p.mandateSuggestions ?? []}
        onChange={(next) => set("mandates", next)}
      />
      <div className="grid gap-md md:grid-cols-3">
        <label className="block">
          <span className={lab}>Direct competitors (client&apos;s list, one per line)</span>
          <textarea className={field} rows={4} value={p.competitors.join("\n")} onChange={(e) => set("competitors", lines(e.target.value))} />
        </label>
        <label className="block">
          <span className={lab}>Funds the client named (one per line)</span>
          <textarea className={field} rows={4} value={p.namedFunds.join("\n")} onChange={(e) => set("namedFunds", lines(e.target.value))} />
        </label>
        <label className="block">
          <span className={lab}>Existing investors (excluded)</span>
          <textarea className={field} rows={4} value={p.exclusions.existingInvestors.join("\n")} onChange={(e) => set("exclusions", { ...p.exclusions, existingInvestors: lines(e.target.value) })} />
        </label>
      </div>
      <details>
        <summary className="cursor-pointer list-none text-body-sm text-secondary underline [&::-webkit-details-marker]:hidden">Exclusions: no-go ({p.exclusions.noGo.length}) and already pitched ({p.exclusions.alreadyPitched.length})</summary>
        <div className="mt-sm grid gap-md md:grid-cols-2">
          <textarea className={field} rows={6} value={p.exclusions.noGo.join("\n")} onChange={(e) => set("exclusions", { ...p.exclusions, noGo: lines(e.target.value) })} />
          <textarea className={field} rows={6} value={p.exclusions.alreadyPitched.join("\n")} onChange={(e) => set("exclusions", { ...p.exclusions, alreadyPitched: lines(e.target.value) })} />
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-sm">
        {!confirmed && <button className={btn} disabled={a.pending} onClick={() => save(false)}>Save Draft</button>}
        <button className={primary} disabled={a.pending} onClick={() => save(true)}>{a.pending ? "Saving…" : confirmed ? "Save Changes" : "Confirm Profile"}</button>
        <span className="text-body-sm text-muted">
          {confirmed ? "The profile stays confirmed. Rebuild the list in Step 4 for a change to show there." : "* required. Confirming opens Step 2."}
        </span>
      </div>
      {a.note}
    </div>
  );
}

/**
 * Mandate Match (CEO, 22 Dec 2026): what the client has told us about the
 * founders and the business. Funds whose mandate covers a ticked box join the
 * list whatever their industry. Saved and confirmed with the rest of Step 1.
 */
function MandateBoxes({ ticked, suggestions, onChange }: { ticked: string[]; suggestions: { label: string; why: string }[]; onChange: (next: string[]) => void }) {
  const has = (label: string) => ticked.includes(label);
  const toggle = (label: string, on: boolean) => onChange(MANDATE_LABELS.filter((l) => (l === label ? on : has(l))));
  const why = (label: string) => suggestions.find((s) => s.label === label)?.why ?? null;
  const group = (key: "founder" | "business", title: string) => (
    <div>
      <p className="text-body-sm text-heading">{title}</p>
      <div className="mt-xs grid gap-x-md gap-y-xs sm:grid-cols-2 lg:grid-cols-3">
        {MANDATES.filter((m) => m.group === key).map((m) => (
          <label key={m.label} className="flex items-start gap-xs text-body-sm text-secondary">
            <input type="checkbox" className="mt-[3px]" checked={has(m.label)} onChange={(e) => toggle(m.label, e.target.checked)} />
            <span>
              {m.label}
              {why(m.label) ? <span className="block text-body-sm text-muted">Suggested: {why(m.label)}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
  return (
    <fieldset className="rounded-md border border-border p-md">
      <legend className={`${lab} px-xs`}>Mandate Match</legend>
      <p className="text-body-sm text-secondary">
        Funds that back these founders or businesses whatever the industry. Tick only what the client has told us; never guess from a name or a photo. Nothing ticked adds no funds. {ticked.length} ticked.
      </p>
      <div className="mt-sm space-y-sm">
        {group("founder", "Founders")}
        {group("business", "Business")}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Step 2

export function ComparablesTable({
  runId,
  initial,
  verticals,
  confirmed,
  fixed,
}: {
  runId: string;
  initial: ProposedComparable[];
  verticals: Opt[];
  confirmed: boolean;
  /** Step 3 is confirmed: the comparables can no longer change in this run. */
  fixed: boolean;
}) {
  const [rows, setRows] = useState(initial.map((c, i) => ({ ...c, key: `${i}`, keep: true })));
  const a = useRun();
  const upd = (key: string, patch: Partial<ProposedComparable & { keep: boolean }>) => setRows((r) => r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const kept = rows.filter((r) => r.keep);
  const counts = [1, 2, 3, 4].map((t) => kept.filter((r) => r.tier === t).length);
  const confirm = () =>
    a.run(() =>
      confirmComparablesAction(
        runId,
        JSON.stringify(kept.map((r) => ({ name: r.name, domain: r.domain, tier: r.tier, why: r.why, status: r.status, source: r.source, vertical: r.vertical }))),
      ),
    );
  const missingVertical = kept.filter((r) => !r.vertical).length;
  const unnamed = kept.filter((r) => !r.name.trim()).length;
  return (
    <div className="space-y-sm">
      <p className="text-body-sm text-secondary">
        Untick a company to leave it out. Tier says how close it is to the client: Direct = same product and buyer; Adjacent = same product or same buyer; Analog = same model in another market; Up/downstream = supplier or channel.
      </p>
      <p className="text-body-sm text-heading">
        Keeping {kept.length} of {rows.length}: {counts.map((n, i) => `${TIERS[i + 1]} ${n}`).join(" · ")}
        {missingVertical ? ` · ${missingVertical} without a vertical (a company new to the database needs one before Step 3 can add it)` : ""}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="text-left text-label font-normal uppercase text-secondary">
              <th className="px-xs py-xs">Keep</th><th className="px-xs">Company</th><th className="px-xs">Tier</th><th className="px-xs">Vertical</th><th className="px-xs">Status</th><th className="px-xs">Why</th><th className="px-xs">From</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={`border-t border-border align-top text-body-sm ${r.keep ? "" : "opacity-40"}`}>
                <td className="px-xs py-xs"><input type="checkbox" checked={r.keep} onChange={(e) => upd(r.key, { keep: e.target.checked })} /></td>
                <td className="px-xs py-xs">
                  <div className="flex items-center gap-xs">
                    {r.domain && <img alt="" src={`https://www.google.com/s2/favicons?domain=${r.domain}&sz=32`} className="h-4 w-4" />}
                    <input className="w-40 rounded border border-border px-xs" value={r.name} onChange={(e) => upd(r.key, { name: e.target.value })} />
                  </div>
                  <input className="mt-xs w-40 rounded border border-border px-xs text-[12px]" placeholder="website" value={r.domain ?? ""} onChange={(e) => upd(r.key, { domain: e.target.value || null })} />
                </td>
                <td className="px-xs py-xs">
                  <select className="rounded border border-border" value={r.tier} onChange={(e) => upd(r.key, { tier: Number(e.target.value) as 1 | 2 | 3 | 4 })}>
                    {[1, 2, 3, 4].map((t) => <option key={t} value={t}>{TIERS[t]}</option>)}
                  </select>
                </td>
                <td className="px-xs py-xs">
                  <select className="max-w-[10rem] rounded border border-border" value={r.vertical ?? ""} onChange={(e) => upd(r.key, { vertical: e.target.value || null })}>
                    <option value="">—</option>
                    {verticals.map((v) => <option key={v.id} value={v.label}>{v.label}</option>)}
                  </select>
                </td>
                <td className="px-xs py-xs">
                  <select className="rounded border border-border" value={r.status} onChange={(e) => upd(r.key, { status: e.target.value as ProposedComparable["status"] })}>
                    <option value="active">Active</option><option value="acquired">Acquired</option><option value="shut_down">Shut down</option>
                  </select>
                </td>
                <td className="px-xs py-xs"><textarea className="w-80 rounded border border-border px-xs" rows={3} value={r.why} onChange={(e) => upd(r.key, { why: e.target.value })} /></td>
                <td className="px-xs py-xs text-secondary">{r.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Stays in view while the table scrolls: the button that moves the run on is never below the fold. */}
      <div className="sticky bottom-0 z-10 -mx-sm flex flex-wrap gap-sm border-t border-border bg-surface px-sm py-sm">
        <button className={btn} disabled={fixed} onClick={() => setRows((r) => [...r, { name: "", domain: null, tier: 1, why: "", status: "active", source: "research", vertical: null, key: `n${r.length}`, keep: true }])}>Add a Company</button>
        <button className={primary} disabled={a.pending || fixed || kept.length === 0 || unnamed > 0} onClick={confirm}>
          {a.pending ? "Confirming… checking each company against the database" : fixed ? "Comparables Fixed for This Run" : confirmed ? `Save Changes (${kept.length} Comparables)` : `Confirm ${kept.length} Comparables`}
        </button>
        {unnamed > 0 && <span className="self-center text-body-sm text-error">Name the added company, or untick it.</span>}
        {fixed && <span className="self-center text-body-sm text-muted">Step 3 is confirmed. Start over to change them.</span>}
      </div>
      {a.note}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 3

export function DealsReview({
  runId,
  initial,
  confirmed,
  left,
  busy = false,
}: {
  runId: string;
  initial: ProposedDeal[];
  confirmed: boolean;
  /** Comparables not researched yet. Confirming with some left skips them for this run. */
  left: number;
  /** Research is running: nothing can be confirmed until it stops (its rounds are still arriving). */
  busy?: boolean;
}) {
  const [keep, setKeep] = useState<boolean[]>(initial.map(() => true));
  const [deals, setDeals] = useState(initial);
  const a = useRun();
  const byCompany = useMemo(() => {
    const m = new Map<string, number[]>();
    deals.forEach((d, i) => m.set(d.company, [...(m.get(d.company) ?? []), i]));
    return Array.from(m.entries()).sort((x, y) => deals[x[1][0]].tier - deals[y[1][0]].tier);
  }, [deals]);
  const toggleLead = (i: number, j: number) =>
    setDeals((ds) => ds.map((d, k) => (k !== i ? d : { ...d, round: { ...d.round, investors: d.round.investors.map((inv, n) => (n === j ? { ...inv, lead: !inv.lead } : inv)) } })));
  const toggleBoard = (i: number, j: number) =>
    setDeals((ds) => ds.map((d, k) => (k !== i ? d : { ...d, round: { ...d.round, investors: d.round.investors.map((inv, n) => (n === j ? { ...inv, boardSeat: !inv.boardSeat } : inv)) } })));
  const kept = deals.filter((_, i) => keep[i]);
  const confirm = async () => {
    const skipped = left > 0 ? `\n\n${left} ${left === 1 ? "company has" : "companies have"} not been researched. Confirming now leaves ${left === 1 ? "it" : "them"} out of this run.` : "";
    const what = kept.length
      ? `Add ${kept.length} ${kept.length === 1 ? "round" : "rounds"} to the Funds Database and publish a new version?\n\nThis can't be undone from this page, and Step 3 can't be changed afterwards.`
      : "Confirm Step 3 with no rounds to add?\n\nNothing is written to the Funds Database. Step 3 can't be changed afterwards.";
    if (!(await askConfirm(`${what}${skipped}`, { confirmLabel: kept.length ? "Add and Publish" : "Confirm" }))) return;
    a.run(() => confirmDealsAction(runId, JSON.stringify(kept)));
  };
  return (
    <div className="space-y-md">
      {deals.length > 0 && (
        <p className="text-body-sm text-secondary">
          {kept.length} of {deals.length} rounds kept, across {byCompany.length} companies. Untick a round that looks wrong. On each investor, L marks the round&apos;s lead and B a board seat (dark = yes): a fund that led or sits on the board of a direct competitor is removed from the list as a conflict.
        </p>
      )}
      {deals.length === 0 && !confirmed && left === 0 && (
        <p className="text-body-sm text-secondary">The research found no new rounds for these companies. Confirm to carry on: the list is then built from the rounds already in the Funds Database.</p>
      )}
      {byCompany.map(([company, idx]) => (
        <div key={company} className="rounded-md border border-border p-sm">
          <div className="text-body-sm text-heading">
            {company} <span className="font-normal text-secondary">· {TIERS[deals[idx[0]].tier]}</span>
          </div>
          <ul className="mt-xs space-y-xs">
            {idx.map((i) => {
              const d = deals[i];
              return (
                <li key={i} className={`text-body-sm ${keep[i] ? "" : "opacity-40"}`}>
                  <label className="flex items-start gap-sm">
                    <input type="checkbox" checked={keep[i]} onChange={(e) => setKeep((k) => k.map((v, n) => (n === i ? e.target.checked : v)))} />
                    <span>
                      <b>{d.round.roundType}</b> · {d.round.date}
                      {d.round.precision !== "Day" ? ` (${d.round.precision.toLowerCase()})` : ""}
                      {d.round.amount ? ` · ${Number(d.round.amount).toLocaleString("en-US")} ${d.round.currency ?? ""}` : ""}
                      <span className="text-secondary"> · {d.round.source}</span>
                      <span className="mt-xs flex flex-wrap gap-xs">
                        {d.round.investors.map((inv, j) => (
                          <span key={j} className="rounded-full border border-border px-sm text-[12px]">
                            {inv.name}
                            <button title={inv.lead ? "Lead: click to unmark" : "Mark as the lead"} aria-pressed={inv.lead} className={`ml-xs ${inv.lead ? "rounded bg-primary px-[3px] text-surface" : "text-secondary"}`} onClick={(e) => { e.preventDefault(); toggleLead(i, j); }}>L</button>
                            <button title={inv.boardSeat ? "Board seat: click to unmark" : "Mark a board seat"} aria-pressed={inv.boardSeat} className={`ml-xs ${inv.boardSeat ? "rounded bg-primary px-[3px] text-surface" : "text-secondary"}`} onClick={(e) => { e.preventDefault(); toggleBoard(i, j); }}>B</button>
                          </span>
                        ))}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {!confirmed && (
        <button className={left > 0 ? btn : primary} disabled={a.pending || busy} onClick={confirm}>
          {a.pending ? "Adding to the Funds Database… up to a few minutes, keep this page open" : kept.length ? `Confirm ${kept.length} ${kept.length === 1 ? "Round" : "Rounds"}` : "Confirm: No Rounds to Add"}
        </button>
      )}
      {a.note}
    </div>
  );
}

/**
 * Step 3 while it is open: the research button and the rounds found so far.
 * One component, so the review knows when research is running: confirming
 * then would send a list that is still growing.
 */
export function RoundsStep({ runId, total, left, deals }: { runId: string; total: number; left: number; deals: ProposedDeal[] }) {
  const [running, setRunning] = useState(false);
  return (
    <>
      <ResearchRounds runId={runId} total={total} left={left} onRunning={setRunning} />
      {(deals.length > 0 || left === 0) && (
        <div className="mt-lg">
          {running && <p className="mb-sm text-body-sm text-muted">Rounds appear here as they are found. Review and confirm once the research stops; edits made now are not kept.</p>}
          <DealsReview key={dealsKey(deals)} runId={runId} initial={deals} confirmed={false} left={left} busy={running} />
        </div>
      )}
    </>
  );
}

/** Changes whenever the proposed rounds do, so the review never shows an earlier list. */
const dealsKey = (deals: ProposedDeal[]) => `${deals.length}:${deals.map((d) => `${d.companyKey}${d.round.date}${d.round.investors.length}`).join("|").length}`;

// ---------------------------------------------------------------------------
// The comparables map: the client in the middle, a ring per tier, logos; hover for rounds and investors.

export function ComparablesMap({ client, comparables, deals }: { client: string; comparables: ProposedComparable[]; deals: ProposedDeal[] }) {
  const [hover, setHover] = useState<string | null>(null);
  const size = 560;
  const c = size / 2;
  const radius = { 1: 95, 2: 155, 3: 210, 4: 260 } as Record<number, number>;
  const placed = [1, 2, 3, 4].flatMap((t) => {
    const ring = comparables.filter((x) => x.tier === t);
    return ring.map((x, i) => {
      const angle = (2 * Math.PI * i) / Math.max(ring.length, 1) - Math.PI / 2 + t * 0.4;
      return { ...x, x: c + radius[t] * Math.cos(angle), y: c + radius[t] * Math.sin(angle) };
    });
  });
  const info = hover ? deals.filter((d) => d.company === hover) : [];
  return (
    <div className="flex flex-wrap gap-lg">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="absolute inset-0">
          {[1, 2, 3, 4].map((t) => (
            <g key={t}>
              <circle cx={c} cy={c} r={radius[t]} fill="none" stroke="currentColor" strokeOpacity={0.12} />
              <text x={c + 4} y={c - radius[t] + 12} fontSize={10} fill="currentColor" opacity={0.5}>{TIERS[t]}</text>
            </g>
          ))}
        </svg>
        <div className="absolute flex h-16 w-16 items-center justify-center rounded-full bg-primary text-center text-[11px] leading-tight text-surface" style={{ left: c - 32, top: c - 32 }}>{client}</div>
        {placed.map((p) => (
          <button
            key={`${p.tier}-${p.name}`}
            className={`absolute flex h-8 w-8 items-center justify-center rounded-full border bg-surface ${hover === p.name ? "border-heading" : "border-border"}`}
            style={{ left: p.x - 16, top: p.y - 16 }}
            title={p.name}
            onMouseEnter={() => setHover(p.name)}
            onFocus={() => setHover(p.name)}
          >
            {p.domain ? <img alt={p.name} src={`https://www.google.com/s2/favicons?domain=${p.domain}&sz=64`} className="h-5 w-5" /> : <span className="text-[11px]">{p.name.slice(0, 2)}</span>}
          </button>
        ))}
      </div>
      <div className="min-w-[16rem] max-w-md text-body-sm">
        {!hover && <p className="text-secondary">Hover a company to see its rounds and investors.</p>}
        {hover && (
          <div>
            <p className=" text-heading">{hover}</p>
            <p className="text-secondary">{comparables.find((x) => x.name === hover)?.why}</p>
            {info.length === 0 && <p className="mt-xs text-secondary">No rounds found yet.</p>}
            <ul className="mt-xs space-y-xs">
              {info.map((d, i) => (
                <li key={i}>
                  <b>{d.round.roundType}</b> · {d.round.date}
                  {d.round.amount ? ` · ${Number(d.round.amount).toLocaleString("en-US")} ${d.round.currency ?? ""}` : ""}
                  <br />
                  <span className="text-secondary">{d.round.investors.map((v) => `${v.name}${v.lead ? " (lead)" : ""}${v.boardSeat ? " (board)" : ""}`).join(", ")}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
