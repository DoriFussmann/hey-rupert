"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { DB_VERSION_FOLDER, dbVersion, dbVersionOfFile, dbVersionPath } from "@/lib/fund-db-versions";
import { FUND_DB_BUCKET, FUND_DB_MAX_BYTES, FUND_UPLOAD_CHUNK_BYTES } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";
import { compareVersions, describeComparison, isLaterVersion, versionLabelOfFile, type VersionComparison } from "@/lib/fund-db/compare";
import { buildOverview, type DbOverview } from "@/lib/fund-db/overview";
import { buildIndex, type DbIndex } from "@/lib/fund-db/scan";
import { loadVersionTable, loadVersions, saveIndex, saveOverview } from "@/lib/fund-db/store-server";
import { DB_SHEET, readSheet } from "@/lib/fund-db/workbook";

// Storing a Fund Database version file. A file for a known version is kept as
// it is. A file for a new version (after the latest) is read and compared with
// the latest version before it is recorded. Neither is applied to the live
// matching data.

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const TICKET = /^[0-9a-f-]{36}$/;
const MAX_PARTS = Math.ceil(FUND_DB_MAX_BYTES / FUND_UPLOAD_CHUNK_BYTES);

async function requireAdmin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") {
    return { ok: false as const, error: "You do not have permission to do that." };
  }
  if (!isServiceRoleConfigured()) {
    return { ok: false as const, error: "Service role key is not configured." };
  }
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? null };
}

function partPath(ticket: string, index: number) {
  return `${DB_VERSION_FOLDER}/incoming/${ticket}/${String(index).padStart(4, "0")}`;
}

async function hasFile(supabase: ReturnType<typeof createServiceClient>, label: string) {
  const { data, error } = await supabase.storage
    .from(FUND_DB_BUCKET)
    .list(DB_VERSION_FOLDER, { limit: 10, search: `v${label}.xlsx` });
  if (error) return { ok: false as const, error: `The stored files could not be checked: ${error.message}.` };
  return { ok: true as const, exists: (data ?? []).some((item) => item.name === `v${label}.xlsx`) };
}

/** Checks a file before any of it is sent, and names the version it belongs to. */
export async function startVersionUpload(file: { name: string; size: number }): Promise<Result<{ ticket: string; label: string }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const name = String(file?.name ?? "");
  const size = Number(file?.size ?? 0);
  const version = dbVersionOfFile(name);
  if (!version) {
    return { ok: false, error: "Not a known version file. The name must end like “v7.2.xlsx”." };
  }
  if (!(size > 0) || size > FUND_DB_MAX_BYTES) {
    return { ok: false, error: "The file must be under 50 MB." };
  }
  const stored = await hasFile(access.supabase, version.label);
  if (!stored.ok) return stored;
  if (stored.exists) return { ok: false, error: `v${version.label} already has a file. A stored version is not replaced.` };
  return { ok: true, ticket: randomUUID(), label: version.label };
}

/** Stores one piece of the file (each piece is under the hosting request limit). */
export async function uploadVersionChunk(form: FormData): Promise<Result<object>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const ticket = String(form.get("ticket") ?? "");
  const index = Number(form.get("index"));
  const chunk = form.get("chunk");
  if (!TICKET.test(ticket) || !Number.isInteger(index) || index < 0 || index >= MAX_PARTS) {
    return { ok: false, error: "Unknown upload." };
  }
  if (!(chunk instanceof Blob) || chunk.size === 0 || chunk.size > FUND_UPLOAD_CHUNK_BYTES) {
    return { ok: false, error: "Upload piece is missing or too large." };
  }
  const { error } = await access.supabase.storage
    .from(FUND_DB_BUCKET)
    .upload(partPath(ticket, index), Buffer.from(await chunk.arrayBuffer()), {
      contentType: "application/octet-stream",
      upsert: true,
    });
  return error ? { ok: false, error: `Upload failed: ${error.message}.` } : { ok: true };
}

