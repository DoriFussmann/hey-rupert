"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { advanceStage, advanceToKickoff } from "@/lib/kickoff";
import { notifyAdmin } from "@/lib/notify";
import {
  requirePortalService,
  type PortalAccess,
} from "@/lib/portal-access";
import {
  PACKAGE_MIGRATION_MISSING,
  PACKAGE_REQUIRED,
  isClientPackage,
  orderToSign,
  sowOffersPackage,
  type ClientPackage,
} from "@/lib/package";
import {
  isKickoffReady,
  mergeServiceOrder,
  validateServiceOrderFields,
  type FieldErrors,
  type ServiceOrderFields,
} from "@/lib/service-order";

export type ActionResult = { ok: true } | { ok: false; error: string };

export type SignDocumentInput = ServiceOrderFields & { consent: boolean };

/** `package` is the client's choice, asked for only while Signal+ is offered (lib/package.ts). */
export type SignServiceOrderInput = SignDocumentInput & { package?: ClientPackage };

export type SignDocumentResult =
  | { ok: true }
  | { ok: false; error: string; fieldErrors?: FieldErrors };

function revalidateOnboarding(clientId: string) {
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/onboarding");
  revalidatePath("/admin", "layout");
  revalidatePath(`/admin/clients/${clientId}`);
}

export async function confirmStatementOfWork(choice?: ClientPackage): Promise<ActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;

  const { user, supabase } = access;

  const { data: existing, error: loadError } = await supabase
    .from("clients")
    // Every column: package may not be in the database yet.
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (loadError) return { ok: false, error: loadError.message };
  if (!existing) return { ok: false, error: "Client record not found." };
  if (existing.sow_confirmed_at) return { ok: true };

  const asked = sowOffersPackage(existing.statement_of_work_content);
  if (asked && !isClientPackage(choice)) return { ok: false, error: PACKAGE_REQUIRED };
  if (asked && !("package" in existing)) return { ok: false, error: packageNotReady() };

  const { error: updateError } = await supabase
    .from("clients")
    .update({ sow_confirmed_at: new Date().toISOString(), ...(asked ? { package: choice } : {}) })
    .eq("id", user.id);

  if (updateError) return { ok: false, error: updateError.message };

  await notifyAdmin(supabase, user.id, "sow_confirmed", { email: true });

  revalidateOnboarding(user.id);
  revalidatePath("/portal/statement-of-work");
  return { ok: true };
}

/** The client is asked to try again; the log says which SQL file is missing. */
function packageNotReady() {
  console.error(PACKAGE_MIGRATION_MISSING);
  return "Your package can't be saved right now. Please try again later or email Rupert.";
}

function requestOrigin() {
  const list = headers();
  const forwarded = list.get("x-forwarded-for")?.split(",")[0]?.trim();
  return {
    ip: forwarded || list.get("x-real-ip") || null,
    userAgent: list.get("user-agent")?.slice(0, 500) || null,
  };
}

function validateSignatureInput(
  input: SignDocumentInput,
):
  | { ok: true; fields: ServiceOrderFields }
  | { ok: false; error: string; fieldErrors?: FieldErrors } {
  const validated = validateServiceOrderFields(input);
  if (!validated.ok) {
    return {
      ok: false,
      error: "Please complete the highlighted fields.",
      fieldErrors: validated.errors,
    };
  }
  if (input.consent !== true) {
    return {
      ok: false,
      error: "Please confirm you agree to sign electronically.",
    };
  }
  return { ok: true, fields: validated.value };
}

/**
 * Signs the client's active (unarchived) copy of a document. The signed copy
 * is rebuilt here from the stored content, never taken from the browser, so
 * it is exactly the text that was issued. The one exception is the monthly fee
 * of the package the client chose, which `prepare` sets for the Service Order.
 * `signedAt` is set only on the call that performed the signature.
 */
async function signActiveDocument(
  { user, supabase }: PortalAccess,
  table: "service_order_sends" | "signed_documents",
  docType: string | null,
  label: string,
  fields: ServiceOrderFields,
  prepare?: (issued: string) => { ok: true; content: string } | { ok: false; error: string },
): Promise<
  { ok: true; signedAt: string | null } | { ok: false; error: string }
