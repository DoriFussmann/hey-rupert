import { cache } from "react";
import { getAuthContext } from "@/lib/auth";
import { findViewerById } from "@/lib/viewers";
import { isServiceRoleConfigured, isSupabaseConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import {
  placeholderAcknowledgements,
  placeholderCampaigns,
  placeholderClients,
  placeholderInvestors,
  placeholderReplies,
  placeholderScopeOfWork,
} from "@/lib/placeholders";
import { viewerHasAccess } from "@/lib/match-only";
import { packageOf } from "@/lib/package";
import { DEFAULT_SERVICE_ORDER } from "@/lib/service-order";
import type { IntakeInterview } from "@/lib/intake";
import { asIntakeInterview } from "@/lib/intake-server";
import { loadSetupSteps } from "@/lib/setup-server";
import { readViewAsClientId } from "@/lib/view-as";
import { createClient } from "@/lib/supabase/server";
import type {
  Acknowledgement,
  Campaign,
  Client,
  ClientStatus,
  Investor,
  InvestorReply,
  ServiceOrderSend,
  ServiceOrderSignature,
  SignedDocumentSend,
  SignedDocumentType,
  SowSend,
} from "@/lib/types";

async function fromTable<T>(
  table: string,
  fallback: T[],
): Promise<T[]> {
  if (!isSupabaseConfigured()) return fallback;

  try {
    const supabase = createClient();
    const { data, error } = await supabase.from(table).select("*");
    if (error || !data) return fallback;
    return data as T[];
  } catch {
    return fallback;
  }
}

function asClient(row: Record<string, unknown>): Client {
  const firstName = row.first_name != null ? String(row.first_name) : "";
  const lastName = row.last_name != null ? String(row.last_name) : "";
  const email = String(row.email ?? row.founder_email ?? "");
  const vertical =
    row.vertical != null
      ? String(row.vertical)
      : row.sector != null
        ? String(row.sector)
        : null;
  const notes =
    row.admin_notes != null
      ? String(row.admin_notes)
      : row.notes != null
        ? String(row.notes)
        : null;
  const createdAt = String(row.created_at ?? new Date().toISOString());
  const status = (
    row.status === "onboarding" ||
    row.status === "preparation" ||
    row.status === "live" ||
    row.status === "paused" ||
    row.status === "completed"
      ? row.status
      : "onboarding"
  ) as ClientStatus;

  return {
    id: String(row.id),
    first_name: firstName || undefined,
    last_name: lastName || undefined,
    email: email || undefined,
    company_name: String(row.company_name ?? ""),
    founder_name:
      [firstName, lastName].filter(Boolean).join(" ") ||
      String(row.founder_name ?? ""),
    founder_email: email,
    raise_stage: String(row.raise_stage ?? ""),
    raise_amount:
      row.raise_amount != null && String(row.raise_amount).length > 0
        ? String(row.raise_amount)
        : null,
    vertical,
    sector: vertical,
    geography: row.geography != null ? String(row.geography) : null,
    admin_notes: notes,
    notes,
    stage: row.stage != null ? String(row.stage) : undefined,
    statement_of_work_content:
      row.statement_of_work_content != null
        ? String(row.statement_of_work_content)
        : null,
    sow_confirmed_at:
      row.sow_confirmed_at != null ? String(row.sow_confirmed_at) : null,
    nda_sent_at: row.nda_sent_at != null ? String(row.nda_sent_at) : null,
    nda_signed_at:
      row.nda_signed_at != null ? String(row.nda_signed_at) : null,
    intake_completed_at:
      row.intake_completed_at != null
        ? String(row.intake_completed_at)
        : null,
    payment_received_at:
      row.payment_received_at != null
        ? String(row.payment_received_at)
        : null,
    pitch_deck_status:
      row.pitch_deck_status != null ? String(row.pitch_deck_status) : null,
    business_brief_status:
      row.business_brief_status != null
        ? String(row.business_brief_status)
        : null,
    outreach_messaging_status:
      row.outreach_messaging_status != null
        ? String(row.outreach_messaging_status)
        : null,
    investor_match_status:
      row.investor_match_status != null
        ? String(row.investor_match_status)
        : null,
    target_list_status:
      row.target_list_status != null
        ? String(row.target_list_status)
        : null,
    campaign_analytics_status:
      row.campaign_analytics_status != null
        ? String(row.campaign_analytics_status)
        : null,
    investor_inbox_status:
      row.investor_inbox_status != null
        ? String(row.investor_inbox_status)
        : null,
    engagement_tracker_status:
      row.engagement_tracker_status != null
        ? String(row.engagement_tracker_status)
        : null,
    service_order_content:
      row.service_order_content != null
        ? String(row.service_order_content)
        : null,
    service_order_agreed_at:
      row.service_order_agreed_at != null
        ? String(row.service_order_agreed_at)
        : null,
    setup_invoice_url:
      row.setup_invoice_url != null ? String(row.setup_invoice_url) : null,
    linkedin_url:
      row.linkedin_url != null ? String(row.linkedin_url) : null,
    booking_link:
      row.booking_link != null ? String(row.booking_link) : null,
    company_website:
      row.company_website != null ? String(row.company_website) : null,
    company_description:
      row.company_description != null
        ? String(row.company_description)
        : null,
    status,
    archived_at:
      row.archived_at != null ? String(row.archived_at) : null,
    emails_paused: row.emails_paused === true,
    is_test_pilot: row.is_test_pilot === true,
    is_match_only: row.is_match_only === true,
    is_demo: row.is_demo === true,
    package: packageOf(row),
    is_match_sandbox: row.is_match_sandbox === true,
    live_at: row.live_at != null ? String(row.live_at) : null,
    last_activity_at: String(row.last_activity_at ?? createdAt),
    created_at: createdAt,
  };
}

/**
 * Attaches each client's Setup rows. Best effort: no rows on error.
 * `content: false` leaves out each step's draft and published content.
 */
async function withSetupSteps(clients: Client[], content = true): Promise<Client[]> {
  if (clients.length === 0 || !isServiceRoleConfigured()) return clients;
  try {
    const grouped = await loadSetupSteps(
      createServiceClient(),
      clients.map((client) => client.id),
      { content },
    );
    return clients.map((client) => ({
      ...client,
      setup_steps: grouped.get(client.id) ?? [],
    }));
  } catch {
    return clients;
  }
}

async function withClientSetup(client: Client | null, content = true) {
  if (!client) return null;
  const [withSteps] = await withSetupSteps([client], content);
  return withSteps;
}

/** Real clients only: the Match Sandbox is internal and never listed. */
function listed(rows: unknown[]) {
  return rows
    .map((row) => asClient(row as Record<string, unknown>))
    .filter((client) => !client.is_match_sandbox);
}

/**
 * Every client with each Setup step's status, for lists and pickers. Step
 * content (drafts and published versions, including investor lists) is left
 * out: it runs to megabytes and the lists never read it.
 */
export async function listClients() {
  return loadClientList(false);
}

async function loadClientList(content: boolean) {
  if (!isSupabaseConfigured()) return placeholderClients;

  if (isServiceRoleConfigured()) {
    try {
      const supabase = createServiceClient();
      const { data, error } = await supabase
        .from("clients")
        .select("*")
        .order("created_at", { ascending: false });
      if (!error && data) {
        return withSetupSteps(listed(data), content);
      }
    } catch {
      // Fall through to the cookie-scoped lookup.
    }
  }

  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("clients")
      .select("*")
      .order("created_at", { ascending: false });
    if (error || !data) return [];
    return withSetupSteps(listed(data), content);
  } catch {
    return [];
  }
}

