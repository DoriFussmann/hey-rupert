import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CLIENT_FAILURE, DEMO_CAMPAIGN_REFUSAL, DEMO_REFUSAL, clientFailure, isDemoCampaignId, isDemoCampaignRow, isDemoClient, isDemoColumnError, unlessDemoCampaign } from "./demo.ts";
import { demoClientIds, demoClients, demoRefusal, idList, isDemoClientId, notTheseClients } from "./demo-server.ts";

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(portal, path), "utf8").replace(/\r\n/g, "\n");

test("a demo campaign id starts with demo-; an Instantly one never does", () => {
  assert.equal(isDemoCampaignId("demo-core"), true);
  assert.equal(isDemoCampaignId(" Demo-core"), true);
  assert.equal(isDemoCampaignId("0b7a1c1e-6c1a-4f6e-9a55-1f2f3a4b5c6d"), false);
  assert.equal(isDemoCampaignId("demo"), false);
  assert.equal(isDemoCampaignId(null), false);
  assert.equal(isDemoCampaignId(undefined), false);
});

test("the demo campaign row is told apart by any id it holds", () => {
  assert.equal(isDemoCampaignRow({ instantly_campaign_id: "demo-1" }), true);
  assert.equal(isDemoCampaignRow({ instantly_campaign_ids: ["demo-1", "demo-2"] }), true);
  assert.equal(isDemoCampaignRow({ group_campaigns: { sphere: { id: "demo-3", webhook_id: null } } }), true);
  assert.equal(isDemoCampaignRow({ instantly_campaign_id: "0b7a", instantly_campaign_ids: ["0b7a"], group_campaigns: { sphere: { id: "0b7a" } } }), false);
  assert.equal(isDemoCampaignRow({}), false);
  assert.equal(isDemoCampaignRow(null), false);
});

test("only is_demo = true is the demo client", () => {
  assert.equal(isDemoClient({ is_demo: true }), true);
  assert.equal(isDemoClient({ is_demo: false }), false);
  assert.equal(isDemoClient({}), false);
  assert.equal(isDemoClient(null), false);
});

test("a call about a demo campaign never runs, even beside a real one", async () => {
  let calls = 0;
  const run = async () => ((calls += 1), { ok: true as const, value: calls });
  assert.deepEqual(await unlessDemoCampaign(["demo-core"], run), { ok: false, error: DEMO_CAMPAIGN_REFUSAL });
  assert.deepEqual(await unlessDemoCampaign(["real", "demo-core"], run), { ok: false, error: DEMO_CAMPAIGN_REFUSAL });
  assert.equal(calls, 0);
  assert.deepEqual(await unlessDemoCampaign(["real"], run), { ok: true, value: 1 });
});

