import assert from "node:assert/strict";
import { test } from "node:test";
import { adminLists, agreementState, inAgreements, isClient, personHref, relationshipLabel, relationshipOf } from "./relationship.ts";

const SIGNED = "2026-12-01T10:00:00Z";
const PAID = "2026-12-02T10:00:00Z";

type Row = Parameters<typeof adminLists>[0][number];
const row = (id: string, fields: Partial<Row> = {}): Row => ({ id, ...fields });

test("a client is someone with the Service Order signed and the Setup Fee paid", () => {
  assert.equal(isClient({ service_order_agreed_at: SIGNED, payment_received_at: PAID }), true);
  assert.equal(isClient({ service_order_agreed_at: SIGNED }), false);
  assert.equal(isClient({ payment_received_at: PAID }), false);
  assert.equal(isClient({}), false);
});

test("before signed and paid a person with a clients row is a prospect at Agreements", () => {
  assert.equal(relationshipOf({ statement_of_work_content: "SoW" }), "prospect");
  assert.equal(relationshipLabel({ statement_of_work_content: "SoW" }), "Prospect · Agreements");
  assert.equal(inAgreements({ statement_of_work_content: "SoW" }), true);
  assert.equal(relationshipOf({ service_order_agreed_at: SIGNED, payment_received_at: PAID }), "client");
  assert.equal(relationshipLabel({ service_order_agreed_at: SIGNED, payment_received_at: PAID }), "Client");
  assert.equal(inAgreements({ service_order_agreed_at: SIGNED, payment_received_at: PAID }), false);
});

test("test pilots and Matching Only are outside the rule", () => {
  assert.equal(relationshipOf({ is_test_pilot: true }), null);
  assert.equal(relationshipOf({ is_test_pilot: true, is_match_only: true }), null);
  assert.equal(relationshipLabel({ is_test_pilot: true }), null);
  assert.equal(inAgreements({ is_test_pilot: true }), false);
  assert.equal(inAgreements({ archived_at: SIGNED }), false);
});

test("the agreement state follows the steps", () => {
  assert.equal(agreementState({}), "SoW not sent yet");
  assert.equal(agreementState({ statement_of_work_content: "x" }), "SoW sent");
  assert.equal(agreementState({ sow_confirmed_at: SIGNED }), "SoW confirmed");
  assert.equal(agreementState({ sow_confirmed_at: SIGNED, service_order_content: "x" }), "SO sent");
  assert.equal(agreementState({ sow_confirmed_at: SIGNED, service_order_content: "x", payment_received_at: PAID }), "Paid · SO sent");
  assert.equal(agreementState({ sow_confirmed_at: SIGNED, service_order_agreed_at: SIGNED }), "SO signed · Invoice not sent yet");
  assert.equal(agreementState({ sow_confirmed_at: SIGNED, service_order_agreed_at: SIGNED, setup_invoice_url: "https://pay" }), "SO signed · Invoice sent");
  assert.equal(agreementState({ service_order_agreed_at: SIGNED, payment_received_at: PAID }), "");
});

test("a row leads to the prospect page when there is one, else the client page", () => {
  assert.equal(personHref({ prospectId: "p1" }), "/admin/prospects/p1");
  assert.equal(personHref({ prospectId: "p1", clientId: "c1" }), "/admin/prospects/p1");
  assert.equal(personHref({ clientId: "c1" }), "/admin/clients/c1");
  assert.equal(personHref({}), null);
});

test("Clients & Prospects: every row is in exactly one list", () => {
  const rows = [
    row("live", { service_order_agreed_at: SIGNED, payment_received_at: PAID }),
    row("setup", { service_order_agreed_at: SIGNED, payment_received_at: PAID }),
    row("sow-linked", { statement_of_work_content: "SoW" }),
    row("sow-alone", { statement_of_work_content: "SoW" }),
    row("pilot", { is_test_pilot: true }),
    row("pilot-paid", { is_test_pilot: true, service_order_agreed_at: SIGNED, payment_received_at: PAID }),
    row("match", { is_test_pilot: true, is_match_only: true }),
    row("gone", { archived_at: SIGNED, statement_of_work_content: "SoW" }),
  ];
  const lists = adminLists(rows, { "sow-linked": "p9" });
  const ids = (list: { id: string }[]) => list.map((c) => c.id);
  assert.deepEqual(ids(lists.active), ["live", "setup", "pilot-paid"]);
  assert.deepEqual(
    lists.agreements.map((a) => [a.client.id, a.prospectId, a.href, a.agreementsHref]),
    [
      ["sow-linked", "p9", "/admin/prospects/p9", "/admin/clients/sow-linked"],
      ["sow-alone", null, "/admin/clients/sow-alone", "/admin/clients/sow-alone"],
    ],
  );
  assert.deepEqual(ids(lists.notSignedYet), ["pilot"]);
  assert.deepEqual(ids(lists.matchOnly), ["match"]);
  assert.deepEqual(ids(lists.archived), ["gone"]);
  const all = [...lists.active, ...lists.agreements.map((a) => a.client), ...lists.notSignedYet, ...lists.matchOnly, ...lists.archived];
  assert.equal(all.length, rows.length);
  assert.equal(new Set(ids(all)).size, rows.length);
});

test("the demo client is never a client or a prospect: only in the test pilots' panel, though signed, paid and live", () => {
  const demo = row("demo", { is_demo: true, is_test_pilot: true, service_order_agreed_at: SIGNED, payment_received_at: PAID });
  assert.equal(relationshipOf(demo), null);
  assert.equal(relationshipLabel(demo), null);
  assert.equal(inAgreements({ is_demo: true, statement_of_work_content: "SoW" }), false);
  const lists = adminLists([demo, row("real", { service_order_agreed_at: SIGNED, payment_received_at: PAID })]);
  assert.deepEqual(lists.active.map((c) => c.id), ["real"]);
  assert.deepEqual(lists.notSignedYet.map((c) => c.id), ["demo"]);
  assert.equal(lists.agreements.length + lists.matchOnly.length + lists.archived.length, 0);
});
