import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONFIRM_CAP_DAY,
  CONFIRM_CAP_HOUR,
  addContactRun,
  applyContactEventRun,
  confirmRun,
  findByEmail,
  loadContactList,
  setContactStatusRun,
  subscribeRun,
  syncContactsRun,
  unsubscribeRun,
} from "./contacts-run.ts";
import { FakeDb, type Row } from "./fake-db.ts";
import type { SendResult } from "./send-run.ts";

// The database is the in-memory fake in fake-db.ts; the confirmation sender
// and the canceller are fakes that only record. Nothing is sent.

const HOUR = 60 * 60_000;
let tokens = 0;
const newToken = () => (tokens += 1).toString(16).padStart(64, "0");

function deps(db: FakeDb, start = Date.parse("2026-12-03T12:00:00Z")) {
  let t = start;
  const sent: { email: string; token: string }[] = [];
  const logs: string[] = [];
  return {
    sent,
    logs,
    advance: (ms: number) => void (t += ms),
    deps: {
      now: () => t,
      newToken,
      log: (line: string) => void logs.push(line),
      sendConfirmation: async (email: string, token: string): Promise<SendResult> => {
        sent.push({ email, token });
        return { ok: true, id: "re_x" };
      },
    },
    db,
  };
}

const contact = (db: FakeDb, email: string) => db.tables.newsletter_contacts?.find((r) => r.email === email);

test("a new address: unconfirmed, no tags yet, stored in lowercase, one confirmation", async () => {
  const f = deps(new FakeDb());
  assert.equal(await subscribeRun(f.db, "  Ann@Example.COM ", "Ann", f.deps), "sent");
  const row = contact(f.db, "ann@example.com")!;
  assert.equal(row.status, "pending");
  assert.deepEqual(row.tags, [], "subscriber is added only on confirming");
  assert.equal(row.source, "website");
  assert.equal(row.confirm_count, 1);
  assert.deepEqual(f.sent.map((s) => s.email), ["ann@example.com"]);
  assert.equal(await subscribeRun(f.db, "not an email", null, f.deps), "invalid");
});

test("per address: at most one confirmation a day and two ever while unconfirmed", async () => {
  const f = deps(new FakeDb());
  assert.equal(await subscribeRun(f.db, "a@example.com", null, f.deps), "sent");
  f.advance(10 * 60_000);
  assert.equal(await subscribeRun(f.db, "a@example.com", null, f.deps), "address_limit");
  f.advance(23 * HOUR);
  assert.equal(await subscribeRun(f.db, "a@example.com", null, f.deps), "address_limit", "still under 24 hours");
  f.advance(HOUR);
  assert.equal(await subscribeRun(f.db, "A@EXAMPLE.com", null, f.deps), "sent");
  f.advance(30 * 24 * HOUR);
  assert.equal(await subscribeRun(f.db, "a@example.com", null, f.deps), "address_limit", "never a third while unconfirmed");
  assert.equal(f.sent.length, 2);
  assert.equal(f.db.tables.newsletter_contacts.length, 1);
});

test("two requests at once send one confirmation (one conditional update claims it)", async () => {
  const f = deps(new FakeDb());
  const outcomes = await Promise.all([1, 2, 3, 4].map(() => subscribeRun(f.db, "race@example.com", null, f.deps)));
  assert.equal(f.sent.length, 1, outcomes.join(","));
  assert.equal(f.db.tables.newsletter_contacts.length, 1);
  assert.equal(contact(f.db, "race@example.com")!.confirm_count, 1);
});

test("subscribed and bounced addresses: nothing is sent and nothing changes", async () => {
  const db = new FakeDb();
  db.tables.newsletter_contacts = [
    { id: "s", email: "sub@example.com", tags: ["client"], status: "subscribed", token: newToken(), confirm_count: 0, confirm_sent_at: null },
    { id: "b", email: "bounce@example.com", tags: [], status: "bounced", token: newToken(), confirm_count: 0, confirm_sent_at: null },
  ];
  const f = deps(db);
  assert.equal(await subscribeRun(db, "SUB@example.com", null, f.deps), "nothing");
  assert.equal(await subscribeRun(db, "bounce@example.com", null, f.deps), "nothing");
  assert.equal(f.sent.length, 0);
  assert.deepEqual(contact(db, "sub@example.com")!.tags, ["client"], "an anonymous request does not add the subscriber tag");
});

