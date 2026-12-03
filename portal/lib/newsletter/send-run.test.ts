import assert from "node:assert/strict";
import { test } from "node:test";
import { runCancelSchedule, runSendIssue, failureNote, type Db, type SendMessage, type SendResult } from "./send-run.ts";

// An in-memory stand-in for the few Supabase calls the send loop makes, with
// the same unique rules as newsletter_send.sql. Nothing here talks to a
// network: the sender is a fake that records what it was asked to send.

type Row = Record<string, unknown>;

const UNIQUE: Record<string, string[][]> = {
  newsletter_sends: [["issue_id", "contact_id"]],
  newsletter_contacts: [["token"]],
};

let nextId = 1;
const uuid = () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`;

class Query implements PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> {
  private op: "select" | "insert" | "update" | "delete" = "select";
  private payload: Row | null = null;
  private filters: ((row: Row) => boolean)[] = [];
  private mode: "many" | "single" | "maybe" = "many";
  private db: FakeDb;
  private table: string;
  constructor(db: FakeDb, table: string) {
    this.db = db;
    this.table = table;
  }
  select() {
    return this;
  }
  insert(row: Row) {
    this.op = "insert";
    this.payload = row;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(col: string, value: unknown) {
    this.filters.push((row) => row[col] === value);
    return this;
  }
  neq(col: string, value: unknown) {
    this.filters.push((row) => row[col] !== value);
    return this;
  }
  in(col: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[col]));
    return this;
  }
  like(col: string, pattern: string) {
    assert.ok(pattern.endsWith("%") && !pattern.slice(0, -1).includes("%"), "the fake only supports a prefix pattern");
    const prefix = pattern.slice(0, -1);
    this.filters.push((row) => typeof row[col] === "string" && (row[col] as string).startsWith(prefix));
    return this;
  }
  order() {
    return this;
  }
  limit() {
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }
  then<A, B>(onFulfilled?: ((value: { data: unknown; error: { message: string; code?: string } | null }) => A | PromiseLike<A>) | null, onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    // Runs in one step, like a single SQL statement.
    return Promise.resolve(this.run()).then(onFulfilled, onRejected);
  }
  private shape(rows: Row[]) {
    if (this.mode === "many") return { data: rows.map((r) => ({ ...r })), error: null };
    if (rows.length === 0) return this.mode === "maybe" ? { data: null, error: null } : { data: null, error: { message: "no rows", code: "PGRST116" } };
    return { data: { ...rows[0] }, error: null };
  }
  private run() {
    const rows = (this.db.tables[this.table] ??= []);
    const failure = this.db.fail?.(this.table, this.op, this.payload);
    if (failure) return { data: null, error: failure };
    const match = (row: Row) => this.filters.every((f) => f(row));
    if (this.op === "insert") {
      const row: Row = { id: uuid(), ...this.payload };
      for (const cols of UNIQUE[this.table] ?? []) {
        if (rows.some((r) => cols.every((c) => r[c] !== null && r[c] !== undefined && r[c] === row[c]))) {
          return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
        }
      }
      rows.push(row);
      return this.shape([row]);
    }
    if (this.op === "update") {
      const hit = rows.filter(match);
      for (const row of hit) Object.assign(row, this.payload);
      return this.shape(hit);
    }
    if (this.op === "delete") {
      const hit = rows.filter(match);
      this.db.tables[this.table] = rows.filter((r) => !hit.includes(r));
      return this.shape(hit);
    }
    return this.shape(rows.filter(match));
  }
}

class FakeDb implements Db {
  tables: Record<string, Row[]> = {};
  fail?: (table: string, op: string, payload: Row | null) => { message: string; code?: string } | null;
  from(table: string) {
    return new Query(this, table);
  }
}

const ISSUE = "11111111-2222-4333-8444-555555555555";
const BASE = "https://www.heyrupert.com";
const token = (n: number) => n.toString(16).padStart(64, "0");

function setup(statuses: string[] = ["subscribed", "subscribed", "subscribed"]) {
  const db = new FakeDb();
  db.tables.newsletter_issues = [
    {
      id: ISSUE,
      email: { subject: "Subject", preview: "Preview", body_md: "Body. {{article_url}}" },
      article_url: "https://www.heyrupert.com/articles/x",
      sent_at: null,
      scheduled_for: null,
      status: "ready",
    },
  ];
  db.tables.newsletter_settings = [{ key: "postal_address", value: { text: "1 Main St" } }];
  db.tables.newsletter_contacts = statuses.map((status, i) => ({
    id: `aaaaaaaa-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    email: `person${i + 1}@example.com`,
    token: token(i + 1),
    status,
  }));
  const ids = db.tables.newsletter_contacts.map((c) => String(c.id));
  return { db, ids };
}

