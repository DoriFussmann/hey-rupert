import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The real createDemoClient and createClientRecord on a small in-memory database.
// Only the session, Next's cache and the service client are replaced; every network call is recorded.

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = (path: string) => [path, `${path}.ts`, `${path}.tsx`, join(path, "index.ts")].find((p) => /\.[a-z]+$/.test(p) && existsSync(p));
const js = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS: Record<string, string> = {
  "server-only": js(""),
  "next/cache": js("export const revalidatePath = () => {}; export const revalidateTag = () => {}; export const unstable_cache = (f) => f;"),
  "@/lib/auth": js("export const getAuthContext = async () => ({ user: { id: 'admin', email: 'admin@example.com' }, role: globalThis.demoTest.role });"),
  "@/lib/supabase/admin": js("export const createServiceClient = () => globalThis.demoTest.supabase;"),
};
registerHooks({
  resolve(specifier, context, next) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
    const path = specifier.startsWith("@/") ? join(portal, specifier.slice(2)) : /^\.\.?\//.test(specifier) && context.parentURL?.startsWith("file:") && !context.parentURL.includes("node_modules") ? join(dirname(fileURLToPath(context.parentURL)), specifier) : null;
    const found = path ? file(path) : undefined;
    if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
    return next(/^next\/[a-z-]+$/.test(specifier) ? `${specifier}.js` : specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && url.endsWith(".json") && !url.includes("node_modules")) return { format: "module", source: `export default ${readFileSync(new URL(url), "utf8")}`, shortCircuit: true };
    return next(url, context);
  },
});
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com", NEXT_PUBLIC_SUPABASE_ANON_KEY: "test", SUPABASE_SERVICE_ROLE_KEY: "test" });

const { createDemoClient } = await import("../app/admin/demo/actions.ts");
const { currentDemo, DEMO_EXISTS, DEMO_MIGRATION_MISSING } = await import("./demo-create-server.ts");
const { isDemoCampaignRow } = await import("./demo.ts");

type Row = Record<string, unknown>;
type Db = Parameters<typeof currentDemo>[0];
const requests: string[] = [];
globalThis.fetch = (async (url: unknown) => {
  requests.push(String(url));
  throw new Error("No network in this test");
}) as typeof fetch;

/** `fail`: "table.operation" → the error it answers with. */
function database(fail: Record<string, { message: string; code?: string }> = {}) {
  const tables: Record<string, Row[]> = {};
  const users: { id: string; email: string; app_metadata: Row }[] = [];
  const writes: string[] = [];
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: ((row: Row) => boolean)[] = [];
    let operation = "select";
    let value: Row = {};
    let single = false;
    const run = () => {
      if (operation !== "select") writes.push(`${table}.${operation}`);
      const error = fail[`${table}.${operation}`];
      if (error) return { data: null, error };
      const matching = rows.filter((row) => filters.every((keep) => keep(row)));
      if (operation === "insert" || operation === "upsert") rows.push(value);
      if (operation === "delete") tables[table] = rows.filter((row) => !matching.includes(row));
      return { data: single ? (matching[0] ?? null) : matching, error: null };
    };
    const write = (name: string) => (given?: Row) => ((operation = name), (value = given ?? {}), builder);
    const builder = {
      select: () => builder,
      eq: (column: string, wanted: unknown) => (filters.push((row) => row[column] === wanted), builder),
      ilike: (column: string, wanted: string) => (filters.push((row) => String(row[column]).toLowerCase() === wanted.replace(/\\/g, "").toLowerCase()), builder),
      insert: write("insert"),
      upsert: write("upsert"),
      delete: write("delete"),
      maybeSingle: () => ((single = true), builder),
      then: (done: (result: unknown) => unknown, failed: (error: unknown) => unknown) => Promise.resolve().then(run).then(done, failed),
    };
    return builder;
  };
  const admin = {
    listUsers: async () => ({ data: { users }, error: null }),
    createUser: async (input: { email: string; app_metadata: Row }) => {
      if (users.some((user) => user.email === input.email)) return { data: { user: null }, error: { message: "Already registered" } };
      const user = { id: `user-${users.length + 1}`, email: input.email, app_metadata: input.app_metadata };
      users.push(user);
      return { data: { user }, error: null };
    },
    deleteUser: async (id: string) => (users.splice(users.findIndex((user) => user.id === id), 1), { error: null }),
  };
  const supabase = { from, auth: { admin } } as unknown as Db;
  Object.assign(globalThis, { demoTest: { supabase, role: "admin" } });
  requests.length = 0;
  return { supabase, users, writes, rows: (table: string) => tables[table] ?? [] };
}

