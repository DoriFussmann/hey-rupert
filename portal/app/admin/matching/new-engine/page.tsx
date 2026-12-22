import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { engineFor, latestRun, type RunRow } from "@/lib/mx/server";
import { missingRequired } from "@/lib/mx/profile";
import { BuildButton, ChoiceButton, ComparablesStep, DealsStep, EngineControls, ProfileStep, SourcesControls } from "./controls";
import { techeuState } from "@/lib/mx/sources/techeu-server";
import { loadTaxonomy } from "@/lib/taxonomy/server";
import { sectorLists } from "@/lib/fdb/matching";
import { supabaseRpc } from "@/lib/fdb/server";
import { ComparablesMap, ComparablesTable, DealsReview, ProfileForm } from "./review";
import type { ProposedComparable } from "@/lib/mx/research";
import type { ProposedDeal } from "@/lib/mx/server";

// The new matching engine, internal screens (Build Brief, section 4). Admin
// only. Nothing here is shown to clients or sent: a client sees this engine's
// list only once its flag is "new" (Phase 6, CEO yes).
export const dynamic = "force-dynamic";
// Steps 2 and 3 call the AI with web search.
export const maxDuration = 300;

type Params = Record<string, string | string[] | undefined>;
const card = "rounded-card border border-border bg-surface p-lg";
const th = "px-sm py-xs text-left text-caption uppercase tracking-wide text-secondary";
const td = "px-sm py-xs align-top text-body-sm";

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

function StepHead({ n, title, state }: { n: string; title: string; state?: { status: string; confirmedBy?: string; confirmedAt?: string } }) {
  return (
    <div className="mb-md flex items-baseline justify-between">
      <h2 className="text-h3 text-heading">Step {n} · {title}</h2>
      <span className="text-body-sm text-secondary">
        {state?.status === "confirmed" ? `Confirmed by ${state.confirmedBy} · ${state.confirmedAt?.slice(0, 16).replace("T", " ")}` : state ? "Open" : "Not started"}
      </span>
    </div>
  );
}