function fakeSender(behaviour: (message: SendMessage) => SendResult | "throw" = () => ({ ok: true })) {
  const sent: SendMessage[] = [];
  let n = 0;
  const send = async (message: SendMessage): Promise<SendResult> => {
    const outcome = behaviour(message);
    if (outcome === "throw") throw new Error("socket hang up");
    if (outcome.ok) {
      sent.push(message);
      return { ok: true, id: outcome.id ?? `re_${(n += 1)}` };
    }
    return outcome;
  };
  return { sent, send };
}

/** A clock that only moves when the code waits. */
function clock(start = Date.parse("2026-12-03T12:00:00Z")) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}

test("only subscribed contacts get the issue, one email each, with their own links", async () => {
  const { db, ids } = setup(["subscribed", "unsubscribed", "bounced", "pending", "subscribed"]);
  const sender = fakeSender();
  const c = clock();
  const result = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.ok(result.ok);
  assert.equal(result.sent, 2);
  assert.equal(result.notSubscribed, 3);
  assert.deepEqual(sender.sent.map((m) => m.to), [["person1@example.com"], ["person5@example.com"]]);
  for (const m of sender.sent) {
    assert.equal(m.to.length, 1, "never one email with many recipients");
    assert.equal(m.tracked, true);
    assert.equal(m.scheduledAt, undefined);
  }
  assert.ok(sender.sent[0].headers["List-Unsubscribe"].includes(token(1)));
  assert.ok(sender.sent[1].headers["List-Unsubscribe"].includes(token(5)));
  assert.ok(sender.sent[1].html.includes(token(5)) && !sender.sent[1].html.includes(token(1)));
  assert.equal(db.tables.newsletter_sends.length, 2);
  assert.ok(db.tables.newsletter_sends.every((r) => r.status === "sent" && typeof r.resend_id === "string"));
  assert.equal(db.tables.newsletter_issues[0].status, "sent");
  assert.ok(db.tables.newsletter_issues[0].sent_at);
});

test("sending twice is impossible: a second run, or two at once, sends nothing more", async () => {
  const { db, ids } = setup();
  const sender = fakeSender();
  const c = clock();
  const [a, b] = await Promise.all([
    runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep }),
    runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep }),
  ]);
  assert.ok(a.ok && b.ok);
  assert.equal(sender.sent.length, 3, "three people, three emails");
  assert.equal(a.sent + b.sent, 3);
  assert.equal(a.alreadyHandled + b.alreadyHandled, 3);
  assert.deepEqual(new Set(sender.sent.map((m) => m.to[0])).size, 3);

  // Once the issue is marked sent, another run is refused outright.
  const again = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.equal(again.ok, false);
  assert.match(!again.ok ? again.error : "", /already been sent/);
  // Even with the issue's mark removed, the rows still guard every person.
  db.tables.newsletter_issues[0].sent_at = null;
  const third = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.ok(third.ok);
  assert.equal(third.sent, 0);
  assert.equal(third.alreadyHandled, 3);
  assert.equal(sender.sent.length, 3);
});

test("a failed recipient does not stop the rest; only a certain failure can be sent again", async () => {
  const { db, ids } = setup(["subscribed", "subscribed", "subscribed", "subscribed"]);
  let fail = true;
  const sender = fakeSender((m) => {
    if (fail && m.to[0] === "person1@example.com") return { ok: false, reason: "Resend rejected the email (429): rate limited" };
    if (fail && m.to[0] === "person2@example.com") return "throw";
    return { ok: true };
  });
  const c = clock();
  const first = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.ok(first.ok);
  assert.equal(first.sent, 2);
  assert.equal(first.failed, 2);
  assert.equal(first.errors.length, 2);
  const row = (email: string) => db.tables.newsletter_sends.find((r) => r.email === email)!;
  assert.equal(row("person1@example.com").status, "failed");
  assert.match(String(row("person1@example.com").error), /^Not sent: Resend rejected/);
  assert.match(String(row("person2@example.com").error), /^May not have been sent: /);
  assert.equal(db.tables.newsletter_issues[0].status, "sent");

  // Fixed: a second click (the issue mark removed by hand here) retries only the certain failure.
  db.tables.newsletter_issues[0].sent_at = null;
  fail = false;
  const second = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.ok(second.ok);
  assert.equal(second.sent, 1);
  assert.equal(second.alreadyHandled, 3);
  assert.deepEqual(sender.sent.map((m) => m.to[0]).sort(), ["person1@example.com", "person3@example.com", "person4@example.com"]);
  assert.equal(row("person1@example.com").status, "sent");
  assert.equal(row("person2@example.com").status, "failed", "a timeout may have gone out: never sent again");
});

test("failureNote: only a 4xx or a missing configuration is certain", () => {
  assert.match(failureNote("Resend rejected the email (422): bad"), /^Not sent: /);
  assert.match(failureNote("Email is not configured: RESEND_API_KEY missing."), /^Not sent: /);
  assert.match(failureNote("Resend rejected the email (500): oops"), /^May not have been sent: /);
  assert.match(failureNote("Email could not be sent: The operation was aborted due to timeout"), /^May not have been sent: /);
});

