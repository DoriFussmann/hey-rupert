import "server-only";

import { randomUUID } from "node:crypto";
import { stageImported } from "@/lib/fdb/flows";
import { withoutRows, type PlanItem } from "@/lib/fdb/intake";
import { NO_COUNTS, addCounts, firmRows, sendLine, type SendState } from "@/lib/fdb/intake-send";
import { INTAKE_FOLDER, addVersion, auditVersion, loadFile, readStored, scanFile, sending } from "@/lib/fdb/intake-server";
import { publishOwnBatches } from "@/lib/fdb/matching";
import { FdbError, storageFiles, supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import { writeBook } from "@/lib/fdb/workbook";
import { FUND_DB_BUCKET } from "@/lib/match/shared";

// Send to Database: a material's passing rows go through Staged & Publish as
// their own version. It runs in short steps the page calls one after another
// (start → stage in pieces → publish), and what it has done so far is kept on
// the material, so a closed tab or a failed publish can be picked up again.
// Nothing is written to the data tables here: Publish does that, by the same
// rules as every other change.

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Firms per staged batch: small enough for one statement at publish. */
const PIECE = 100;
/** How long one step may keep staging before it hands back to the page. */
const STEP_MS = 30_000;

type PlanDoc = { title: string; n: number; source: string; conflicts: "keep" | "review"; items: PlanItem[]; leftRows: number[] };
export type SendProgress = { state: SendState["state"]; next: number; total: number; line: string; version: string | null; leftoverId: string | null; error: string | null };

async function save(supabase: ServiceClient, fileId: string, send: SendState | null, extra: Record<string, unknown> = {}) {
  const { error } = await supabase.from("fdb_intake_files").update({ sent_result: send, updated_at: new Date().toISOString(), ...extra }).eq("id", fileId);
  if (error) throw new FdbError(`Materials: ${error.message}`);
}

function progress(send: SendState): SendProgress {
  const line =
    send.state === "published"
      ? sendLine(send.counts, send.left)
      : send.state === "staged"
        ? `All ${send.total.toLocaleString("en-US")} staged; publishing…`
        : `${send.next.toLocaleString("en-US")} of ${send.total.toLocaleString("en-US")} staged…`;
  return { state: send.state, next: send.next, total: send.total, line, version: send.version ?? null, leftoverId: send.leftoverId ?? null, error: send.error ?? null };
}

/** Audits the latest version afresh and fixes what will be sent: the plan is stored beside the file. */
async function start(supabase: ServiceClient, fileId: string): Promise<SendState> {
  const loaded = await loadFile(supabase, fileId);
  const version = loaded?.versions[0];
  if (!loaded || !version) throw new FdbError("Unknown file.");
  const { file } = loaded;
  if (file.status === "sent") throw new FdbError("This file is already in the database.");
  if (file.status === "archived") throw new FdbError("Restore the file before sending it.");
  if (sending(file)) throw new FdbError("This file is already being sent: continue or discard that.");
  const audited = await auditVersion(supabase, file, version);
  if (!audited.result.plan.length) throw new FdbError("No row passes the audit yet: there is nothing to send.");
  const doc: PlanDoc = {
    title: file.title,
    n: version.n,
    source: file.source.trim() || file.title,
    conflicts: file.rules.conflicts,
    items: audited.result.plan,
    leftRows: audited.result.rows.filter((row) => row.state === "fail").map((row) => row.row),
  };
  const planPath = `${INTAKE_FOLDER}/${fileId}/send-v${version.n}-${randomUUID()}.json`;
  await storageFiles(supabase).put(planPath, Buffer.from(JSON.stringify(doc)), "application/json");
  const send: SendState = { state: "staging", n: version.n, total: doc.items.length, next: 0, batchIds: [], counts: { ...NO_COUNTS }, left: doc.leftRows.length, failedRows: [], notes: [], planPath, startedAt: new Date().toISOString() };
  await save(supabase, fileId, send);
  return send;
}

async function readPlan(supabase: ServiceClient, send: SendState): Promise<PlanDoc> {
  return JSON.parse((await storageFiles(supabase).get(send.planPath)).toString("utf8")) as PlanDoc;
}

async function currentRows(supabase: ServiceClient, table: "fdb_firms" | "fdb_contacts", key: "firm_id" | "contact_id", ids: string[]): Promise<Record<string, Record<string, string | null>>> {
  const out: Record<string, Record<string, string | null>> = {};
  for (let from = 0; from < ids.length; from += 100) {
    const { data, error } = await supabase.from(table).select("*").in(key, ids.slice(from, from + 100));
    if (error) throw new FdbError(`Materials: ${error.message}`);
    for (const row of (data ?? []) as unknown as Record<string, string | null>[]) out[String(row[key])] = row;
  }
  return out;
}

/** Stages the next piece of the plan (firms in batches of PIECE, deals one by one) until the step's time is up. */
async function stageNext(supabase: ServiceClient, fileId: string, actor: string, sendIn: SendState): Promise<SendState> {
  const rpc = supabaseRpc(supabase);
  const doc = await readPlan(supabase, sendIn);
  let send = sendIn;
  const began = Date.now();
  const fx = ((await rpc("fdb_fx", {})) ?? {}) as Record<string, number>;
  while (send.next < doc.items.length && Date.now() - began < STEP_MS) {
    const item = doc.items[send.next];
    if (item.kind === "deal") {
      const result = await stageImported(rpc, actor, "deal", item.record, item.source ?? doc.source);
      send = result.ok
        ? { ...send, next: send.next + 1, batchIds: [...send.batchIds, result.batchId], counts: addCounts(send.counts, { ...NO_COUNTS, deals: 1 }) }
        : { ...send, next: send.next + 1, left: send.left + item.rows.length, failedRows: [...send.failedRows, ...item.rows], notes: [...send.notes, `Row ${item.rows[0]} (${item.label}): ${result.error}`].slice(-200) };
      await save(supabase, fileId, send);
      continue;
    }
    let end = send.next;
    while (end < doc.items.length && end - send.next < PIECE && doc.items[end].kind === "firm") end += 1;
    const piece = doc.items.slice(send.next, end) as Extract<PlanItem, { kind: "firm" }>[];
    const [firmsNow, contactsNow] = await Promise.all([
      currentRows(supabase, "fdb_firms", "firm_id", piece.map((entry) => entry.firmId).filter((id): id is string => !!id)),
      currentRows(supabase, "fdb_contacts", "contact_id", piece.flatMap((entry) => entry.people.map((person) => person.id)).filter((id): id is string => !!id)),
    ]);
    const rows = [];
    let counts = { ...NO_COUNTS };
    const notes: string[] = [];
    for (const entry of piece) {
      const ids = {
        firm: entry.firmId ? null : String(await rpc("fdb_next_id", { p_series: "F" })),
        contacts: [] as (string | null)[],
      };
      for (const person of entry.people) ids.contacts.push(person.id ? null : String(await rpc("fdb_next_id", { p_series: "P" })));
      const made = firmRows(entry, ids, entry.source ?? doc.source, { firm: entry.firmId ? firmsNow[entry.firmId] : null, contacts: contactsNow }, doc.conflicts, fx);
      rows.push(...made.rows);
      counts = addCounts(counts, made.counts);
      notes.push(...made.notes);
    }
    const batchIds = [...send.batchIds];
    if (rows.length) {
      batchIds.push(String(await rpc("fdb_stage", { p_kind: "material", p_title: `Material “${doc.title}” v${doc.n}: firms ${send.next + 1} to ${end} of ${doc.items.length}`, p_source: doc.source, p_client_ref: null, p_by: actor, p_rows: rows })));
    }
    send = { ...send, next: end, batchIds, counts: addCounts(send.counts, counts), notes: [...send.notes, ...notes].slice(-200) };
    await save(supabase, fileId, send);
  }
  if (send.next >= doc.items.length) {
    send = { ...send, state: "staged" };
    await save(supabase, fileId, send);
  }
  return send;
}

/** The rows that stayed behind become a material of their own, with the same columns and options. */
async function leftover(supabase: ServiceClient, fileId: string, actor: string, send: SendState, versionLabel: string | null): Promise<string | null> {
  const doc = await readPlan(supabase, send);
  const keep = new Set([...doc.leftRows, ...send.failedRows]);
  if (!keep.size) return null;
  const loaded = await loadFile(supabase, fileId);
  const version = loaded?.versions.find((entry) => entry.n === send.n);
  if (!loaded || !version) return null;
  const book = await readStored(supabase, version);
  const name = loaded.file.mapping?.sheet && book[loaded.file.mapping.sheet] ? loaded.file.mapping.sheet : Object.keys(book)[0];
  const sheet = name ? book[name] : undefined;
  if (!sheet) return null;
  const remove = new Set(sheet.rows.map((_, index) => index + 2).filter((row) => !keep.has(row)));
  const left = withoutRows(sheet, remove);
  const bytes = await writeBook([{ name, header: left.header, rows: left.rows }]);
  const id = randomUUID();
  const path = `${INTAKE_FOLDER}/${id}/${randomUUID()}.xlsx`;
  await storageFiles(supabase).put(path, bytes, XLSX);
  const base = version.fileName.replace(/\.[a-z]+$/i, "");
  await addVersion(supabase, actor, {
    fileId: id,
    path,
    name: `${base} (leftover).xlsx`,
    size: bytes.length,
    title: `${loaded.file.title} (leftover)`.slice(0, 200),
    source: loaded.file.source,
    note: `The ${left.rows.length} row${left.rows.length === 1 ? "" : "s"} of “${loaded.file.title}” v${send.n} that did not pass when it was sent to the database${versionLabel ? ` (version ${versionLabel})` : ""}.`,
  });
  const copied = await supabase.from("fdb_intake_files").update({ rules: loaded.file.rules, mapping: loaded.file.mapping }).eq("id", id);
  if (copied.error) throw new FdbError(`Materials: ${copied.error.message}`);
  // The same columns as the file it came from: no AI reading needed.
  await scanFile(supabase, id, actor, loaded.file.mapping ? { mapping: loaded.file.mapping } : {});
  return id;
}

/** Publishes what was staged as its own version, then closes the material. */
async function publish(supabase: ServiceClient, fileId: string, actor: string, send: SendState): Promise<SendState> {
  const doc = await readPlan(supabase, send);
  let version: string | null = null;
  if (send.batchIds.length) {
    const result = await publishOwnBatches(supabaseRpc(supabase), actor, send.batchIds, { waitMs: 60_000, label: `Material “${doc.title}” v${doc.n}` });
    if (!result.ok) {
      const failed = { ...send, error: `${result.error}${result.failed?.length ? ` Failed checks: ${result.failed.join(", ")}.` : ""}` };
      await save(supabase, fileId, failed);
      return failed;
    }
    version = result.version;
    if (result.warnings.length) send = { ...send, notes: [...send.notes, ...result.warnings].slice(-200) };
  }
  // Published: from here the data is in. The material is closed first; the leftover file is extra.
  let done: SendState = { ...send, state: "published", version, error: null };
  await save(supabase, fileId, done, { status: "sent", sent_version: version });
  try {
    done = { ...done, leftoverId: await leftover(supabase, fileId, actor, done, version) };
  } catch (err) {
    done = { ...done, notes: [...done.notes, `The leftover file could not be made: ${err instanceof Error ? err.message : "unknown error"}`] };
  }
  await save(supabase, fileId, done);
  return done;
}

/** One step of a send. `begin`: start a new one (audits afresh). Call again until the state is "published" or an error comes back. */
export async function sendStep(supabase: ServiceClient, fileId: string, actor: string, begin: boolean): Promise<SendProgress> {
  if (begin) return progress(await start(supabase, fileId));
  const loaded = await loadFile(supabase, fileId);
  const send = loaded?.file.send;
  if (!loaded || !send) throw new FdbError("Nothing is being sent for this file.");
  if (send.state === "published") return progress(send);
  if (send.state === "staging") return progress(await stageNext(supabase, fileId, actor, send));
  return progress(await publish(supabase, fileId, actor, send));
}

/** Drops a send that has not been published: its staged batches are discarded, newest first, and the file is audited again. */
export async function cancelSend(supabase: ServiceClient, fileId: string, actor: string): Promise<void> {
  const loaded = await loadFile(supabase, fileId);
  const send = loaded?.file.send;
  if (!loaded || !send || !sending(loaded.file)) throw new FdbError("Nothing staged to discard for this file.");
  const rpc = supabaseRpc(supabase);
  for (const batch of [...send.batchIds].reverse()) {
    try {
      await rpc("fdb_discard_batch", { p_batch: batch, p_by: actor });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Already discarded by hand is fine; published is not: the send can only be finished then.
      if (!/is not staged/.test(message)) throw new FdbError(`Could not discard what was staged: ${message}`);
      const status = (await rpc("fdb_publish_status", { p_batches: [batch] })) as { batches: { status: string }[] };
      if (status.batches.some((entry) => entry.status === "published")) throw new FdbError("Part of this file is already published: press Publish Again to finish it instead.");
    }
  }
  await supabase.storage.from(FUND_DB_BUCKET).remove([send.planPath]);
  await save(supabase, fileId, null);
  await scanFile(supabase, fileId, actor);
}
