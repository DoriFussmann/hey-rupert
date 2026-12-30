"use server";

import { planFileName, planMarkdown, type FundLine, type LeftOutLine, type MonthLine } from "@/lib/mx/plan-md";
import { ALREADY_EMAILED } from "@/lib/mx/core";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import {
  buildRun,
  confirmComparables,
  confirmDeals,
  loadRun,
  proposeComparables,
  researchDeals,
  saveProfile,
  setClientChoice,
  setEngine,
  startRun,
  type BuildSettings,
  type BuildSummary,
  type Engine,
  type ProposedDeal,
} from "@/lib/mx/server";
import type { RunProfile } from "@/lib/mx/profile";
import { syncTechEu } from "@/lib/mx/sources/techeu-server";
import type { ProposedComparable } from "@/lib/mx/research";

// The new matching engine's internal screens (admin only). Every step is
// confirmed by Rupert's team; confirming steps 2–3 writes their facts to the
// Funds Database through its flows, with this client as clientRef.

type Out = { ok: true; message: string } | { ok: false; error: string };

async function admin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), actor: user.email ?? "admin" };
}

const PATH = "/admin/matching/new-engine";
const done = (message: string): Out => {
  revalidatePath(PATH);
  return { ok: true, message };
};

export async function setEngineAction(clientId: string, engine: Engine): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  if (engine === "new") return { ok: false, error: "Switching a client to the new engine waits for the backtest gate and the CEO's yes." };
  const r = await setEngine(a.supabase, clientId, engine, a.actor);
  return r.ok ? done(`Engine set to ${engine}.`) : r;
}

export async function startRunAction(clientId: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  const r = await startRun(a.supabase, clientId, a.actor);
  return r.ok ? done("Run started. Check the profile in Step 1.") : r;
}

export async function saveProfileAction(runId: string, json: string, confirm: boolean): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  let profile: RunProfile;
  try {
    profile = JSON.parse(json) as RunProfile;
  } catch {
    return { ok: false, error: "The profile is not valid JSON." };
  }
  const r = await saveProfile(a.supabase, runId, profile, a.actor, confirm);
  return r.ok ? done(confirm ? "Profile confirmed." : "Profile saved as a draft. Step 1 is not confirmed yet.") : r;
}

export async function proposeComparablesAction(runId: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  // A new proposal reopens Step 2; once Step 3's rounds are in the Funds Database the comparables are fixed for this run.
  const run = await loadRun(a.supabase, runId);
  if (!run.ok) return run;
  if (run.value.steps["3"]?.status === "confirmed") return { ok: false, error: "Step 3 is confirmed, so this run's comparables are fixed. Start over to search again." };
  const r = await proposeComparables(a.supabase, runId, a.actor);
  return r.ok ? done(`${r.value.length} comparables proposed. Review them, then confirm.`) : r;
}

export async function confirmComparablesAction(runId: string, json: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  let list: ProposedComparable[];
  try {
    list = JSON.parse(json) as ProposedComparable[];
  } catch {
    return { ok: false, error: "The comparables are not valid JSON." };
  }
  const r = await confirmComparables(a.supabase, runId, list, a.actor);
  return r.ok ? done(`Comparables confirmed: ${r.value.inDatabase} already in the database, ${r.value.new} new.`) : r;
}

export async function researchDealsAction(runId: string, limit: number): Promise<Out & { left?: number }> {
  const a = await admin();
  if (!a.ok) return a;
  const r = await researchDeals(a.supabase, runId, a.actor, { limit: limit > 0 ? limit : undefined });
  if (!r.ok) return r;
  revalidatePath(PATH);
  return {
    ok: true,
    left: r.value.left,
    message: `${r.value.researched} companies researched, ${r.value.left} left · ${r.value.proposed.length} rounds proposed · $${r.value.usd.toFixed(2)} so far.${r.value.failed.length ? ` Failed: ${r.value.failed.join("; ")}` : ""}`,
  };
}