test("Resend's rate limit is respected and a long send stops in time, then continues", async () => {
  const { db, ids } = setup(Array.from({ length: 10 }, () => "subscribed"));
  const times: number[] = [];
  const c = clock();
  const sender = fakeSender(() => {
    times.push(c.now());
    c.advance(100); // each call takes 100 ms
    return { ok: true };
  });
  const first = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep, budgetMs: 2_000 });
  assert.ok(first.ok);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 550, "at most about two calls a second");
  assert.ok(first.remaining > 0 && first.sent + first.remaining === 10);
  assert.equal(first.done, false);
  assert.equal(db.tables.newsletter_issues[0].sent_at, null, "not marked sent until everyone is reached");

  const second = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.ok(second.ok);
  assert.equal(second.sent, first.remaining);
  assert.equal(second.alreadyHandled, first.sent);
  assert.equal(sender.sent.length, 10);
  assert.ok(db.tables.newsletter_issues[0].sent_at);
});

test("scheduling uses Resend's scheduled_at; cancelling frees the person to be scheduled again", async () => {
  const { db, ids } = setup(["subscribed", "subscribed"]);
  const c = clock();
  const sender = fakeSender();
  const past = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep, scheduledFor: "2026-12-01T16:00:00Z" });
  assert.equal(past.ok, false);
  const tooFar = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep, scheduledFor: "2027-02-01T16:00:00Z" });
  assert.equal(tooFar.ok, false);
  assert.equal(sender.sent.length, 0);

  const at = "2026-12-04T16:00:00.000Z";
  const scheduled = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep, scheduledFor: at });
  assert.ok(scheduled.ok);
  assert.equal(scheduled.scheduled, 2);
  assert.ok(sender.sent.every((m) => m.scheduledAt === at));
  assert.ok(db.tables.newsletter_sends.every((r) => r.status === "scheduled" && r.scheduled_for === at));
  assert.equal(db.tables.newsletter_issues[0].scheduled_for, at);
  assert.equal(db.tables.newsletter_issues[0].sent_at, null);

  // A scheduled issue cannot be sent again until the schedule is cancelled.
  const blocked = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.equal(blocked.ok, false);

  // Resend cancels the first; the second already went out.
  const firstId = String(db.tables.newsletter_sends[0].resend_id);
  const cancelled: string[] = [];
  const cancel = async (id: string): Promise<SendResult> => {
    cancelled.push(id);
    return id === firstId ? { ok: true, id } : { ok: false, reason: "Resend did not cancel the email (422): already sent" };
  };
  const result = await runCancelSchedule(db, ISSUE, { cancel, now: c.now, sleep: c.sleep });
  assert.ok(result.ok);
  assert.equal(result.cancelled, 1);
  assert.equal(result.failed, 1);
  assert.equal(cancelled.length, 2);
  assert.equal(db.tables.newsletter_sends.length, 1, "the cancelled row is deleted");
  assert.equal(db.tables.newsletter_issues[0].scheduled_for, at, "still scheduled for the one that could not be cancelled");

  // Cancel the other one too: the issue is no longer scheduled, and both can be scheduled again.
  const rest = await runCancelSchedule(db, ISSUE, { cancel: async (id) => ({ ok: true, id }), now: c.now, sleep: c.sleep });
  assert.ok(rest.ok && rest.cancelled === 1);
  assert.equal(db.tables.newsletter_issues[0].scheduled_for, null);
  const again = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep, scheduledFor: at });
  assert.ok(again.ok);
  assert.equal(again.scheduled, 2);
});

test("nothing is sent when the issue is not ready, or the claim cannot be written", async () => {
  const { db, ids } = setup();
  const sender = fakeSender();
  const c = clock();
  db.tables.newsletter_settings = [];
  const noAddress = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.equal(noAddress.ok, false);
  assert.match(!noAddress.ok ? noAddress.error : "", /postal address/);

  db.tables.newsletter_settings = [{ key: "postal_address", value: { text: "1 Main St" } }];
  db.tables.newsletter_issues[0].email = { subject: "S", preview: "", body_md: "Hi {{first_name}}" };
  const placeholder = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.equal(placeholder.ok, false);

  db.tables.newsletter_issues[0].email = { subject: "S", preview: "", body_md: "Hi {{article_url}}" };
  db.fail = (table, op) => (table === "newsletter_sends" && op === "insert" ? { message: 'relation "newsletter_sends" does not exist', code: "42P01" } : null);
  const missing = await runSendIssue(db, ISSUE, ids, { send: sender.send, baseUrl: BASE, now: c.now, sleep: c.sleep });
  assert.equal(missing.ok, false);
  assert.match(!missing.ok ? missing.error : "", /newsletter_send\.sql/);
  assert.equal(sender.sent.length, 0);

  const tooMany = await runSendIssue(db, ISSUE, Array.from({ length: 201 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i + 1).padStart(12, "0")}`), {
    send: sender.send,
    baseUrl: BASE,
  });
  assert.equal(tooMany.ok, false);
});
