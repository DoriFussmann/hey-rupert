import "server-only";

import { randomUUID } from "node:crypto";
import { domainOf } from "@/lib/fund-db/schema";
import { stageImported } from "@/lib/fdb/flows";
import { withoutRows, type PlanItem } from "@/lib/fdb/intake";
import { NO_COUNTS, addCounts, firmRows, sendLine, staleInPiece, type SendCounts, type SendState } from "@/lib/fdb/intake-send";
import { INTAKE_FOLDER, addVersion, auditVersion, loadFile, loadKnown, readStored, scanFile, sending, type FileRow } from "@/lib/fdb/intake-server";
import { publishOwnBatches } from "@/lib/fdb/matching";
import { FdbError, storageFiles, supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import { writeBook } from "@/lib/fdb/workbook";
import { FUND_DB_BUCKET } from "@/lib/match/shared";

// Send to Database: a material's passing rows go through Staged & Publish as
// their own version. It runs in short steps the page calls one after another
// (start → stage in pieces → publish → leftover), and what it has done so far
// is kept on the material, so a closed tab or a failed publish can be picked
// up again. Nothing is written to the data tables here: Publish does that, by
// the same rules as every other change.
//
// What keeps it from adding anything twice:
// - one step at a time: a step claims the material (compare-and-set on
//   updated_at) and a second tab or a double click is refused;
// - every piece of firms is staged under a key in its batch title; a step that
//   died after staging is recognised by that key and its batch adopted;
// - a deal is marked as begun before it is staged; a deal found begun on the
//   next step is not staged again (its row goes to the leftover file);
// - before a piece is staged, the database is asked again about its new firms
//   and emails: what turned up since the plan was made stays behind.

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Firms per staged batch: small enough for one statement at publish. */
const PIECE = 100;
/** How long one step may keep staging before it hands back to the page. */
const STEP_MS = 30_000;
/** A step can't run longer than the page's maxDuration (300 s): after this a claim left behind is void. */
const CLAIM_MS = 6 * 60_000;

type PlanDoc = { id: string; title: string; n: number; source: string; conflicts: "keep" | "review"; items: PlanItem[]; leftRows: number[] };
type BatchStatus = { publishing: string | null; batches: { id: string; status: string; version: string | null }[] };
export type SendProgress = { state: SendState["state"]; next: number; total: number; line: string; version: string | null; leftoverId: string | null; leftoverDue: boolean; error: string | null };

const now = () => new Date().toISOString();
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function save(supabase: ServiceClient, fileId: string, send: SendState | null, extra: Record<string, unknown> = {}) {
  const { error } = await supabase.from("fdb_intake_files").update({ sent_result: send, updated_at: now(), ...extra }).eq("id", fileId);
  if (error) throw new FdbError(`Materials: ${error.message}`);
}

/**
 * Takes the material for one step: only if nobody changed it since it was
 * read, and no other step holds it. Returns the state with the claim set.
 */
async function claim(supabase: ServiceClient, file: FileRow, send: SendState): Promise<SendState> {
  if (send.busyAt && Date.now() - new Date(send.busyAt).getTime() < CLAIM_MS) {
    throw new FdbError("A step of this send is still running (another tab, or one that was cut off). Wait a few minutes and press Continue.");
  }
  const claimed: SendState = { ...send, busyAt: now() };
  const { data, error } = await supabase.from("fdb_intake_files").update({ sent_result: claimed, updated_at: now() }).eq("id", file.id).eq("updated_at", file.updatedAt).select("id");
  if (error) throw new FdbError(`Materials: ${error.message}`);
  if (!data?.length) throw new FdbError("This file changed while the send was starting (another tab?). Reload the page.");
  return claimed;
}

function progress(send: SendState): SendProgress {
  const line =
    send.state === "published"
      ? sendLine(send.counts, send.left)
      : send.state === "staged"
        ? `All ${send.total.toLocaleString("en-US")} staged; publishing…`
        : `${send.next.toLocaleString("en-US")} of ${send.total.toLocaleString("en-US")} staged…`;
  return { state: send.state, next: send.next, total: send.total, line, version: send.version ?? null, leftoverId: send.leftoverId ?? null, leftoverDue: leftoverDue(send), error: send.error ?? null };
}

const leftoverDue = (send: SendState) => send.state === "published" && send.left > 0 && !send.leftoverReady;

/** Audits the latest version afresh and fixes what will be sent: the plan is stored beside the file. */
async function start(supabase: ServiceClient, fileId: string): Promise<SendState> {
  const loaded = await loadFile(supabase, fileId);
  const version = loaded?.versions[0];
  if (!loaded || !version) throw new FdbError("Unknown file.");
  const { file } = loaded;
  if (file.status === "sent") throw new FdbError("This file is already in the database.");
  if (file.status === "archived") throw new FdbError("Restore the file before sending it.");
  if (file.send) throw new FdbError("This file is already being sent: continue or discard that.");
  const audited = await auditVersion(supabase, file, version);
  if (!audited.result.plan.length) throw new FdbError("No row passes the audit yet: there is nothing to send.");
  const id = randomUUID().slice(0, 8);
  const doc: PlanDoc = {
    id,
    title: file.title,
    n: version.n,
    source: file.source.trim() || file.title,
    conflicts: file.rules.conflicts,
    items: audited.result.plan,
    leftRows: audited.result.rows.filter((row) => row.state === "fail").map((row) => row.row),
  };
  const planPath = `${INTAKE_FOLDER}/${fileId}/send-v${version.n}-${id}.json`;
  await storageFiles(supabase).put(planPath, Buffer.from(JSON.stringify(doc)), "application/json");
  const send: SendState = { state: "staging", n: version.n, total: doc.items.length, next: 0, batchIds: [], counts: { ...NO_COUNTS }, left: doc.leftRows.length, failedRows: [], notes: [], planPath, startedAt: now() };
  // Only if the file is as it was read: a second start (double click, second tab) finds it changed.
  const { data, error } = await supabase.from("fdb_intake_files").update({ sent_result: send, updated_at: now() }).eq("id", fileId).eq("updated_at", file.updatedAt).is("sent_result", null).select("id");
  if (error) throw new FdbError(`Materials: ${error.message}`);
  if (!data?.length) {
    await supabase.storage.from(FUND_DB_BUCKET).remove([planPath]);
    throw new FdbError("This file changed while the send was starting (another tab?). Reload the page.");
  }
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

/** What a batch staged, counted from its rows (for a batch adopted after a step that died). */
async function countsOfBatch(supabase: ServiceClient, batchId: string): Promise<SendCounts> {
  const data: { tab: string; action: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await supabase.from("fdb_staged").select("tab, action").eq("batch_id", batchId).order("seq").range(from, from + 999);
    if (page.error) throw new FdbError(`Materials: ${page.error.message}`);
    data.push(...((page.data ?? []) as { tab: string; action: string }[]));
    if ((page.data ?? []).length < 1000) break;
  }
  const count = (tab: string, action: string) => data.filter((row) => row.tab === tab && row.action === action).length;
  return { ...NO_COUNTS, newFirms: count("fdb_firms", "insert"), filledFirms: count("fdb_firms", "update"), newContacts: count("fdb_contacts", "insert"), filledContacts: count("fdb_contacts", "update") };
}

/** Stages the next pieces of the plan (firms in batches of PIECE, deals one by one) until the step's time is up. */
async function stageNext(supabase: ServiceClient, fileId: string, actor: string, sendIn: SendState): Promise<SendState> {
  const rpc = supabaseRpc(supabase);
  const doc = await readPlan(supabase, sendIn);
  let send = sendIn;
  const began = Date.now();
  const fx = ((await rpc("fdb_fx", {})) ?? {}) as Record<string, number>;
  while (send.next < doc.items.length && Date.now() - began < STEP_MS) {
    const item = doc.items[send.next];
    if (item.kind === "deal") {
      const lost = (why: string): SendState => ({ ...send, next: send.next + 1, pending: null, left: send.left + item.rows.length, failedRows: [...send.failedRows, ...item.rows], notes: [...send.notes, `Row ${item.rows[0]} (${item.label}): ${why}`].slice(-200) });
      if (send.pending === send.next) {
        // A step began this deal and never reported back: it may be staged. Not staged again.
        send = lost("an earlier step stopped while staging it. If it shows in Staged & Publish it goes in with the next Publish; the row is in the leftover file to check.");
        await save(supabase, fileId, send);
        continue;
      }
      send = { ...send, pending: send.next };
      await save(supabase, fileId, send);
      const result = await stageImported(rpc, actor, "deal", item.record, item.source ?? doc.source);
      send = result.ok
        ? { ...send, next: send.next + 1, pending: null, batchIds: [...send.batchIds, result.batchId], ranges: { ...send.ranges, [result.batchId]: [send.next, send.next + 1] }, counts: addCounts(send.counts, { ...NO_COUNTS, deals: 1 }) }
        : lost(result.error);
      await save(supabase, fileId, send);
      continue;
    }
    let end = send.next;
    while (end < doc.items.length && end - send.next < PIECE && doc.items[end].kind === "firm") end += 1;
    const key = `[send ${doc.id}#${send.next}]`;
    // Staged by a step that died before it could say so? Then that batch is this piece.
    const earlier = await supabase.from("fdb_batches").select("id, status").like("title", `%${key}`).in("status", ["staged", "published"]).limit(1);
    if (earlier.error) throw new FdbError(`Materials: ${earlier.error.message}`);
    if (earlier.data?.length) {
      const batchId = String(earlier.data[0].id);
      // What that step had set aside for this piece (rows left behind, notes, counts) was saved before it staged.
      const prep = send.prep?.key === key ? send.prep : null;
      send = {
        ...send,
        next: end,
        prep: null,
        batchIds: send.batchIds.includes(batchId) ? send.batchIds : [...send.batchIds, batchId],
        ranges: { ...send.ranges, [batchId]: [send.next, end] },
        counts: addCounts(send.counts, prep?.counts ?? (await countsOfBatch(supabase, batchId))),
        left: send.left + (prep?.failedRows.length ?? 0),
        failedRows: [...send.failedRows, ...(prep?.failedRows ?? [])],
        notes: [...send.notes, ...(prep?.notes ?? [])].slice(-200),
      };
      await save(supabase, fileId, send);
      continue;
    }
    const all = doc.items.slice(send.next, end) as Extract<PlanItem, { kind: "firm" }>[];
    // The database, asked again: a new firm or email that turned up since the plan was made stays behind.
    const fresh = all.filter((entry) => !entry.firmId);
    const known = await loadKnown(supabase, {
      firmIds: [],
      domains: fresh.map((entry) => (entry.fields.Website ? domainOf(entry.fields.Website) : "")).filter(Boolean),
      names: fresh.map((entry) => (entry.fields["Firm Name"] ?? "").trim().toLowerCase()).filter(Boolean),
      emails: all.flatMap((entry) => entry.people.filter((person) => !person.id).map((person) => (person.fields["Work Email"] ?? "").toLowerCase())).filter(Boolean),
      companyDomains: [],
      companyNames: [],
      people: [],
    });
    const stale = staleInPiece(all, known);
    const failedRows: number[] = [];
    const notes: string[] = [];
    const piece = all
      .filter((entry, index) => {
        if (!stale.firms.has(index)) return true;
        failedRows.push(...entry.rows);
        notes.push(`${entry.label}: turned up in the database (or in Staged & Publish) after the audit; left behind to audit again.`);
        return false;
      })
      .map((entry) => {
        const gone = entry.people.filter((person) => stale.people.has(person.row));
        if (!gone.length) return entry;
        failedRows.push(...gone.map((person) => person.row));
        notes.push(`${entry.label}: ${gone.length} contact email${gone.length === 1 ? "" : "s"} turned up in the database after the audit; left behind.`);
        return { ...entry, rows: entry.rows.filter((row) => !gone.some((person) => person.row === row)), people: entry.people.filter((person) => !stale.people.has(person.row)) };
      });
    const [firmsNow, contactsNow] = await Promise.all([
      currentRows(supabase, "fdb_firms", "firm_id", piece.map((entry) => entry.firmId).filter((id): id is string => !!id)),
      currentRows(supabase, "fdb_contacts", "contact_id", piece.flatMap((entry) => entry.people.map((person) => person.id)).filter((id): id is string => !!id)),
    ]);
    const rows = [];
    let counts = { ...NO_COUNTS };
    for (const entry of piece) {
      const ids = { firm: entry.firmId ? null : String(await rpc("fdb_next_id", { p_series: "F" })), contacts: [] as (string | null)[] };
      for (const person of entry.people) ids.contacts.push(person.id ? null : String(await rpc("fdb_next_id", { p_series: "P" })));
      const made = firmRows(entry, ids, entry.source ?? doc.source, { firm: entry.firmId ? firmsNow[entry.firmId] : null, contacts: contactsNow }, doc.conflicts, fx);
      rows.push(...made.rows);
      counts = addCounts(counts, made.counts);
      notes.push(...made.notes);
    }
    const batchIds = [...send.batchIds];
    let ranges = send.ranges;
    if (rows.length) {
      // Saved first: if this step dies right after staging, the next one adopts the batch and still knows what stayed behind.
      send = { ...send, prep: { key, failedRows, notes, counts } };
      await save(supabase, fileId, send);
      const batchId = String(await rpc("fdb_stage", { p_kind: "material", p_title: `Material “${doc.title}” v${doc.n}: firms ${send.next + 1} to ${end} of ${doc.items.length} ${key}`, p_source: doc.source, p_client_ref: null, p_by: actor, p_rows: rows }));
      batchIds.push(batchId);
      ranges = { ...ranges, [batchId]: [send.next, end] };
    }
    send = { ...send, next: end, prep: null, batchIds, ranges, counts: addCounts(send.counts, counts), left: send.left + failedRows.length, failedRows: [...send.failedRows, ...failedRows], notes: [...send.notes, ...notes].slice(-200) };
    await save(supabase, fileId, send);
  }
  if (send.next >= doc.items.length) send = { ...send, state: "staged" };
  return send;
}

/**
 * The rows that stayed behind become a material of their own, with the same
 * columns and options. Its id is saved before anything is made, and each
 * part is skipped when it is already there, so a retry finishes the same
 * file and never makes a second one.
 */
async function leftover(supabase: ServiceClient, fileId: string, actor: string, sendIn: SendState): Promise<SendState> {
  let send = sendIn;
  const loaded = await loadFile(supabase, fileId);
  if (!loaded) throw new FdbError("Unknown file.");
  const doc = await readPlan(supabase, send);
  const keep = new Set([...doc.leftRows, ...send.failedRows]);
  if (!keep.size) return { ...send, left: 0, leftoverReady: true };
  if (!send.leftoverId) {
    send = { ...send, leftoverId: randomUUID() };
    await save(supabase, fileId, send);
  }
  const id = send.leftoverId!;
  const made = await supabase.from("fdb_intake_versions").select("id").eq("file_id", id).limit(1);
  if (made.error) throw new FdbError(`Materials: ${made.error.message}`);
  if (made.data?.length) {
    // The version is there; a step cut off before the file was told gets that put right.
    const told = await supabase.from("fdb_intake_files").update({ latest: 1 }).eq("id", id).lt("latest", 1);
    if (told.error) throw new FdbError(`Materials: ${told.error.message}`);
  } else {
    const version = loaded.versions.find((entry) => entry.n === send.n);
    if (!version) throw new FdbError(`Version ${send.n} of this file is no longer stored: the leftover file can't be made.`);
    const book = await readStored(supabase, version);
    const name = loaded.file.mapping?.sheet && book[loaded.file.mapping.sheet] ? loaded.file.mapping.sheet : Object.keys(book)[0];
    const sheet = name ? book[name] : undefined;
    if (!sheet) throw new FdbError("The file's tab could not be read: the leftover file can't be made.");
    const left = withoutRows(sheet, new Set(sheet.rows.map((_, index) => index + 2).filter((row) => !keep.has(row))));
    if (!left.rows.length) return { ...send, left: 0, leftoverId: null, leftoverReady: true };
    const bytes = await writeBook([{ name, header: left.header, rows: left.rows }]);
    const path = `${INTAKE_FOLDER}/${id}/${randomUUID()}.xlsx`;
    await storageFiles(supabase).put(path, bytes, XLSX);
    await addVersion(supabase, actor, {
      fileId: id,
      path,
      name: `${version.fileName.replace(/\.[a-z]+$/i, "")} (leftover).xlsx`,
      size: bytes.length,
      title: `${loaded.file.title} (leftover)`.slice(0, 200),
      source: loaded.file.source,
      note: `The ${left.rows.length} row${left.rows.length === 1 ? "" : "s"} of “${loaded.file.title}” v${send.n} that did not go in when it was sent to the database${send.version ? ` (version ${send.version})` : ""}.`,
    });
  }
  const copied = await supabase.from("fdb_intake_files").update({ rules: loaded.file.rules, mapping: loaded.file.mapping }).eq("id", id);
  if (copied.error) throw new FdbError(`Materials: ${copied.error.message}`);
  // The same columns as the file it came from: no AI reading needed.
  await scanFile(supabase, id, actor, loaded.file.mapping ? { mapping: loaded.file.mapping } : {});
  return { ...send, leftoverReady: true, error: null };
}

/** Publishes what was staged as its own version, then closes the material. It is marked sent only when every batch is published and the version is closed. */
async function publish(supabase: ServiceClient, fileId: string, actor: string, sendIn: SendState): Promise<SendState> {
  let send = sendIn;
  const rpc = supabaseRpc(supabase);
  const doc = await readPlan(supabase, send);
  const stop = (error: string): SendState => ({ ...send, error });
  let version: string | null = null;
  if (send.batchIds.length) {
    // A batch someone discarded by hand (in Staged & Publish) is out: its rows go to the leftover file, the rest goes on.
    const before = (await rpc("fdb_publish_status", { p_batches: send.batchIds })) as BatchStatus;
    const gone = send.batchIds.filter((id) => !before.batches.some((batch) => batch.id === id && (batch.status === "staged" || batch.status === "published")));
    if (gone.length === send.batchIds.length) return stop("Everything staged for this file was discarded by hand, so nothing can be published. Press Discard What Was Staged to unlock the file, then send it again.");
    if (gone.some((id) => !send.ranges?.[id])) return stop("Part of what was staged for this file was discarded by hand, and its rows can't be told apart. Press Discard What Was Staged, then send the file again.");
    if (gone.length) {
      const already = new Set(send.failedRows);
      const rows = gone.flatMap((id) => {
        const [from, to] = send.ranges![id];
        return doc.items.slice(from, to).flatMap((item) => item.rows);
      }).filter((row) => !already.has(row));
      send = {
        ...send,
        batchIds: send.batchIds.filter((id) => !gone.includes(id)),
        left: send.left + rows.length,
        failedRows: [...send.failedRows, ...rows],
        notes: [...send.notes, `${gone.length} staged batch${gone.length === 1 ? " was" : "es were"} discarded by hand: ${rows.length} row${rows.length === 1 ? "" : "s"} left behind. The counts above still include them.`].slice(-200),
      };
      await save(supabase, fileId, send);
    }
  }
  if (send.batchIds.length) {
    const result = await publishOwnBatches(rpc, actor, send.batchIds, { waitMs: 60_000, label: `Material “${doc.title}” v${doc.n}` });
    if (!result.ok) return stop(`${result.error}${result.failed?.length ? ` Failed checks: ${result.failed.join(", ")}.` : ""} If a version was left open, finish it in Staged & Publish, then press Publish Again here.`);
    const after = (await rpc("fdb_publish_status", { p_batches: send.batchIds })) as BatchStatus;
    const unpublished = after.batches.filter((batch) => batch.status !== "published");
    if (unpublished.length || after.batches.length !== send.batchIds.length) return stop(`${unpublished.length || "Some"} of this file's batches are not published yet. Finish the open version in Staged & Publish, then press Publish Again here.`);
    if (after.publishing && after.batches.some((batch) => batch.version === after.publishing)) return stop(`Version ${after.publishing} holds this file but is still open (a check failed, or it was cut off). Finish it in Staged & Publish, then press Publish Again here.`);
    version = Array.from(new Set(after.batches.map((batch) => batch.version).filter(Boolean))).join(", ") || result.version;
    if (result.warnings.length) send = { ...send, notes: [...send.notes, ...result.warnings.map((warning) => `Not applied at publish: ${warning}`)].slice(-200) };
  }
  // Published: the data is in. The material is closed first; the leftover file follows and can be retried.
  let done: SendState = { ...send, state: "published", version, error: null };
  await save(supabase, fileId, done, { status: "sent", sent_version: version });
  try {
    done = await leftover(supabase, fileId, actor, done);
  } catch (err) {
    // What leftover() saved on the way (the new file's id) is kept: a retry finishes that file.
    const stored = (await loadFile(supabase, fileId))?.file.send;
    done = { ...(stored?.state === "published" ? stored : done), error: `In the database, but the leftover file could not be made: ${say(err)}` };
  }
  return done;
}

/** One step of a send. `begin`: start a new one (audits afresh). Call again until the state is "published" with nothing due, or an error comes back. */
export async function sendStep(supabase: ServiceClient, fileId: string, actor: string, begin: boolean): Promise<SendProgress> {
  if (begin) return progress(await start(supabase, fileId));
  const loaded = await loadFile(supabase, fileId);
  const stored = loaded?.file.send;
  if (!loaded || !stored) throw new FdbError("Nothing is being sent for this file.");
  if (stored.state === "published" && !leftoverDue(stored)) return progress(stored);
  const send = await claim(supabase, loaded.file, { ...stored, error: null });
  let next: SendState;
  try {
    next = send.state === "staging" ? await stageNext(supabase, fileId, actor, send) : send.state === "staged" ? await publish(supabase, fileId, actor, send) : await leftover(supabase, fileId, actor, send);
  } catch (err) {
    // Whatever the step saved stays; only the claim is given back, with the reason.
    const latest = (await loadFile(supabase, fileId))?.file.send ?? send;
    await save(supabase, fileId, { ...latest, busyAt: null, error: say(err) });
    throw err;
  }
  next = { ...next, busyAt: null };
  await save(supabase, fileId, next);
  return progress(next);
}

/**
 * Drops a send that has not been published: its staged batches are discarded,
 * newest first, and the file is audited again. Refused outright when any part
 * is published: then the send can only be finished. Returns a warning when
 * something may still be staged that it could not find.
 */
export async function cancelSend(supabase: ServiceClient, fileId: string, actor: string): Promise<string | null> {
  const loaded = await loadFile(supabase, fileId);
  const stored = loaded?.file.send;
  if (!loaded || !stored || !sending(loaded.file)) throw new FdbError("Nothing staged to discard for this file.");
  // One step at a time holds for discarding too: a Continue or Publish running in another tab is not cut across.
  const send = await claim(supabase, loaded.file, stored);
  const rpc = supabaseRpc(supabase);
  // Nothing here needs the plan file: the send's id is in its path, so a discard cut off half way can always be repeated.
  const planId = send.planPath.match(/-([0-9a-f]{8})\.json$/)?.[1] ?? null;
  const begun = send.pending != null ? (await readPlanSafe(supabase, send))?.items[send.pending] : null;
  try {
    // Also the batch of a step that died right after staging: it carries this send's key but was never recorded.
    const orphans = planId ? await supabase.from("fdb_batches").select("id").like("title", `%[send ${planId}#%`).in("status", ["staged", "published"]) : { data: [], error: null };
    if (orphans.error) throw new FdbError(`Materials: ${orphans.error.message}`);
    const ids = Array.from(new Set([...send.batchIds, ...(orphans.data ?? []).map((row) => String(row.id))]));
    const status = ids.length ? ((await rpc("fdb_publish_status", { p_batches: ids })) as BatchStatus) : { publishing: null, batches: [] };
    if (status.batches.some((batch) => batch.status === "published")) throw new FdbError("Part of this file is already published, so it can't be discarded: press Publish Again to finish it.");
    if (status.publishing && status.batches.some((batch) => batch.version === status.publishing)) throw new FdbError(`Version ${status.publishing} is being published with this file in it: finish it in Staged & Publish first.`);
    const staged = new Set(status.batches.filter((batch) => batch.status === "staged").map((batch) => batch.id));
    for (const batch of [...ids].reverse()) {
      if (!staged.has(batch)) continue;
      try {
        await rpc("fdb_discard_batch", { p_batch: batch, p_by: actor });
      } catch (err) {
        throw new FdbError(`Could not discard everything that was staged (${say(err)}). Nothing was published; press Discard again, or discard the rest in Staged & Publish.`);
      }
    }
    await save(supabase, fileId, null);
    await supabase.storage.from(FUND_DB_BUCKET).remove([send.planPath]);
  } catch (err) {
    await save(supabase, fileId, { ...send, busyAt: null });
    throw err;
  }
  await scanFile(supabase, fileId, actor);
  return send.pending != null ? `One deal${begun ? ` (${begun.label})` : ""} was being staged when a step stopped: if it shows in Staged & Publish, discard it there too.` : null;
}

/** The plan, or null once its file is gone. */
async function readPlanSafe(supabase: ServiceClient, send: SendState): Promise<PlanDoc | null> {
  try {
    return await readPlan(supabase, send);
  } catch {
    return null;
  }
}
