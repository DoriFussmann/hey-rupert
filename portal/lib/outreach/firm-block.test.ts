import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockedDomains,
  blockedFor,
  bounceReasonKind,
  bounceSplit,
  firmBlocks,
  leadsToPull,
  type BounceRecordFact,
  type CheckFact,
  type DeliveryFact,
} from "./firm-block.ts";

// Fixture shaped on the Dec 2026 data: every bounce is a contact_delivery row (shared by all clients).
const T = "2026-12-03T15:00:00Z";
const bounced = (email: string, bounce_reason: string | null = null): DeliveryFact => ({ email_key: email, bounced_at: T, delivered_at: null, replied_at: null, bounce_reason });
const delivered = (email: string): DeliveryFact => ({ email_key: email, delivered_at: T, bounced_at: null, replied_at: null });
const webFound = (email: string): CheckFact => ({ email, public: "found", mailbox: null });
const hunterValid = (email: string): CheckFact => ({ email, public: "not_found", mailbox: "valid" });
const acceptAll = (email: string): CheckFact => ({ email, public: "not_found", mailbox: "accept_all" });

const delivery: DeliveryFact[] = [
  // Balderton 14/14, Bessemer 12/12, Accel 7/7: many bounces, nothing delivered.
  ...Array.from({ length: 14 }, (_, i) => bounced(`p${i}@balderton.com`)),
  ...Array.from({ length: 12 }, (_, i) => bounced(`p${i}@bvp.com`)),
  ...Array.from({ length: 7 }, (_, i) => bounced(`p${i}@accel.com`)),
  // DN Capital, F-Prime, Fine Structure: two firm-level bounces each.
  bounced("a@dncapital.com"),
  bounced("b@dncapital.com"),
  bounced("a@fprimecapital.com"),
  bounced("b@fprimecapital.com", "policy_blocked"),
  bounced("a@finestructure.vc"),
  bounced("b@finestructure.vc"),
  // One bounce each, but the address had a strong confirmation: blocked at once.
  bounced("x@allied.vc"),
  bounced("y@crv.com"),
  bounced("z@brooklynbridge.vc"),
  // Floodgate: two bounces, but one was the recovery finding a new address (address-level).
  bounced("old@floodgate.com"),
  bounced("other@floodgate.com"),
  // Index: one bounce, no strong check (a Hunter Email-Finder guess, no check row).
  bounced("guess@indexventures.com"),
  // Inovia: two bounces, one an invalid recipient (reason only in the webhook log).
  bounced("a@inovia.vc"),
  bounced("b@inovia.vc"),
  // Norrsken: bounces, but something was delivered there.
  bounced("a@norrsken.vc"),
  bounced("b@norrsken.vc"),
  delivered("c@norrsken.vc"),
];
const checks: CheckFact[] = [webFound("x@allied.vc"), hunterValid("y@crv.com"), webFound("z@brooklynbridge.vc"), acceptAll("a@inovia.vc"), hunterValid("a@norrsken.vc")];
const records: BounceRecordFact[] = [{ email: "old@floodgate.com", action: "new_address" }, { email: "p1@accel.com", action: "removed" }];
const eventReasons = new Map([["b@inovia.vc", "invalid_recipient"]]);

test("firm block: the Dec 2026 domains", () => {
  const blocks = firmBlocks({ delivery, checks, records, eventReasons });
  const blocked = blockedDomains(blocks);
  assert.deepEqual(
    Array.from(blocked).sort(),
    ["accel.com", "allied.vc", "balderton.com", "brooklynbridge.vc", "bvp.com", "crv.com", "dncapital.com", "finestructure.vc", "fprimecapital.com"],
  );
  for (const d of ["floodgate.com", "indexventures.com", "inovia.vc", "norrsken.vc"]) assert.equal(blocked.has(d), false, d);
  assert.equal(blocks.get("balderton.com")!.firmBounces, 14);
  assert.equal(blocks.get("crv.com")!.strongBounces, 1);
  // Floodgate: the new-address bounce is address-level, one firm bounce left.
  assert.equal(blocks.get("floodgate.com")!.firmBounces, 1);
  // Inovia: the invalid recipient (from the webhook log) is address-level.
  assert.equal(blocks.get("inovia.vc")!.bounces.find((b) => b.email === "b@inovia.vc")!.addressLevel, true);
  assert.equal(blocks.get("norrsken.vc")!.delivered, 1);
});

test("firm block: inovia is blocked if its bounce reason is unknown (why the reason must be stored)", () => {
  assert.equal(blockedDomains(firmBlocks({ delivery, checks, records })).has("inovia.vc"), true);
});

test("firm block: a delivery anywhere unblocks; opens are never read", () => {
  const rows = [bounced("a@bvp.com"), bounced("b@bvp.com")];
  assert.equal(blockedDomains(firmBlocks({ delivery: rows })).has("bvp.com"), true);
  assert.equal(blockedDomains(firmBlocks({ delivery: [...rows, delivered("c@bvp.com")] })).has("bvp.com"), false);
  // A reply counts as delivered even when the row also has a bounce (a later follow-up bounced).
  assert.equal(blockedDomains(firmBlocks({ delivery: [...rows, { email_key: "d@bvp.com", replied_at: T, bounced_at: T }] })).has("bvp.com"), false);
  // Delivered then bounced (no reply): not proof the firm accepts us.
  assert.equal(blockedDomains(firmBlocks({ delivery: [...rows, { email_key: "d@bvp.com", delivered_at: T, bounced_at: T }] })).has("bvp.com"), true);
});

