import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { DEMO_LABEL } from "@/lib/demo";
import { demoClients } from "@/lib/demo-server";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { buildSettings, engineFor, latestRun, type RunRow } from "@/lib/mx/server";
import { SCORING } from "@/lib/mx/scoring";
import { ALREADY_EMAILED } from "@/lib/mx/core";
import { Planner } from "./planner";
import { missingRequired } from "@/lib/mx/profile";
import { flow, type FlowStep } from "@/lib/mx/flow";
import { ChoiceButton, ComparablesJson, EngineControls, FindComparables, ProfileJson, RunClientPicker, SourcesControls, StartRunButton } from "./controls";
import { techeuState } from "@/lib/mx/sources/techeu-server";
import { loadTaxonomy } from "@/lib/taxonomy/server";
import { sectorLists } from "@/lib/fdb/matching";
import { supabaseRpc } from "@/lib/fdb/server";
import { ComparablesMap, ComparablesTable, DealsReview, ProfileForm, RoundsStep } from "./review";
import type { ProposedComparable } from "@/lib/mx/research";
import type { ProposedDeal } from "@/lib/mx/server";

// The new matching engine, internal screens (Build Brief, section 4). Admin
// only. Nothing here is shown to clients or sent: a client sees this engine's
// list only once its flag is "new" (Phase 6, CEO yes).
//
// The screen is a guided flow of four steps (lib/mx/flow.ts): one is "now",
// the ones before it are done and folded to a summary, the ones after it are
// locked until it is confirmed.
export const dynamic = "force-dynamic";
// Steps 2 and 3 call the AI with web search.
export const maxDuration = 300;

type Params = Record<string, string | string[] | undefined>;
const th = "px-sm py-xs text-left text-label font-normal uppercase text-secondary";
const td = "px-sm py-xs align-top text-body-sm";
const TIERS = ["Direct", "Adjacent", "Analog", "Up/downstream"];

type CandidateRow = {
  firm_id: string;
  rank: number | null;
  wave: number | null;
  shown_score: number | null;
  score: number | null;
  reasons: string[];
  flags: string[];
  conflict: { kind: string } | null;
  excluded_by: string | null;
  client_named: boolean;
  brought_back: boolean;
  removed_by_client: boolean;
  contact_id: string | null;
  contact_status: string | null;
};

/**
 * A short signature of a value, for React keys: a form that starts from saved
 * data is remounted whenever that data changes (another client, a new search,
 * a save from the JSON editor), so it never shows or sends an earlier copy.
 */