export default async function NewEnginePage({ searchParams }: { searchParams: Params }) {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return <p>Service role key is not configured.</p>;
  const supabase = createServiceClient();
  const clientId = typeof searchParams.client === "string" ? searchParams.client : null;
  const { data: clients } = await supabase.from("clients").select("id, company_name").order("company_name");
  const list = (clients ?? []) as { id: string; company_name: string | null }[];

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
  let months: { month: number; first: number; follow: number; w1: number; w2: number; w3: number }[] = [];
  const names = new Map<string, string>();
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
    const plan: { month: number; kind: string; wave: number }[] = [];
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("mx_plan").select("month, kind, wave").eq("run_id", run.id).order("firm_id").order("kind").range(from, from + 999);
      plan.push(...((data ?? []) as typeof plan));
      if (!data || data.length < 1000) break;
    }
    const byMonth = new Map<number, { month: number; first: number; follow: number; w1: number; w2: number; w3: number }>();
    for (const p of plan) {
      const m = byMonth.get(p.month) ?? { month: p.month, first: 0, follow: 0, w1: 0, w2: 0, w3: 0 };
      if (p.kind === "first") {
        m.first += 1;
        if (p.wave === 1) m.w1 += 1;
        else if (p.wave === 2) m.w2 += 1;
        else m.w3 += 1;
      } else m.follow += 1;
      byMonth.set(p.month, m);
    }
    months = Array.from(byMonth.values()).sort((a, b) => a.month - b.month);
  }
  const comps: ProposedComparable[] = run && Array.isArray(run.steps["2"]?.proposed) ? (run.steps["2"]!.proposed as ProposedComparable[]) : [];
  const deals: ProposedDeal[] = run && Array.isArray(run.steps["3"]?.proposed) ? (run.steps["3"]!.proposed as ProposedDeal[]) : [];
  const opts = run ? await reviewOptions(supabase) : null;
  const onList = candidates.filter((c) => c.rank);
  // Removed for a conflict = passed the filters and exclusions (bring back would put it on the list).
  const removed = candidates.filter((c) => !c.rank && c.conflict?.kind === "removed" && !c.excluded_by && !c.brought_back && !c.removed_by_client);
  const filtered = candidates.filter((c) => !c.rank && !c.removed_by_client && !removed.includes(c));
  const byClient = candidates.filter((c) => c.removed_by_client);

  return (
    <div className="space-y-lg">
      <PageHeader title="New Matching Engine" description="Internal screens for the rebuilt matching (shadow mode). Clients don't see this, and nothing here is sent." />
      <div className={card}>
        <form className="flex flex-wrap items-center gap-sm">
          <select name="client" defaultValue={clientId ?? ""} className="rounded-md border border-border px-sm py-xs text-body-sm">
            <option value="">Choose a client…</option>
            {list.map((c) => (
              <option key={c.id} value={c.id}>{c.company_name ?? c.id}</option>
            ))}
          </select>
          <button className="rounded-md border border-border px-md py-xs text-body-sm">Open</button>
          <Link href="/admin/matching" className="text-body-sm text-secondary underline">Current matching</Link>
        </form>
        {clientId && <div className="mt-md"><EngineControls clientId={clientId} engine={engine} /></div>}
        <div className="mt-md"><SourcesControls techeu={techeu} /></div>
        {error && <p className="mt-sm text-body-sm text-red-700">{error}</p>}
      </div>

      {run && (
        <>
          <div className={card}>
            <StepHead n="1" title="Profile" state={run.steps["1"]} />
            {missingRequired(run.profile).length > 0 && <p className="mb-sm text-body-sm text-red-700">Missing: {missingRequired(run.profile).join(", ")}</p>}
            {opts ? (
              <ProfileForm runId={run.id} initial={run.profile} confirmed={run.steps["1"]?.status === "confirmed"} {...opts} />
            ) : (
              <p className="text-body-sm text-red-700">The taxonomy lists could not be read; use the JSON below.</p>
            )}
            <details className="mt-md"><summary className="cursor-pointer text-body-sm text-secondary">Advanced: edit as JSON</summary>
              <ProfileStep runId={run.id} json={JSON.stringify(run.profile, null, 2)} />
            </details>
          </div>

          <div className={card}>
            <StepHead n="2" title="Comparables" state={run.steps["2"]} />
            {comps.length > 0 && (
              <>
                <ComparablesTable key={JSON.stringify(comps).length} runId={run.id} initial={comps} verticals={opts?.verticals ?? []} confirmed={run.steps["2"]?.status === "confirmed"} />
                <h3 className="mt-lg text-body font-semibold text-heading">Map</h3>
                <ComparablesMap client={run.profile.company?.name ?? "Client"} comparables={comps} deals={deals} />
              </>
            )}
            <details className="mt-md" open={comps.length === 0}><summary className="cursor-pointer text-body-sm text-secondary">{comps.length ? "Propose again, or edit as JSON" : "Propose"}</summary>
              <ComparablesStep runId={run.id} json={JSON.stringify(run.steps["2"]?.proposed ?? [], null, 2)} hasProposal={Array.isArray(run.steps["2"]?.proposed)} />
            </details>
          </div>

          <div className={card}>
            <StepHead n="3" title="The comparables' deals" state={run.steps["3"]} />
            <DealsStep runId={run.id} json={JSON.stringify(run.steps["3"]?.proposed ?? [], null, 2)} hasProposal={Array.isArray(run.steps["3"]?.proposed)} />
            {deals.length > 0 && <div className="mt-md"><DealsReview key={deals.length} runId={run.id} initial={deals} confirmed={run.steps["3"]?.status === "confirmed"} /></div>}
            {(run.steps["3"]?.boards ?? []).length > 0 && (
              <div className="mt-md">
                <h3 className="text-body font-semibold text-heading">Board Seats at Direct Competitors (SEC Form D, UK Companies House)</h3>
                <ul className="mt-xs space-y-xs text-body-sm">
                  {(run.steps["3"]?.boards ?? []).map((b) => (
                    <li key={b.companyKey}>
                      <b>{b.company}</b>:{" "}
                      {b.note ?? (b.seats.length ? b.seats.map((seat) => `${seat.firmName} (${seat.person}, filed ${seat.filed})`).join("; ") : b.filing ? "no fund partner among its directors" : "no filing found")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className={card}>
            <StepHead n="4–9" title="List, conflicts, siblings, co-investors, waves, plan" />
            <BuildButton runId={run.id} />
            {onList.length > 0 && (
              <>
                <p className="mt-md text-body-sm text-secondary">
                  {onList.length} on the list · {onList.filter((c) => c.reasons.some((r) => r.startsWith("Mandate Match"))).length} by Mandate Match · {removed.length} removed for conflicts · {filtered.length} filtered out · {byClient.length} removed by the client · {onList.filter((c) => c.contact_status === "no_contact").length} with no contact
                </p>
                <h3 className="mt-lg text-body font-semibold text-heading">The Plan, by Month</h3>
                <table className="mt-sm w-full">
                  <thead><tr><th className={th}>Month</th><th className={th}>First Emails</th><th className={th}>Follow-Ups</th><th className={th}>Wave 1</th><th className={th}>Second Wave</th><th className={th}>Third Wave</th></tr></thead>
                  <tbody>
                    {months.map((m) => (
                      <tr key={m.month} className="border-t border-border"><td className={td}>{m.month}</td><td className={td}>{m.first}</td><td className={td}>{m.follow}</td><td className={td}>{m.w1}</td><td className={td}>{m.w2}</td><td className={td}>{m.w3}</td></tr>
                    ))}
                  </tbody>
                </table>
                <h3 className="mt-lg text-body font-semibold text-heading">The List</h3>
                <table className="mt-sm w-full">
                  <thead><tr><th className={th}>#</th><th className={th}>Fund</th><th className={th}>Score</th><th className={th}>Wave</th><th className={th}>Why</th><th className={th}>Flags</th><th className={th}>Contact</th><th className={th} /></tr></thead>
                  <tbody>
                    {onList.map((c) => (
                      <tr key={c.firm_id} className="border-t border-border">
                        <td className={td}>{c.rank}</td>
                        <td className={td}>
                          <Link className="underline" href={`/admin/fund-database/db/firm/${c.firm_id}`}>{names.get(c.firm_id) ?? c.firm_id}</Link>
                          {c.client_named && <span className="ml-xs text-caption text-secondary">named by client</span>}
                        </td>
                        <td className={td}>{c.shown_score}</td>
                        <td className={td}>{c.wave === 1 ? "1" : c.wave === 2 ? "Second" : "Third"}</td>
                        <td className={td}>{c.reasons.join(" · ")}</td>
                        <td className={td}>{[c.conflict?.kind === "follower" ? "follower" : c.conflict?.kind === "removed" ? "led / board at a competitor" : null, ...c.flags.map((f) => (f === "mandate_mismatch" ? "mandate: check" : f.replace("unknown_", "? ")))].filter(Boolean).join(", ")}</td>
                        <td className={td}>{c.contact_status === "no_contact" ? "no contact" : c.contact_id}</td>
                        <td className={td}>
                          {c.brought_back ? <ChoiceButton runId={run!.id} firmId={c.firm_id} choice="undo_bring_back" label="undo bring back" /> : <ChoiceButton runId={run!.id} firmId={c.firm_id} choice="remove" label="remove" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <h3 className="mt-lg text-body font-semibold text-heading">Removed for Conflicts</h3>
                <table className="mt-sm w-full">
                  <tbody>
                    {removed.map((c) => (
                      <tr key={c.firm_id} className="border-t border-border">
                        <td className={td}>{names.get(c.firm_id) ?? c.firm_id}</td>
                        <td className={td}>{c.reasons[0]}</td>
                        <td className={td}><ChoiceButton runId={run!.id} firmId={c.firm_id} choice="bring_back" label="bring back" /></td>
                      </tr>
                    ))}
                    {byClient.map((c) => (
                      <tr key={c.firm_id} className="border-t border-border">
                        <td className={td}>{names.get(c.firm_id) ?? c.firm_id}</td>
                        <td className={td}>Removed by the client</td>
                        <td className={td}><ChoiceButton runId={run!.id} firmId={c.firm_id} choice="undo_remove" label="put back" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </>
      )}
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
