"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { ALL_FIELDS, cleanRules, deltaLine, intakeFileProblem, verdictLine, type Mapping } from "@/lib/fdb/intake";
import { cancelSend, sendStep, type SendProgress } from "@/lib/fdb/intake-send-server";
import { BEING_SENT, DifferentFileError, INTAKE_FOLDER, addVersion, dropVersion, removeTaskRows, scanFile, splitTabs } from "@/lib/fdb/intake-server";
import { errorText } from "@/lib/fdb/server";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Materials: files kept until they are ready for the Funds Database. Nothing
// here stages or publishes; the audit only reads the database.

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const PATH = "/admin/fund-database/db";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function admin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? "admin" };
}

async function run<T>(fileId: string | null, work: (access: Extract<Awaited<ReturnType<typeof admin>>, { ok: true }>) => Promise<T>): Promise<Result<T>> {
  const access = await admin();
  if (!access.ok) return access;
  if (fileId !== null && !UUID.test(fileId)) return { ok: false, error: "Unknown file." };
  try {
    const value = await work(access);
    revalidatePath(PATH);
    if (fileId) revalidatePath(`${PATH}/materials/${fileId}`);
    return { ok: true, ...value };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Step 1 of an upload: a one-time signed upload URL in the file's own folder. `fileId` = a new version of that file. */
export async function createMaterialUpload(input: { name: string; size: number; fileId?: string | null }): Promise<Result<{ fileId: string; path: string; token: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  const name = String(input?.name ?? "").trim();
  const problem = intakeFileProblem({ name, size: Number(input?.size) || 0 });
  if (problem) return { ok: false, error: problem };
  const fileId = input?.fileId ?? randomUUID();
  if (!UUID.test(fileId)) return { ok: false, error: "Unknown file." };
  const extension = name.toLowerCase().match(/\.(xlsx|csv|tsv)$/)![1];
  const path = `${INTAKE_FOLDER}/${fileId}/${randomUUID()}.${extension}`;
  const { data, error } = await access.supabase.storage.from(FUND_DB_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: `Upload could not start: ${error?.message ?? "unknown error"}.` };
  return { ok: true, fileId, path: data.path, token: data.token };
}

/** Step 2: the uploaded object becomes the file's next version and is scanned. */
export async function registerMaterial(input: {
  fileId: string;
  path: string;
  name: string;
  size: number;
  note?: string;
  source?: string;
  /** The admin confirmed a version whose columns differ from the one before. */
  allowReshape?: boolean;
}): Promise<Result<{ fileId: string; line: string; aiNote: string | null; split?: number }> | { ok: false; error: string; differentFile: true }> {
  const fileId = String(input?.fileId ?? "");
  let different: string | null = null;
  const result = await run(fileId, async ({ supabase, email }) => {
    const path = String(input.path ?? "");
    if (!path.startsWith(`${INTAKE_FOLDER}/${fileId}/`) || path.includes("..") || !/^[A-Za-z0-9/_.-]+$/.test(path)) throw new Error("Unknown upload.");
    const name = String(input.name ?? "").trim();
    const problem = intakeFileProblem({ name, size: Number(input.size) || 0 });
    if (problem) throw new Error(problem);
    // A new workbook with several tabs of data: one material per tab, so their to-do lists never mix.
    const known = await supabase.from("fdb_intake_files").select("id").eq("id", fileId).maybeSingle();
    if (known.error) throw new Error(known.error.message);
    if (!known.data && /\.xlsx$/i.test(name)) {
      const split = await splitTabs(supabase, email, { fileId, path, name, source: input.source });
      if (split) {
        const byName = split.byName.length ? ` No AI reading for ${split.byName.join(", ")}: columns matched by name; use Scan Again With AI on their pages.` : "";
        const skipped = `${byName}${split.skipped.length ? ` Not added: ${split.skipped.join(" ")}` : ""}`;
        return { fileId: split.made[0].fileId, split: split.made.length, aiNote: null, line: `${name}: each tab became its own material (${split.made.map((made) => made.title.split(" › ").pop()).join(", ")}).${skipped}` };
      }
    }
    const added = await addVersion(supabase, email, { fileId, path, name, size: Number(input.size) || 0, note: input.note, source: input.source });
    let scanned;
    try {
      scanned = await scanFile(supabase, fileId, email, { sameFileOnly: !input.allowReshape });
    } catch (err) {
      // A file that can't be read, or that looks like another file, is not kept: the material stays as it was.
      await dropVersion(supabase, fileId, added.n, path);
      if (err instanceof DifferentFileError) different = err.message;
      throw err;
    }
    return { fileId, line: `${verdictLine(scanned.verdict)}${scanned.delta ? ` Against version ${scanned.delta.from}: ${deltaLine(scanned.delta)}` : ""}`, aiNote: scanned.aiNote };
  });
  return !result.ok && different ? { ok: false, error: different, differentFile: true } : result;
}

/** The audit, again, on the latest version. `ai`: also re-read the columns and the summary with AI. */
export async function auditMaterial(input: { fileId: string; ai?: boolean }): Promise<Result<{ line: string; aiNote: string | null }>> {
  return run(input?.fileId, async ({ supabase, email }) => {
    const scanned = await scanFile(supabase, input.fileId, email, { ai: !!input.ai });
    return { line: verdictLine(scanned.verdict), aiNote: scanned.aiNote };
  });
}

/** The admin's own column mapping; the file is audited again with it. */
export async function saveMaterialMapping(input: { fileId: string; mapping: Mapping }): Promise<Result<{ line: string }>> {
  return run(input?.fileId, async ({ supabase, email }) => {
    const columns: Record<string, string | null> = {};
    for (const [header, field] of Object.entries(input.mapping?.columns ?? {}).slice(0, 400)) columns[String(header).slice(0, 300)] = field && ALL_FIELDS.includes(field) ? field : null;
    const scanned = await scanFile(supabase, input.fileId, email, { mapping: { sheet: String(input.mapping?.sheet ?? "").slice(0, 200), columns } });
    return { line: verdictLine(scanned.verdict) };
  });
}

export async function saveMaterialOptions(input: { fileId: string; title: string; source: string; note: string; rules: unknown }): Promise<Result<{ line: string }>> {
  return run(input?.fileId, async ({ supabase, email }) => {
    const title = String(input.title ?? "").trim().slice(0, 200);
    if (!title) throw new Error("The file needs a name.");
    const state = await supabase.from("fdb_intake_files").select("status, sent_result").eq("id", input.fileId).maybeSingle();
    if (state.error || !state.data) throw new Error(state.error?.message ?? "Unknown file.");
    if (state.data.status === "sent" || state.data.sent_result) throw new Error(state.data.status === "sent" ? "A file already in the database stays as it is." : BEING_SENT);
    const { error } = await supabase
      .from("fdb_intake_files")
      .update({ title, source: String(input.source ?? "").trim().slice(0, 300), note: String(input.note ?? "").trim().slice(0, 2000), rules: cleanRules(input.rules), updated_at: new Date().toISOString() })
      .eq("id", input.fileId);
    if (error) throw new Error(error.message);
    const scanned = await scanFile(supabase, input.fileId, email);
    return { line: verdictLine(scanned.verdict) };
  });
}

export async function tickMaterialTask(input: { fileId: string; taskId: number; done: boolean }): Promise<Result<object>> {
  return run(input?.fileId, async ({ supabase, email }) => {
    const done = !!input.done;
    const { error } = await supabase
      .from("fdb_intake_tasks")
      // done_by is kept on an untick: it marks the box as the admin's, so the audit doesn't tick it again.
      .update({ done, done_at: done ? new Date().toISOString() : null, done_by: email })
      .eq("id", Number(input.taskId))
      .eq("file_id", input.fileId);
    if (error) throw new Error(error.message);
    // A first tick moves a new file to In Work.
    if (done) await supabase.from("fdb_intake_files").update({ status: "in_work" }).eq("id", input.fileId).eq("status", "new");
    return {};
  });
}

/** Removes the rows a removable task names, as a new version (the upload before it is kept). */
export async function removeMaterialRows(input: { fileId: string; key: string }): Promise<Result<{ removed: number }>> {
  return run(input?.fileId, async ({ supabase, email }) => removeTaskRows(supabase, input.fileId, String(input.key ?? ""), email));
}

export async function archiveMaterial(input: { fileId: string; archived: boolean }): Promise<Result<object>> {
  return run(input?.fileId, async ({ supabase, email }) => {
    const { data, error } = await supabase.from("fdb_intake_files").select("status, sent_result").eq("id", input.fileId).maybeSingle();
    if (error || !data) throw new Error(error?.message ?? "Unknown file.");
    if (data.status === "sent") throw new Error("A file already in the database stays as it is.");
    if (data.sent_result) throw new Error(BEING_SENT);
    const update = await supabase.from("fdb_intake_files").update({ status: input.archived ? "archived" : "in_work", updated_at: new Date().toISOString() }).eq("id", input.fileId);
    if (update.error) throw new Error(update.error.message);
    if (!input.archived) await scanFile(supabase, input.fileId, email);
    return {};
  });
}

/**
 * Send to Database, one step at a time: `start` audits afresh and fixes the
 * plan; each later call stages the next piece, and the last one publishes it
 * as its own version. The page calls it until the state is "published".
 */
export async function sendMaterial(input: { fileId: string; start?: boolean }): Promise<Result<SendProgress>> {
  return run(input?.fileId, async ({ supabase, email }) => sendStep(supabase, input.fileId, email, !!input.start));
}

/** Discards what a send staged, before it is published. */
export async function discardMaterialSend(input: { fileId: string }): Promise<Result<{ warning: string | null }>> {
  return run(input?.fileId, async ({ supabase, email }) => ({ warning: await cancelSend(supabase, input.fileId, email) }));
}