> {
  let query = supabase
    .from(table)
    .select("id, content, signed_at")
    .eq("client_id", user.id)
    .is("archived_at", null);
  if (docType) query = query.eq("doc_type", docType);

  const { data: send, error: sendError } = await query.maybeSingle();

  if (sendError) return { ok: false, error: sendError.message };
  if (!send || !String(send.content ?? "").trim()) {
    return { ok: false, error: `The ${label} has not been issued yet.` };
  }
  if (send.signed_at) return { ok: true, signedAt: null };

  const issued = String(send.content);
  const prepared = prepare ? prepare(issued) : { ok: true as const, content: issued };
  if (!prepared.ok) return prepared;

  const signedAt = new Date().toISOString();
  const { ip, userAgent } = requestOrigin();

  const { data: signedRows, error: signError } = await supabase
    .from(table)
    .update({
      signed_at: signedAt,
      signer_company: fields.company_name,
      signer_name: fields.signer_name,
      signer_email: fields.signer_email,
      signer_title: fields.signer_title,
      signed_content: mergeServiceOrder(prepared.content, fields),
      signed_ip: ip,
      signed_user_agent: userAgent,
    })
    .eq("id", send.id)
    .is("signed_at", null)
    .select("id");

  if (signError) return { ok: false, error: signError.message };
  if (!signedRows || signedRows.length === 0) {
    return { ok: true, signedAt: null };
  }
  return { ok: true, signedAt };
}

export async function signServiceOrder(
  input: SignServiceOrderInput,
): Promise<SignDocumentResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;

  const validated = validateSignatureInput(input);
  if (!validated.ok) return validated;

  const { user, supabase } = access;

  const { data: client, error: clientError } = await supabase
    .from("clients")
    // Every column: package may not be in the database yet.
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (clientError) return { ok: false, error: clientError.message };
  if (!client) return { ok: false, error: "Client record not found." };
  if (!client.sow_confirmed_at) {
    return {
      ok: false,
      error: "Confirm the Statement of Work before signing the Service Order.",
    };
  }
  if (client.service_order_agreed_at) return { ok: true };

  let chosen: ClientPackage | null = null;
  const signed = await signActiveDocument(
    access,
    "service_order_sends",
    null,
    "Service Order",
    validated.fields,
    (issued) => {
      const order = orderToSign(issued, input.package);
      // Checked before signing: a signed document can't be undone if the save below fails.
      if (order.ok && order.package && !("package" in client)) return { ok: false, error: packageNotReady() };
      if (order.ok) chosen = order.package;
      return order;
    },
  );
  if (!signed.ok) return signed;
  if (!signed.signedAt) return { ok: true };

  const { error: clientUpdateError } = await supabase
    .from("clients")
    .update({ service_order_agreed_at: signed.signedAt, ...(chosen ? { package: chosen } : {}) })
    .eq("id", user.id);

  if (clientUpdateError) {
    return { ok: false, error: clientUpdateError.message };
  }

  // Kick-off first, so the admin email reports the up-to-date next step.
  await advanceToKickoff(supabase, user.id);
  await notifyAdmin(supabase, user.id, "service_order_agreed", {
    email: true,
  });

  revalidateOnboarding(user.id);
  revalidatePath("/portal/service-order");
  return { ok: true };
}

export async function signNda(
  input: SignDocumentInput,
): Promise<SignDocumentResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;

  const validated = validateSignatureInput(input);
  if (!validated.ok) return validated;

  const { user, supabase } = access;

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .select("id, service_order_agreed_at, payment_received_at, nda_signed_at")
    .eq("id", user.id)
    .maybeSingle();

  if (clientError) return { ok: false, error: clientError.message };
  if (!client) return { ok: false, error: "Client record not found." };
  if (!isKickoffReady(client)) {
    return { ok: false, error: "The NDA is not available yet." };
  }
  if (client.nda_signed_at) return { ok: true };

  const signed = await signActiveDocument(
    access,
    "signed_documents",
    "nda",
    "NDA",
    validated.fields,
  );
  if (!signed.ok) return signed;
  if (!signed.signedAt) return { ok: true };

  const { error: clientUpdateError } = await supabase
    .from("clients")
    .update({ nda_signed_at: signed.signedAt })
    .eq("id", user.id);

  if (clientUpdateError) {
    return { ok: false, error: clientUpdateError.message };
  }

  // Stage first, so the admin email reports the up-to-date next step.
  await advanceStage(supabase, user.id, ["nda"], "intake");
  await notifyAdmin(supabase, user.id, "nda_signed", { email: true });

  revalidateOnboarding(user.id);
  revalidatePath("/portal/nda");
  return { ok: true };
}