test("firm block: one bounce without a strong check is an address problem", () => {
  assert.equal(blockedDomains(firmBlocks({ delivery: [bounced("a@x.vc")] })).size, 0);
  assert.equal(blockedDomains(firmBlocks({ delivery: [bounced("a@x.vc")], checks: [acceptAll("a@x.vc")] })).size, 0);
  assert.equal(blockedDomains(firmBlocks({ delivery: [bounced("a@x.vc")], checks: [hunterValid("A@X.vc ")] })).has("x.vc"), true);
  // A strong but address-level bounce doesn't block.
  assert.equal(blockedDomains(firmBlocks({ delivery: [bounced("a@x.vc", "user unknown")], checks: [hunterValid("a@x.vc")] })).size, 0);
});

test("bounce reasons", () => {
  assert.equal(bounceReasonKind("invalid_recipient"), "address");
  assert.equal(bounceReasonKind("550 5.1.1 The email account that you tried to reach does not exist"), "address");
  assert.equal(bounceReasonKind("Mailbox not found"), "address");
  assert.equal(bounceReasonKind("policy_blocked"), "firm");
  assert.equal(bounceReasonKind("550 5.7.1 Rejected by policy"), "firm");
  assert.equal(bounceReasonKind(null), "unknown");
  assert.equal(bounceReasonKind("something else"), "unknown");
});

test("blockedFor, step 14's split and the leads to pull", () => {
  const blocked = new Set(["accel.com"]);
  assert.match(blockedFor("cbiggio@Accel.com", blocked)!, /^Blocked: accel\.com refuses mail from our senders/);
  assert.equal(blockedFor("a@x.vc", blocked), null);
  assert.deepEqual(
    bounceSplit(
      [
        { email: "a@accel.com" },
        { email: "b@x.vc", reason: "invalid_recipient" },
        { email: "c@x.vc", action: "new_address" },
        { email: "d@y.vc", reason: "policy_blocked" },
        { email: "e@y.vc" },
      ],
      blocked,
    ),
    { firm: 2, address: 2, unknown: 1 },
  );
  const m = (email: string, extra: object = {}) => ({ person: { email }, pushed_at: T, first_sent_at: null, bounced_at: null, replied_at: null, ...extra });
  const pulled = leadsToPull([m("cbiggio@accel.com"), m("a@accel.com", { first_sent_at: T }), m("b@accel.com", { pushed_at: null }), m("c@x.vc"), m("d@accel.com", { replied_at: T })], blocked);
  assert.deepEqual(pulled.map((x) => x.person.email), ["cbiggio@accel.com"]);
});

test("firm block: a follow-up bounce proves delivery and is address-level", () => {
  const rows = [bounced("a@bvp.com"), bounced("b@bvp.com"), bounced("c@bvp.com")];
  assert.equal(blockedDomains(firmBlocks({ delivery: rows })).has("bvp.com"), true);
  const blocks = firmBlocks({ delivery: rows, records: [{ email: "c@bvp.com", action: "removed", followUp: true }] });
  assert.equal(blockedDomains(blocks).has("bvp.com"), false);
  assert.equal(blocks.get("bvp.com")!.delivered, 1);
  assert.equal(blocks.get("bvp.com")!.firmBounces, 2);
});

test("firm block: soft bounces are ignored", () => {
  const soft = (email: string): DeliveryFact => ({ ...bounced(email), bounce_type: "soft" });
  assert.equal(blockedDomains(firmBlocks({ delivery: [soft("a@x.vc"), soft("b@x.vc")] })).size, 0);
  assert.equal(blockedDomains(firmBlocks({ delivery: [soft("a@x.vc"), bounced("b@x.vc"), { ...bounced("c@x.vc"), bounce_type: "hard" }] })).has("x.vc"), true);
});

test("firm block: free-mail domains are never blocked", () => {
  const rows = [bounced("a@gmail.com"), bounced("b@gmail.com"), bounced("c@protonmail.com")];
  assert.equal(blockedDomains(firmBlocks({ delivery: rows, checks: [hunterValid("c@protonmail.com")] })).size, 0);
});

test("firm block: manual overrides", () => {
  const rows = [bounced("a@bvp.com"), bounced("b@bvp.com")];
  assert.equal(blockedDomains(firmBlocks({ delivery: rows, overrides: new Map([["bvp.com", "allow" as const]]) })).has("bvp.com"), false);
  // "block" holds even with a delivery, and with no bounce on record.
  const blocked = blockedDomains(firmBlocks({ delivery: [delivered("a@x.vc")], overrides: new Map([["x.vc", "block" as const], ["y.vc", "block" as const]]) }));
  assert.deepEqual(Array.from(blocked).sort(), ["x.vc", "y.vc"]);
});

test("firm block: an address Rupert corrected is address-level", () => {
  const rows = [bounced("old@x.vc"), bounced("b@x.vc")];
  assert.equal(blockedDomains(firmBlocks({ delivery: rows })).has("x.vc"), true);
  assert.equal(blockedDomains(firmBlocks({ delivery: rows, corrected: ["OLD@x.vc"] })).has("x.vc"), false);
});
