"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { addContact, addDeal, addFirm, linkInvestors, mergeFirms, stageImported, updateFirm, type DealInput, type FlowResult } from "@/lib/fdb/flows";
import { IMPORT_MAX_BYTES, MAX_RECORDS, PIECE_ROWS, piecesFromBook, piecesFromText, type ImportCheck, type ImportKind, type ImportRecord } from "@/lib/fdb/import";
import { checkRecords, convertCheques, loadImportPrompt, readPiece } from "@/lib/fdb/import-server";
import { applyStep, checkStep, exportStep, nextVersion, today, type PublishState } from "@/lib/fdb/publish";
import { FDB_FOLDER, errorText, storageFiles, supabaseRpc } from "@/lib/fdb/server";
import { loadStaging } from "@/lib/fdb/staging-server";
import { readBook, writeBook } from "@/lib/fdb/workbook";
import { createServiceClient } from "@/lib/supabase/admin";
import { fillCompany, fillFirm, loadFillPrompt, loadFormPrompt, suggestContact, suggestDeal, suggestFirm, valueLists, type DealSuggestion, type FillOutcome } from "@/lib/fdb/ai-server";

// Add, edit, merge, link, review and publish for the Funds Database tables.
// Every add or edit is staged; only Publish writes the master tables.

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function admin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  const supabase = createServiceClient();
  return { ok: true as const, supabase, rpc: supabaseRpc(supabase), email: user.email ?? "admin" };
}

const PATH = "/admin/fund-database/db";