const INPUT = { company_name: "Tallybird", company_website: "", first_name: "Maya", last_name: "Reyes" };

test("Create Demo Client: one client with all three flags, a placeholder login and a demo campaign row; nothing else, no outside call", async () => {
  const db = database();
  const created = await createDemoClient(INPUT);
  assert.ok(created.ok, JSON.stringify(created));
  const [client] = db.rows("clients");
  assert.deepEqual([client.is_demo, client.is_test_pilot, client.emails_paused], [true, true, true]);
  assert.deepEqual([client.company_name, client.first_name, client.last_name, client.stage], ["Tallybird", "Maya", "Reyes", "sow"]);
  assert.match(String(client.email), /^test-pilot\+demo-1@example\.com$/);
  assert.equal(client.id, created.clientId);
  const [campaign] = db.rows("outreach_campaigns");
  assert.equal(campaign.client_id, created.clientId);
  assert.match(String(campaign.instantly_campaign_id), /^demo-[0-9a-f-]{36}$/);
  assert.equal(campaign.live_at, null);
  assert.ok(isDemoCampaignRow(campaign));
  assert.deepEqual(db.writes, ["clients.insert", "outreach_campaigns.upsert"]);
  assert.equal(db.users.length, 1);
  assert.deepEqual(requests, []);
  assert.deepEqual(await currentDemo(db.supabase), { ok: true, demo: { id: created.clientId, companyName: "Tallybird", problem: null } });
});

test("a second demo client is refused, one after the other or at once; an archived one doesn't count", async () => {
  const db = database();
  assert.ok((await createDemoClient(INPUT)).ok);
  assert.deepEqual(await createDemoClient(INPUT), { ok: false, error: DEMO_EXISTS });
  assert.deepEqual([db.rows("clients").length, db.users.length], [1, 1]);

  db.rows("clients")[0].archived_at = "2026-12-29T00:00:00Z";
  assert.deepEqual(await currentDemo(db.supabase), { ok: true, demo: null });
  assert.ok((await createDemoClient(INPUT)).ok);
  assert.equal(db.rows("clients")[1].email, "test-pilot+demo-2@example.com");

  const both = database();
  const results = await Promise.all([createDemoClient(INPUT), createDemoClient(INPUT)]);
  assert.equal(results.filter((result) => result.ok).length, 1, JSON.stringify(results));
  assert.equal(both.rows("clients").length, 1);
});

test("the campaign row can't be written: the client and its login are taken back", async () => {
  const db = database({ "outreach_campaigns.upsert": { message: "connection reset" } });
  const created = await createDemoClient(INPUT);
  assert.ok(!created.ok && /campaign row could not be created.*connection reset/.test(created.error), JSON.stringify(created));
  assert.deepEqual([db.rows("clients").length, db.users.length], [0, 0]);
});

test("nothing is created when the flag can't be read, the column is missing, a name is missing, or by anyone but an admin", async () => {
  for (const [error, expected] of [
    [{ message: "connection reset" }, /connection reset/],
    [{ message: "column clients.is_demo does not exist", code: "42703" }, new RegExp(DEMO_MIGRATION_MISSING.slice(0, 30))],
  ] as const) {
    const db = database({ "clients.select": error });
    const created = await createDemoClient(INPUT);
    assert.ok(!created.ok && expected.test(created.error), JSON.stringify(created));
    assert.deepEqual([db.writes, db.users], [[], []]);
  }
  const db = database();
  assert.equal((await createDemoClient({ ...INPUT, company_name: " " })).ok, false);
  Object.assign((globalThis as unknown as { demoTest: Row }).demoTest, { role: "client" });
  assert.deepEqual(await createDemoClient(INPUT), { ok: false, error: "You do not have permission to do that." });
  assert.deepEqual([db.writes, db.users], [[], []]);
});

test("the demo page says so when the demo client has no demo campaign row", async () => {
  const db = database();
  assert.ok((await createDemoClient(INPUT)).ok);
  db.rows("outreach_campaigns")[0].instantly_campaign_id = null;
  const read = await currentDemo(db.supabase);
  assert.match((read.ok && read.demo?.problem) || "", /missing its demo id/);
});
