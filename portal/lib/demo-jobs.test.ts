import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The real job code, with the demo client's flag readable, unreadable or not in
// the database yet: real clients are always served, the demo client never. The database is a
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
const { runDueWaves, setPaused, stopCampaign } = await import("./outreach/live-server.ts");
const { runInboxCheck } = await import("./outreach/inbox-health-server.ts");
const { recoverBounce } = await import("./outreach/bounce-server.ts");
const { sendClientEmail } = await import("./email-log.ts");
const { DEMO_REFUSAL } = await import("./demo.ts");
const { resultHadErrors } = await import("./outreach/scheduled-jobs.ts");

type Db = Parameters<typeof runPresendChecks>[0];
type Call = { table: string; steps: [string, unknown[]][] };
const REAL = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const LIVE_AT = "2026-11-02T10:00:00Z";
const campaigns = [
  { client_id: DEMO, live_at: LIVE_AT, settings: {}, inbox_email: "demo@example.com", instantly_campaign_id: "demo-1", instantly_campaign_ids: ["demo-1"], group_campaigns: {} },
  { client_id: REAL, live_at: LIVE_AT, settings: {}, inbox_email: "real@example.com", instantly_campaign_id: "real-1", instantly_campaign_ids: ["real-1"], group_campaigns: {} },
];

type Flag = "readable" | "unread" | "no column";
const demoRow = (text: string) => text.includes(DEMO);

/** The database, with the demo flag as given; every other read answers. */
function database(flag: Flag = "unread") {
  const calls: Call[] = [];
  const answer = (call: Call) => {
    const text = JSON.stringify(call.steps);
    const one = text.includes("maybeSingle");
    if (text.includes('"is_demo')) {
      if (flag === "unread") return { data: null, error: { message: "connection reset" } };
      if (flag === "no column") return { data: null, error: { message: "column clients.is_demo does not exist", code: "42703" } };
      return { data: one ? { is_demo: demoRow(text) } : [{ id: DEMO }], error: null };
    }
    if (call.table === "outreach_campaigns" && !/"(update|upsert)"/.test(text)) {
      // Before the column there is no demo client, so no demo campaign either.
      const rows = (flag === "no column" ? campaigns.slice(1) : campaigns).filter((row) => !text.includes('"eq",["client_id"') || text.includes(row.client_id));
      return { data: one ? (rows[0] ?? null) : rows, error: null };
    }
    if (call.table === "clients" && one) return { data: { id: demoRow(text) ? DEMO : REAL, company_name: demoRow(text) ? "Demo Co" : "Real Co", is_test_pilot: false, archived_at: null }, error: null };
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

for (const flag of ["readable", "unread", "no column"] as const) {
  test(`the nightly check, flag ${flag}: the real client is checked, the demo one never, and the push runs`, async () => {
    requests.length = 0;
    let pushed = 0;
    const result = await runPresendChecks(database(flag).supabase, { after: async () => ((pushed += 1), { added: 3, clients: 1, problems: [] }) });
    assert.deepEqual(result.campaigns.map((c) => c.clientId), [REAL]);
    assert.equal(pushed, 1);
    assert.equal(result.emailed, true);
    const summary = requests.find((r) => r.includes("api.resend.com")) ?? "";
    assert.ok(summary.includes("Real Co") && !summary.includes("Demo Co"));
    // Reported where the job list and the summary look for it; nothing extra on a normal night.
    assert.equal(resultHadErrors(result), flag === "unread");
    assert.equal(NOTE.test(summary), flag === "unread");
    if (flag === "unread") assert.match(result.errors![0], NOTE);
    else assert.equal("errors" in result, false);
    assert.deepEqual(result.campaigns[0].errors, []);
  });

  test(`an email, flag ${flag}: sent and logged for the real client, refused for the demo one`, async () => {
    const send = async (clientId: string) => {
      requests.length = 0;
      const { supabase, calls } = database(flag);
      const sent = await sendClientEmail(supabase, { clientId, kind: "manual", to: ["c@example.com"], subject: "Hi", text: "Hi" });
      return { sent, requests: requests.length, logged: calls.some((c) => c.table === "email_log" && JSON.stringify(c.steps).includes(clientId)) };
    };
    const real = await send(REAL);
    assert.deepEqual([real.sent.ok, real.requests, real.logged], [true, 1, true]);
    if (flag === "no column") return;
    const demo = await send(DEMO);
    assert.deepEqual([demo.sent, demo.requests, demo.logged], [{ ok: false, reason: DEMO_REFUSAL }, 0, false]);
  });
}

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

test("stop and pause: the real campaign is paused in Instantly without asking for the flag; the demo one is refused", async () => {
  const input = { reason: "other", note: "A reason" };
  const { supabase, calls } = database();
  requests.length = 0;
  const stopped = await stopCampaign(supabase, REAL, "admin", input);
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.ok(requests.some((r) => r.includes("/campaigns/real-1/pause")));
  requests.length = 0;
  assert.deepEqual(await setPaused(supabase, REAL, true), { ok: true, value: null });
  assert.ok(requests.some((r) => r.includes("/campaigns/real-1/pause")));
  requests.length = 0;
  assert.deepEqual(await stopCampaign(supabase, DEMO, "admin", input), { ok: false, error: DEMO_REFUSAL });
  assert.deepEqual(await setPaused(supabase, DEMO, true), { ok: false, error: DEMO_REFUSAL });
  assert.equal(requests.length, 0);
  assert.ok(!calls.some((c) => JSON.stringify(c.steps).includes("is_demo")));
});

test("a bounce, flag unread: the real client's is claimed and handled, the demo one's never touched", async () => {
  const message = { id: "m1", firm_id: "F1", fund_name: "Fund", person: { name: "Ann", email: "ann@fund.vc" }, bounced_at: LIVE_AT, bounce: null } as never;
  const real = database();
  await recoverBounce(real.supabase, REAL, message, [], LIVE_AT);
  assert.ok(real.calls.some((c) => c.table === "outreach_messages" && JSON.stringify(c.steps).includes('"update"')));
  const demo = database();
  assert.equal(await recoverBounce(demo.supabase, DEMO, message, [], LIVE_AT), null);
  assert.ok(!demo.calls.some((c) => c.table === "outreach_messages"));
});
