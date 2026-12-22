import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deleteViewerLogins, dropViewerRows, loginKind, type LoginDb } from "./viewer-logins.ts";

/** `users`: id → role. `clients`: ids with a client row. */
function fakeDb(users: Record<string, string>, clients: string[], broken: { auth?: boolean; rows?: boolean } = {}) {
  const deleted: string[] = [];
  const dropped: string[] = [];
  const db: LoginDb = {
    auth: {
      admin: {
        getUserById: async (id) => {
          if (broken.auth) return { data: null, error: { message: "timeout", status: 500 } };
          return users[id] ? { data: { user: { app_metadata: { role: users[id] } } }, error: null } : { data: null, error: { message: "User not found", status: 404 } };
        },
        deleteUser: async (id) => {
          deleted.push(id);
          return { error: null };
        },
      },
    },
    from: (table: string) => ({
      select: () => ({
        eq: (_: string, id: string) => ({
          maybeSingle: async () => ({ data: table === "clients" && clients.includes(id) ? { id } : null, error: null }),
        }),
      }),
      delete: () => ({
        eq: async (_: string, id: string) => {
          if (broken.rows) return { error: { message: "permission denied" } };
          dropped.push(`${table}:${id}`);
          return { error: null };
        },
      }),
    }),
  };
  return { db, deleted, dropped };
}

test("deleting a company deletes its viewers' logins, never one that became a client's or an admin's", async () => {
  const { db, deleted } = fakeDb({ ana: "viewer", ben: "client", cal: "viewer", dee: "admin" }, ["ben", "cal"]);
  await deleteViewerLogins(db, ["ana", "ben", "cal", "dee", "gone"]);
  assert.deepEqual(deleted, ["ana"]);
});

test("a login that can't be checked is kept", async () => {
  const { db, deleted } = fakeDb({ ana: "viewer" }, [], { auth: true });
  const error = console.error;
  console.error = () => {};
  await deleteViewerLogins(db, ["ana"]);
  console.error = error;
  assert.deepEqual(deleted, []);
  assert.equal((await loginKind(db, "ana")).ok, false);
});

test("a stale row is told apart: now a client, or no login at all", async () => {
  const { db } = fakeDb({ ana: "viewer", ben: "client" }, ["ben"]);
  assert.deepEqual(await loginKind(db, "ana"), { ok: true, kind: "viewer" });
  assert.deepEqual(await loginKind(db, "ben"), { ok: true, kind: "not_viewer" });
  assert.deepEqual(await loginKind(db, "zed"), { ok: true, kind: "gone" });
});

test("dropping the viewer rows reports a failure", async () => {
  const fine = fakeDb({}, []);
  assert.deepEqual(await dropViewerRows(fine.db, "ana"), { ok: true });
  assert.deepEqual(fine.dropped, ["client_viewers:ana"]);
  assert.deepEqual(await dropViewerRows(fakeDb({}, [], { rows: true }).db, "ana"), { ok: false, error: "permission denied" });
});

test("adding a viewer as a client drops their viewer rows, and undoes everything when that fails", () => {
  const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../app/admin/actions.ts"), "utf8");
  const create = text.slice(text.indexOf("export async function createClientRecord"), text.indexOf("export async function issueClientSetupLink"));
  assert.match(create, /if \(wasViewer\) \{\s*const dropped = await dropViewerRows\(supabase, userId\);\s*if \(!dropped\.ok\) \{\s*await rollback\(\);\s*return \{\s*ok: false,/);
  assert.match(create, /async function rollback\(\) \{[\s\S]*?if \(wasViewer\) \{[\s\S]*?role: "viewer"/);
  const remove = text.slice(text.indexOf("export async function deleteClient"));
  assert.match(remove, /await deleteViewerLogins\(supabase/);
});
