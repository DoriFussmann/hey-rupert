import "server-only";
import { toContacts, toFirm } from "@/lib/match/added/core";
import { listAddedFunds } from "@/lib/match/added/server";
import { loadLiveDb } from "@/lib/match/db-server";
import type { FundDb } from "@/lib/match/engine/index.mjs";
import type { createServiceClient } from "@/lib/supabase/admin";
import { asOfLabel } from "./fund-data.ts";

// Rupert's fund database for the newsletter's Database Angle: the live
// version (cached in memory by loadLiveDb) plus the funds Rupert added and
// approved, combined the same way as the admin's CSV download. Read only.
// The result stays on the server: only counts from fund-data.ts leave it.

type ServiceClient = ReturnType<typeof createServiceClient>;

/** `addedUnread`: the funds Rupert added could not be read, so the counts leave them out (say so with each table). */
export async function loadFundData(supabase: ServiceClient): Promise<{ ok: true; db: FundDb; asOf: string; addedUnread: boolean } | { ok: false; error: string }> {
  const live = await loadLiveDb(supabase);
  if (!live.ok) return { ok: false, error: live.error };
  // Approved Rupert-added funds carry taxonomy labels as they are (as in the CSV download).
  const approved = await listAddedFunds(supabase, "approved");
  const added = approved.ok ? approved.value : [];
  const ids = new Set(live.value.db.firms.map((firm) => firm.id));
  const extra = added.filter((fund) => !ids.has(fund.firmId));
  const db: FundDb = {
    firms: [...live.value.db.firms, ...extra.map((fund) => toFirm(fund, (_field, label) => label))],
    contacts: [...live.value.db.contacts, ...extra.flatMap(toContacts)],
  };
  return { ok: true, db, asOf: asOfLabel(live.value.version.appliedAt), addedUnread: !approved.ok };
}
