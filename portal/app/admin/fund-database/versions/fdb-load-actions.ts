"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import type { Check } from "@/lib/fdb/checks";
import { exportBook, loadStep, prepareLoad, tableCounts, verifyLoad, type LoadPlan, type TabPreview } from "@/lib/fdb/engine";
import { FDB_FOLDER, errorText, storageFiles, supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import type { TabComparison } from "@/lib/fdb/workbook";
import { writeBook } from "@/lib/fdb/workbook";
import { FUND_DB_BUCKET, FUND_DB_MAX_BYTES, FUND_UPLOAD_CHUNK_BYTES } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Upload v13 into the fdb_ tables: send the workbook in pieces, check it (the
// Guide's section 9) and show what would change with nothing written, load it
// in resumable steps, then compare the tables with the file cell by cell.
// Writes only fdb_ tables and the fdb/ storage folder. Matching is untouched.

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const ID = /^[0-9a-f-]{36}$/;
const MAX_PARTS = Math.ceil(FUND_DB_MAX_BYTES / FUND_UPLOAD_CHUNK_BYTES);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Each step stops starting new pieces after this long, well inside maxDuration. */
const STEP_MS = 45_000;

async function admin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? "admin" };
}

export type LoadState = {
  id: string;
  fileName: string;
  status: string;
  checks: Check[];
  shape: string[];
  preview: TabPreview[];
  tablesEmpty: boolean;
  version: string | null;
  pieces: number;
  piecesDone: number;
  verify: TabComparison[] | null;
  error: string | null;
  createdAt: string;
};

type LoadRow = {
  id: string;
  file_name: string;
  folder: string;
  status: string;
  plan: LoadPlan | Record<string, never>;
  checks: { checks?: Check[]; shape?: string[]; preview?: TabPreview[]; tablesEmpty?: boolean };
  progress: string[];
  verify: TabComparison[] | null;
  error: string | null;
  created_at: string;
};

function stateOf(row: LoadRow): LoadState {
  const plan = row.plan as LoadPlan;
  return {
    id: row.id,
    fileName: row.file_name,
    status: row.status,
    checks: row.checks?.checks ?? [],
    shape: row.checks?.shape ?? [],
    preview: row.checks?.preview ?? [],
    tablesEmpty: row.checks?.tablesEmpty ?? false,
    version: plan?.version ?? null,
    pieces: (plan?.tabs ?? []).reduce((sum, tab) => sum + tab.pieces.length, 0),
    piecesDone: (row.progress ?? []).length,
    verify: row.verify,
    error: row.error,
    createdAt: row.created_at,
  };
}

async function getLoad(supabase: ServiceClient, id: string): Promise<LoadRow | null> {
  const { data } = await supabase.from("fdb_loads").select("*").eq("id", id).maybeSingle();
  return (data as LoadRow | null) ?? null;
}

async function setLoad(supabase: ServiceClient, id: string, patch: Partial<LoadRow>) {
  const { error } = await supabase.from("fdb_loads").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(`The load could not be saved: ${error.message}.`);
}

/** The latest upload that is not discarded, for the page. */
export async function latestLoad(): Promise<Result<{ load: LoadState | null }>> {
  const access = await admin();
  if (!access.ok) return access;
  const { data, error } = await access.supabase
    .from("fdb_loads")
    .select("*")
    .neq("status", "discarded")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { ok: true, load: null };
  return { ok: true, load: data ? stateOf(data as LoadRow) : null };
}

/** Starts an upload: one fdb_loads row and a storage folder. */
export async function startFdbUpload(file: { name: string; size: number }): Promise<Result<{ id: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  const name = String(file?.name ?? "").trim();
  const size = Number(file?.size ?? 0);
  if (!/\.xlsx$/i.test(name)) return { ok: false, error: "Drop the .xlsx workbook." };
  if (!(size > 0) || size > FUND_DB_MAX_BYTES) return { ok: false, error: "The file must be under 50 MB." };
  const open = await access.supabase.from("fdb_loads").select("id, status").in("status", ["loading"]).limit(1);
  if (open.error) return { ok: false, error: "The Funds Database tables are not set up yet: run supabase/fdb_tables.sql, then supabase/fdb_functions.sql." };
  if ((open.data ?? []).length) return { ok: false, error: "A load is still running. Finish it first." };
  const id = crypto.randomUUID();
  const { error } = await access.supabase
    .from("fdb_loads")
    .insert({ id, file_name: name, folder: `${FDB_FOLDER}/loads/${id}`, created_by: access.email });
  if (error) return { ok: false, error: `The upload could not start: ${error.message}.` };
  return { ok: true, id };
}

