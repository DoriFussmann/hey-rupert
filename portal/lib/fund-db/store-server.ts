import "server-only";

import { DB_VERSIONS, DB_VERSION_FOLDER, dbVersionPath, type DbVersion } from "@/lib/fund-db-versions";
import { DIRECTORY_SHAPE, buildDirectory, type Directory } from "@/lib/fund-db/directory";
import { OVERVIEW_SHAPE, buildOverview, type DbOverview } from "@/lib/fund-db/overview";
import { buildIndex, type DbIndex } from "@/lib/fund-db/scan";
import { DB_SHEET, readSheet, type DbTable } from "@/lib/fund-db/workbook";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export type StoredVersion = DbVersion & { origin: "file" | "update"; source: string | null; createdAt: string | null };

/**
 * The versions, oldest first. `ready` is false while the tables of
 * supabase/fund_db_updates.sql do not exist: the page then shows the versions
 * known in code and Update the DB is off.
 */
export async function loadVersions(supabase: ServiceClient): Promise<{ versions: StoredVersion[]; ready: boolean }> {
  const { data, error } = await supabase
    .from("fund_db_file_versions")
    .select("label, kind, change, what, records, origin, source, created_at")
    .order("seq", { ascending: true });
  if (error || !data || data.length === 0) {
    return { versions: DB_VERSIONS.map((version) => ({ ...version, origin: "file", source: null, createdAt: null })), ready: false };
  }
  return {
    ready: true,
    versions: data.map((row) => ({
      label: String(row.label),
      kind: row.kind as DbVersion["kind"],
      change: String(row.change),
      what: String(row.what),
      records: Number(row.records),
      origin: row.origin === "update" ? "update" : "file",
      source: row.source ? String(row.source) : null,
      createdAt: row.origin === "update" && row.created_at ? String(row.created_at) : null,
    })),
  };
}

export function indexPath(label: string) {
  return `${DB_VERSION_FOLDER}/index/v${label}.json`;
}

/** The version's workbook as a table. */
export async function loadVersionTable(supabase: ServiceClient, label: string): Promise<Result<{ table: DbTable }>> {
  const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).download(dbVersionPath(label));
  if (error || !data) return { ok: false, error: `v${label} has no stored file.` };
  const read = await readSheet(Buffer.from(await data.arrayBuffer()), DB_SHEET);
  if (!read.ok) return read;
  return { ok: true, table: read.table };
}

export async function saveIndex(supabase: ServiceClient, index: DbIndex): Promise<Result<object>> {
  const { error } = await supabase.storage
    .from(FUND_DB_BUCKET)
    .upload(indexPath(index.label), Buffer.from(JSON.stringify(index)), { contentType: "application/json", upsert: true });
  return error ? { ok: false, error: `The version's index could not be saved: ${error.message}.` } : { ok: true };
}

/**
 * What a scan needs to know about a version. Built from the workbook the
 * first time (or when `rebuild` is set) and kept beside it.
 */
export async function loadIndex(supabase: ServiceClient, label: string, rebuild = false): Promise<Result<{ index: DbIndex }>> {
  if (!rebuild) {
    const { data } = await supabase.storage.from(FUND_DB_BUCKET).download(indexPath(label));
    if (data) {
      try {
        const index = JSON.parse(await data.text()) as DbIndex;
        if (index.label === label && Array.isArray(index.emails) && Array.isArray(index.firms)) return { ok: true, index };
      } catch {
        // Unreadable: built again below.
      }
    }
  }
  const loaded = await loadVersionTable(supabase, label);
  if (!loaded.ok) return loaded;
  const index = buildIndex(label, loaded.table);
  const saved = await saveIndex(supabase, index);
  if (!saved.ok) return saved;
  return { ok: true, index };
}

export function overviewPath(label: string) {
  return `${DB_VERSION_FOLDER}/overview/v${label}.json`;
}

export async function saveOverview(supabase: ServiceClient, overview: DbOverview): Promise<void> {
  // Kept beside the version so the next open is instant; a failure only means it is counted again.
  await supabase.storage
    .from(FUND_DB_BUCKET)
    .upload(overviewPath(overview.label), Buffer.from(JSON.stringify(overview)), { contentType: "application/json", upsert: true });
}

/** The version's counts: read from storage, or counted from the workbook the first time. */
export async function loadOverview(supabase: ServiceClient, label: string): Promise<Result<{ overview: DbOverview }>> {
  const { data } = await supabase.storage.from(FUND_DB_BUCKET).download(overviewPath(label));
  if (data) {
    try {
      const overview = JSON.parse(await data.text()) as DbOverview;
      // An overview counted before the shape changed (v11's funds and deals) is counted again.
      if (overview.label === label && overview.shape === OVERVIEW_SHAPE && Array.isArray(overview.groups)) return { ok: true, overview };
    } catch {
      // Unreadable: counted again below.
    }
  }
  const loaded = await loadVersionTable(supabase, label);
  if (!loaded.ok) return loaded;
  const overview = buildOverview(label, loaded.table);
  await saveOverview(supabase, overview);
  return { ok: true, overview };
}

// ---------------------------------------------------------------------------
// The directory (every fund and contact, for search in DB Overview). Stored
// beside the overview; kept in memory by the warm server, one version at a time.

export function directoryPath(label: string) {
  return `${DB_VERSION_FOLDER}/directory/v${label}.json`;
}

let warmDirectory: Directory | null = null;

export async function loadDirectory(supabase: ServiceClient, label: string): Promise<Result<{ directory: Directory }>> {
  if (warmDirectory?.label === label && warmDirectory.shape === DIRECTORY_SHAPE) return { ok: true, directory: warmDirectory };
  const { data } = await supabase.storage.from(FUND_DB_BUCKET).download(directoryPath(label));
  if (data) {
    try {
      const directory = JSON.parse(await data.text()) as Directory;
      if (directory.label === label && directory.shape === DIRECTORY_SHAPE && Array.isArray(directory.firms)) {
        warmDirectory = directory;
        return { ok: true, directory };
      }
    } catch {
      // Unreadable: built again below.
    }
  }
  const loaded = await loadVersionTable(supabase, label);
  if (!loaded.ok) return loaded;
  const directory = buildDirectory(label, loaded.table);
  await supabase.storage
    .from(FUND_DB_BUCKET)
    .upload(directoryPath(label), Buffer.from(JSON.stringify(directory)), { contentType: "application/json", upsert: true });
  warmDirectory = directory;
  return { ok: true, directory };
}
