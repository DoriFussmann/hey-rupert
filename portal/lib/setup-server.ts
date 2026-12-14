import "server-only";
import { sharedRead } from "@/lib/shared-reads";
import type { createServiceClient } from "@/lib/supabase/admin";
import {
  MATERIALS_BUCKET,
  asMaterials,
  asResponse,
  isSetupStepId,
  withPublishedQuestions,
  type SetupQuestion,
  type MaterialFile,
  type SetupHistoryEntry,
  type SetupRowStatus,
  type SetupStepId,
  type SetupStepState,
} from "@/lib/setup";

type ServiceClient = ReturnType<typeof createServiceClient>;

const ROW_STATUSES: SetupRowStatus[] = [
  "draft",
  "submitted",
  "published",
  "with_client",
  "changes_requested",
  "confirmed",
];

function asHistory(value: unknown): SetupHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object",
    )
    .map((item) => ({
      version: Number(item.version) || 0,
      published_at: String(item.published_at ?? ""),
      response: asResponse(item.response),
      emailed_at: typeof item.emailed_at === "string" ? item.emailed_at : null,
    }));
}

function asChecks(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, at]) => typeof at === "string")
      .map(([id, at]) => [id, String(at)]),
  );
}

export function asSetupStepState(row: Record<string, unknown>): SetupStepState | null {
  if (!isSetupStepId(row.step)) return null;
  const status = ROW_STATUSES.includes(row.status as SetupRowStatus)
    ? (row.status as SetupRowStatus)
    : "draft";
  return {
    client_id: String(row.client_id),
    step: row.step,
    status,
    draft: row.draft ?? {},
    published: row.published ?? null,
    version: Number(row.version) || 0,
    published_at: row.published_at != null ? String(row.published_at) : null,
    response: asResponse(row.response),
    history: asHistory(row.history),
    turn_since: row.turn_since != null ? String(row.turn_since) : null,
    completed_at: row.completed_at != null ? String(row.completed_at) : null,
    client_viewed_at:
      row.client_viewed_at != null ? String(row.client_viewed_at) : null,
    client_checks: asChecks(row.client_checks),
    updated_at: String(row.updated_at ?? new Date().toISOString()),
  };
}

/**
 * Every `setup_steps` column except `draft` and `published`. Those two hold
 * the step content (investor lists run to megabytes per client), which status
 * and progress views never read.
 */
const STATUS_COLUMNS =
  "client_id, step, status, version, published_at, response, history, turn_since, completed_at, client_viewed_at, client_checks, updated_at";

/**
 * Setup rows for the given clients, grouped by client id. Empty on error.
 * `content: false` skips `draft` and `published` (they come back as `{}` and
 * null): use it for lists that only need each step's status.
 */
export function loadSetupSteps(
  supabase: ServiceClient,
  clientIds: string[],
  options: { content?: boolean } = {},
): Promise<Map<string, SetupStepState[]>> {
  const key = `setup_steps:${options.content === false ? "status" : "content"}:${[...clientIds].sort().join(",")}`;
  return sharedRead(key, () => readSetupSteps(supabase, clientIds, options));
}

async function readSetupSteps(
  supabase: ServiceClient,
  clientIds: string[],
  options: { content?: boolean },
): Promise<Map<string, SetupStepState[]>> {
  const grouped = new Map<string, SetupStepState[]>();
  if (clientIds.length === 0) return grouped;

  const query = (columns: string) =>
    supabase.from("setup_steps").select(columns).in("client_id", clientIds);
  let { data, error } = await query(options.content === false ? STATUS_COLUMNS : "*");
  // A database missing one of the named columns: fall back to every column.
  if (error && options.content === false) ({ data, error } = await query("*"));

  if (error || !data) return grouped;

  for (const raw of data) {
    const row = asSetupStepState(raw as unknown as Record<string, unknown>);
    if (!row) continue;
    const list = grouped.get(row.client_id) ?? [];
    list.push(row);
    grouped.set(row.client_id, list);
  }
  return grouped;
}