test("someone who unsubscribed and asks again gets one confirmation, not two in a day", async () => {
  const db = new FakeDb();
  db.tables.newsletter_contacts = [{ id: "u", email: "u@example.com", tags: ["subscriber"], status: "unsubscribed", token: newToken(), confirm_count: 2, confirm_sent_at: "2026-10-01T00:00:00Z", unsubscribed_at: "2026-11-01T00:00:00Z" }];
  const f = deps(db);
  assert.equal(await subscribeRun(db, "u@example.com", null, f.deps), "sent");
  assert.equal(contact(db, "u@example.com")!.status, "pending");
  assert.equal(await subscribeRun(db, "u@example.com", null, f.deps), "address_limit");
  assert.equal(f.sent.length, 1);
});

test("the global caps: 30 confirmations an hour and 150 a day, then the same answer and no email", async () => {
  const f = deps(new FakeDb());
  for (let i = 0; i < CONFIRM_CAP_HOUR; i += 1) assert.equal(await subscribeRun(f.db, `h${i}@example.com`, null, f.deps), "sent");
  assert.equal(await subscribeRun(f.db, "over@example.com", null, f.deps), "global_limit");
  assert.equal(f.sent.length, CONFIRM_CAP_HOUR);
  assert.deepEqual(f.logs, ["Newsletter subscribe: the limit on confirmation emails is reached; none sent."], "one line, no address");
  const over = contact(f.db, "over@example.com")!;
  assert.equal(over.confirm_count, 0, "the claim is put back");
  assert.equal(over.confirm_sent_at, null);

  // Next hour: allowed again, up to the daily cap.
  f.advance(HOUR + 1);
  assert.equal(await subscribeRun(f.db, "over@example.com", null, f.deps), "sent");
  f.advance(HOUR + 1);
  let sentToday = f.sent.length;
  for (let hourN = 0; sentToday < CONFIRM_CAP_DAY; hourN += 1) {
    for (let i = 0; i < CONFIRM_CAP_HOUR && sentToday < CONFIRM_CAP_DAY; i += 1) {
      assert.equal(await subscribeRun(f.db, `d${hourN}-${i}@example.com`, null, f.deps), "sent");
      sentToday += 1;
    }
    f.advance(HOUR + 1);
  }
  assert.equal(await subscribeRun(f.db, "dayover@example.com", null, f.deps), "global_limit");
  assert.equal(f.sent.length, CONFIRM_CAP_DAY);
});

test("lookups are exact: * and % in a request never match other addresses", async () => {
  const db = new FakeDb();
  db.tables.newsletter_contacts = [{ id: "x", email: "victim@example.com", tags: [], status: "pending", token: newToken(), confirm_count: 0, confirm_sent_at: null }];
  const f = deps(db);
  assert.equal(await subscribeRun(db, "*@example.com", null, f.deps), "invalid");
  assert.equal(await subscribeRun(db, "%@example.com", null, f.deps), "invalid");
  assert.equal(f.sent.length, 0);
  assert.equal((await findByEmail(db, " VICTIM@example.com ")).data?.id, "x");
  assert.equal((await findByEmail(db, "victim@example.co")).data, null);
});

test("addContactRun stores the address in lowercase and refuses a duplicate in any case", async () => {
  const db = new FakeDb();
  assert.deepEqual(await addContactRun(db, { email: " Pat@Example.com ", tags: ["prospect", "nope"] }, newToken), { ok: true });
  assert.equal(db.tables.newsletter_contacts[0].email, "pat@example.com");
  assert.deepEqual(db.tables.newsletter_contacts[0].tags, ["prospect"]);
  assert.equal((await addContactRun(db, { email: "PAT@example.com" }, newToken)).ok, false);
  assert.equal((await addContactRun(db, { email: "a*b@example.com" }, newToken)).ok, false);
});