test("every Instantly function that names a campaign refuses a demo one", () => {
  const source = read("lib/instantly.ts");
  const functions = source.split(/\n(?=export (?:async )?function )/).slice(1).map((text) => text.slice(0, text.indexOf("\n}\n") + 2));
  const named = functions.filter((text) => /\/campaigns\/|campaign_id:|campaign:/.test(text));
  assert.deepEqual(
    named.map((text) => /function (\w+)/.exec(text)![1]),
    ["activateCampaign", "updateCampaign", "pauseCampaign", "addLeads", "createWebhook", "getCampaignsAnalytics", "getCampaign", "listCampaignLeads"],
  );
  for (const text of named) assert.match(text, /return unlessDemoCampaign\(/, text.split("\n")[0]);
});

// ---------------------------------------------------------------------------
// Reading the flag

type Answer = { data: unknown; error: { message: string; code?: string } | null };
type Client = Parameters<typeof demoClientIds>[0];

/** `flag`: the answer on `clients`. `campaigns`: the answer on `outreach_campaigns`. */
function tables(flag: Answer, campaigns: Answer) {
  const query = (answer: Answer) => ({ then: (done: (a: Answer) => unknown, failed: (e: unknown) => unknown) => Promise.resolve(answer).then(done, failed), maybeSingle: async () => answer, eq: () => query(answer) });
  return { from: (table: string) => ({ select: () => query(table === "clients" ? flag : campaigns) }) } as unknown as Client;
}

/** A client whose query on `clients` gives these answers, one per attempt (the last one repeats). */
function fake(...answers: Answer[]) {
  let asked = 0;
  const next = () => Promise.resolve(answers[Math.min(asked++, answers.length - 1)]);
  const eq = () => ({ then: (done: (a: Answer) => unknown, failed: (e: unknown) => unknown) => next().then(done, failed), maybeSingle: next });
  return { supabase: { from: () => ({ select: () => ({ eq }) }) } as unknown as Client, asked: () => asked };
}
const missing: Answer = { data: null, error: { message: "column clients.is_demo does not exist", code: "42703" } };
const down: Answer = { data: null, error: { message: "timeout" } };

test("the demo client's ids; none before the column exists", async () => {
  assert.deepEqual(await demoClientIds(fake({ data: [{ id: "d1" }], error: null }).supabase), new Set(["d1"]));
  assert.deepEqual(await demoClientIds(fake({ data: [], error: null }).supabase), new Set());
  assert.deepEqual(await demoClientIds(fake(missing).supabase), new Set());
  assert.equal(await isDemoClientId(fake(missing).supabase, "c1"), false);
  assert.ok(isDemoColumnError("Could not find the 'is_demo' column of 'clients' in the schema cache"));
  assert.ok(!isDemoColumnError("timeout"));
});

test("a failed read is tried once more", async () => {
  const once = fake(down, { data: [{ id: "d1" }], error: null });
  assert.deepEqual(await demoClientIds(once.supabase), new Set(["d1"]));
  assert.equal(once.asked(), 2);
  await assert.rejects(demoClientIds(fake(down).supabase), /timeout/);
});

test("an action on the demo client is refused; on a real one it goes on", async () => {
  assert.deepEqual(await demoRefusal(fake({ data: { is_demo: true }, error: null }).supabase, "d1"), { ok: false, error: DEMO_REFUSAL });
  assert.equal(await demoRefusal(fake({ data: { is_demo: false }, error: null }).supabase, "c1"), null);
  assert.equal(await demoRefusal(fake({ data: null, error: null }).supabase, "gone"), null);
  assert.equal(await demoRefusal(fake(missing).supabase, "c1"), null);
});

test("the flag unread: the client's campaign row decides; without one, or unread too, it is a real client", async () => {
  const rows = (data: unknown[]): Answer => ({ data, error: null });
  assert.deepEqual(await demoRefusal(tables(down, rows([{ instantly_campaign_ids: ["demo-1"] }])), "d1"), { ok: false, error: DEMO_REFUSAL });
  assert.equal(await demoRefusal(tables(down, rows([{ instantly_campaign_id: "0b7a" }])), "c1"), null);
  assert.equal(await demoRefusal(tables(down, rows([])), "c1"), null);
  assert.equal(await demoRefusal(tables(down, down), "c1"), null);
  assert.equal(await isDemoClientId(tables(down, down), "c1"), false);
});

test("every client, the flag unread: told apart by campaign ids, and the note says what really happened", async () => {
  const campaigns: Answer = { data: [{ client_id: "d1", instantly_campaign_id: "demo-1" }, { client_id: "c1", instantly_campaign_id: "0b7a" }], error: null };
  const apart = await demoClients(tables(down, campaigns));
  assert.deepEqual(apart.ids, new Set(["d1"]));
  assert.match(apart.note!, /timeout\. Clients were told apart by their campaign ids/);
  const blind = await demoClients(tables(down, { data: null, error: { message: "also down" } }));
  assert.deepEqual(blind.ids, new Set());
  assert.match(blind.note!, /couldn't be read either \(also down\), so no client was left out here/);
  assert.doesNotMatch(blind.note!, /told apart/);
  assert.deepEqual(await demoClients(fake({ data: [{ id: "d1" }], error: null }).supabase), { ids: new Set(["d1"]), note: null });
});

test("a client never reads about a demo client; every other failure stays as it is", () => {
  const neutral = { ok: false, error: CLIENT_FAILURE };
  assert.deepEqual(clientFailure({ ok: false, error: DEMO_REFUSAL }), neutral);
  assert.deepEqual(clientFailure({ ok: false, error: `The campaign couldn't be stopped: ${DEMO_CAMPAIGN_REFUSAL}` }), neutral);
  assert.doesNotMatch(CLIENT_FAILURE, /demo/i);
  const other = { ok: false as const, error: "Your campaign is live. Ask Rupert before changing the inbox." };
  assert.equal(clientFailure(other), other);
  // Every portal action that reaches a guarded function answers through it.
  const setup = read("app/portal/setup/actions.ts");
  const live = read("app/portal/live-campaign/actions.ts");
  for (const [source, call] of [[live, "await stopCampaign("], [setup, "await startInboxConnect("], [setup, "await connectInboxWithAppPassword("], [setup, "await pollInboxConnect("], [setup, "await setInboxWarmup("], [setup, "await requestLaunch("], [setup, "await sendTest("]] as const) {
    const at = source.indexOf(call);
    assert.ok(at > 0, call);
    assert.match(source.slice(at, source.indexOf("\n}\n", at)), /clientFailure\(/, call);
  }
});

test("the query filters leave the demo client out and keep rows of no client", () => {
  assert.equal(idList(new Set(["a", "b"])), "(a,b)");
  assert.equal(notTheseClients(new Set(["a"])), "client_id.is.null,client_id.not.in.(a)");
});

// ---------------------------------------------------------------------------
// Scheduled jobs. A new folder under app/api/cron fails this test: decide what
// the job does with the demo client (it must do nothing), then name it here
// with the file and the line that leaves the demo client out.

const CRON_JOBS: Record<string, { file: string; code: string }[] | string> = {
  "daily-summary": [
    { file: "lib/outreach/war-room-server.ts", code: "!demoIds.has(String(c.id)) && (options.testPilots" },
    { file: "lib/outreach/daily-summary-server.ts", code: ".filter((id) => !demo.has(id))" },
  ],
  holidays: [{ file: "lib/outreach/live-server.ts", code: "if (demo.ids.has(clientId) || isDemoCampaignRow(row) || ids.length === 0 ||" }],
  "inbox-check": [
    { file: "lib/outreach/inbox-health-server.ts", code: "if (demo.ids.has(clientId) || isDemoCampaignRow(row)) continue;" },
    { file: "lib/outreach/copy-sync-server.ts", code: "if (demo.ids.has(clientId) || isDemoCampaignRow(row)) continue;" },
  ],
  "linkedin-lookup": [{ file: "lib/linkedin/lookup-server.ts", code: ".filter(({ id }) => !demo.ids.has(String(id)))" }],
  "meet-transcripts": "reads Rupert's calls with prospects (prospect_calls), never a clients row",
  presend: [
    { file: "lib/outreach/presend-server.ts", code: "if (demo.ids.has(String(row.client_id)) || isDemoCampaignRow(row)) continue;" },
    { file: "lib/outreach/presend-report-server.ts", code: "await demoRefusal(supabase, options.clientId)" },
    { file: "lib/outreach/live-server.ts", code: "if (demo.ids.has(String(row.client_id)) || isDemoCampaignRow(row) || row.paused_at ||" },
    { file: "lib/outreach/firm-block-server.ts", code: "const { ids: out } = await demoClients(supabase);" },
    { file: "app/api/cron/presend/route.ts", code: "await demoRefusal(supabase, clientId)" },
  ],
  prospects: "works on prospects with no clients row (client_id is null)",
  readiness: [{ file: "lib/outreach/readiness-server.ts", code: "!demo.ids.has(String(c.id)) && !isDemoCampaignRow(campaigns.get(String(c.id))) && !c.is_test_pilot" }],
  reminders: [{ file: "lib/reminders.ts", code: "client.is_demo !== true" }],
  "reply-brief": [{ file: "lib/outreach/reply-brief-server.ts", code: "await demoRefusal(supabase, String(reply.client_id))" }],
  "reply-digest": [{ file: "lib/outreach/reply-notify-server.ts", code: "if (!demo.ids.has(row.client_id)) byClient.set(" }],
  "reply-reminder": [{ file: "lib/outreach/reply-notify-server.ts", code: "if (!demo.ids.has(row.client_id)) byClient.set(" }],
  "soft-launch": [{ file: "lib/outreach/soft-launch-server.ts", code: "!demo.ids.has(String(r.client_id)) && !isDemoCampaignRow(r)" }],
};

test("every scheduled job has decided about the demo client", () => {
  const folder = join(portal, "app/api/cron");
  const jobs = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(folder, entry.name, "route.ts"))).map((entry) => entry.name);
  assert.deepEqual(jobs.sort(), Object.keys(CRON_JOBS).sort());
  for (const [job, where] of Object.entries(CRON_JOBS)) {
    if (typeof where === "string") continue;
    for (const { file, code } of where) assert.ok(read(file).includes(code), `${job}: ${file} leaves the demo client out`);
  }
});

test("no email to a client leaves without asking whether it is the demo client", () => {
  const source = read("lib/email-log.ts");
  assert.ok(source.indexOf("await demoRefusal(supabase, clientId)") > 0);
  assert.ok(source.indexOf("await demoRefusal(supabase, clientId)") < source.indexOf("await sendEmail("));
});

test("the demo company's research only adds rounds not recorded yet; a real client's updates them as before", () => {
  const server = read("lib/match/landscape/server.ts");
  assert.match(server, /options\.onlyNew\s*\? await table\.upsert\(unique, \{ onConflict, ignoreDuplicates: true \}\)\.select\("id"\)\s*: await table\.upsert\(unique, \{ onConflict, ignoreDuplicates: false \}\);/);
  assert.match(read("app/admin/landscape-actions.ts"), /const onlyNew = await isDemoClientId\(a\.supabase, a\.clientId\);/);
});

test("the column is additive and off by default, and only for a paused test pilot", () => {
  const sql = read("supabase/demo_client.sql");
  assert.match(sql, /add column if not exists is_demo boolean not null default false;/);
  assert.match(sql, /check \(not is_demo or \(is_test_pilot and emails_paused\)\)/);
});
