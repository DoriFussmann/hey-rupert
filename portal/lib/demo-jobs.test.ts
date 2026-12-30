import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The real job code, run while the demo client's flag can't be read: real
// clients must be served as before, the demo client never. The database is a
// fake that answers per table; every network call is recorded and refused.
// The hooks load the app's modules the way Next does ("@/…", JSON, no extension).

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = (path: string) => [path, `${path}.ts`, `${path}.tsx`, join(path, "index.ts")].find((p) => /\.[a-z]+$/.test(p) && existsSync(p));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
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

const { runPresendChecks } = await import("./outreach/presend-report-server.ts");
const { runDueWaves } = await import("./outreach/live-server.ts");
const { runInboxCheck } = await import("./outreach/inbox-health-server.ts");
const { applyAddressCorrections, recoverBounce } = await import("./outreach/bounce-server.ts");
const { sendClientEmail } = await import("./email-log.ts");

type Db = Parameters<typeof runPresendChecks>[0];
type Call = { table: string; steps: [string, unknown[]][] };
const REAL = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const LIVE_AT = "2026-11-02T10:00:00Z";
const campaigns = [
  { client_id: DEMO, live_at: LIVE_AT, settings: {}, inbox_email: "demo@example.com", instantly_campaign_id: "demo-1", instantly_campaign_ids: ["demo-1"], group_campaigns: {} },
  { client_id: REAL, live_at: LIVE_AT, settings: {}, inbox_email: "real@example.com", instantly_campaign_id: "real-1", instantly_campaign_ids: ["real-1"], group_campaigns: {} },
];

/** The database with the demo flag unreadable; every other read answers. */
function database() {
  const calls: Call[] = [];
  const answer = (call: Call) => {
    const text = JSON.stringify(call.steps);
    if (text.includes("is_demo")) return { data: null, error: { message: "connection reset" } };
    const one = text.includes("maybeSingle");
    if (call.table === "outreach_campaigns" && !/"(update|upsert)"/.test(text)) return { data: one ? campaigns[1] : campaigns, error: null };
    if (call.table === "clients" && one) return { data: { id: REAL, company_name: "Real Co", is_test_pilot: false, archived_at: null }, error: null };
    return { data: one ? null : [], error: null, count: 0 };
  };
  const from = (table: string) => {
    const call: Call = { table, steps: [] };
    calls.push(call);
    const builder: unknown = new Proxy({}, {
      get: (_, name: string) =>
        name === "then"
          ? (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) => Promise.resolve(answer(call)).then(done, failed)
          : (...args: unknown[]) => (call.steps.push([name, args]), builder),
    });
    return builder;
  };
  return { supabase: { from, rpc: from } as unknown as Db, calls };
}

const NOTE = /which client is the demo one: connection reset/;
const requests: string[] = [];
globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
  requests.push(`${String(url)} ${String(init?.body ?? "")}`);
  return new Response(JSON.stringify({ status: 1 }), { status: 200 });
}) as typeof fetch;
process.env.INSTANTLY_API_KEY = "test";
Object.assign(process.env, { RESEND_API_KEY: "test", EMAIL_FROM: "a@example.com", ADMIN_NOTIFY_EMAIL: "b@example.com" });

test("the nightly check: an unread demo flag stops the check, never the push after it", async () => {
  let pushed = 0;
  const result = await runPresendChecks(database().supabase, { after: async () => ((pushed += 1), { added: 3, clients: 1, problems: [] }) });
  assert.equal(pushed, 1);
  assert.match(result.error ?? "", NOTE);
  assert.deepEqual(result.campaigns, []);
});

test("the evening push: the real client goes on, the demo campaign is skipped, the failure is reported", async () => {
  requests.length = 0;
  const { supabase, calls } = database();
  const result = await runDueWaves(supabase);
  assert.match(result.errors[0], NOTE);
  assert.ok(requests.some((r) => r.includes("/campaigns/real-1")), requests.join("\n"));
  assert.ok(!requests.some((r) => r.includes("demo")), requests.join("\n"));
  // The push itself ran for the real client (its contacts were read), not refused over the flag.
  assert.ok(calls.some((c) => c.table === "outreach_messages" && JSON.stringify(c.steps).includes(REAL)));
  assert.equal(result.errors.filter((e) => NOTE.test(e)).length, 1, result.errors.join("\n"));
});

test("the daily inbox check: the real inbox is still checked, the demo one never", async () => {
  requests.length = 0;
  const result = await runInboxCheck(database().supabase);
  assert.equal(result.checked, 1);
  assert.match(result.errors[0], NOTE);
  assert.ok(requests.some((r) => r.includes("/accounts/real%40example.com")));
  assert.ok(!requests.some((r) => r.includes("demo%40example.com")));
});

test("one client: an email, a bounce and an address correction report the failure instead of passing quietly", async () => {
  requests.length = 0;
  const { supabase } = database();
  const sent = await sendClientEmail(supabase, { clientId: REAL, kind: "manual", to: ["c@example.com"], subject: "Hi", text: "Hi" });
  assert.equal(sent.ok, false);
  assert.match(sent.ok ? "" : sent.reason, NOTE);
  assert.equal(requests.length, 0);
  await assert.rejects(recoverBounce(supabase, REAL, {} as never, [], LIVE_AT), NOTE);
  await assert.rejects(applyAddressCorrections(supabase, { clientId: REAL }), NOTE);
  assert.equal(await applyAddressCorrections(supabase, { clientId: DEMO }), 0);
});