test("confirming is the POST's job: it subscribes and adds the subscriber tag; repeats are harmless", async () => {
  const f = deps(new FakeDb());
  await subscribeRun(f.db, "c@example.com", null, f.deps);
  const token = f.sent[0].token;
  assert.equal(contact(f.db, "c@example.com")!.status, "pending", "sending the email changes nothing more");
  assert.equal(await confirmRun(f.db, token), "subscribed");
  const row = contact(f.db, "c@example.com")!;
  assert.equal(row.status, "subscribed");
  assert.deepEqual(row.tags, ["subscriber"]);
  assert.ok(row.confirmed_at);
  assert.equal(await confirmRun(f.db, token), "subscribed");
  assert.equal(await confirmRun(f.db, "f".repeat(64)), "unknown");
});

function withSchedule(db: FakeDb, contactId: string, resendId = "re_1") {
  db.tables.newsletter_issues = [{ id: "issue-1", scheduled_for: "2026-12-04T16:00:00Z" }];
  db.tables.newsletter_sends = [{ id: "send-1", issue_id: "issue-1", contact_id: contactId, email: "x@example.com", status: "scheduled", resend_id: resendId, error: null }];
}
const recordingCancel = () => {
  const calls: string[] = [];
  return { calls, cancel: async (id: string): Promise<SendResult> => (calls.push(id), { ok: true, id }) };
};

test("unsubscribing from the link cancels the person's scheduled emails", async () => {
  const db = new FakeDb();
  const token = newToken();
  db.tables.newsletter_contacts = [{ id: "p", email: "p@example.com", tags: [], status: "subscribed", token }];
  withSchedule(db, "p");
  const c = recordingCancel();
  assert.equal(await unsubscribeRun(db, token, c.cancel), "unsubscribed");
  assert.equal(db.tables.newsletter_contacts[0].status, "unsubscribed");
  assert.ok(db.tables.newsletter_contacts[0].unsubscribed_at);
  assert.deepEqual(c.calls, ["re_1"]);
  assert.equal(db.tables.newsletter_sends.length, 0);
  assert.equal(db.tables.newsletter_issues[0].scheduled_for, null);
  assert.equal(await unsubscribeRun(db, token, c.cancel), "unsubscribed", "safe to repeat");
});

test("a bounce or a spam complaint stops the contact's mail and cancels what is scheduled", async () => {
  for (const [type, status] of [
    ["bounced", "bounced"],
    ["complained", "unsubscribed"],
  ] as const) {
    const db = new FakeDb();
    db.tables.newsletter_contacts = [{ id: "p", email: "p@example.com", tags: [], status: "subscribed", token: newToken() }];
    withSchedule(db, "p", "re_sched");
    db.tables.newsletter_sends.push({ id: "send-0", issue_id: "issue-0", contact_id: "p", email: "p@example.com", status: "sent", resend_id: "re_sent", error: null });
    const c = recordingCancel();
    await applyContactEventRun(db, "re_sent", type, c.cancel);
    assert.equal(db.tables.newsletter_contacts[0].status, status, type);
    assert.deepEqual(c.calls, ["re_sched"], type);
  }
});

test("admin status changes follow the rules, and an admin unsubscribe cancels scheduled emails", async () => {
  const db = new FakeDb();
  const base = { tags: [], token: "t", confirmed_at: null, unsubscribed_at: null };
  db.tables.newsletter_contacts = [
    { ...base, id: "sub", email: "sub@x.com", status: "subscribed", source: "system", token: newToken() },
    { ...base, id: "self", email: "self@x.com", status: "unsubscribed", source: "system", unsubscribed_at: "2026-11-01T00:00:00Z", token: newToken() },
    { ...base, id: "web", email: "web@x.com", status: "unsubscribed", source: "website", token: newToken() },
    { ...base, id: "bounce", email: "bounce@x.com", status: "bounced", source: "system", token: newToken() },
  ];
  withSchedule(db, "sub");
  const c = recordingCancel();
  const row = (id: string) => db.tables.newsletter_contacts.find((r) => r.id === id) as Row;

  assert.deepEqual(await setContactStatusRun(db, "sub", "unsubscribed", false, c.cancel), { ok: true });
  assert.equal(row("sub").status, "unsubscribed");
  assert.equal(row("sub").unsubscribed_at, null, "an admin unsubscribe does not pretend the person asked");
  assert.deepEqual(c.calls, ["re_1"]);
  assert.equal((await setContactStatusRun(db, "sub", "unsubscribed", false, c.cancel)).ok, false, "only from subscribed or pending");

  assert.equal((await setContactStatusRun(db, "self", "unsubscribed", false, c.cancel)).ok, false);
  assert.equal(row("self").unsubscribed_at, "2026-11-01T00:00:00Z", "never cleared");
  assert.equal((await setContactStatusRun(db, "self", "subscribed", false, c.cancel)).ok, false, "needs the explicit flag");
  assert.deepEqual(await setContactStatusRun(db, "self", "subscribed", true, c.cancel), { ok: true });
  assert.equal(row("self").unsubscribed_at, "2026-11-01T00:00:00Z", "the record of asking to stop is kept");

  assert.equal((await setContactStatusRun(db, "web", "subscribed", true, c.cancel)).ok, false, "a site sign-up that never confirmed");
  assert.equal((await setContactStatusRun(db, "bounce", "subscribed", true, c.cancel)).ok, false);
  assert.equal(row("bounce").status, "bounced");
});

