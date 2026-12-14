"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { DB_VERSION_FOLDER, dbVersion, dbVersionOfFile, dbVersionPath } from "@/lib/fund-db-versions";
import { FUND_DB_BUCKET, FUND_DB_MAX_BYTES, FUND_UPLOAD_CHUNK_BYTES } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Storing a Fund Database version file. The file is kept as it is: it is not
// read, not imported and not applied to the live database.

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
  return { ok: true as const, supabase: createServiceClient() };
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
