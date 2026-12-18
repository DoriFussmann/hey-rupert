import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { loadLiveDb } from "@/lib/match/db-server";
import { whyLines, type WhyInput } from "@/lib/outreach/reply-why";

// Gathers why a fund was on a client's list, for the reply brief. Every source is optional: a
// missing roster, an older list or an unreachable Fund Database leaves its lines out, never the brief.

type ServiceClient = ReturnType<typeof createServiceClient>;

const str = (value: unknown, max = 2000) => (value == null ? "" : String(value)).slice(0, max);
const strs = (value: unknown, max = 12) => (Array.isArray(value) ? value.map((v) => str(v, 200).trim()).filter(Boolean).slice(0, max) : []);
const obj = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export async function whyChosen(supabase: ServiceClient, clientId: string, firmId: string): Promise<string[]> {
  if (!firmId) return [];
  try {
    const [roster, list, site, added, live] = await Promise.all([
      supabase
        .from("final_rosters")
        .select("entries, dry_list_id")
        .eq("client_id", clientId)
        .is("cleared_at", null)
        .order("confirmed_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase.from("setup_steps").select("published").eq("client_id", clientId).eq("step", "investor_list").maybeSingle(),
      supabase.from("match_site_checks").select("result").eq("firm_id", firmId).maybeSingle(),
      supabase.from("added_funds").select("description, notes, sources").eq("firm_id", firmId).limit(1).maybeSingle(),
      loadLiveDb(supabase).catch(() => null),
    ]);

    const entries = Array.isArray(roster.data?.entries) ? (roster.data.entries as unknown[]).map(obj) : [];
    const entry = entries.find((e) => str(e.firmId, 100) === firmId);
    const source = entry ? (["dry", "brought_back", "added"].includes(str(entry.source)) ? (str(entry.source) as WhyInput["source"]) : null) : null;
    const backed = entry ? strs(entry.backed) : [];
    const comparables = entry ? strs(entry.comparables) : [];

    let criteria: WhyInput["criteria"] = [];
    if (source === "dry" && roster.data?.dry_list_id) {
      const dry = await supabase.from("dry_match_lists").select("steps").eq("id", roster.data.dry_list_id).maybeSingle();
      const steps = Array.isArray(dry.data?.steps) ? (dry.data.steps as unknown[]).map(obj) : [];
      criteria = steps.map((s) => ({ step: str(s.step, 40), labels: strs(s.chosenLabels) }));
    }

    let investments: WhyInput["investments"] = [];
    const companies = [...backed, ...comparables];
    if (companies.length) {
      const { data } = await supabase.from("fund_investments").select("company, round, announced_on, source_url").eq("firm_id", firmId).in("company", companies).limit(10);
      investments = (data ?? []).map((row) => ({
        company: str(row.company, 200),
        round: str(row.round, 60),
        date: str(row.announced_on, 10),
        url: str(row.source_url, 300),
      }));
    }

    const rows = Array.isArray(obj(list.data?.published).rows) ? (obj(list.data?.published).rows as unknown[]).map(obj) : [];
    const row = rows.find((r) => str(r.id, 100) === firmId);

    const firm = live && live.ok ? live.value.db.firms.find((f) => f.id === firmId) : undefined;
    const siteResult = obj(site.data?.result);
    const addedRow = added.data ? obj(added.data) : null;

    return whyLines({
      source,
      criteria,
      backed,
      comparables,
      clientNamed: entry?.clientNamed === true,
      investments,
      profile: firm
        ? {
            type: str(firm.type, 60),
            stages: strs(firm.stages),
            financing: strs(firm.fin),
            industries: strs(firm.ind),
            verticals: strs(firm.vert),
            geography: strs(firm.geo),
            hq: [firm.city, firm.state, firm.country].map((v) => str(v, 80).trim()).filter(Boolean).join(", "),
          }
        : null,
      site: str(siteResult.st, 20) === "ok"
        ? { at: str(siteResult.at, 10), description: str(siteResult.desc, 400), stages: strs(siteResult.stages), sectors: strs(siteResult.sectors) }
        : null,
      added: addedRow
        ? {
            description: str(addedRow.description, 600),
            notes: str(addedRow.notes, 600),
            sources: (Array.isArray(addedRow.sources) ? addedRow.sources : []).map((s) => str(obj(s).url, 300)).filter(Boolean),
          }
        : null,
      listReasons: row ? strs(row.reasons) : [],
      listWhy: row ? str(row.why, 600) : "",
    });
  } catch {
    return [];
  }
}