async function flow(run: (access: Extract<Awaited<ReturnType<typeof admin>>, { ok: true }>) => Promise<FlowResult>): Promise<FlowResult> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    const result = await run(access);
    if (result.ok) revalidatePath(PATH);
    return result;
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function pickFirms(query: string): Promise<Result<{ firms: { id: string; name: string; country: string | null; domain: string | null; staged: boolean }[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    return { ok: true, firms: (await access.rpc("fdb_pick_firms", { p_query: String(query ?? "").slice(0, 100) })) as never };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function searchNameOnly(query: string): Promise<Result<{ rows: { id: number; name: string; roundId: string; company: string; type: string; date: string | null; lead: boolean }[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    return { ok: true, rows: (await access.rpc("fdb_search_name_only", { p_query: String(query ?? "").slice(0, 100) })) as never };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function stageAddFirm(input: { fields: Record<string, string>; source: string; confirmNew?: boolean; link?: number[] }) {
  return flow((access) => addFirm(access.rpc, access.email, input));
}

export async function stageUpdateFirm(input: { firmId: string; fields: Record<string, string>; source: string; asEdit: boolean; note?: string }) {
  return flow((access) => updateFirm(access.rpc, access.email, input));
}

export async function stageAddContact(input: { firmId: string; fields: Record<string, string>; source: string }) {
  return flow((access) => addContact(access.rpc, access.email, input));
}

export async function stageAddDeal(input: DealInput) {
  return flow((access) => addDeal(access.rpc, access.email, input));
}

export async function stageMerge(input: { from: string; into: string; reason: string }) {
  return flow((access) => mergeFirms(access.rpc, access.email, input));
}

export async function stageLink(input: { firmId: string; rows: number[] }) {
  return flow((access) => linkInvestors(access.rpc, access.email, input));
}

export async function discardBatch(id: string): Promise<Result<object>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    await access.rpc("fdb_discard_batch", { p_batch: id, p_by: access.email });
    revalidatePath(PATH);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function resolveConflict(input: { id: number; choice: "kept" | "replaced" }): Promise<Result<object>> {
  const access = await admin();
  if (!access.ok) return access;
  if (!["kept", "replaced"].includes(input.choice)) return { ok: false, error: "Unknown choice." };
  try {
    await access.rpc("fdb_resolve_conflict", { p_id: Number(input.id), p_choice: input.choice, p_by: access.email });
    revalidatePath(PATH);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

async function saveState(access: Extract<Awaited<ReturnType<typeof admin>>, { ok: true }>, state: PublishState) {
  const { error } = await access.supabase.from("fdb_versions").update({ details: state }).eq("version", state.version).eq("status", "publishing");
  if (error) throw new Error(`The publish could not be saved: ${error.message}.`);
}

/**
 * One step of a publish; call until `done`. Starts a new version when none is
 * publishing, otherwise resumes the one that is.
 */
export async function publishStep(): Promise<Result<{ state: PublishState; done: boolean }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    const staging = await loadStaging(access.supabase);
    const open = staging.publishing;
    let state: PublishState;
    if (!open) {
      if (!staging.batches.length) return { ok: false, error: "Nothing is staged." };
      // Numbered after the last version of any status.
      // Numbered after the last version of any status: a failed version keeps its number.
      state = await applyStep(access.rpc, access.email, { version: nextVersion(staging.versions[0]?.version ?? null), build: today(), batches: staging.batches });
      await saveState(access, state);
      return { ok: true, state, done: false };
    }
    const saved = open.details as Partial<PublishState>;
    if (!saved.step) {
      // An earlier attempt stopped while applying: batches it applied are already published with this version.
      const { data } = await access.supabase.from("fdb_batches").select("id, title, kind, result").eq("published_version", open.version);
      const resume = (data ?? []).map((batch) => ({ batch: String(batch.id), title: String(batch.title), kind: String(batch.kind), result: (batch.result as Record<string, unknown>) ?? {} }));
      state = await applyStep(access.rpc, access.email, { version: open.version, build: open.buildDate, batches: staging.batches, resume });
      await saveState(access, state);
      return { ok: true, state, done: false };
    }
    state = saved as PublishState;
    if (state.step === "applied" || state.step === "failed") {
      if (staging.batches.length) {
        // Batches staged while the publish waited go into this version too.
        state = await applyStep(access.rpc, access.email, { version: state.version, build: state.build, batches: staging.batches, resume: state.applied });
      }
      state = await checkStep(access.rpc, state);
      await saveState(access, state);
      return { ok: true, state, done: false };
    }
    state = await exportStep(access.rpc, storageFiles(access.supabase), `${FDB_FOLDER}/versions`, state, writeBook);
    if (state.step === "failed") await saveState(access, state);
    revalidatePath(PATH);
    return { ok: true, state, done: true };
  } catch (err) {
    return { ok: false, error: `${errorText(err)} Publish again to resume where it stopped.` };
  }
}

/** Writes the workbook of a published version again (when its export failed). */
export async function exportVersionAgain(version: string): Promise<Result<{ path: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    const { data } = await access.supabase.from("fdb_versions").select("version, status, seq").order("seq", { ascending: false }).limit(1).maybeSingle();
    if (!data || data.version !== version || data.status !== "published") return { ok: false, error: "Only the latest published version can be exported again." };
    const { exportBook } = await import("@/lib/fdb/engine");
    const path = `${FDB_FOLDER}/versions/v${version}.xlsx`;
    await storageFiles(access.supabase).put(path, await exportBook(access.rpc, writeBook), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    await access.supabase.from("fdb_versions").update({ file_path: path }).eq("version", version);
    revalidatePath(PATH);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/**
 * Fill with AI, one round: up to 4 firms or companies looked up in parallel
 * (given keys, or the next ones missing the scope's fields). What is found is
 * staged as a fill of empty fields. Call again for more.
 */
export async function aiFillStep(input: { kind: "firm" | "company"; scope: "required" | "all"; keys?: string[] }): Promise<Result<{ outcomes: FillOutcome[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  const kind = input.kind === "company" ? "company" : "firm";
  const scope = input.scope === "all" ? "all" : "required";
  try {
    const keys = input.keys?.filter((key) => /^[A-Za-z0-9_-]{1,40}$/.test(key)).slice(0, 4) ?? null;
    const targets = (await access.rpc("fdb_ai_targets", { p_kind: kind, p_scope: scope, p_keys: keys && keys.length ? keys : null, p_limit: 4 })) as Record<string, unknown>[];
    if (!targets.length) return { ok: true, outcomes: [] };
    const prompt = await loadFillPrompt(access.supabase, kind, scope, access.email);
    if (!prompt.ok) return prompt;
    const outcomes =
      kind === "firm"
        ? await (async () => {
            const lists = await valueLists(access.rpc);
            return Promise.all(
              targets.map((target) =>
                fillFirm(access.rpc, prompt.value, lists, access.email, {
                  firm: target.firm as Record<string, string | null>,
                  contacts: (target.contacts as Record<string, string | null>[]) ?? [],
                  scope,
                }),
              ),
            );
          })()
        : await Promise.all(
            targets.map((target) =>
              fillCompany(access.rpc, prompt.value, access.email, {
                company: target.company as Record<string, string | null>,
                investors: (target.investors as string[]) ?? [],
                scope,
              }),
            ),
          );
    revalidatePath(PATH);
    return { ok: true, outcomes };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Accepts value changes made outside the portal (logged as direct), after they were checked. */
export async function acceptDirectChanges(): Promise<Result<{ accepted: number }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    const accepted = Number(await access.rpc("fdb_accept_direct", { p_by: access.email }));
    revalidatePath(PATH);
    return { ok: true, accepted };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

// ---------------------------------------------------------------------------
// Import from a file or text (Add › From a File or Text).

/** Turns a dropped file or pasted text into pieces for the AI reader. */
export async function importPieces(form: FormData): Promise<Result<{ pieces: string[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    const file = form.get("file");
    const text = String(form.get("text") ?? "");
    let pieces: string[] = [];
    if (file instanceof Blob && file.size > 0) {
      if (file.size > IMPORT_MAX_BYTES) return { ok: false, error: "The file must be under 3 MB. Split it, or paste the rows." };
      const name = String((file as File).name ?? "").toLowerCase();
      const bytes = Buffer.from(await file.arrayBuffer());
      if (/\.xlsx$/.test(name)) pieces = piecesFromBook(await readBook(bytes));
      else if (/\.(csv|tsv|txt)$/.test(name)) pieces = piecesFromText(bytes.toString("utf8"));
      else return { ok: false, error: "Drop a .xlsx, .csv, .tsv or .txt file." };
    } else if (text.trim()) {
      pieces = piecesFromText(text.slice(0, 600_000));
    } else {
      return { ok: false, error: "Drop a file or paste some text." };
    }
    if (!pieces.length) return { ok: false, error: "Nothing to read in it." };
    if (pieces.length > Math.ceil(MAX_RECORDS / PIECE_ROWS) + 2) return { ok: false, error: `That is more than about ${MAX_RECORDS} records: split it into smaller files.` };
    return { ok: true, pieces };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** AI reads one piece into records; each is checked against the database. Nothing is staged. */
export async function importReadPiece(input: { kind: ImportKind; piece: string }): Promise<Result<{ records: ImportRecord[]; checks: ImportCheck[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  const kind = (["firm", "contact", "deal"] as const).includes(input.kind) ? input.kind : "firm";
  try {
    const prompt = await loadImportPrompt(access.supabase, kind, access.email);
    if (!prompt.ok) return prompt;
    const read = await readPiece(prompt.value, kind, String(input.piece ?? "").slice(0, 40_000));
    if (!read.ok) return { ok: false, error: `The AI could not read this part: ${read.error}` };
    const converted = await convertCheques(access.rpc, kind, read.records);
    const checks = await checkRecords(access.rpc, kind, converted.records);
    converted.notes.forEach((note, index) => {
      if (note) checks[index] = { ...checks[index], notes: [...checks[index].notes, note] };
    });
    return { ok: true, records: converted.records, checks };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Checks records again after the person typed in missing values. */
export async function importRecheck(input: { kind: ImportKind; records: ImportRecord[] }): Promise<Result<{ checks: ImportCheck[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  try {
    return { ok: true, checks: await checkRecords(access.rpc, input.kind, (input.records ?? []).slice(0, MAX_RECORDS)) };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Stages the ticked records, each through the same flow as the single forms. */
export async function importStage(input: {
  kind: ImportKind;
  source: string;
  rows: { record: ImportRecord; source?: string | null; differentFund?: boolean; firmId?: string | null }[];
}): Promise<Result<{ results: { ok: boolean; message: string }[] }>> {
  const access = await admin();
  if (!access.ok) return access;
  const results: { ok: boolean; message: string }[] = [];
  for (const row of (input.rows ?? []).slice(0, MAX_RECORDS)) {
    const source = String(row.source ?? "").trim() || String(input.source ?? "").trim();
    if (!source) {
      results.push({ ok: false, message: "Say where it came from (Source)." });
      continue;
    }
    try {
      const result = await stageImported(access.rpc, access.email, input.kind, row.record as Record<string, unknown>, source, {
        differentFund: row.differentFund,
        firmId: row.firmId ?? null,
      });
      results.push(result.ok ? { ok: true, message: `Staged${Object.keys(result.ids).length ? ` (${Object.entries(result.ids).filter(([key]) => key !== "updated").map(([key, id]) => `${key} ${id}`).join(", ")})` : ""}` } : { ok: false, message: result.error });
    } catch (err) {
      results.push({ ok: false, message: errorText(err) });
    }
  }
  revalidatePath(PATH);
  return { ok: true, results };
}

// ---------------------------------------------------------------------------
// Fill With AI inside the Add forms: suggestions only, nothing is staged.

export async function aiSuggestFirm(fields: Record<string, string>): Promise<Result<{ values: Record<string, string>; source: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  if (!fields?.["Firm Name"]?.trim() && !fields?.Website?.trim()) return { ok: false, error: "Type the firm's name or website first." };
  try {
    const prompt = await loadFormPrompt(access.supabase, "fund_db_enrich", access.email);
    if (!prompt.ok) return prompt;
    const result = await suggestFirm(prompt.value, await valueLists(access.rpc), fields);
    return result.ok ? { ok: true, values: result.values, source: result.source } : { ok: false, error: result.error };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function aiSuggestContact(input: { firmId: string; fields: Record<string, string> }): Promise<Result<{ values: Record<string, string>; source: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  const name = [input.fields?.["First Name"], input.fields?.["Last Name"]].filter((part) => part?.trim()).join(" ");
  if (!input.firmId || !name) return { ok: false, error: "Pick the firm and type the person's name first." };
  try {
    const page = (await access.rpc("fdb_firm_page", { p_firm: input.firmId })) as { firm?: Record<string, string | null> } | null;
    const firm = page?.firm ?? {};
    const prompt = await loadFormPrompt(access.supabase, "fund_db_enrich", access.email);
    if (!prompt.ok) return prompt;
    const result = await suggestContact(prompt.value, await valueLists(access.rpc), {
      firm: { "Firm Name": String(firm.firm_name ?? ""), Website: String(firm.website ?? ""), "HQ Country": String(firm.hq_country ?? "") },
      name,
      email: input.fields?.["Work Email"] ?? null,
    });
    return result.ok ? { ok: true, values: result.values, source: result.source } : { ok: false, error: result.error };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

export async function aiSuggestDeal(hints: Record<string, string>): Promise<Result<{ values: DealSuggestion; source: string }>> {
  const access = await admin();
  if (!access.ok) return access;
  if (!hints?.["Company Name"]?.trim()) return { ok: false, error: "Type the company's name first." };
  try {
    const prompt = await loadFormPrompt(access.supabase, "fdb_deal_research", access.email);
    if (!prompt.ok) return prompt;
    const result = await suggestDeal(prompt.value, hints);
    return result.ok ? { ok: true, values: result.values, source: result.source } : { ok: false, error: result.error };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}
