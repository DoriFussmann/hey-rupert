import assert from "node:assert/strict";
import { test } from "node:test";
import { importInstantlyCopy, refreshPlan, syncCounts, syncHeadline, withImportedCopy, withoutFooter, type CopySyncCampaign } from "./copy-sync.ts";
import { emailsHash } from "./core.ts";
import { parseEmailHtml } from "./email-html.ts";
import { groupSequenceSteps } from "./group-campaign.ts";
import { compareCampaignCopy } from "./copy-diff.ts";
import { asSourceCopy, type SourceCopy } from "./source-copy.ts";

const OPT = "If this isn't relevant, tell me and I won't follow up.";
const ADDR = "1 Main St, Toronto";
const E1 = '<div dir="ltr">Hi {{firstName}},</div><div><br /></div><div dir="ltr">Since you invest in {{backed_company}}:</div><ul><li><div dir="ltr">One</div></li><li><div dir="ltr"><b>Two</b></div></li></ul><div dir="ltr">Nabil</div>';
const E2 = "<div>{{firstName}}, one more thing.</div><div><br /></div><div>Nabil</div>";
const camp = (e1: string, e2: string) => [{ bucket: "competitor" as const, label: "Competitor Investors", steps: [{ variants: [{ subject: "Argentl: {{companyName}}", body: e1 }] }, { variants: [{ subject: "", body: e2 }] }] }];

test("import: Instantly's emails as copy, fields renamed, no footer found: both switches off", () => {
  const got = importInstantlyCopy(camp(E1, E2), { optOutLine: OPT, postalAddress: ADDR });
  assert.deepEqual(got.footer, { opt_out: false, address: false });
  const [first, second] = got.groups[0].emails;
  assert.equal(first.subject, "Argentl: {{fund_name}}");
  assert.equal(first.html, "<div>Hi {{first_name}},</div><div><br /></div><div>Since you invest in {{backed_company}}:</div><ul><li>One</li><li><strong>Two</strong></li></ul><div>Nabil</div>");
  assert.equal(first.body, "Hi {{first_name}},\n\nSince you invest in {{backed_company}}:\n• One\n• Two\nNabil");
  assert.equal(second.subject, "");
  assert.deepEqual(got.notes, []);
});

test("import then push is a round trip: what the portal would write is identical to what Instantly has", () => {
  for (const [e1, e2, pieces] of [
    [E1, E2, { optOutLine: OPT, postalAddress: ADDR }],
    [`${E1}<div><br /></div><div>${OPT}</div>`, E2, { optOutLine: OPT, postalAddress: ADDR }],
    [`${E1}<div><br /></div><div>${OPT}</div><div>${ADDR}</div>`, `${E2}<div><br></div><div>${OPT}</div><div>${ADDR}</div>`, { optOutLine: OPT, postalAddress: ADDR }],
  ] as const) {
    const imported = importInstantlyCopy(camp(e1, e2), pieces);
    const base: SourceCopy = asSourceCopy({ opt_out_line: OPT, groups: [{ bucket: "competitor", funds: 1, contacts: 1, emails: [] }] });
    const copy = asSourceCopy(withImportedCopy(base, imported));
    const on = { optOut: copy.footer?.opt_out !== false, address: copy.footer?.address !== false };
    const steps = groupSequenceSteps(copy.groups[0], { optOutLine: on.optOut ? OPT : "", postalAddress: on.address ? ADDR : "", delays: [7], delayUnit: "days" });
    const mine = steps.map((s) => ({ subject: s.variants[0].subject, body: s.variants[0].body }));
    const compared = compareCampaignCopy(mine, camp(e1, e2)[0].steps, { optOutLine: on.optOut ? OPT : "", postalAddress: on.address ? ADDR : "" });
    assert.deepEqual(compared.map((e) => e.labels), [["Matches"], ["Matches"]]);
  }
});

test("import: a footer every email ends with is taken off and its switch stays on; on one email only, it stays in the body", () => {
  const both = importInstantlyCopy(camp(`${E1}<div><br /></div><div>${OPT}</div><div>${ADDR}</div>`, `${E2}<div><br /></div><div>${OPT}</div><div>${ADDR}</div>`), { optOutLine: OPT, postalAddress: ADDR });
  assert.deepEqual(both.footer, { opt_out: true, address: true });
  assert.ok(!both.groups[0].emails[0].body.includes(OPT));
  const one = importInstantlyCopy(camp(`${E1}<div><br /></div><div>${OPT}</div>`, E2), { optOutLine: OPT, postalAddress: ADDR });
  assert.deepEqual(one.footer, { opt_out: false, address: false });
  assert.ok(one.groups[0].emails[0].body.endsWith(`Nabil\n\n${OPT}`));
});

test("import notes: extra emails and several variants are said", () => {
  const c = camp(E1, E2);
  c[0].steps.push({ variants: [{ subject: "", body: "<div>third</div>" }] });
  c[0].steps[0].variants.push({ subject: "B", body: "<div>b</div>" });
  const got = importInstantlyCopy(c, { optOutLine: "", postalAddress: "" });
  assert.equal(got.notes.length, 2);
  assert.equal(got.groups[0].emails.length, 2);
});

test("withoutFooter: only an exact ending", () => {
  assert.equal(withoutFooter(parseEmailHtml("<div>a</div><div>b</div>"), "c"), null);
  assert.equal(withoutFooter(parseEmailHtml("<div>a</div><div><br></div><div>x</div><div>y</div>"), "x\ny")?.length, 1);
});

