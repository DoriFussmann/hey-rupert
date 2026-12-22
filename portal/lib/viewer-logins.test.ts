import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deletableViewerLogins, dropViewerRows, isOrphanViewer, loginKind, withUndoProblems, type LoginDb } from "./viewer-logins.ts";

/** `users`: id → role. `clients`: ids with a client row. */
function fakeDb(users: Record<string, string>, clients: string[], broken: { auth?: boolean; rows?: boolean } = {}, viewers: string[] = []) {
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
          maybeSingle: async () => ({ data: (table === "clients" ? clients : viewers).includes(id) ? { id } : null, error: null }),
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
  assert.deepEqual(await deletableViewerLogins(db, ["ana", "ben", "cal", "dee", "gone"]), ["ana"]);
  // Only an answer: the caller deletes once the company is gone.
  assert.deepEqual(deleted, []);
});

test("a login that can't be checked is kept", async () => {
  const { db } = fakeDb({ ana: "viewer" }, [], { auth: true });
  const error = console.error;
  console.error = () => {};
  const deletable = await deletableViewerLogins(db, ["ana"]);
  console.error = error;
  assert.deepEqual(deletable, []);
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
  assert.match(create, /if \(wasViewer\) \{\s*const dropped = await dropViewerRows\(supabase, userId\);\s*if \(!dropped\.ok\) \{\s*return rollback\(/);
  assert.match(create, /async function rollback\(error: string\) \{[\s\S]*?if \(wasViewer\) \{[\s\S]*?role: "viewer"/);
  const remove = text.slice(text.indexOf("export async function deleteClient"));
  assert.ok(remove.indexOf("await deletableViewerLogins(supabase") > 0);
  assert.ok(remove.indexOf("await deletableViewerLogins(supabase") < remove.indexOf('from("clients").delete()'), "checked before the company goes");
});

test("only a viewer login with no company can be given a new one", async () => {
  const { db } = fakeDb({ ana: "viewer", bea: "viewer", ben: "client", dee: "admin" }, ["ben"], {}, ["bea"]);
  assert.deepEqual(await isOrphanViewer(db, "ana"), { ok: true, orphan: true });
  for (const id of ["bea", "ben", "dee", "gone"]) assert.deepEqual(await isOrphanViewer(db, id), { ok: true, orphan: false }, id);
  assert.equal((await isOrphanViewer(fakeDb({ ana: "viewer" }, [], { auth: true }).db, "ana")).ok, false);
});

test("what could not be undone is in the error", () => {
  assert.equal(withUndoProblems("No link.", []), "No link.");
  assert.equal(withUndoProblems("No link.", ["the client record is still there (x)."]), "No link. Undoing it also failed: the client record is still there (x).");
});
