import { DB_VERSION_FOLDER, type DbVersion } from "@/lib/fund-db-versions";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;

export type DbVersionFile = { bytes: number; storedAt: string | null };

/** The version files held in storage, by version label ("7.2"). */
export async function listDbVersionFiles(
  supabase: ServiceClient,
  versions: readonly DbVersion[],
): Promise<{ ok: true; files: Record<string, DbVersionFile> } | { ok: false; error: string }> {
  const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).list(DB_VERSION_FOLDER, { limit: 1000 });
  if (error) return { ok: false, error: `The stored files could not be listed: ${error.message}.` };
  const files: Record<string, DbVersionFile> = {};
  for (const version of versions) {
    const stored = (data ?? []).find((item) => item.name === `v${version.label}.xlsx`);
    if (!stored) continue;
    files[version.label] = {
      bytes: Number((stored.metadata as { size?: number } | null)?.size ?? 0),
      storedAt: stored.created_at ?? null,
    };
  }
  return { ok: true, files };
}