test("withImportedCopy: groups without a campaign are untouched; the footer switches are stored only when one is off", () => {
  const base = asSourceCopy({ opt_out_line: OPT, groups: [{ bucket: "competitor", emails: [{ subject: "old", body: "old" }] }, { bucket: "market", emails: [{ subject: "m", body: "m" }] }] });
  const next = withImportedCopy(base, importInstantlyCopy(camp(E1, E2), { optOutLine: OPT, postalAddress: "" }));
  assert.equal(next.groups[1].emails[0].body, "m");
  assert.deepEqual(next.footer, { opt_out: false, address: false });
  assert.ok(next.groups[0].emails[0].html);
});

test("counts and headline", () => {
  const e = (labels: string[]) => ({ n: 1, labels, rupert: null, instantly: null }) as never;
  const a: CopySyncCampaign = { bucket: "market", label: "Market Fit", campaignId: "1", note: null, emails: [e(["Matches"]), e(["Formatting differs"])] };
  const b: CopySyncCampaign = { bucket: "lookalike", label: "Look-alike Investors", campaignId: "2", note: "timeout", emails: null };
  const none: CopySyncCampaign = { bucket: "competitor", label: "Competitor Investors", campaignId: null, note: "no campaign", emails: null };
  assert.deepEqual(syncCounts([a, b, none]), { differing: 1, unread: 1, identical: false });
  assert.equal(syncHeadline({ ...syncCounts([a, b]), campaigns: [a, b] }), "1 email differs from Instantly; 1 campaign couldn't be read");
  const ok: CopySyncCampaign = { ...a, emails: [e(["Matches"])] };
  assert.equal(syncHeadline({ ...syncCounts([ok, none]), campaigns: [ok, none] }), "Identical to Instantly");
  assert.equal(syncHeadline({ ...syncCounts([none]), campaigns: [none] }), "No Instantly campaign yet");
});

test("refresh: unpushed contacts get the new copy; pushed, edited, unfilled and already-right ones are left", () => {
  const group = { emails: [{ subject: "Hello {{fund_name}}", body: "Hi {{first_name}},\n\nNew text about {{backed_company}}." }, { subject: "", body: "{{first_name}}, again." }] };
  const groups = new Map([["competitor" as const, group]]);
  const old = [{ subject: "Hello Acme", body: "Hi Ann,\n\nOld text about Stripe." }, { subject: "", body: "Ann, again." }];
  const base = { fund_name: "Acme", person: { first_name: "Ann" }, emails: old, status: "approved", approved_hash: emailsHash(old), pushed_at: null, bucket: "competitor", hook: "Stripe" };
  const current = [{ subject: "Hello Acme", body: "Hi Ann,\n\nNew text about Stripe." }, { subject: "", body: "Ann, again." }];
  const plan = refreshPlan(
    [
      { ...base, id: "a" },
      { ...base, id: "pushed", pushed_at: "2026-12-01T00:00:00Z" },
      { ...base, id: "edited", approved_hash: "other" },
      { ...base, id: "nohook", hook: null },
      { ...base, id: "noname", person: { first_name: "" } },
      { ...base, id: "pending", status: "pending", approved_hash: null },
      { ...base, id: "right", emails: current, approved_hash: emailsHash(current) },
      { ...base, id: "empty", emails: [] },
      { ...base, id: "othergroup", bucket: "market" },
    ],
    groups,
  );
  assert.deepEqual(plan.rows.map((r) => r.id), ["a", "pending"]);
  assert.deepEqual(plan.rows[0].emails, current);
  assert.equal(plan.rows[0].approved_hash, emailsHash(current));
  assert.deepEqual({ already: plan.already, edited: plan.edited, unfilled: plan.unfilled }, { already: 1, edited: 1, unfilled: 2 });
});

test("War Room copy cell: a stored difference with Instantly is a watch; identical says so; none stored changes nothing", async () => {
  const { copyCell } = await import("./war-room.ts");
  const base = { status: "confirmed", version: 5, unwritten: 0 };
  assert.equal(copyCell(base).state, "ok");
  const differs = copyCell({ ...base, sync: { identical: false, differing: 2, at: "2026-12-22T12:30:00Z", current: true } });
  assert.equal(differs.state, "watch");
  assert.equal(differs.value, "Instantly differs");
  assert.match(differs.detail, /2 emails in Instantly differ/);
  assert.match(copyCell({ ...base, sync: { identical: true, differing: 0, at: "2026-12-22T12:30:00Z", current: true } }).detail, /identical/);
  assert.equal(copyCell({ ...base, sync: { identical: false, differing: 2, at: "x", current: false } }).state, "ok");
  assert.equal(copyCell({ ...base, status: "with_client", sync: { identical: false, differing: 2, at: "x", current: true } }).value, "Open");
});

test("import: <p> emails keep their spacing; formatting the portal can't keep is said", () => {
  const got = importInstantlyCopy([{ bucket: "market", label: "Market Fit", steps: [{ variants: [{ subject: "S", body: '<p>One</p><p>Two</p><img src="https://x.co/a.png">' }] }] }], { optOutLine: "", postalAddress: "" });
  assert.equal(got.groups[0].emails[0].html, "<div>One</div><div><br /></div><div>Two</div>");
  assert.match(got.notes.join(" "), /an image/);
});

test("a field with formatting inside it is an error", async () => {
  const { sourceEmailIssues } = await import("./source-copy.ts");
  const bad = { subject: "S", html: "<div>Hi {{first_<strong>name</strong>}}, {{focus}}</div>", body: "Hi {{first_name}}, {{focus}}" };
  assert.ok(sourceEmailIssues(bad, 0, "market").some((i) => i.level === "error" && /formatting inside/.test(i.text)));
  const good = { subject: "S", html: "<div>Hi <strong>{{first_name}}</strong>, {{focus}}</div>", body: "Hi {{first_name}}, {{focus}}" };
  assert.ok(!sourceEmailIssues(good, 0, "market").some((i) => /formatting inside/.test(i.text)));
});