function sig(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

const STATE_LABEL: Record<FlowStep["state"], string> = { done: "Done", now: "Do this now", locked: "Locked" };

/** The four steps across the top: where the run is, at a glance. Each box jumps to its step. */
function Progress({ steps }: { steps: FlowStep[] }) {
  return (
    <ol className="grid gap-sm sm:grid-cols-2 lg:grid-cols-4">
      {steps.map((s) => (
        <li key={s.id}>
          <a
            href={`#step-${s.id}`}
            aria-current={s.state === "now" ? "step" : undefined}
            className={`block h-full rounded-card border px-md py-sm ${s.state === "now" ? "border-primary bg-primary-tint" : "border-border bg-surface"} ${s.state === "locked" ? "opacity-60" : ""}`}
          >
            <span className="flex items-baseline justify-between gap-sm">
              <span className="text-body text-heading">{s.id} · {s.title}</span>
              <span className={`text-label font-normal uppercase ${s.state === "done" ? "text-success" : s.state === "now" ? "text-primary" : "text-secondary"}`}>{STATE_LABEL[s.state]}</span>
            </span>
            <span className="block text-body-sm text-muted">{s.summary}</span>
          </a>
        </li>
      ))}
    </ol>
  );
}

/** A data point on a step's line: a small label and its value. */
function Pill({ label, value }: { label?: string; value: React.ReactNode }) {
  return (
    <span className="inline-flex items-baseline gap-xs rounded-md border border-border bg-surface px-sm py-[2px] text-body-sm text-heading">
      {label && <span className="text-label font-normal uppercase text-muted">{label}</span>}
      {value}
    </span>
  );
}

/**
 * One step's card. A finished step folds into a single line (its title and its
 * data points as pills) and opens on a click; `open` keeps it open (Step 4,
 * where the work on a built list happens). A locked step shows no content.
 */
function StepCard({ step, pills, open, children }: { step: FlowStep; pills?: React.ReactNode; open?: boolean; children?: React.ReactNode }) {
  const compact = "rounded-card border border-border bg-surface px-lg py-md scroll-mt-lg";
  if (step.state === "done" && !open) {
    return (
      <details id={`step-${step.id}`} className={`${compact} group`}>
        {/* No disclosure triangle: the whole line opens the step, and says so at its end. */}
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-sm [&::-webkit-details-marker]:hidden">
          <h2 className="text-h3 font-normal text-heading">Step {step.id} · {step.title}</h2>
          {pills}
          <span className="ml-auto text-body-sm text-muted underline group-open:hidden">Open</span>
          <span className="ml-auto hidden text-body-sm text-muted underline group-open:inline">Close</span>
        </summary>
        <div className="mt-md">{children}</div>
      </details>
    );
  }
  return (
    <section id={`step-${step.id}`} className={`${compact} ${step.state === "now" ? "border-primary" : ""} ${step.state === "locked" ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-center gap-sm">
        <h2 className="text-h3 font-normal text-heading">Step {step.id} · {step.title}</h2>
        {pills}
      </div>
      {step.state !== "done" && <p className="mt-xs text-body-sm text-secondary">{step.purpose}</p>}
      {step.state === "locked" ? (
        <p className="mt-sm text-body-sm text-secondary">Opens when Step {step.id - 1} is confirmed.</p>
      ) : (
        <div className="mt-md">{children}</div>
      )}
    </section>
  );
}

// A link that opens a panel: underlined text, no disclosure triangle.
const fold = "cursor-pointer list-none text-body-sm text-secondary underline [&::-webkit-details-marker]:hidden";

export default async function NewEnginePage({ searchParams }: { searchParams: Params }) {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return <p>Service role key is not configured.</p>;
  const supabase = createServiceClient();
  const clientId = typeof searchParams.client === "string" ? searchParams.client : null;
  const [{ data: clients }, demo] = await Promise.all([supabase.from("clients").select("id, company_name").order("company_name"), demoClients(supabase)]);
  const list = ((clients ?? []) as { id: string; company_name: string | null }[]).map((c) => ({ id: c.id, name: demo.ids.has(c.id) ? `${c.company_name ?? c.id} (${DEMO_LABEL})` : (c.company_name ?? c.id) }));
  const clientName = list.find((c) => c.id === clientId)?.name ?? "this client";

  const tState = await techeuState(supabase).catch(() => null);
  const techeu = !tState
    ? "not synced yet"
    : `${tState.rows.toLocaleString("en-US")} rounds · ${tState.changes_since ? "up to date as of" : "first sync in progress, last"} ${tState.last_run?.slice(0, 16).replace("T", " ") ?? ""}${tState.last_error ? ` · last error: ${tState.last_error}` : ""}`;

  let engine = "current";
  let run: RunRow | null = null;
  let error: string | null = null;
  if (clientId) {
    engine = await engineFor(supabase, clientId);
    const r = await latestRun(supabase, clientId);
    if (r.ok) run = r.value;
    else error = r.error.includes("mx_runs") ? "The new engine's tables are missing: run portal/supabase/mx_engine.sql." : r.error;
  }

  const candidates: CandidateRow[] = [];
  let months: { month: number; from: string; to: string; first: number; follow: number; w1: number; w2: number; w3: number; w4: number }[] = [];
  const names = new Map<string, string>();
  const contacts = new Map<string, string>();
  let comparableIds: string[] = [];
  let step3Notes: string[] = [];
  if (run) {
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("mx_candidates").select("*").eq("run_id", run.id).order("firm_id").range(from, from + 999);
      candidates.push(...((data ?? []) as CandidateRow[]));
      if (!data || data.length < 1000) break;
    }
    candidates.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
    const ids = candidates.map((c) => c.firm_id);
    for (let i = 0; i < ids.length; i += 500) {
      const { data: firms } = await supabase.from("fdb_firms").select("firm_id, firm_name").in("firm_id", ids.slice(i, i + 500));
      for (const f of (firms ?? []) as { firm_id: string; firm_name: string }[]) names.set(f.firm_id, f.firm_name);
    }
    // The chosen contact's name and title, in place of its ContactID.
    const contactIds = candidates.map((c) => c.contact_id).filter((v): v is string => Boolean(v));
    for (let i = 0; i < contactIds.length; i += 500) {
      const { data: people } = await supabase.from("fdb_contacts").select("contact_id, first_name, last_name, title").in("contact_id", contactIds.slice(i, i + 500));
      for (const p of (people ?? []) as { contact_id: string; first_name: string | null; last_name: string | null; title: string | null }[]) {
        const name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim();
        if (name) contacts.set(p.contact_id, p.title ? `${name}, ${p.title}` : name);
      }
    }
    const plan: { month: number; kind: string; wave: number; planned_on: string }[] = [];
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("mx_plan").select("month, kind, wave, planned_on").eq("run_id", run.id).order("firm_id").order("kind").range(from, from + 999);
      plan.push(...((data ?? []) as typeof plan));
      if (!data || data.length < 1000) break;
    }
    const byMonth = new Map<number, (typeof months)[number]>();
    for (const p of plan) {
      const m = byMonth.get(p.month) ?? { month: p.month, from: p.planned_on, to: p.planned_on, first: 0, follow: 0, w1: 0, w2: 0, w3: 0, w4: 0 };
      if (p.planned_on < m.from) m.from = p.planned_on;
      if (p.planned_on > m.to) m.to = p.planned_on;
      if (p.kind === "first") {
        m.first += 1;
        if (p.wave === 1) m.w1 += 1;
        else if (p.wave === 2) m.w2 += 1;
        else if (p.wave === 4) m.w4 += 1;
        else m.w3 += 1;
      } else m.follow += 1;
      byMonth.set(p.month, m);
    }
    months = Array.from(byMonth.values()).sort((a, b) => a.month - b.month);
    const { data: compRows } = await supabase.from("mx_comparables").select("company_id").eq("run_id", run.id).eq("removed", false);
    comparableIds = ((compRows ?? []) as { company_id: string }[]).map((c) => c.company_id);
    // What Add a Deal said when Step 3 was confirmed (rounds skipped, firms linked): kept in the log, shown with the step.
    if (run.steps["3"]?.status === "confirmed") {
      const { data: logRow } = await supabase.from("mx_log").select("detail").eq("run_id", run.id).eq("step", 3).eq("action", "confirm").order("at", { ascending: false }).limit(1).maybeSingle<{ detail: { notes?: unknown } | null }>();
      const raw = logRow?.detail?.notes;
      if (Array.isArray(raw)) step3Notes = raw.filter((n): n is string => typeof n === "string");
    }
  }
  const comps: ProposedComparable[] = run && Array.isArray(run.steps["2"]?.proposed) ? (run.steps["2"]!.proposed as ProposedComparable[]) : [];
  const allDeals: ProposedDeal[] = run && Array.isArray(run.steps["3"]?.proposed) ? (run.steps["3"]!.proposed as ProposedDeal[]) : [];
  // While Step 3 is open, only rounds of the comparables as they stand now: a company dropped in Step 2 after its research takes its rounds with it.
  const deals = run?.steps["3"]?.status === "confirmed" ? allDeals : allDeals.filter((d) => comparableIds.includes(d.companyKey));
  const opts = run ? await reviewOptions(supabase) : null;
  const onList = candidates.filter((c) => c.rank);
  // Removed for a conflict = passed the filters and exclusions (bring back would put it on the list).
  const removed = candidates.filter((c) => !c.rank && c.conflict?.kind === "removed" && !c.excluded_by && !c.brought_back && !c.removed_by_client);
  // Would be on the list, but the client's live campaign has emailed or queued them already.
  const emailed = candidates.filter((c) => !c.rank && !c.removed_by_client && c.excluded_by === ALREADY_EMAILED);
  const filtered = candidates.filter((c) => !c.rank && !c.removed_by_client && !removed.includes(c) && !emailed.includes(c));
  const byClient = candidates.filter((c) => c.removed_by_client);

  const s1 = run?.steps["1"];
  const s2 = run?.steps["2"];
  const s3 = run?.steps["3"];
  const researchedSet = new Set(s3?.researched ?? []);
  // Once Step 3 is confirmed the comparables' "new:" keys have been replaced, so nothing is left by definition.
  const left = s3?.status === "confirmed" ? 0 : comparableIds.filter((id) => !researchedSet.has(id)).length;
  const missing = run ? missingRequired(run.profile) : [];
  const f = run
    ? flow({ steps: run.steps, missing, proposed: comps.length, comparables: comparableIds.length, left, rounds: deals.length, built: candidates.length > 0, onList: onList.length })
    : null;
  const step = (id: 1 | 2 | 3 | 4) => f!.steps[id - 1];
  const p = run?.profile;
  const tierCounts = [1, 2, 3, 4].map((t) => comps.filter((c) => c.tier === t).length);
  const noContact = onList.filter((c) => c.contact_status === "no_contact").length;
  // The numbers of the saved build (absent for a list built before the planner).
  const savedSummary = run && candidates.length > 0 ? (run.steps["4"]?.summary ?? null) : null;
  const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const flagText = (c: CandidateRow) =>
    [
      c.conflict?.kind === "follower" ? "invested in a competitor (not as lead)" : c.conflict?.kind === "removed" ? "led / board at a competitor" : null,
      ...c.flags.map((x) => (x === "mandate_mismatch" ? "mandate: check" : x === "carried_over" ? "from the current plan" : x.startsWith("unknown_") ? `${x.slice(8)} unknown` : x)),
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <div className="space-y-lg">
      <PageHeader title="New Matching Engine" description="Builds a client's fund list in four steps. Internal only: the client doesn't see it and nothing is sent." />

      <div className="rounded-card border border-border bg-surface px-lg py-md">
        <div className="flex flex-wrap items-center justify-between gap-md">
          <RunClientPicker clients={list} selectedId={clientId} />
          {clientId && run && <StartRunButton key={clientId} clientId={clientId} clientName={clientName} hasRun />}
        </div>
        {error && <p className="mt-sm text-body-sm text-error">{error}</p>}
        {!clientId && <p className="mt-sm text-body-sm text-secondary">Choose a client to start a run or carry on with one.</p>}
        {clientId && !run && !error && (
          <div className="mt-md">
            <p className="text-body-sm text-heading">No run yet for {clientName}.</p>
            <p className="mt-xs max-w-prose text-body-sm text-secondary">
              A run copies the client&apos;s current profile, then goes through four steps: confirm the profile, pick comparable companies, find who funded them, build the list. Steps 2 and 3 use AI research (a few dollars a run).
            </p>
            <div className="mt-md"><StartRunButton key={clientId} clientId={clientId} clientName={clientName} hasRun={false} /></div>
          </div>
        )}
      </div>

      {run && f && p && (
        // Keyed by the run: nothing typed for one client or run survives into another.
        <div key={run.id} className="space-y-lg">
          <Progress steps={f.steps} />

          {f.current && (
            <div className="rounded-card border border-primary bg-primary-tint px-md py-sm" role="status">
              <span className="text-label font-normal uppercase text-primary">Do this next · Step {f.current}</span>
              <p className="text-body text-heading">
                {f.next} <a href={`#step-${f.current}`} className="text-body-sm text-primary underline">Go to Step {f.current}</a>
              </p>
            </div>
          )}

          {/* Step 1 */}
          <StepCard
            step={step(1)}
            pills={
              step(1).state === "done" && (
                <>
                  {p.sector?.label && <Pill label="Sector" value={p.sector.label} />}
                  {p.vertical?.label && <Pill label="Vertical" value={p.vertical.label} />}
                  {p.stage?.label && <Pill label="Stage" value={p.stage.label} />}
                  {p.markets.length > 0 && <Pill label="Markets" value={p.markets.map((m) => m.label).join(", ")} />}
                  <Pill label="Round" value={p.roundSize.text || "not set"} />
                  <Pill value={p.financing === "debt" ? "Debt" : "Equity"} />
                  <Pill label="Competitors" value={p.competitors.length} />
                  <Pill label="Funds named" value={p.namedFunds.length} />
                  <Pill label="Exclusions" value={p.exclusions.existingInvestors.length + p.exclusions.noGo.length + p.exclusions.alreadyPitched.length} />
                  <Pill label="Mandate boxes" value={(p.mandates ?? []).length} />
                </>
              )
            }
          >
            {(() => {
              const body = (
                <>
                  {missing.length > 0 && <p className="mb-sm text-body-sm text-error">Missing: {missing.join(", ")}</p>}
                  {opts ? (
                    <ProfileForm key={sig(p)} runId={run.id} initial={p} confirmed={s1?.status === "confirmed"} {...opts} />
                  ) : (
                    <p className="text-body-sm text-error">The taxonomy lists could not be read; use the JSON below.</p>
                  )}
                  <details className="mt-md">
                    <summary className={fold}>Advanced: edit as JSON</summary>
                    <div className="mt-sm"><ProfileJson key={sig(p)} runId={run.id} json={JSON.stringify(p, null, 2)} /></div>
                  </details>
                </>
              );
              if (step(1).state !== "done") return body;
              return (
                <>
                  {p.description && <p className="mb-md max-w-prose text-body-sm text-secondary">{p.description}</p>}
                  {body}
                </>
              );
            })()}
          </StepCard>

          {/* Step 2 */}
          <StepCard
            step={step(2)}
            pills={
              step(2).state === "done" && (
                <>
                  <Pill label="Comparables" value={comps.length} />
                  {tierCounts.map((count, i) => (count > 0 ? <Pill key={TIERS[i]} label={TIERS[i]} value={count} /> : null))}
                </>
              )
            }
          >
            {(() => {
              if (comps.length === 0) return <FindComparables runId={run.id} hasProposal={false} />;
              const fixed = s3?.status === "confirmed";
              const body = (
                <>
                  <ComparablesTable key={sig(comps)} runId={run.id} initial={comps} verticals={opts?.verticals ?? []} confirmed={s2?.status === "confirmed"} fixed={fixed} />
                  <details className="mt-lg">
                    <summary className={fold}>Show as a map</summary>
                    <div className="mt-md"><ComparablesMap client={p.company?.name ?? "Client"} comparables={comps} deals={deals} /></div>
                  </details>
                  {!fixed && (
                    <details className="mt-md">
                      <summary className={fold}>Not the right companies? Search again, or edit as JSON</summary>
                      <div className="mt-sm space-y-md">
                        <p className="text-body-sm text-secondary">A better search usually starts in Step 1: add one or two competitors, the niche and the buyer, then search again.</p>
                        <FindComparables runId={run.id} hasProposal />
                        <ComparablesJson key={sig(comps)} runId={run.id} json={JSON.stringify(comps, null, 2)} />
                      </div>
                    </details>
                  )}
                </>
              );
              return body;
            })()}
          </StepCard>

          {/* Step 3 */}
          <StepCard
            step={step(3)}
            pills={
              step(3).state === "done" && (
                <>
                  <Pill label="Rounds added" value={(s3?.batchIds ?? []).length} />
                  {s3?.publishedVersion && <Pill label="Funds Database" value={`v${s3.publishedVersion}`} />}
                  {(s3?.boards ?? []).length > 0 && <Pill label="Board seats found" value={(s3?.boards ?? []).filter((b) => b.seats.length).length} />}
                </>
              )
            }
          >
            {(() => {
              const boards = s3?.boards ?? [];
              const boardList = boards.length > 0 && (
                <details className="mt-md">
                  <summary className={fold}>Board seats at direct competitors, from public filings ({boards.filter((b) => b.seats.length).length} found in {boards.length} checked)</summary>
                  <ul className="mt-sm space-y-xs text-body-sm">
                    {boards.map((b) => (
                      <li key={b.companyKey}>
                        <span className=" text-heading">{b.company}</span>:{" "}
                        {b.note ?? (b.seats.length ? b.seats.map((seat) => `${seat.firmName} (${seat.person}, filed ${seat.filed})`).join("; ") : b.filing ? "no fund partner among its directors" : "no filing found")}
                      </li>
                    ))}
                  </ul>
                </details>
              );
              if (step(3).state === "done") {
                return (
                  <>
                    {step3Notes.length > 0 && (
                      <details>
                        <summary className={fold}>What happened to each round ({step3Notes.length} notes)</summary>
                        <ul className="mt-sm list-disc space-y-xs pl-lg text-body-sm text-secondary">
                          {step3Notes.map((n, i) => <li key={i}>{n}</li>)}
                        </ul>
                      </details>
                    )}
                    {deals.length > 0 && (
                      <details className="mt-md">
                        <summary className={fold}>Show the rounds</summary>
                        <div className="mt-md"><DealsReview key={sig(deals)} runId={run.id} initial={deals} confirmed left={0} /></div>
                      </details>
                    )}
                    {boardList}
                  </>
                );
              }
              return (
                <>
                  <RoundsStep runId={run.id} total={comparableIds.length} left={left} deals={deals} />
                  {boardList}
                </>
              );
            })()}
          </StepCard>

          {/* Step 4 */}
          <StepCard step={step(4)} open>
            <Planner
              runId={run.id}
              client={run.profile?.company?.name?.trim() || "Client"}
              built={candidates.length > 0}
              saved={savedSummary}
              defaults={buildSettings(run)}
              range={{ min: SCORING.lookalikeRange.min, max: SCORING.lookalikeRange.max }}
            />
            {candidates.length > 0 && (
              <>
                {!savedSummary && (
                  <p className="mt-md text-body-sm text-warning" role="status">
                    This list was built before the planner, under the old rules (five lookalikes and five co-investors a fund, no profile matches). Press Rebuild the List to size it with the new ones. Removing or bringing back a fund also rebuilds it with the new rules.
                  </p>
                )}
                {onList.length === 0 && (
                  <p className="mt-sm text-body-sm text-error">
                    No fund made the list. Usual causes: the comparables have no rounds with investors in the Funds Database, or the stage, market or round-size filters removed them all. See what was left out below, then widen the profile or the comparables.
                  </p>
                )}

                {months.length > 0 && (
                  <>
                    <h3 className="mt-lg text-body text-heading">Month by Month</h3>
                    <div className="overflow-x-auto">
                      <table className="mt-sm w-full">
                        <thead><tr><th className={th}>Month</th><th className={th}>Dates</th><th className={th}>First Emails</th><th className={th}>Follow-Ups</th><th className={th}>Wave 1</th><th className={th}>Wave 2</th><th className={th}>Wave 3</th><th className={th}>Wave 4</th></tr></thead>
                        <tbody>
                          {months.map((m) => (
                            <tr key={m.month} className="border-t border-border">
                              <td className={td}>Month {m.month}</td><td className={td}>{shortDay(m.from)} to {shortDay(m.to)}</td><td className={td}>{m.first}</td><td className={td}>{m.follow}</td><td className={td}>{m.w1}</td><td className={td}>{m.w2}</td><td className={td}>{m.w3}</td><td className={td}>{m.w4}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-xs max-w-prose text-body-sm text-muted">
                      A month here is a month of the service (4.3 weeks of sending days), counted from the first email, not a calendar month. The wave columns count first emails. A plan only: nothing is scheduled, and the list is not handed to copywriting or outreach yet.
                    </p>
                  </>
                )}

                <div className="mt-lg grid gap-sm sm:grid-cols-3 lg:grid-cols-6">
                  {(
                    [
                      ["On the list", onList.length],
                      ["Wave 1", onList.filter((c) => c.wave === 1).length],
                      ["Wave 2", onList.filter((c) => c.wave === 2).length],
                      ["Wave 3", onList.filter((c) => c.wave === 3).length],
                      ["Wave 4", onList.filter((c) => c.wave === 4).length],
                      ["Left out", removed.length + filtered.length + byClient.length + emailed.length],
                    ] as [string, number][]
                  ).map(([label, n]) => (
                    <div key={label} className="rounded-md border border-border p-sm">
                      <div className="text-h3 font-normal text-heading">{n}</div>
                      <div className="text-label font-normal uppercase text-secondary">{label}</div>
                    </div>
                  ))}
                </div>
                <p className="mt-sm max-w-prose text-body-sm text-secondary">
                  Wave 1 is the strongest fifth of the funds found through comparables (plus any fund the client named), Wave 2 the next 30%, Wave 3 the rest, then the stated specialists and the funds carried over from the current plan. Wave 4 is the other profile matches, always sent last. {noContact} of the funds on the list have no contact yet: they stay in the plan, and a contact is found before their sending day.
                </p>

                {onList.length > 0 && (
                  <details className="mt-lg">
                    <summary className={fold}>The list ({onList.length} funds)</summary>
                    <div className="overflow-x-auto">
                      <table className="mt-sm w-full">
                        <thead><tr><th className={th}>#</th><th className={th}>Fund</th><th className={th}>Score</th><th className={th}>Wave</th><th className={th}>Why It&apos;s Here</th><th className={th}>Check</th><th className={th}>Contact</th><th className={th} /></tr></thead>
                        <tbody>
                          {onList.map((c) => (
                            <tr key={c.firm_id} className="border-t border-border">
                              <td className={td}>{c.rank}</td>
                              <td className={td}>
                                <Link className="underline" href={`/admin/fund-database/db/firm/${c.firm_id}`}>{names.get(c.firm_id) ?? c.firm_id}</Link>
                                {c.client_named && <span className="ml-xs text-body-sm text-muted">named by client</span>}
                                {c.brought_back && <span className="ml-xs text-body-sm text-muted">brought back</span>}
                              </td>
                              <td className={td}>{c.shown_score}</td>
                              <td className={td}>{c.wave ?? ""}</td>
                              <td className={td}>{c.reasons.join(" · ")}</td>
                              <td className={td}>{flagText(c)}</td>
                              <td className={td}>{c.contact_status === "no_contact" ? <span className="text-warning">contact to find</span> : (c.contact_id && contacts.get(c.contact_id)) ?? c.contact_id}</td>
                              <td className={td}>
                                {c.brought_back ? <ChoiceButton runId={run!.id} firmId={c.firm_id} choice="undo_bring_back" label="undo bring back" /> : <ChoiceButton runId={run!.id} firmId={c.firm_id} choice="remove" label="remove" />}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}

                {(removed.length > 0 || byClient.length > 0) && (
                  <details className="mt-md" open={removed.length + byClient.length <= 10}>
                    <summary className={fold}>Removed: conflicts ({removed.length}) and by hand ({byClient.length})</summary>
                    <table className="mt-sm w-full">
                      <tbody>
                        {removed.map((c) => (
                          <tr key={c.firm_id} className="border-t border-border">
                            <td className={td}><Link className="underline" href={`/admin/fund-database/db/firm/${c.firm_id}`}>{names.get(c.firm_id) ?? c.firm_id}</Link></td>
                            <td className={td}>{c.reasons[0] ?? "Led a round or sits on the board at a direct competitor"}</td>
                            <td className={td}><ChoiceButton runId={run!.id} firmId={c.firm_id} choice="bring_back" label="bring back" /></td>
                          </tr>
                        ))}
                        {byClient.map((c) => (
                          <tr key={c.firm_id} className="border-t border-border">
                            <td className={td}><Link className="underline" href={`/admin/fund-database/db/firm/${c.firm_id}`}>{names.get(c.firm_id) ?? c.firm_id}</Link></td>
                            <td className={td}>Removed by hand</td>
                            <td className={td}><ChoiceButton runId={run!.id} firmId={c.firm_id} choice="undo_remove" label="put back" /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}

                {emailed.length > 0 && (
                  <details className="mt-md">
                    <summary className={fold}>Already emailed ({emailed.length}): kept off this list, the live campaign has emailed them or has them queued</summary>
                    <table className="mt-sm w-full">
                      <thead><tr><th className={th}>Fund</th><th className={th}>Why the New Engine Found It</th></tr></thead>
                      <tbody>
                        {emailed.map((c) => (
                          <tr key={c.firm_id} className="border-t border-border">
                            <td className={td}><Link className="underline" href={`/admin/fund-database/db/firm/${c.firm_id}`}>{names.get(c.firm_id) ?? c.firm_id}</Link></td>
                            <td className={td}>{c.reasons.join(" · ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}

                {filtered.length > 0 && (
                  <details className="mt-md">
                    <summary className={fold}>Filtered out ({filtered.length}): found, but failed a filter or an exclusion</summary>
                    <table className="mt-sm w-full">
                      <thead><tr><th className={th}>Fund</th><th className={th}>Left Out By</th></tr></thead>
                      <tbody>
                        {filtered.map((c) => (
                          <tr key={c.firm_id} className="border-t border-border">
                            <td className={td}><Link className="underline" href={`/admin/fund-database/db/firm/${c.firm_id}`}>{names.get(c.firm_id) ?? c.firm_id}</Link></td>
                            <td className={td}>{c.excluded_by ?? c.reasons[0] ?? "not ranked"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
              </>
            )}
          </StepCard>
        </div>
      )}

      {/* Rarely needed: kept at the foot of the page, out of the way of the run. */}
      <details className="text-body-sm">
        <summary className={`${fold} text-muted`}>Settings and data sources</summary>
        <div className="mt-sm space-y-md rounded-card border border-border bg-surface p-md">
          {clientId && <EngineControls key={clientId} clientId={clientId} engine={engine} />}
          <SourcesControls techeu={techeu} />
        </div>
      </details>
    </div>
  );
}

/** The option lists for the Step 1 form and the Step 2 vertical picker (from the taxonomy). */
async function reviewOptions(supabase: ReturnType<typeof createServiceClient>) {
  try {
    const [tax, lists] = await Promise.all([loadTaxonomy(supabase), sectorLists(supabaseRpc(supabase), "company")]);
    if (!tax.ok) return null;
    const nodes = Array.from(tax.value.nodes.values()).filter((n) => n.status === "active");
    const sorted = (dim: string, kinds?: string[]) =>
      nodes.filter((n) => n.dimension === dim && (!kinds || kinds.includes(n.kind))).sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label)).map((n) => ({ id: n.id, label: n.label }));
    return {
      sectors: lists.sectors.map((x) => ({ id: x.id, label: x.label })),
      verticals: lists.verticals.filter((v) => v.status === "active").map((v) => ({ id: v.id, label: v.label, group: v.sector })).sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label)),
      stages: sorted("stage", ["stage"]),
      geographies: sorted("geography"),
    };
  } catch {
    return null;
  }
}