/** Joins the pieces and keeps the file as its version. Refuses to replace a stored version. */
export async function finishVersionUpload(input: {
  ticket: string;
  label: string;
  parts: number;
  size: number;
}): Promise<Result<{ label: string }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const ticket = String(input?.ticket ?? "");
  const version = dbVersion(String(input?.label ?? ""));
  const count = Number(input?.parts);
  const size = Number(input?.size);
  if (!TICKET.test(ticket) || !version || !Number.isInteger(count) || count < 1 || count > MAX_PARTS) {
    return { ok: false, error: "Unknown upload." };
  }
  const pieces = Array.from({ length: count }, (_, index) => partPath(ticket, index));
  const removePieces = () => supabase.storage.from(FUND_DB_BUCKET).remove(pieces);

  try {
    const buffers: Buffer[] = [];
    for (const piece of pieces) {
      const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).download(piece);
      if (error || !data) {
        return { ok: false, error: `The upload is incomplete: ${error?.message ?? "missing piece"}. Upload again.` };
      }
      buffers.push(Buffer.from(await data.arrayBuffer()));
    }
    const workbook = Buffer.concat(buffers);
    if (workbook.length !== size || workbook.length > FUND_DB_MAX_BYTES) {
      return { ok: false, error: "The file did not arrive whole. Upload again." };
    }
    // An .xlsx is a zip archive: it starts with "PK".
    if (workbook[0] !== 0x50 || workbook[1] !== 0x4b) {
      return { ok: false, error: "That is not an .xlsx workbook." };
    }
    // upsert false: storage itself refuses to overwrite a stored version.
    const { error } = await supabase.storage
      .from(FUND_DB_BUCKET)
      .upload(dbVersionPath(version.label), workbook, { contentType: XLSX, upsert: false });
    if (error) {
      const exists = /exist|duplicate/i.test(error.message);
      return {
        ok: false,
        error: exists
          ? `v${version.label} already has a file. A stored version is not replaced.`
          : `The file could not be saved: ${error.message}.`,
      };
    }
    revalidatePath("/admin/fund-database/versions");
    return { ok: true, label: version.label };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Upload failed." };
  } finally {
    await removePieces();
  }
}

// ---------------------------------------------------------------------------
// Adding a new version from a file (v11 on): a workbook made outside the app,
// named for a version after the latest. It is compared with the latest version
// so the admin sees anything it would drop, and only then recorded.

function incomingFile(ticket: string) {
  return `${DB_VERSION_FOLDER}/incoming/${ticket}/version.xlsx`;
}
function incomingJson(ticket: string, kind: "index" | "overview") {
  return `${DB_VERSION_FOLDER}/incoming/${ticket}/${kind}.json`;
}

/** Checks the name of a file offered as a new version. */
export async function startNewVersion(file: { name: string; size: number }): Promise<Result<{ ticket: string; label: string }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const name = String(file?.name ?? "");
  const size = Number(file?.size ?? 0);
  const label = versionLabelOfFile(name);
  if (!label) return { ok: false, error: "The name must end like “v11.xlsx”." };
  if (!(size > 0) || size > FUND_DB_MAX_BYTES) return { ok: false, error: "The file must be under 50 MB." };
  const { versions, ready } = await loadVersions(access.supabase);
  if (!ready) return { ok: false, error: "Versions are not set up yet: supabase/fund_db_updates.sql has not been run." };
  const latest = versions[versions.length - 1];
  if (!isLaterVersion(label, latest.label)) {
    return { ok: false, error: `v${label} is not after the latest version (v${latest.label}). A new version needs a higher number.` };
  }
  if (versions.some((version) => version.label === label)) return { ok: false, error: `v${label} already exists.` };
  const stored = await hasFile(access.supabase, label);
  if (!stored.ok) return stored;
  if (stored.exists) return { ok: false, error: `A file for v${label} is already stored. A stored version is not replaced.` };
  return { ok: true, ticket: randomUUID(), label };
}

export type NewVersionCheck = VersionComparison & { label: string; latest: string; suggested: string; fileName: string };

/** Joins the pieces, reads the workbook and compares it with the latest version. Nothing is recorded yet. */
export async function checkNewVersion(input: {
  ticket: string;
  label: string;
  parts: number;
  size: number;
  fileName: string;
}): Promise<Result<{ check: NewVersionCheck }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const ticket = String(input?.ticket ?? "");
  const label = String(input?.label ?? "");
  const count = Number(input?.parts);
  const size = Number(input?.size);
  if (!TICKET.test(ticket) || !/^\d+(\.\d+)?$/.test(label) || !Number.isInteger(count) || count < 1 || count > MAX_PARTS) {
    return { ok: false, error: "Unknown upload." };
  }
  const pieces = Array.from({ length: count }, (_, index) => partPath(ticket, index));
  try {
    const buffers: Buffer[] = [];
    for (const piece of pieces) {
      const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).download(piece);
      if (error || !data) return { ok: false, error: `The upload is incomplete: ${error?.message ?? "missing piece"}. Upload again.` };
      buffers.push(Buffer.from(await data.arrayBuffer()));
    }
    const workbook = Buffer.concat(buffers);
    if (workbook.length !== size) return { ok: false, error: "The file did not arrive whole. Upload again." };
    if (workbook[0] !== 0x50 || workbook[1] !== 0x4b) return { ok: false, error: "That is not an .xlsx workbook." };

    const { versions } = await loadVersions(supabase);
    const latest = versions[versions.length - 1];
    if (!isLaterVersion(label, latest.label)) return { ok: false, error: `The latest version is now v${latest.label}. Start again.` };
    const read = await readSheet(workbook, DB_SHEET);
    if (!read.ok) return read;
    const base = await loadVersionTable(supabase, latest.label);
    if (!base.ok) return base;
    const comparison = compareVersions(base.table, read.table);
    base.table.rows.length = 0;
    if (comparison.missingKeyColumns.length > 0) {
      return { ok: false, error: `The file lacks columns every version needs: ${comparison.missingKeyColumns.join(", ")}.` };
    }

    // Kept for Add: the file as it came, and its index and counts, so Add need not read it again.
    const index = buildIndex(label, read.table);
    const overview = buildOverview(label, read.table);
    const keep = async (path: string, body: Buffer, contentType: string) =>
      supabase.storage.from(FUND_DB_BUCKET).upload(path, body, { contentType, upsert: true });
    for (const [path, body, type] of [
      [incomingFile(ticket), workbook, XLSX],
      [incomingJson(ticket, "index"), Buffer.from(JSON.stringify(index)), "application/json"],
      [incomingJson(ticket, "overview"), Buffer.from(JSON.stringify(overview)), "application/json"],
    ] as [string, Buffer, string][]) {
      const { error } = await keep(path, body, type);
      if (error) return { ok: false, error: `The file could not be kept for review: ${error.message}.` };
    }
    return {
      ok: true,
      check: {
        ...comparison,
        label,
        latest: latest.label,
        suggested: describeComparison(comparison),
        fileName: String(input?.fileName ?? "").slice(0, 200),
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The file could not be checked." };
  } finally {
    await supabase.storage.from(FUND_DB_BUCKET).remove(pieces);
  }
}