export async function getClient(id: string) {
  const clients = await loadClientList(true);
  return clients.find((client) => client.id === id) ?? null;
}

export async function getAdminClient(id: string) {
  if (isServiceRoleConfigured()) {
    try {
      const supabase = createServiceClient();
      // The client row and its Setup steps are asked for together: one after
      // the other, every admin client page waited a round trip longer.
      const [{ data, error }, steps] = await Promise.all([
        supabase.from("clients").select("*").eq("id", id).maybeSingle(),
        loadSetupSteps(supabase, [id]).catch(() => null),
      ]);
      if (!error && data) {
        const client = asClient(data as Record<string, unknown>);
        return steps ? { ...client, setup_steps: steps.get(client.id) ?? [] } : client;
      }
    } catch {
      // Fall through to the cookie-scoped lookup.
    }
  }

  return getClient(id);
}

function asSowSend(row: Record<string, unknown>): SowSend {
  return {
    id: String(row.id),
    client_id: String(row.client_id ?? ""),
    sent_at: String(row.sent_at ?? new Date().toISOString()),
    archived_at: row.archived_at != null ? String(row.archived_at) : null,
  };
}

export async function listSowSends(clientId: string): Promise<SowSend[]> {
  if (!isServiceRoleConfigured()) return [];

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("statement_of_work_sends")
      .select("id, client_id, sent_at, archived_at")
      .eq("client_id", clientId)
      .order("sent_at", { ascending: false });

    if (error || !data) return [];
    return data.map((row) => asSowSend(row as Record<string, unknown>));
  } catch {
    return [];
  }
}

