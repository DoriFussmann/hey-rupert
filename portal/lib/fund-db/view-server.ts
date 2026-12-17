import "server-only";

import { isClaudeConfigured } from "@/lib/anthropic";
import { UPDATE_AI_LINES, type ColumnMap } from "@/lib/fund-db/intake";
import { enrichTargets, nextVersion, scanLines, type EnrichScope, type UpdateLine } from "@/lib/fund-db/scan";
import { loadIndex } from "@/lib/fund-db/store-server";
import { hasRecordType } from "@/lib/fund-db/schema";
import type { UpdateView } from "@/lib/fund-db/view";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;

/** The open update, scanned against the version it was read for. Null when none is open. */
export async function loadOpenUpdate(
  supabase: ServiceClient,
): Promise<{ ok: true; update: UpdateView | null } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("fund_db_updates")
    .select("id, input_name, source, base_label, lines, column_map, enrich")
    .eq("status", "open")
    .limit(1)
    .maybeSingle();
  if (error) return { ok: false, error: `The open update could not be read: ${error.message}.` };
  if (!data) return { ok: true, update: null };

  const baseLabel = String(data.base_label);
  const index = await loadIndex(supabase, baseLabel);
  if (!index.ok) return index;
  const lines = (data.lines ?? []) as UpdateLine[];
  const enrich = (data.enrich ?? {}) as Record<string, { scope: EnrichScope; ok: boolean }>;
  const { scans, counts } = scanLines(lines, index.index);
  const layered = hasRecordType(index.index.header);
  const pending = (scope: EnrichScope) =>
    enrichTargets(scans, scope, UPDATE_AI_LINES, layered).filter((target) => {
      const done = enrich[target.key];
      return !done || (done.scope === "required" && scope === "all");
    }).length;
  const map = (data.column_map ?? {}) as Partial<ColumnMap & { reader: "table" | "ai" }>;

  return {
    ok: true,
    update: {
      id: String(data.id),
      inputName: String(data.input_name),
      source: String(data.source),
      baseLabel,
      layered,
      map: { used: map.used ?? [], ignored: map.ignored ?? [], reader: map.reader === "ai" ? "ai" : "table" },
      counts,
      next: nextVersion(baseLabel, counts.toAdd),
      lines: scans.map((scan) => ({
        index: scan.index,
        status: scan.status,
        included: scan.included,
        possibleDuplicate: scan.possibleDuplicate,
        firmNote: scan.firmNote,
        firmId: scan.firm.kind === "existing" ? scan.firm.id : null,
        missingRequired: scan.missingRequired,
        unknown: scan.unknown,
        missingAdditional: scan.missingAdditional,
        values: lines[scan.index].values,
        resolved: scan.resolved,
        ai: lines[scan.index].ai ?? {},
      })),
      ai: {
        configured: isClaudeConfigured(),
        required: pending("required"),
        all: pending("all"),
        failed: Object.values(enrich).filter((item) => !item.ok).length,
      },
    },
  };
}