/** Records the checked file as the new latest version. */
export async function addNewVersion(input: {
  ticket: string;
  label: string;
  what: string;
  /** The kind of change, e.g. "Schema" when fields were added. */
  change: string;
  fileName: string;
}): Promise<Result<{ label: string }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const ticket = String(input?.ticket ?? "");
  const label = String(input?.label ?? "");
  const what = String(input?.what ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!TICKET.test(ticket) || !/^\d+(\.\d+)?$/.test(label)) return { ok: false, error: "Unknown upload." };
  if (!what) return { ok: false, error: "Say what changed in this version." };

  const { versions, ready } = await loadVersions(supabase);
  if (!ready) return { ok: false, error: "Versions are not set up yet." };
  const latest = versions[versions.length - 1];
  if (!isLaterVersion(label, latest.label)) return { ok: false, error: `The latest version is now v${latest.label}. Start again.` };

  const indexFile = await supabase.storage.from(FUND_DB_BUCKET).download(incomingJson(ticket, "index"));
  const overviewFile = await supabase.storage.from(FUND_DB_BUCKET).download(incomingJson(ticket, "overview"));
  if (indexFile.error || !indexFile.data || overviewFile.error || !overviewFile.data) {
    return { ok: false, error: "The checked file is no longer there. Drop it again." };
  }
  const index = JSON.parse(await indexFile.data.text()) as DbIndex;
  const overview = JSON.parse(await overviewFile.data.text()) as DbOverview;
  if (index.label !== label) return { ok: false, error: "The checked file is for another version. Drop it again." };

  // The file first (storage refuses to overwrite a stored version), then its row.
  const path = dbVersionPath(label);
  const moved = await supabase.storage.from(FUND_DB_BUCKET).move(incomingFile(ticket), path);
  if (moved.error) {
    const exists = /exist|duplicate/i.test(moved.error.message);
    return { ok: false, error: exists ? `A file for v${label} is already stored. A stored version is not replaced.` : `The file could not be stored: ${moved.error.message}.` };
  }
  const { data: last } = await supabase.from("fund_db_file_versions").select("seq").order("seq", { ascending: false }).limit(1).maybeSingle();
  const inserted = await supabase.from("fund_db_file_versions").insert({
    label,
    seq: Number(last?.seq ?? versions.length) + 1,
    kind: label.includes(".") ? "Point" : "Major",
    change: String(input?.change ?? "").trim().slice(0, 60) || "Records",
    what,
    records: index.health.records,
    origin: "file",
    source: String(input?.fileName ?? "").slice(0, 200) || null,
    created_by: access.email,
  });
  if (inserted.error) {
    // Not a version: the file goes back so nothing half-made stays.
    await supabase.storage.from(FUND_DB_BUCKET).move(path, incomingFile(ticket));
    return { ok: false, error: `v${label} could not be recorded: ${inserted.error.message}. Nothing was added.` };
  }
  // From here the version exists; the rest is bookkeeping.
  await saveIndex(supabase, index);
  await saveOverview(supabase, overview);
  await supabase.storage.from(FUND_DB_BUCKET).remove([incomingJson(ticket, "index"), incomingJson(ticket, "overview")]);
  revalidatePath("/admin/fund-database/versions");
  return { ok: true, label };
}

/** Drops a file that was checked but not added. */
export async function discardNewVersion(ticket: string): Promise<Result<object>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!TICKET.test(String(ticket ?? ""))) return { ok: false, error: "Unknown upload." };
  await access.supabase.storage
    .from(FUND_DB_BUCKET)
    .remove([incomingFile(ticket), incomingJson(ticket, "index"), incomingJson(ticket, "overview")]);
  return { ok: true };
}