function text(value: unknown) {
  return value != null ? String(value) : "";
}

function asSignature(row: Record<string, unknown>): ServiceOrderSignature | null {
  if (row.signed_at == null) return null;
  return {
    company_name: text(row.signer_company),
    signer_name: text(row.signer_name),
    signer_email: text(row.signer_email),
    signer_title: text(row.signer_title),
    signed_at: String(row.signed_at),
  };
}

function asServiceOrderSend(row: Record<string, unknown>): ServiceOrderSend {
  return {
    id: String(row.id),
    client_id: text(row.client_id),
    content: text(row.content),
    payment_link: text(row.payment_link),
    sent_at: String(row.sent_at ?? new Date().toISOString()),
    archived_at: row.archived_at != null ? String(row.archived_at) : null,
    signature: asSignature(row),
    signed_content:
      row.signed_content != null ? String(row.signed_content) : null,
    signed_ip: row.signed_ip != null ? String(row.signed_ip) : null,
  };
}

function asSignedDocument(row: Record<string, unknown>): SignedDocumentSend {
  return {
    id: String(row.id),
    client_id: text(row.client_id),
    doc_type: "nda",
    content: text(row.content),
    sent_at: String(row.sent_at ?? new Date().toISOString()),
    archived_at: row.archived_at != null ? String(row.archived_at) : null,
    signature: asSignature(row),
    signed_content:
      row.signed_content != null ? String(row.signed_content) : null,
    signed_ip: row.signed_ip != null ? String(row.signed_ip) : null,
  };
}

export async function listSignedDocuments(
  clientId: string,
  docType: SignedDocumentType,
): Promise<SignedDocumentSend[]> {
  if (!isServiceRoleConfigured()) return [];

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("signed_documents")
      .select("*")
      .eq("client_id", clientId)
      .eq("doc_type", docType)
      .order("sent_at", { ascending: false });

    if (error || !data) return [];
    return data.map((row) => asSignedDocument(row as Record<string, unknown>));
  } catch {
    return [];
  }
}

export async function getActiveSignedDocument(
  clientId: string,
  docType: SignedDocumentType,
): Promise<SignedDocumentSend | null> {
  if (!isServiceRoleConfigured()) return null;

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("signed_documents")
      .select("*")
      .eq("client_id", clientId)
      .eq("doc_type", docType)
      .is("archived_at", null)
      .maybeSingle();

    if (error || !data) return null;
    return asSignedDocument(data as Record<string, unknown>);
  } catch {
    return null;
  }
}

export async function listServiceOrderSends(
  clientId: string,
): Promise<ServiceOrderSend[]> {
  if (!isServiceRoleConfigured()) return [];

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("service_order_sends")
      .select("*")
      .eq("client_id", clientId)
      .order("sent_at", { ascending: false });

    if (error || !data) return [];
    return data.map((row) =>
      asServiceOrderSend(row as Record<string, unknown>),
    );
  } catch {
    return [];
  }
}