test("the contact list keeps everyone real first; unconfirmed sign-ups are last and are what gets cut", async () => {
  const db = new FakeDb();
  db.tables.newsletter_contacts = [
    ...Array.from({ length: 2500 }, (_, i) => ({ id: `p${i}`, email: `a${String(i).padStart(5, "0")}@spam.com`, status: "pending", source: "website", tags: [], token: `tp${i}` })),
    ...Array.from({ length: 1200 }, (_, i) => ({ id: `r${i}`, email: `z${String(i).padStart(5, "0")}@real.com`, status: "subscribed", source: "system", tags: ["client"], token: `tr${i}` })),
  ];
  const all = await loadContactList(db, 10_000);
  assert.equal(all.contacts.length, 3700, "pages past 1,000 rows");
  assert.equal(all.cut, false);
  const cut = await loadContactList(db, 2000);
  assert.equal(cut.cut, true);
  assert.equal(cut.contacts.length, 2000);
  assert.equal(cut.contacts.filter((c) => c.status === "subscribed").length, 1200, "every real contact is listed");
  assert.equal(cut.contacts[0].status, "subscribed");
});

test("the sync reads every page of clients, prospects and contacts", async () => {
  const db = new FakeDb();
  db.tables.clients = Array.from({ length: 1500 }, (_, i) => ({ id: `c${String(i).padStart(5, "0")}`, email: `Client${i}@x.com`, stage: i % 2 ? "live" : "setup", archived_at: null }));
  db.tables.prospects = [
    { id: "p1", email: "pros@x.com", status: "call_done", client_id: null, archived_at: null },
    { id: "p2", email: "nofit@x.com", status: "not_a_fit", client_id: null, archived_at: null },
  ];
  db.tables.newsletter_contacts = Array.from({ length: 1200 }, (_, i) => ({ id: `n${String(i).padStart(5, "0")}`, email: `client${i}@x.com`, tags: ["subscriber"], status: "unsubscribed", token: `t${i}` }));
  const result = await syncContactsRun(db, newToken);
  assert.ok(result.ok);
  assert.equal(result.added, 301, "300 clients past the existing 1,200, plus one prospect");
  assert.equal(result.updated, 1200, "the existing contacts beyond the first page were tagged too");
  assert.ok(db.tables.newsletter_contacts.slice(0, 1200).every((r) => r.status === "unsubscribed" && (r.tags as string[]).includes("subscriber")), "status and subscriber tag kept");
  assert.ok(!db.tables.newsletter_contacts.some((r) => r.email === "nofit@x.com"));
  assert.ok(db.tables.newsletter_contacts.every((r) => r.email === String(r.email).toLowerCase()));
});

test("the sync never adds the demo client", async () => {
  const db = new FakeDb();
  db.tables.clients = [
    { id: "1", email: "demo@example.com", stage: "live", is_demo: true },
    { id: "2", email: "real@example.com", stage: "live", is_demo: false },
  ];
  db.tables.prospects = [];
  db.tables.newsletter_contacts = [];
  const result = await syncContactsRun(db, newToken);
  assert.ok(result.ok);
  assert.deepEqual(db.tables.newsletter_contacts.map((r) => r.email), ["real@example.com"]);
});