export async function uploadFdbPart(form: FormData): Promise<Result<object>> {
  const access = await admin();
  if (!access.ok) return access;
  const id = String(form.get("id") ?? "");
  const index = Number(form.get("index"));
  const chunk = form.get("chunk");
  if (!ID.test(id) || !Number.isInteger(index) || index < 0 || index >= MAX_PARTS) return { ok: false, error: "Unknown upload." };
  if (!(chunk instanceof Blob) || chunk.size === 0 || chunk.size > FUND_UPLOAD_CHUNK_BYTES) return { ok: false, error: "Upload piece is missing or too large." };
  const { error } = await access.supabase.storage
    .from(FUND_DB_BUCKET)
    .upload(`${FDB_FOLDER}/loads/${id}/parts/${String(index).padStart(4, "0")}`, Buffer.from(await chunk.arrayBuffer()), {
      contentType: "application/octet-stream",
      upsert: true,
    });
  return error ? { ok: false, error: `Upload failed: ${error.message}.` } : { ok: true };
}

/**
 * Joins the pieces, reads the workbook, runs the checks and prepares the load.
 * Writes nothing to the tables.
 */
export async function checkFdbUpload(input: { id: string; parts: number; size: number }): Promise<Result<{ load: LoadState }>> {
  const access = await admin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const id = String(input?.id ?? "");
  const parts = Number(input?.parts);
  if (!ID.test(id) || !Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) return { ok: false, error: "Unknown upload." };
  const row = await getLoad(supabase, id);
  if (!row || row.status !== "uploaded") return { ok: false, error: "This upload is not waiting for a check." };
  const partPaths = Array.from({ length: parts }, (_, index) => `${row.folder}/parts/${String(index).padStart(4, "0")}`);
  try {
    const buffers: Buffer[] = [];
    for (const path of partPaths) {
      const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).download(path);
      if (error || !data) return { ok: false, error: "The upload is incomplete. Upload again." };
      buffers.push(Buffer.from(await data.arrayBuffer()));
    }
    const workbook = Buffer.concat(buffers);
    if (workbook.length !== Number(input.size) || workbook[0] !== 0x50 || workbook[1] !== 0x4b) {
      return { ok: false, error: "The file did not arrive whole, or is not an .xlsx workbook. Upload again." };
    }
    const files = storageFiles(supabase);
    await files.put(`${row.folder}/workbook.xlsx`, workbook, XLSX);
    const prepared = await prepareLoad(supabaseRpc(supabase), files, row.folder, workbook);
    await setLoad(supabase, id, {
      status: "checked",
      plan: prepared.plan,
      checks: { checks: prepared.checks, shape: prepared.shape, preview: prepared.preview, tablesEmpty: prepared.tablesEmpty },
    });
    const saved = await getLoad(supabase, id);
    return saved ? { ok: true, load: stateOf(saved) } : { ok: false, error: "The check could not be saved." };
  } catch (err) {
    await setLoad(supabase, id, { status: "failed", error: errorText(err) }).catch(() => undefined);
    return { ok: false, error: errorText(err) };
  } finally {
    await supabase.storage.from(FUND_DB_BUCKET).remove(partPaths);
  }
}

function canLoad(row: LoadRow): string | null {
  const checks = row.checks?.checks ?? [];
  if ((row.checks?.shape ?? []).length) return "The workbook is not in v13's shape.";
  if (!checks.length || checks.some((check) => !check.ok)) return "The checks did not all pass.";
  if (row.status === "checked" && !row.checks?.tablesEmpty) return "The tables already hold data. A workbook loads only into empty tables; add to them with the add flows.";
  if (!["checked", "loading"].includes(row.status)) return "This upload is not ready to load.";
  return null;
}

/**
 * Writes the next pieces (about 45 seconds' worth). Call until `finished`.
 * When the last piece is in, the ID counters are set and the version recorded.
 */
