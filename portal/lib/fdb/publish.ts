// Publish: staged batches become a new version (v13 → v13.1 → v13.2 …).
// Three steps, each short enough for one server call:
//   1. apply: begin the version, apply every staged batch in order, recompute
//      the derived fields.
//   2. lookalikes and checks: recompute Firm Similarity for the firms this
//      version touched, run the integrity checks.
//   3. export: write the workbook to storage, finish the version and add its
//      Changelog row.
// Pure apart from the Rpc and Files.

import type { Check } from "./checks.ts";
import { exportBook, type Files, type Rpc } from "./engine.ts";
import { buildModel, lookalikesOf, type SimFirm, type SimInvestment, type SimModel, type SimRow } from "./similarity.ts";
import type { Cell } from "./workbook.ts";

export type PublishState = {
  version: string;
  build: string;
  /** failed: the checks did not pass; the version stays open and Publish checks again. */
  step: "applied" | "checked" | "published" | "failed";
  applied: { batch: string; title: string; kind: string; result: Record<string, unknown> }[];
  derived: Record<string, number>;
  similarity?: { firms: number; rows: number };
  integrity?: Check[];
  file?: string;
  what?: string;
};

/** Next minor version after the latest published one: 13.0 → 13.1, 13.9 → 13.10. */
export function nextVersion(latest: string | null): string {
  if (!latest) return "13.1";
  const [major, minor] = latest.split(".").map(Number);
  return `${major}.${(minor || 0) + 1}`;
}

/** Today in the admin time zone (Los Angeles), as YYYY-MM-DD. */
export function today(timeZone = "America/Los_Angeles"): string {
  return new Date().toLocaleDateString("en-CA", { timeZone });
}

type Batch = { id: string; title: string; kind: string };

/**
 * Applies the staged batches. `resume`: the version is already begun (an
 * earlier attempt stopped); batches applied then are not applied again, since
 * only batches still staged are passed in.
 */
/** Derived values recomputed per call (each call is its own statement). */
export const DERIVED_PIECE = 1000;

export async function applyStep(
  rpc: Rpc,
  by: string,
  input: { version: string; build: string; batches: Batch[]; resume?: PublishState["applied"] },
): Promise<PublishState> {
  if (!input.resume) await rpc("fdb_publish_begin", { p_version: input.version, p_kind: "Minor", p_build: input.build, p_by: by });
  const applied: PublishState["applied"] = [...(input.resume ?? [])];
  for (const batch of input.batches) {
    const result = (await rpc("fdb_apply_batch", { p_batch: batch.id, p_version: input.version, p_by: by })) as Record<string, unknown>;
    applied.push({ batch: batch.id, title: batch.title, kind: batch.kind, result });
  }
  // In pieces of DERIVED_PIECE values, each its own statement, so a large recompute never hits the statement timeout.
  const derived: Record<string, number> = {};
  for (let i = 0; i < 500; i += 1) {
    const piece = (await rpc("fdb_recompute_derived_piece", { p_build: input.build, p_version: input.version, p_limit: DERIVED_PIECE })) as Record<string, number>;
    let written = 0;
    for (const [tab, n] of Object.entries(piece ?? {})) {
      derived[tab] = (derived[tab] ?? 0) + Number(n);
      written += Number(n);
    }
    if (written < DERIVED_PIECE) break;
  }
  return { version: input.version, build: input.build, step: "applied", applied, derived };
}

/** Every firm and investment, read in pages. */
export async function similarityInputs(rpc: Rpc): Promise<{ firms: SimFirm[]; investments: SimInvestment[] }> {
  const firms: SimFirm[] = [];
  let investments: SimInvestment[] = [];
  let after = 0;
  for (;;) {
    const page = (await rpc("fdb_similarity_inputs", { p_after: after, p_limit: 3000 })) as { firms: (Cell | number | boolean)[][]; investments: Cell[][] | null };
    if (page.investments) investments = page.investments.map(([firmId, companyId, companyName]) => ({ firmId: String(firmId), companyId: String(companyId), companyName: String(companyName ?? "") }));
    for (const row of page.firms) {
      const [order, id, name, stage, region, type, industry, vertical, description, sectors, merged] = row;
      firms.push({
        id: String(id),
        name: String(name),
        stage: stage as string | null,
        region: region as string | null,
        type: type as string | null,
        industry: industry as string | null,
        vertical: vertical as string | null,
        description: description as string | null,
        portfolioSectors: sectors as string | null,
        active: !merged,
      });
      after = Number(order);
    }
    if (page.firms.length < 3000) break;
  }
  return { firms, investments };
}