export async function confirmDealsAction(runId: string, json: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  let deals: ProposedDeal[];
  try {
    deals = JSON.parse(json) as ProposedDeal[];
  } catch {
    return { ok: false, error: "The deals are not valid JSON." };
  }
  const r = await confirmDeals(a.supabase, runId, deals, a.actor);
  if (!r.ok) return r;
  const notes = r.value.notes.length ? ` Notes: ${r.value.notes.slice(0, 5).join("; ")}${r.value.notes.length > 5 ? ` (and ${r.value.notes.length - 5} more)` : ""}` : "";
  // Rounds were sent and none was added: the step stays open.
  if (r.value.batches === 0 && deals.length > 0) {
    revalidatePath(PATH);
    return { ok: false, error: `None of the ${deals.length} rounds could be added, so Step 3 is still open. Fix or untick them, then confirm again.${notes}` };
  }
  // Rounds were staged but the publish did not go through: the step stays open, and confirming again retries it.
  if (r.value.batches > 0 && !r.value.version) {
    revalidatePath(PATH);
    return { ok: false, error: `${r.value.batches} rounds were staged but not published, so Step 3 is still open. Press Confirm Rounds again to retry.${notes}` };
  }
  return done(r.value.batches ? `Rounds confirmed: ${r.value.batches} added to the Funds Database, published as v${r.value.version}.${notes}` : `Rounds confirmed: nothing new to add to the Funds Database.${notes}`);
}

const sizeText = (s: BuildSummary) => `${s.counts.onList} funds, ${s.size.all.sendingDays} sending days (about ${s.size.all.months} months)`;

async function readyToBuild(a: { supabase: ReturnType<typeof createServiceClient> }, runId: string): Promise<Out | null> {
  // The list is built from the confirmed comparables' rounds: before Step 3 it would be empty or partial.
  const run = await loadRun(a.supabase, runId);
  if (!run.ok) return run;
  for (const step of ["1", "2", "3"] as const) {
    if (run.value.steps[step]?.status !== "confirmed") return { ok: false, error: `Confirm Step ${step} first.` };
  }
  return null;
}

/** Builds and saves the list and the plan with the planner's settings (absent = the run's last settings). */
export async function buildAction(runId: string, settings?: Partial<BuildSettings>): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  const refused = await readyToBuild(a, runId);
  if (refused) return refused;
  const r = await buildRun(a.supabase, runId, a.actor, { settings });
  return r.ok ? done(`List built: ${sizeText(r.value.summary)}, ${r.value.counts.removedConflicts} removed for conflicts.`) : r;
}

/** Recalculate: the same build with other settings, saving nothing. Answers how many funds and how long the client would be live. */
export async function previewBuildAction(runId: string, settings: Partial<BuildSettings>): Promise<{ ok: true; summary: BuildSummary } | { ok: false; error: string }> {
  const a = await admin();
  if (!a.ok) return a;
  const refused = await readyToBuild(a, runId);
  if (refused && !refused.ok) return refused;
  const r = await buildRun(a.supabase, runId, a.actor, { save: false, settings });
  return r.ok ? { ok: true, summary: r.value.summary } : r;
}

