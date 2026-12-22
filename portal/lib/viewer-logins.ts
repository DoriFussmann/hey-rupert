// Viewer logins that must not be mistaken for a client's. A viewer who later
// becomes a client keeps the same login (lib/viewers.ts, createClientRecord),
// so a login named in `client_viewers` may be someone's own portal by now.
// Works on any Supabase client; no other imports, so the tests can load it.

type DbError = { message: string } | null;

/** The few Supabase calls used here (the tests pass a fake). */
export type LoginDb = {
  auth: {
    admin: {
      getUserById(id: string): PromiseLike<{
        data: { user: { app_metadata?: Record<string, unknown> | null } | null } | null;
        error: { message: string; status?: number } | null;
      }>;
      deleteUser(id: string): PromiseLike<{ error: DbError }>;
    };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
};

export type LoginKind =
  /** Still only a viewer: the login exists for this access. */
  | "viewer"
  /** Now a client (or an admin): the login is theirs and is never touched. */
  | "not_viewer"
  /** The login was deleted. */
  | "gone";

/** What a login in `client_viewers` is today. An unreadable one is an error, never a guess. */
export async function loginKind(db: LoginDb, id: string): Promise<{ ok: true; kind: LoginKind } | { ok: false; error: string }> {
  const { data: client, error: clientError } = await db.from("clients").select("id").eq("id", id).maybeSingle();
  if (clientError) return { ok: false, error: clientError.message };
  if (client) return { ok: true, kind: "not_viewer" };
  const { data, error } = await db.auth.admin.getUserById(id);
  if (error) return error.status === 404 ? { ok: true, kind: "gone" } : { ok: false, error: error.message };
  if (!data?.user) return { ok: true, kind: "gone" };
  return { ok: true, kind: data.user.app_metadata?.role === "viewer" ? "viewer" : "not_viewer" };
}

/**
 * Deletes the logins of a deleted client's viewers: only those that are still
 * viewers and nothing else. One that can't be checked is kept and logged.
 */
export async function deleteViewerLogins(db: LoginDb, ids: string[]) {
  for (const id of ids) {
    const checked = await loginKind(db, id);
    if (!checked.ok) {
      console.error(`Viewer login kept, it could not be checked: ${checked.error}`);
      continue;
    }
    if (checked.kind === "viewer") await db.auth.admin.deleteUser(id);
  }
}

/** Takes a login off every company it could view. Used when it becomes a client's own. */
export async function dropViewerRows(db: LoginDb, id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await db.from("client_viewers").delete().eq("id", id);
  return error ? { ok: false, error: error.message } : { ok: true };
}
