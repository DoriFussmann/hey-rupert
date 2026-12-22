import "server-only";
import { MANDATE_LABELS, readMandates, readStrength } from "@/lib/fdb/mandates";
import {
  dedicatedFunds,
  onlyForOthers,
  type DedicatedFund,
  type MandateFirm,
  type RosterFirm,
} from "@/lib/match/dedicated";
import { confirmedRoster } from "@/lib/match/roster/server";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const PIECE = 300;

function readError(message: string) {
  return `The mandates could not be read from the Funds Database (${message}). If this is new, run portal/supabase/mandate_match.sql.`;
}

/** Every fund with a mandate. Inactive and merged-away firms are left out by fdb_firms_with_mandate. */
async function mandateFirms(supabase: ServiceClient): Promise<Result<MandateFirm[]>> {
  const { data, error } = await supabase.rpc("fdb_firms_with_mandate", { p_mandates: [...MANDATE_LABELS] });
  if (error) return { ok: false, error: readError(error.message) };
  const ids = (Array.isArray(data) ? data : []).map(String);
  const out: MandateFirm[] = [];
  for (let start = 0; start < ids.length; start += PIECE) {
    const { data: rows, error: rowsError } = await supabase
      .from("fdb_firms")
      .select("firm_id, firm_name, website, website_domain, mandate, mandate_strength, mandate_sectors")
      .in("firm_id", ids.slice(start, start + PIECE))
      .returns<Record<string, string | null>[]>();
    if (rowsError) return { ok: false, error: readError(rowsError.message) };
    for (const row of rows ?? []) {
      out.push({
        firmId: String(row.firm_id),
        name: row.firm_name?.trim() || String(row.firm_id),
        website: row.website?.trim() || row.website_domain?.trim() || "",
        mandates: readMandates(row.mandate).labels,
        strength: readStrength(row.mandate_strength),
        sectors: (row.mandate_sectors ?? "").split(";").map((item) => item.trim()).filter(Boolean),
      });
    }
  }
  return { ok: true, value: out };
}

export type Dedicated = {
  funds: DedicatedFund[];
  /** On the roster, but investing only in founders or businesses that aren't ticked. Admin only. */
  others: MandateFirm[];
  /** Step 4 is confirmed, so the roster marks mean something. */
  rosterConfirmed: boolean;
  /** The confirmed roster, and every fund with a mandate (none when no box is ticked). */
  roster: RosterFirm[];
  firms: MandateFirm[];
};

/** The dedicated funds for the ticked boxes, against the confirmed roster. Mandates are not read when no box is ticked. */
export async function loadDedicated(supabase: ServiceClient, clientId: string, boxes: string[]): Promise<Result<Dedicated>> {
  const [firms, saved] = await Promise.all([
    boxes.length > 0 ? mandateFirms(supabase) : { ok: true as const, value: [] },
    confirmedRoster(supabase, clientId),
  ]);
  if (!firms.ok) return firms;
  if (!saved.ok) return saved;
  const roster = (saved.value?.entries ?? []).map(({ firmId, name, website }) => ({ firmId, name, website }));
  return {
    ok: true,
    value: {
      funds: dedicatedFunds(firms.value, boxes, roster),
      others: onlyForOthers(firms.value, boxes, roster),
      rosterConfirmed: saved.value !== null,
      roster,
      firms: firms.value,
    },
  };
}