/** Rewrites the lookalike lists of `firmIds` (A side). */
export async function writeLookalikes(rpc: Rpc, firmIds: string[], version: string, computedOn: string, model?: SimModel) {
  if (!firmIds.length) return { firms: 0, rows: 0 };
  const built: SimModel = model ?? (await similarityInputs(rpc).then(({ firms, investments }) => buildModel(firms, investments)));
  let rows = 0;
  for (let start = 0; start < firmIds.length; start += 200) {
    const group = firmIds.slice(start, start + 200);
    const list: SimRow[] = group.flatMap((id) => lookalikesOf(built, id, computedOn));
    rows += Number(await rpc("fdb_similarity_write", { p_firms: group, p_rows: list, p_version: version }));
  }
  return { firms: firmIds.length, rows };
}

export async function checkStep(rpc: Rpc, state: PublishState): Promise<PublishState> {
  const firms = (await rpc("fdb_version_firms", { p_version: state.version })) as string[];
  const similarity = await writeLookalikes(rpc, firms ?? [], state.version, state.build);
  const integrity = ((await rpc("fdb_integrity", { p_build: state.build, p_version: state.version })) as (Check & { sample?: unknown })[]).map((check) => ({
    check: check.check,
    expected: Number(check.expected),
    found: Number(check.found),
    ok: !!check.ok,
    sample: Array.isArray(check.sample) ? check.sample.map((item) => JSON.stringify(item)) : undefined,
  }));
  return { ...state, step: "checked", similarity, integrity };
}

export const KIND_LABEL: Record<string, string> = {
  add_firm: "firm adds",
  add_contact: "contact adds",
  add_deal: "deal adds",
  edit: "edits",
  merge: "merges",
  link: "links",
  ai_fill: "AI fills",
  client_run: "client runs",
  material: "materials",
};

/** One line for the Changelog: what the version merged. */
export function describe(state: PublishState): string {
  const sum = (key: string) => state.applied.reduce((total, entry) => total + Number(entry.result[key] ?? 0), 0);
  const kinds = new Map<string, number>();
  for (const entry of state.applied) kinds.set(KIND_LABEL[entry.kind] ?? entry.kind, (kinds.get(KIND_LABEL[entry.kind] ?? entry.kind) ?? 0) + 1);
  const parts = [
    `${state.applied.length} staged batch${state.applied.length === 1 ? "" : "es"} merged (${Array.from(kinds).map(([kind, count]) => `${kind} ${count}`).join(", ")})`,
    `${sum("inserted")} rows added`,
    `${sum("filled")} empty fields filled`,
  ];
  if (sum("set")) parts.push(`${sum("set")} fields edited`);
  if (sum("conflicts")) parts.push(`${sum("conflicts")} different values sent to review`);
  if (sum("merged")) parts.push(`${sum("merged")} firm${sum("merged") === 1 ? "" : "s"} merged`);
  if (sum("skipped")) parts.push(`${sum("skipped")} skipped (already there)`);
  const derived = Object.values(state.derived).reduce((total, n) => total + Number(n), 0);
  if (derived) parts.push(`${derived} derived values recomputed`);
  if (state.similarity?.firms) parts.push(`siblings recomputed for ${state.similarity.firms} firms`);
  return `${parts.join("; ")}.`;
}

export async function exportStep(
  rpc: Rpc,
  files: Files,
  folder: string,
  state: PublishState,
  write: (sheets: { name: string; header: string[]; rows: Iterable<Cell[]> }[]) => Promise<Buffer>,
): Promise<PublishState> {
  const failed = (state.integrity ?? []).filter((check) => !check.ok);
  const what = describe(state);
  if (failed.length) {
    // The version stays open: its changes are applied and logged; once the cause is fixed
    // (Review, accepting direct changes), Publish runs the checks again and finishes it.
    return { ...state, step: "failed", what };
  }
  // The Changelog row goes in first so the exported workbook carries it.
  const file = `${folder}/v${state.version}.xlsx`;
  await rpc("fdb_publish_finish", { p_version: state.version, p_status: "published", p_what: what, p_file: file, p_details: { ...state, step: "published", what } });
  const book = await exportBook(rpc, write);
  await files.put(file, book, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  return { ...state, step: "published", file, what };
}