export async function getActiveServiceOrder(
  clientId: string,
): Promise<ServiceOrderSend | null> {
  if (!isServiceRoleConfigured()) return null;

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("service_order_sends")
      .select("*")
      .eq("client_id", clientId)
      .is("archived_at", null)
      .maybeSingle();

    if (error || !data) return null;
    return asServiceOrderSend(data as Record<string, unknown>);
  } catch {
    return null;
  }
}

export async function getIntakeInterview(
  clientId: string,
): Promise<IntakeInterview | null> {
  if (!isServiceRoleConfigured()) return null;

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("intake_interviews")
      .select("*")
      .eq("client_id", clientId)
      .maybeSingle();

    if (error || !data) return null;
    return asIntakeInterview(data as Record<string, unknown>);
  } catch {
    return null;
  }
}

export type PortalView = {
  client: Client | null;
  /**
   * True when the portal is read-only: an admin previewing it, or a
   * view-only viewer the client asked to be added.
   */
  viewAs: boolean;
  /** Set when the signed-in user is a view-only viewer of this client. */
  viewer?: { firstName: string } | null;
};

async function loadClientById(id: string, content = true) {
  if (!isServiceRoleConfigured()) return null;

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("clients")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) return null;
    return withClientSetup(asClient(data as Record<string, unknown>), content);
  } catch {
    return null;
  }
}

async function loadPortalView(content: boolean): Promise<PortalView> {
  if (!isSupabaseConfigured()) {
    const preview = placeholderClients[2] ?? placeholderClients[0];
    return {
      client: {
        ...preview,
        stage: "service_order",
        statement_of_work_content: placeholderScopeOfWork,
        sow_confirmed_at: "2026-08-21T17:02:00.000Z",
        service_order_content: DEFAULT_SERVICE_ORDER,
        service_order_agreed_at: null,
        setup_invoice_url: "https://invoice.stripe.com/i/preview",
      },
      viewAs: false,
    };
  }

  const { user, role } = await getAuthContext();
  if (!user) return { client: null, viewAs: false };

  if (role === "admin") {
    const clientId = readViewAsClientId();
    if (!clientId) return { client: null, viewAs: false };
    const client = await loadClientById(clientId, content);
    return { client, viewAs: Boolean(client) };
  }

  if (role === "viewer") {
    // Always read-only, even when the client can't be loaded.
    const viewer = await findViewerById(user.id);
    const found = viewer ? await loadClientById(viewer.clientId, content) : null;
    // An archived Matching Only company is closed to its partners.
    const client = viewerHasAccess(found) ? found : null;
    return {
      client,
      viewAs: true,
      viewer: { firstName: viewer?.firstName ?? "" },
    };
  }

  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("clients")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();
    if (!error && data) {
      return {
        client: await withClientSetup(asClient(data as Record<string, unknown>), content),
        viewAs: false,
      };
    }
  } catch {
    // Fall through to the service-role lookup.
  }

  return { client: await loadClientById(user.id, content), viewAs: false };
}

/**
 * The portal as the signed-in person sees it, with every Setup step's content
 * (drafts and published versions). Only for pages that show a step's content.
 */
export const getPortalView = cache(() => loadPortalView(true));

/**
 * The same view with each Setup step's status but not its content: `draft` is
 * `{}` and `published` is null. For the layout, the nav and every page that
 * only needs who the client is and where each step stands. The content runs to
 * megabytes per client (investor lists), and anything passed to a client
 * component is sent to the browser with the page.
 */
export const getPortalShell = cache(() => loadPortalView(false));

/** The portal's client with step statuses only (see `getPortalShell`). */
export const getPortalClient = cache(
  async (): Promise<Client | null> => (await getPortalShell()).client,
);

export async function listAcknowledgements() {
  return fromTable<Acknowledgement>(
    "acknowledgements",
    placeholderAcknowledgements,
  );
}

export async function listInvestors() {
  return fromTable<Investor>("investors", placeholderInvestors);
}

export async function listReplies() {
  return fromTable<InvestorReply>("replies", placeholderReplies);
}

export async function listCampaigns() {
  return fromTable<Campaign>("campaigns", placeholderCampaigns);
}