/** The saved list and its plan as Markdown, for the Download Plan button. Reads only. */
export async function planMarkdownAction(runId: string): Promise<{ ok: true; markdown: string; fileName: string } | { ok: false; error: string }> {
  const a = await admin();
  if (!a.ok) return a;
  const run = await loadRun(a.supabase, runId);
  if (!run.ok) return run;
  const summary = run.value.steps["4"]?.summary;
  if (!summary) return { ok: false, error: "This list was built before the planner. Press Rebuild the List, then download." };
  type Row = { firm_id: string; rank: number | null; wave: number | null; shown_score: number | null; reasons: string[] | null; flags: string[] | null; conflict: { kind?: string } | null; excluded_by: string | null; filters: Record<string, string> | null; removed_by_client: boolean; contact_id: string | null; contact_status: string | null };
  const rows: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await a.supabase.from("mx_candidates").select("firm_id, rank, wave, shown_score, reasons, flags, conflict, excluded_by, filters, removed_by_client, contact_id, contact_status").eq("run_id", runId).order("firm_id").range(from, from + 999);
    if (error) return { ok: false, error: error.message };
    rows.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) break;
  }
  const names = new Map<string, string>();
  const ids = rows.map((r) => r.firm_id);
  for (let i = 0; i < ids.length; i += 500) {
    const { data } = await a.supabase.from("fdb_firms").select("firm_id, firm_name").in("firm_id", ids.slice(i, i + 500));
    for (const f of (data ?? []) as { firm_id: string; firm_name: string }[]) names.set(f.firm_id, f.firm_name);
  }
  const people = new Map<string, string>();
  const contactIds = rows.map((r) => r.contact_id).filter((v): v is string => Boolean(v));
  for (let i = 0; i < contactIds.length; i += 500) {
    const { data } = await a.supabase.from("fdb_contacts").select("contact_id, first_name, last_name, title").in("contact_id", contactIds.slice(i, i + 500));
    for (const p of (data ?? []) as { contact_id: string; first_name: string | null; last_name: string | null; title: string | null }[]) {
      const name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim();
      if (name) people.set(p.contact_id, p.title ? `${name}, ${p.title}` : name);
    }
  }
  const byMonth = new Map<number, MonthLine>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await a.supabase.from("mx_plan").select("month, kind, wave, planned_on").eq("run_id", runId).order("firm_id").order("kind").range(from, from + 999);
    if (error) return { ok: false, error: error.message };
    for (const p of (data ?? []) as { month: number; kind: string; wave: number; planned_on: string }[]) {
      const m = byMonth.get(p.month) ?? { month: p.month, from: p.planned_on, to: p.planned_on, first: 0, follow: 0, w1: 0, w2: 0, w3: 0, w4: 0 };
      if (p.planned_on < m.from) m.from = p.planned_on;
      if (p.planned_on > m.to) m.to = p.planned_on;
      if (p.kind === "first") {
        m.first += 1;
        m[`w${Math.min(4, Math.max(1, p.wave))}` as "w1" | "w2" | "w3" | "w4"] += 1;
      } else m.follow += 1;
      byMonth.set(p.month, m);
    }
    if (!data || data.length < 1000) break;
  }
  const onList = rows.filter((r) => r.rank !== null).sort((x, y) => (x.rank ?? 0) - (y.rank ?? 0));
  const flag = (x: string) => (x === "mandate_mismatch" ? "mandate: check" : x === "carried_over" ? "from the current plan" : x.startsWith("unknown_") ? `${x.slice(8)} unknown` : x);
  const funds: FundLine[] = onList.map((r) => ({
    rank: r.rank ?? 0,
    firmId: r.firm_id,
    name: names.get(r.firm_id) ?? r.firm_id,
    wave: r.wave,
    score: r.shown_score,
    reasons: r.reasons ?? [],
    notes: [...(r.conflict?.kind === "follower" ? ["invested in a competitor (not as lead)"] : []), ...(r.flags ?? []).map(flag)],
    contact: r.contact_status === "no_contact" ? "contact to find" : ((r.contact_id && people.get(r.contact_id)) ?? r.contact_id ?? ""),
  }));
  // Everything a build met and kept off the list, grouped by why.
  const left = new Map<string, LeftOutLine>();
  for (const r of rows) {
    if (r.rank !== null) continue;
    const failed = Object.entries(r.filters ?? {}).find(([, v]) => v === "fail")?.[0];
    const [group, reason] = r.removed_by_client
      ? ["Removed by hand", "Removed on the review screen"]
      : r.excluded_by === ALREADY_EMAILED
        ? ["Already emailed", ALREADY_EMAILED]
        : r.excluded_by
          ? ["Excluded", r.excluded_by]
          : failed
            ? ["Filtered out", `Filter: ${failed.replace(/_/g, " ")}`]
            : r.conflict?.kind === "removed"
              ? ["Conflict", "Led a round or sits on the board at a direct competitor"]
              : ["Left out", "Other"];
    const key = `${group}|${reason}`;
    const line = left.get(key) ?? { group, reason, funds: 0 };
    line.funds += 1;
    left.set(key, line);
  }
  const client = (run.value.profile as { company?: { name?: string } } | null)?.company?.name?.trim() || "Client";
  return {
    ok: true,
    markdown: planMarkdown({ client, saved: true, summary, months: Array.from(byMonth.values()).sort((x, y) => x.month - y.month), funds, leftOut: Array.from(left.values()).sort((x, y) => x.group.localeCompare(y.group) || y.funds - x.funds) }),
    fileName: planFileName(client, summary.at, true),
  };
}

export async function clientChoiceAction(runId: string, firmId: string, choice: "bring_back" | "undo_bring_back" | "remove" | "undo_remove"): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  const map = { bring_back: { broughtBack: true }, undo_bring_back: { broughtBack: false }, remove: { removed: true }, undo_remove: { removed: false } } as const;
  const r = await setClientChoice(a.supabase, runId, firmId, map[choice], a.actor);
  return r.ok ? done("Updated; list and plan rebuilt.") : r;
}

export async function syncTecheuAction(): Promise<Out & { done?: boolean; waitSeconds?: number }> {
  const a = await admin();
  if (!a.ok) return a;
  const r = await syncTechEu(a.supabase);
  if (!r.ok) return r;
  revalidatePath(PATH);
  const total = r.value.total.toLocaleString("en-US");
  if (r.value.done) return { ok: true, message: `Tech.eu: up to date, ${total} rounds in the copy.`, done: true };
  if (r.value.waitSeconds) return { ok: true, message: `Tech.eu: ${total} rounds so far. Waiting ${r.value.waitSeconds}s for Tech.eu's rate limit, then carrying on…`, waitSeconds: r.value.waitSeconds };
  return { ok: true, message: `Tech.eu: ${total} rounds so far, carrying on…` };
}