export async function loadFdbStep(id: string): Promise<Result<{ load: LoadState; finished: boolean }>> {
  const access = await admin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const row = ID.test(String(id)) ? await getLoad(supabase, id) : null;
  if (!row) return { ok: false, error: "Unknown upload." };
  const refusal = canLoad(row);
  if (refusal) return { ok: false, error: refusal };
  const plan = row.plan as LoadPlan;
  const rpc = supabaseRpc(supabase);
  try {
    if (row.status === "checked") {
      // Re-check emptiness right before the first write.
      const counts = await tableCounts(rpc);
      if (Object.values(counts).some((n) => n > 0)) return { ok: false, error: "The tables already hold data. Nothing was written." };
      await setLoad(supabase, id, { status: "loading" });
    }
    const step = await loadStep(rpc, storageFiles(supabase), plan, row.progress ?? [], Date.now() + STEP_MS);
    await setLoad(supabase, id, { progress: step.done });
    if (step.finished) {
      await rpc("fdb_sync_counters", {});
      const { data: existing } = await supabase.from("fdb_versions").select("version").eq("version", plan.version).maybeSingle();
      if (!existing) {
        await rpc("fdb_publish_begin", { p_version: plan.version, p_kind: "Load", p_build: plan.buildDate, p_by: access.email });
        await rpc("fdb_publish_finish", {
          p_version: plan.version,
          p_status: "published",
          p_what: `Loaded from ${row.file_name}.`,
          p_file: `${row.folder}/workbook.xlsx`,
          p_details: { load: id },
        });
      }
      await setLoad(supabase, id, { status: "loaded" });
      revalidatePath("/admin/fund-database/versions");
    }
    const saved = await getLoad(supabase, id);
    return { ok: true, finished: step.finished, load: stateOf(saved ?? row) };
  } catch (err) {
    // The load stays "loading": the next step resumes where it stopped.
    await setLoad(supabase, id, { error: errorText(err) }).catch(() => undefined);
    return { ok: false, error: `${errorText(err)} The pieces written so far are kept; Continue resumes the load.` };
  }
}

/**
 * Compares the tables with the uploaded file, cell by cell, for the given
 * tabs. Call once per group of tabs; the results add up on the load.
 */
export async function verifyFdbLoad(input: { id: string; tabs: string[] }): Promise<Result<{ load: LoadState }>> {
  const access = await admin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const row = ID.test(String(input?.id)) ? await getLoad(supabase, input.id) : null;
  if (!row || !["loaded", "verified"].includes(row.status)) return { ok: false, error: "Load the file before comparing." };
  try {
    const plan = row.plan as LoadPlan;
    const results = await verifyLoad(supabaseRpc(supabase), storageFiles(supabase), plan, input.tabs);
    const merged = [...(row.verify ?? []).filter((entry) => !input.tabs.includes(entry.tab)), ...results];
    const all = plan.tabs.every((tab) => merged.some((entry) => entry.tab === tab.tab));
    const clean = merged.every((entry) => entry.differences === 0 && entry.fileRows === entry.tableRows);
    await setLoad(supabase, row.id, { verify: merged, status: all && clean ? "verified" : "loaded" });
    const saved = await getLoad(supabase, row.id);
    return { ok: true, load: stateOf(saved ?? row) };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Drops an upload that was checked but not loaded. Nothing in the tables changes. */
export async function discardFdbUpload(id: string): Promise<Result<object>> {
  const access = await admin();
  if (!access.ok) return access;
  const row = ID.test(String(id)) ? await getLoad(access.supabase, id) : null;
  if (!row) return { ok: false, error: "Unknown upload." };
  if (!["uploaded", "checked", "failed"].includes(row.status)) return { ok: false, error: "A started load can't be discarded; continue it." };
  await setLoad(access.supabase, id, { status: "discarded" });
  revalidatePath("/admin/fund-database/versions");
  return { ok: true };
}

/** Exports the tables as a workbook to storage; returns its path for the download route. */
export async function exportFdbWorkbook(): Promise<Result<{ path: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    const book = await exportBook(supabaseRpc(access.supabase), writeBook);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const path = `${FDB_FOLDER}/exports/${stamp}.xlsx`;
    await storageFiles(access.supabase).put(path, book, XLSX);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}
