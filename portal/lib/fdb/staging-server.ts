import "server-only";

import type { PublishState } from "@/lib/fdb/publish";
import type { ServiceClient } from "@/lib/fdb/server";

// Staged batches, open conflicts and versions, for the Staged & Publish,
// Review and Versions tabs.

export type StagedRowView = { id: number; seq: number; tab: string; action: string; mode: string; targetKey: string | null; values: Record<string, string | null>; note: string | null };
export type BatchView = { id: string; kind: string; title: string; source: string; clientRef: string | null; createdBy: string | null; createdAt: string; rows: StagedRowView[] };
export type ConflictView = {
  id: number; tab: string; targetKey: string; column: string; current: string | null; proposed: string | null; source: string | null;
  note: string | null; version: string | null; createdAt: string; label: string | null;
};
export type VersionView = {
  version: string; kind: string; status: string; buildDate: string; what: string; counts: Record<string, number>; file: string | null;
  createdBy: string | null; createdAt: string; details: Partial<PublishState> & { load?: string };
};
export type Staging = {
  batches: BatchView[];
  conflicts: ConflictView[];
  conflictCount: number;
  versions: VersionView[];
  latest: string | null;
  publishing: VersionView | null;
};

const EMPTY: Staging = { batches: [], conflicts: [], conflictCount: 0, versions: [], latest: null, publishing: null };

export async function loadStaging(supabase: ServiceClient): Promise<Staging> {
  const [batches, conflicts, versions] = await Promise.all([
    supabase.from("fdb_batches").select("id, kind, title, source, client_ref, created_by, created_at").eq("status", "staged").order("created_at").limit(500),
    supabase.from("fdb_conflicts").select("*", { count: "exact" }).eq("status", "open").order("id").limit(200),
    supabase.from("fdb_versions").select("*").order("seq", { ascending: false }).limit(100),
  ]);
  if (batches.error || versions.error) return EMPTY;
  const ids = (batches.data ?? []).map((batch) => batch.id);
  const rows = ids.length
    ? await supabase.from("fdb_staged").select("id, batch_id, seq, tab, action, mode, target_key, values, note").in("batch_id", ids).eq("status", "staged").order("seq")
    : { data: [] as Record<string, unknown>[] };
  const byBatch = new Map<string, StagedRowView[]>();
  for (const row of (rows.data ?? []) as Record<string, unknown>[]) {
    const list = byBatch.get(String(row.batch_id)) ?? [];
    list.push({
      id: Number(row.id),
      seq: Number(row.seq),
      tab: String(row.tab),
      action: String(row.action),
      mode: String(row.mode),
      targetKey: (row.target_key as string | null) ?? null,
      values: (row.values as Record<string, string | null>) ?? {},
      note: (row.note as string | null) ?? null,
    });
    byBatch.set(String(row.batch_id), list);
  }
  const conflictRows = (conflicts.data ?? []) as Record<string, unknown>[];
  // Names for the firms in review.
  const firmIds = Array.from(new Set(conflictRows.filter((row) => row.tab === "fdb_firms").map((row) => String(row.target_key))));
  const names = new Map<string, string>();
  if (firmIds.length) {
    const { data } = await supabase.from("fdb_firms").select("firm_id, firm_name").in("firm_id", firmIds);
    for (const firm of data ?? []) names.set(String(firm.firm_id), String(firm.firm_name));
  }
  const versionViews: VersionView[] = ((versions.data ?? []) as Record<string, unknown>[]).map((row) => ({
    version: String(row.version),
    kind: String(row.kind),
    status: String(row.status),
    buildDate: String(row.build_date),
    what: String(row.what ?? ""),
    counts: (row.counts as Record<string, number>) ?? {},
    file: (row.file_path as string | null) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
    createdAt: String(row.created_at),
    details: (row.details as VersionView["details"]) ?? {},
  }));
  return {
    batches: ((batches.data ?? []) as Record<string, unknown>[]).map((batch) => ({
      id: String(batch.id),
      kind: String(batch.kind),
      title: String(batch.title),
      source: String(batch.source),
      clientRef: (batch.client_ref as string | null) ?? null,
      createdBy: (batch.created_by as string | null) ?? null,
      createdAt: String(batch.created_at),
      rows: byBatch.get(String(batch.id)) ?? [],
    })),
    conflicts: conflictRows.map((row) => ({
      id: Number(row.id),
      tab: String(row.tab),
      targetKey: String(row.target_key),
      column: String(row.column_name),
      current: (row.current_value as string | null) ?? null,
      proposed: (row.proposed_value as string | null) ?? null,
      source: (row.source as string | null) ?? null,
      note: (row.note as string | null) ?? null,
      version: (row.version as string | null) ?? null,
      createdAt: String(row.created_at),
      label: row.tab === "fdb_firms" ? (names.get(String(row.target_key)) ?? null) : null,
    })),
    conflictCount: conflicts.count ?? conflictRows.length,
    versions: versionViews,
    latest: versionViews.find((version) => version.status === "published")?.version ?? null,
    publishing: versionViews.find((version) => version.status === "publishing") ?? null,
  };
}
