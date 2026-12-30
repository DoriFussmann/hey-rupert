// Prospect or client: one rule for the whole admin (CEO, 2026-12-29).
//
// A person is a PROSPECT until their Service Order is signed AND the Setup Fee
// is paid; only then a CLIENT. Never both. Before that moment a prospect may
// already have a `clients` row: it is the vehicle for the agreements (the
// Statement of Work, the Service Order, the Setup Fee invoice), and every
// onboarding job keeps working on it as before. Only how the admin names,
// lists and links the person follows this rule.
//
// Test pilots, Matching Only companies and the Match Sandbox (all flagged
// `is_test_pilot`), and the demo client (`is_demo`), are not sales: they are left out of the rule and listed
// exactly as before. Pure module, safe in the browser and in tests.

import { isKickoffReady } from "./service-order.ts";

export type RelationshipSource = {
  service_order_agreed_at?: string | null;
  payment_received_at?: string | null;
  archived_at?: string | null;
  is_test_pilot?: boolean | null;
  is_match_only?: boolean | null;
  is_demo?: boolean | null;
  sow_confirmed_at?: string | null;
  statement_of_work_content?: string | null;
  service_order_content?: string | null;
  setup_invoice_url?: string | null;
};

/** A client: the Service Order is signed and the Setup Fee is paid (the kick-off moment, `kickoffDate`). */
export function isClient(row: RelationshipSource): boolean {
  return isKickoffReady(row);
}

/** Outside the rule: test pilots, Matching Only, the sandbox and the demo client. Listed and labelled as before. */
export const isOutsideRule = (row: RelationshipSource) => Boolean(row.is_test_pilot || row.is_match_only || row.is_demo);

/**
 * A prospect at the Agreements stage: has a `clients` row (the agreements went
 * out), is not archived, and has not signed and paid. Listed under Prospects.
 */
export function inAgreements(row: RelationshipSource): boolean {
  return !row.archived_at && !isOutsideRule(row) && !isClient(row);
}

/** "client", "prospect" (Agreements), or null for a row outside the rule. Archived rows are classed the same way. */
export function relationshipOf(row: RelationshipSource): "client" | "prospect" | null {
  if (isOutsideRule(row)) return null;
  return isClient(row) ? "client" : "prospect";
}

const has = (value: string | null | undefined) => Boolean(value?.trim());

/**
 * Where the agreements stand, in a few words, for the Prospects table:
 * "SoW sent", "SO sent", "Invoice sent", and the like. Read only from the
 * client row's own fields. Empty for a client.
 */
export function agreementState(row: RelationshipSource): string {
  if (isClient(row)) return "";
  if (!row.sow_confirmed_at) return has(row.statement_of_work_content) ? "SoW sent" : "SoW not sent yet";
  const signed = Boolean(row.service_order_agreed_at);
  const paid = Boolean(row.payment_received_at);
  if (!signed) {
    if (paid) return has(row.service_order_content) ? "Paid · SO sent" : "Paid · SO not sent yet";
    return has(row.service_order_content) ? "SO sent" : "SoW confirmed";
  }
  return has(row.setup_invoice_url) ? "SO signed · Invoice sent" : "SO signed · Invoice not sent yet";
}

/** The header label on a person's admin page: "Client", "Prospect · Agreements", or null outside the rule. */
export function relationshipLabel(row: RelationshipSource): string | null {
  const kind = relationshipOf(row);
  if (kind === "client") return "Client";
  if (kind === "prospect") return "Prospect · Agreements";
  return null;
}

// ---------------------------------------------------------------------------
// Clients & Prospects (/admin): who goes in which list, and where a row leads.

/** Where clicking a person leads: a prospect page when there is one, else the client page. */
export function personHref(person: { prospectId?: string | null; clientId?: string | null }): string | null {
  if (person.prospectId) return `/admin/prospects/${person.prospectId}`;
  if (person.clientId) return `/admin/clients/${person.clientId}`;
  return null;
}

export type AgreementsRow<T> = {
  client: T;
  /** The prospect this clients row was made from (prospects.client_id), when there is one. */
  prospectId: string | null;
  /** Row click: the prospect page, or the clients row's page when it has no prospect. */
  href: string;
  /** The SoW / SO / invoice steps: always the clients row's page. */
  agreementsHref: string;
};

/**
 * The split of the clients rows on Clients & Prospects. Each row is in exactly
 * one list:
 * - active: clients by the rule (signed and paid), Matching Only left out (as before);
 * - agreements: prospects with a clients row, listed once under Prospects;
 * - notSignedYet: what is left that isn't signed and paid (test pilots, as before),
 *   and the demo client whatever it has signed: its fake campaign is never an active client;
 * - matchOnly, archived: as before.
 * `linked` maps a clients row's id to the id of the prospect it was made from.
 */
export function adminLists<T extends RelationshipSource & { id: string }>(clients: T[], linked: Record<string, string> = {}) {
  const active: T[] = [];
  const agreements: AgreementsRow<T>[] = [];
  const notSignedYet: T[] = [];
  const matchOnly: T[] = [];
  const archived: T[] = [];
  for (const client of clients) {
    if (client.archived_at) archived.push(client);
    else if (client.is_match_only) matchOnly.push(client);
    else if (client.is_demo) notSignedYet.push(client);
    else if (isClient(client)) active.push(client);
    else if (inAgreements(client)) {
      const prospectId = linked[client.id] ?? null;
      const agreementsHref = `/admin/clients/${client.id}`;
      agreements.push({ client, prospectId, href: personHref({ prospectId, clientId: client.id }) ?? agreementsHref, agreementsHref });
    } else notSignedYet.push(client);
  }
  return { active, agreements, notSignedYet, matchOnly, archived };
}