export async function loadSetupStep(
  supabase: ServiceClient,
  clientId: string,
  step: SetupStepId,
): Promise<{ ok: true; row: SetupStepState | null } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("setup_steps")
    .select("*")
    .eq("client_id", clientId)
    .eq("step", step)
    .maybeSingle();

  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  return {
    ok: true,
    row: data ? asSetupStepState(data as Record<string, unknown>) : null,
  };
}

/**
 * Changes the questions on a step's published version. Only when the row is
 * unchanged since it was read, so a question and an answer written at the
 * same moment never overwrite each other; `false` means try again.
 */
export async function saveQuestions(
  supabase: ServiceClient,
  row: SetupStepState,
  questions: SetupQuestion[],
): Promise<{ ok: true; saved: boolean } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("setup_steps")
    .update({ published: withPublishedQuestions(row.published, questions), updated_at: nowIso() })
    .eq("client_id", row.client_id)
    .eq("step", row.step)
    .eq("version", row.version)
    .eq("updated_at", row.updated_at)
    .select("client_id");
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  return { ok: true, saved: Boolean(data && data.length > 0) };
}

export const AGENTS_MIGRATION_MISSING =
  "The database is missing the new Setup columns. Run portal/supabase/setup_agents.sql in Supabase.";

export function setupTableError(message: string, code?: string) {
  if (message.includes("client_viewed_at") || message.includes("admin_brief")) {
    return AGENTS_MIGRATION_MISSING;
  }
  if (
    code === "42P01" ||
    code === "PGRST205" ||
    message.includes("setup_steps") ||
    message.toLowerCase().includes("schema cache")
  ) {
    return "Setup is not set up in the database yet. Run portal/supabase/setup_phase.sql in Supabase.";
  }
  return message;
}

/** Signed download links for a client's uploaded materials (1 hour). */
export async function signMaterialLinks(
  supabase: ServiceClient,
  payload: unknown,
): Promise<Record<string, string>> {
  return signFileLinks(supabase, asMaterials(payload).files);
}

/** Signed download links (1 hour) for files in the materials bucket. */
export async function signFileLinks(
  supabase: ServiceClient,
  files: MaterialFile[],
): Promise<Record<string, string>> {
  const links: Record<string, string> = {};
  await Promise.all(
    files.map(async (file) => {
      const { data } = await supabase.storage
        .from(MATERIALS_BUCKET)
        .createSignedUrl(file.path, 60 * 60, { download: file.name });
      if (data?.signedUrl) links[file.path] = data.signedUrl;
    }),
  );
  return links;
}

/**
 * Whether the admin file route serves this path for this client: inside the client's own folder,
 * with nothing in it that a URL would read as a way out (`..`, or `%2e%2e`, which the URL parser
 * turns into `..` after the check) or as the end of the path.
 */
export function isClientFilePath(clientId: string, path: string): boolean {
  if (!/^[0-9a-f-]{36}$/i.test(clientId) || path.length > 1000 || !path.startsWith(`${clientId}/`)) return false;
  if (/[%\\?#\u0000-\u001f]/.test(path)) return false;
  return !path.split("/").some((part) => part === "" || part === "." || part === "..");
}

/**
 * The admin's links to a client's files. A file in the client's own folder gets a link to the admin
 * file route, which signs the download when it is clicked: no call to Storage while the page loads.
 * Any other file (a document from the shared library attached to a narrative, an odd path) is signed
 * now, as all of them were before. Same shape as `signFileLinks`.
 */
export async function adminFileLinks(supabase: ServiceClient, clientId: string, files: MaterialFile[]): Promise<Record<string, string>> {
  const links: Record<string, string> = {};
  const signNow: MaterialFile[] = [];
  for (const file of files) {
    if (isClientFilePath(clientId, file.path)) {
      links[file.path] = `/admin/clients/${clientId}/file?path=${encodeURIComponent(file.path)}&name=${encodeURIComponent(file.name)}`;
    } else signNow.push(file);
  }
  return signNow.length > 0 ? { ...links, ...(await signFileLinks(supabase, signNow)) } : links;
}

export function nowIso() {
  return new Date().toISOString();
}
