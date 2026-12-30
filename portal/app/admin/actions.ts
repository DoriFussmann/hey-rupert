"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import type { User } from "@supabase/supabase-js";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { roleFromUser } from "@/lib/roles";
import { getClientAccess, issueSetupLink } from "@/lib/password-setup";
import { renderWelcomeEmail, type WelcomeEmail } from "@/lib/welcome-email";
import { createServiceClient } from "@/lib/supabase/admin";
import {
  ENGAGEMENT_STAGES,
  type AdminNotification,
  type EngagementStage,
  type FormTemplate,
} from "@/lib/types";
import {
  LIVE_ITEMS,
  isChecklistStatus,
  type ChecklistStatus,
  type ChecklistStatusColumn,
  type OnboardingTimestampColumn,
} from "@/lib/checklists";
import {
  FORM_TITLES,
  LAUNCH_CONFIRMATION_SLUG,
  NDA_SLUG,
  SERVICE_ORDER_SLUG,
  STATEMENT_OF_WORK_SLUG,
  isFormSlug,
  type FormSlug,
} from "@/lib/form-fields";
import { clientDisplayName } from "@/lib/format";
import { sendAdminEmail, type EmailResult } from "@/lib/email";
import { sendClientEmail } from "@/lib/email-log";
import { plainEmailHtml, withoutBoxMarks } from "@/lib/email-html";
import { createViewerLogin } from "@/lib/viewers";
import { cleanTeam, type TeamPersonInput } from "@/lib/welcome-team";
import { createPriceInvoice, isStripeConfigured, listInvoicePrices, type InvoicePrice } from "@/lib/stripe";
import { WELCOME_EMAIL_KEY } from "@/lib/email-templates";
import { ADMIN_TIME_ZONE, linkProspectToClient } from "@/lib/prospects/server";
import { dayIn } from "@/lib/prospects/core";
import { followUpAfterLinkSent } from "@/lib/pipeline/server";
import { advanceStage, advanceToKickoff } from "@/lib/kickoff";
import { DEFAULT_NDA } from "@/lib/nda";
import { DEFAULT_LAUNCH_CONFIRMATION } from "@/lib/launch-confirmation";
import {
  legalStamp,
  loadLegalHistory,
  saveLegalVersion,
  type LegalHistory,
} from "@/lib/legal-versions-server";
import {
  DEFAULT_INTAKE_TOPICS,
  INTAKE_TOPICS_SLUG,
  parseIntakeTopics,
  withMatchingTopics,
  type IntakeTopic,
} from "@/lib/intake";
import { callClaudeTool } from "@/lib/anthropic";
import { loadIntakeSettings } from "@/lib/intake-server";
import { createDemoCampaignRow, freeDemoLogin } from "@/lib/demo-create-server";
import { demoClients, demoRefusal, notTheseClients } from "@/lib/demo-server";
import { notifyClient, renderClientTurnEmail } from "@/lib/notify";
import {
  DEFAULT_SERVICE_ORDER,
  isKickoffReady,
  STRIPE_INVOICE_LINK_ERROR,
  isStripeInvoiceLink,
  monthlyFeeOf,
  setupFeeLabel,
  setupFeeOf,
} from "@/lib/service-order";
import { DEFAULT_STATEMENT_OF_WORK } from "@/lib/statement-of-work";
import { findInvoiceByHostedUrl, voidInvoice } from "@/lib/stripe";
import {
  TEST_PILOT_MIGRATION_MISSING,
  isTestPilotColumnError,
  testPilotEmail,
} from "@/lib/test-pilot";
import { findAuthUserByEmail } from "@/lib/auth-users";
import { deletableViewerLogins, dropViewerRows, withUndoProblems } from "@/lib/viewer-logins";
import {
  MATCH_ONLY_MIGRATION_MISSING,
  isMatchOnlyColumnError,
  matchOnlyNames,
  matchOnlyNotes,
} from "@/lib/match-only";
import {
  PACKAGE_MIGRATION_MISSING,
  isClientPackage,
  isPackageColumnError,
  agreedMonthlyFee,
  packageOf,
  templateForPackage,
  type ClientPackage,
} from "@/lib/package";

const RAISE_STAGES = new Set<string>(["Pre-seed", "Seed", "Series A"]);

export type CreateClientInput = {
  first_name: string;
  last_name: string;
  email: string;
  company_name: string;
  company_website: string;
  /** Internal test client: no setup link, client emails and reminders off. */
  is_test_pilot: boolean;
  /**
   * A prospect or partner Rupert only matches (lib/match-only.ts): only the
   * company name is needed. Counts as a test pilot everywhere, gets no Statement
   * of Work, no link and no email, and is never linked to its prospect.
   */
  is_match_only?: boolean;
  /**
   * The demo client for sales calls (lib/demo.ts), one at a time: a test pilot (is_test_pilot
   * must be true, is_match_only not) whose login is always a placeholder and whose campaign
   * row gets its "demo-" id here.
   */
  is_demo?: boolean;
  /** Signal when left out. Ignored for a Matching Only client. */
  package?: ClientPackage;
  /** Push the Forms SoW template into the portal right after the client is created. */
  push_statement_of_work?: boolean;
  raise_amount: string;
  raise_stage: string;
  vertical: string;
  geography: string;
  admin_notes: string;
  /**
   * Colleagues who get view-only access beside the signer (the person above,
   * who alone confirms and signs). Ignored for a test pilot.
   */
  team?: TeamPersonInput[];
};

/** A colleague added with the client: their view-only login, or why it wasn't created. */
export type CreatedTeamMember = {
  firstName: string;
  lastName: string;
  email: string;
  /** Their own set-password link; null when the login wasn't created. */
  setupUrl: string | null;
  error: string | null;
};

export type ActionResult =
  | { ok: true; linked?: boolean }
  | { ok: false; error: string };

// Pushing a document to the portal also emails the client; the email result
// is reported separately because a failed email does not undo the push.
export type SendToClientResult =
  | {
      ok: true;
      clientEmail: EmailResult;
      /** The first push is not emailed; it goes out with the welcome email. */
      firstPush?: boolean;
    }
  | { ok: false; error: string };

// On success the admin gets the client's set-password link to email them
// (none for a test pilot client). `linked` is true when the client was
// attached to a login that already existed.
export type CreateClientResult =
  | {
      ok: true;
      clientId: string;
      testPilot: boolean;
      matchOnly: boolean;
      linked: boolean;
      email: string;
      setupUrl: string | null;
      expiresAt: string | null;
      /** The welcome email to copy, from Forms → Emails; none for a test pilot. */
      welcome: WelcomeEmail | null;
      /** Set when the form asked to push the Statement of Work. */
      sow?: { ok: true } | { ok: false; error: string };
      /**
       * The colleagues asked for. When at least one was created, `welcome` is
       * the team draft: its per-person fill-ins are filled in on send.
       */
      team: CreatedTeamMember[];
    }
  | { ok: false; error: string };

export type SetupLinkResult =
  | { ok: true; email: string; setupUrl: string; expiresAt: string }
  | { ok: false; error: string };

type ServiceClient = ReturnType<typeof createServiceClient>;

type AdminServiceAccess =
  | { ok: true; supabase: ServiceClient }
  | { ok: false; error: string };

async function requireAdminService(): Promise<AdminServiceAccess> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") {
    return { ok: false, error: "You do not have permission to do that." };
  }

  if (!isServiceRoleConfigured()) {
    return { ok: false, error: "Service role key is not configured." };
  }

  return { ok: true, supabase: createServiceClient() };
}

function blankToNull(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function findClientIdByEmail(supabase: ServiceClient, email: string) {
  const { data, error } = await supabase
    .from("clients")
    .select("id")
    .ilike("email", email.replace(/([%_\\])/g, "\\$1"))
    .maybeSingle();

  if (error) return { id: null as string | null, error: error.message };
  return { id: data?.id != null ? String(data.id) : null, error: null };
}

async function ensureClientRole(
  supabase: ServiceClient,
  user: User,
): Promise<ActionResult> {
  if (roleFromUser(user) === "admin") {
    return {
      ok: false,
      error:
        "This email belongs to an admin account and cannot be added as a client.",
    };
  }

  if (roleFromUser(user) === "client") {
    return { ok: true };
  }

  const { error } = await supabase.auth.admin.updateUserById(user.id, {
    app_metadata: { ...user.app_metadata, role: "client" },
  });

  if (error) {
    return { ok: false, error: error.message };
  }

  return { ok: true };
}

export async function createClientRecord(
  input: CreateClientInput,
): Promise<CreateClientResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const matchOnly = input.is_match_only === true;
  const demo = input.is_demo === true;
  if (demo && (matchOnly || input.is_test_pilot !== true)) {
    return { ok: false, error: "The demo client must be a test pilot, and not Matching Only." };
  }
  const testPilot = matchOnly || input.is_test_pilot === true;
  // A test pilot only needs a company name; the rest gets placeholders.
  const names = matchOnly ? matchOnlyNames(input.first_name, input.last_name) : null;
  const firstName = names?.firstName ?? (input.first_name.trim() || (testPilot ? "Test" : ""));
  const lastName = names?.lastName ?? (input.last_name.trim() || (testPilot ? "Pilot" : ""));
  const typedEmail = input.email.trim().toLowerCase();
  // Matching Only always gets the placeholder login; a typed email is kept in the notes (matchOnlyNotes says why).
  let email =
    (matchOnly ? "" : typedEmail) ||
    (testPilot ? testPilotEmail(randomUUID().slice(0, 8)) : "");
  const companyName = input.company_name.trim();
  const website = input.company_website.trim();

  if (matchOnly && !companyName) {
    return { ok: false, error: "The company name is required." };
  }
  if (!matchOnly && (!firstName || !lastName || !email || !companyName)) {
    return {
      ok: false,
      error: "First name, last name, email, and company name are required.",
    };
  }
  if (website && !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(website)) {
    return { ok: false, error: "Enter a valid company website, e.g. acme.com." };
  }

  if (!email.includes("@")) {
    return { ok: false, error: "Enter a valid email address." };
  }

  const raiseStage = blankToNull(input.raise_stage);
  if (raiseStage && !RAISE_STAGES.has(raiseStage)) {
    return { ok: false, error: "Raise stage must be Pre-seed, Seed, or Series A." };
  }

  // Checked before anything is created: a bad row must not leave a half-made client.
  const cleanedTeam = cleanTeam(email, testPilot ? [] : input.team);
  if (!cleanedTeam.ok) return cleanedTeam;

  const { supabase } = access;

  // One demo client at a time; its login's address is the demo's own, never a typed one.
  if (demo) {
    const free = await freeDemoLogin(supabase);
    if (!free.ok) return free;
    email = free.email;
  }

  const existingByEmail = await findClientIdByEmail(supabase, email);
  if (existingByEmail.error) {
    return { ok: false, error: existingByEmail.error };
  }
  if (existingByEmail.id) {
    return {
      ok: false,
      error: "A client with this email is already on the client list.",
    };
  }

  const existingAuth = await findAuthUserByEmail(supabase, email);
  if (existingAuth.error) {
    return { ok: false, error: existingAuth.error };
  }

  let userId: string;
  const existingUser = existingAuth.user;

  if (existingUser) {
    // Link the existing login. Its password is left alone; the setup link
    // lets the client choose a new one.
    if (roleFromUser(existingUser) === "admin") {
      return {
        ok: false,
        error:
          "This email belongs to an admin account and cannot be added as a client.",
      };
    }

    const { data: existingById, error: existingByIdError } = await supabase
      .from("clients")
      .select("id")
      .eq("id", existingUser.id)
      .maybeSingle();

    if (existingByIdError) {
      return { ok: false, error: existingByIdError.message };
    }
    if (existingById) {
      return {
        ok: false,
        error: "A client with this email is already on the client list.",
      };
    }

    userId = existingUser.id;
  } else {
    // No password: nobody can sign in until the client sets one via the link.
    const { data: created, error: createError } =
      await supabase.auth.admin.createUser({
        email,
        email_confirm: true,
        app_metadata: { role: "client" },
      });

    if (createError || !created.user) {
      return {
        ok: false,
        error: createError?.message ?? "Unable to create the client account.",
      };
    }

    userId = created.user.id;
  }

  // Undo everything this request created. An existing login keeps its
  // password; only a role it was given here may remain.
  // A viewer goes back to being one: their view of the other company is still there.
  const wasViewer = existingUser !== null && roleFromUser(existingUser) === "viewer";
  // Returns `error` with anything that could not be undone.
  async function rollback(error: string) {
    const problems: string[] = [];
    const { error: rowError } = await supabase.from("clients").delete().eq("id", userId);
    if (rowError) problems.push(`the client record is still there (${rowError.message}).`);
    if (wasViewer) {
      const { error: roleError } = await supabase.auth.admin.updateUserById(userId, {
        app_metadata: { ...existingUser!.app_metadata, role: "viewer" },
      });
      if (roleError) problems.push(`${email} could not be made a viewer again and has lost that access (${roleError.message}).`);
    }
    if (!existingUser) {
      const { error: loginError } = await supabase.auth.admin.deleteUser(userId);
      if (loginError) problems.push(`the new login for ${email} is still there (${loginError.message}).`);
    }
    return { ok: false as const, error: withUndoProblems(error, problems) };
  }

  const { error: insertError } = await supabase.from("clients").insert({
    id: userId,
    first_name: firstName,
    last_name: lastName,
    email,
    company_name: companyName,
    raise_amount: blankToNull(input.raise_amount),
    raise_stage: raiseStage,
    vertical: blankToNull(input.vertical),
    geography: blankToNull(input.geography),
    admin_notes: blankToNull(matchOnly ? matchOnlyNotes(input.admin_notes, typedEmail) : input.admin_notes),
    ...(website ? { company_website: website } : {}),
    // Matching and the portal's Investor Matching page need Setup open.
    stage: matchOnly ? "setup" : "sow",
    ...(testPilot ? { is_test_pilot: true, emails_paused: true } : {}),
    ...(matchOnly ? { is_match_only: true } : {}),
    ...(demo ? { is_demo: true } : {}),
    // Signal is the column's default: left out, so this works before client_package.sql is run.
    ...(!matchOnly && input.package === "signal_plus" ? { package: "signal_plus" } : {}),
  });

  if (insertError) {
    if (!existingUser) {
      await supabase.auth.admin.deleteUser(userId);
    }
    return {
      ok: false,
      error: isMatchOnlyColumnError(insertError.message)
        ? MATCH_ONLY_MIGRATION_MISSING
        : isTestPilotColumnError(insertError.message)
          ? TEST_PILOT_MIGRATION_MISSING
          : isPackageColumnError(insertError.message)
            ? PACKAGE_MIGRATION_MISSING
            : insertError.message,
    };
  }

  // Before anything else can happen to it: when the flag can't be read, only the
  // "demo-" campaign id tells the demo client from a real one (lib/demo-server.ts).
  if (demo) {
    const campaign = await createDemoCampaignRow(supabase, userId);
    if (!campaign.ok) {
      return rollback(`The demo client's campaign row could not be created, so the client was not kept: ${campaign.error}`);
    }
  }

  if (existingUser) {
    const roleResult = await ensureClientRole(supabase, existingUser);
    if (!roleResult.ok) {
      return rollback(roleResult.error);
    }
  }

  // A test pilot is never signed into: Rupert views it as the client.
  let setupUrl: string | null = null;
  let expiresAt: string | null = null;
  let welcome: WelcomeEmail | null = null;
  if (!testPilot) {
    const issued = await issueSetupLink(supabase, userId);
    if (!issued.ok) {
      return rollback(issued.error);
    }
    setupUrl = issued.link.url;
    expiresAt = issued.link.expiresAt;
  }

  // The login is this client's own now: it must not stay a viewer of another
  // company, whose deletion would take it along. Last of the steps that undo.
  if (wasViewer) {
    const dropped = await dropViewerRows(supabase, userId);
    if (!dropped.ok) {
      return rollback(
        `This email has view-only access to another company, and that access could not be removed, so the client was not added: ${dropped.error}`,
      );
    }
  }

  // Colleagues get view-only logins. One that can't be created (the email
  // already has a login) is reported and doesn't undo the client.
  const team: CreatedTeamMember[] = [];
  for (const person of cleanedTeam.team) {
    const member = { firstName: person.first_name, lastName: person.last_name, email: person.email };
    let made: Awaited<ReturnType<typeof createViewerLogin>>;
    try {
      made = await createViewerLogin(supabase, userId, member);
    } catch (err) {
      made = { ok: false, error: err instanceof Error ? err.message : "Unable to create the login." };
    }
    team.push({ ...member, setupUrl: made.ok ? made.url : null, error: made.ok ? null : made.error });
  }

  if (setupUrl && expiresAt) {
    welcome = await renderWelcomeEmail(
      supabase,
      { firstName, company: companyName, email, setupUrl, expiresAt },
      team.some((member) => member.setupUrl) ? "team" : "one",
    );
  }

  let sow: { ok: true } | { ok: false; error: string } | undefined;
  if (input.push_statement_of_work && !matchOnly) {
    const pushed = await sendDefaultStatementOfWork(userId);
    sow = pushed.ok ? { ok: true } : { ok: false, error: pushed.error };
  }

  // A prospect who booked a call with this email is now this client. Not a Matching
  // Only one: its prospect stays in the pipeline, not converted.
  if (!testPilot) {
    await linkProspectToClient(supabase, email, userId);
    // Their notes move to the client, and the standard nudge is set for a week out.
    await followUpAfterLinkSent(supabase, userId, dayIn(ADMIN_TIME_ZONE));
  }

  revalidatePath("/admin");
  return {
    ok: true,
    clientId: userId,
    testPilot,
    matchOnly,
    linked: Boolean(existingUser),
    email,
    setupUrl,
    expiresAt,
    welcome,
    sow,
    team,
  };
}

// Issue a new set-password link for an existing client. Any previous link
// stops working immediately; the current password keeps working until the
// client sets a new one.
export async function issueClientSetupLink(
  clientId: string,
): Promise<SetupLinkResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { supabase } = access;

  // The client id is the auth user id.
  const { data: userData, error: getError } =
    await supabase.auth.admin.getUserById(clientId);

  if (getError || !userData?.user) {
    return {
      ok: false,
      error: getError?.message ?? "Could not find this client's login.",
    };
  }

  const user = userData.user;
  if (!user.email) {
    return { ok: false, error: "This client's login has no email address." };
  }

  if (roleFromUser(user) === "admin") {
    return {
      ok: false,
      error: "This login is an admin account and can't be reset here.",
    };
  }

  // Repairs logins created directly in Supabase without the client role.
  const roleResult = await ensureClientRole(supabase, user);
  if (!roleResult.ok) return roleResult;

  const issued = await issueSetupLink(supabase, clientId);
  if (!issued.ok) return issued;

  revalidatePath(`/admin/clients/${clientId}`);
  return {
    ok: true,
    email: user.email,
    setupUrl: issued.link.url,
    expiresAt: issued.link.expiresAt,
  };
}

/**
 * The client's welcome email, to copy again after the Add Client window was
 * closed. Only while the set-password link is unused and unexpired;
 * otherwise `link` says why, and a new link can be created.
 */
export type WelcomeEmailResult =
  | {
      ok: true;
      link: "pending";
      firstName: string;
      email: string;
      setupUrl: string;
      expiresAt: string;
      welcome: WelcomeEmail;
    }
  | { ok: true; link: "set" | "expired" | "none" }
  | { ok: false; error: string };

export async function loadWelcomeEmail(clientId: string): Promise<WelcomeEmailResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { data: client, error } = await access.supabase
    .from("clients")
    .select("first_name, company_name, email")
    .eq("id", clientId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!client) return { ok: false, error: "Client not found." };

  const status = await getClientAccess(clientId);
  if (status.status === "unavailable") return { ok: false, error: status.error };
  if (status.status === "set") return { ok: true, link: "set" };
  if (status.status === "expired") return { ok: true, link: "expired" };
  if (status.status === "legacy") return { ok: true, link: "none" };

  const firstName = String(client.first_name ?? "").trim();
  const email = String(client.email ?? "").trim();
  const welcome = await renderWelcomeEmail(access.supabase, {
    firstName,
    company: String(client.company_name ?? ""),
    email,
    setupUrl: status.url,
    expiresAt: status.expiresAt,
  });
  return {
    ok: true,
    link: "pending",
    firstName,
    email,
    setupUrl: status.url,
    expiresAt: status.expiresAt,
    welcome,
  };
}

/** Creates a new set-password link, then returns the welcome email with it. */
export async function renewWelcomeEmail(clientId: string): Promise<WelcomeEmailResult> {
  const issued = await issueClientSetupLink(clientId);
  if (!issued.ok) return issued;
  return loadWelcomeEmail(clientId);
}

const STAGE_VALUES = new Set<string>(
  ENGAGEMENT_STAGES.map((stage) => stage.value),
);

export async function updateClientStage(
  clientId: string,
  stage: EngagementStage,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!STAGE_VALUES.has(stage)) {
    return { ok: false, error: "Invalid stage." };
  }

  const { error } = await access.supabase
    .from("clients")
    .update({ stage })
    .eq("id", clientId);

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidateClientPaths(clientId);
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/setup");
  revalidatePath("/portal/live-campaign");
  return { ok: true };
}

/** Changes the client's package. A Service Order already sent or signed keeps its fee. */
export async function updateClientPackage(clientId: string, next: ClientPackage): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;
  if (!isClientPackage(next)) return { ok: false, error: "Invalid package." };

  const { error } = await access.supabase.from("clients").update({ package: next }).eq("id", clientId);
  if (error) {
    return { ok: false, error: isPackageColumnError(error.message) ? PACKAGE_MIGRATION_MISSING : error.message };
  }

  revalidateClientPaths(clientId);
  revalidatePath("/portal", "layout");
  return { ok: true };
}

function archivedAtColumnError(message: string, code?: string) {
  return (
    code === "42703" ||
    message.includes("archived_at") ||
    message.toLowerCase().includes("schema cache")
  );
}

function revalidateClientPaths(clientId: string) {
  revalidatePath("/admin");
  revalidatePath(`/admin/clients/${clientId}`);
}

const CHECKLIST_COLUMNS = new Set<string>(LIVE_ITEMS.map((item) => item.column));

const ONBOARDING_TIMESTAMP_COLUMNS = new Set<string>([
  "nda_signed_at",
  "intake_completed_at",
  "payment_received_at",
]);

function revalidateProgressPaths(clientId: string) {
  revalidateClientPaths(clientId);
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/onboarding");
  revalidatePath("/portal/setup");
  revalidatePath("/portal/live-campaign");
}

export async function updateChecklistStatus(
  clientId: string,
  column: ChecklistStatusColumn,
  status: ChecklistStatus,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!CHECKLIST_COLUMNS.has(column) || !isChecklistStatus(status)) {
    return { ok: false, error: "Invalid checklist update." };
  }

  const { error } = await access.supabase
    .from("clients")
    .update({ [column]: status })
    .eq("id", clientId);

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidateProgressPaths(clientId);
  return { ok: true };
}

export async function updateOnboardingTimestamp(
  clientId: string,
  column: OnboardingTimestampColumn,
  done: boolean,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!ONBOARDING_TIMESTAMP_COLUMNS.has(column)) {
    return { ok: false, error: "Invalid onboarding update." };
  }

  const { error } = await access.supabase
    .from("clients")
    .update({ [column]: done ? new Date().toISOString() : null })
    .eq("id", clientId);

  if (error) {
    return { ok: false, error: error.message };
  }

  if (column === "payment_received_at" && done) {
    // The admin is the one acting here, so no email; kick-off still records
    // its in-app notification.
    await advanceToKickoff(access.supabase, clientId);
  }

  if (column === "nda_signed_at" && done) {
    await advanceStage(access.supabase, clientId, ["nda"], "intake");
  }

  // Intake complete does not open Setup. Company Materials is the last
  // Onboarding step; submitting them moves the stage to setup.

  revalidateProgressPaths(clientId);
  return { ok: true };
}

export async function archiveClient(
  clientId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { error } = await access.supabase
    .from("clients")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", clientId);

  if (error) {
    if (archivedAtColumnError(error.message, error.code)) {
      return {
        ok: false,
        error:
          "The archived_at column is missing. Run portal/supabase/clients_archive.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: error.message };
  }

  revalidateClientPaths(clientId);
  return { ok: true };
}

export async function unarchiveClient(
  clientId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { error } = await access.supabase
    .from("clients")
    .update({ archived_at: null })
    .eq("id", clientId);

  if (error) {
    if (archivedAtColumnError(error.message, error.code)) {
      return {
        ok: false,
        error:
          "The archived_at column is missing. Run portal/supabase/clients_archive.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: error.message };
  }

  revalidateClientPaths(clientId);
  return { ok: true };
}

export async function deleteClient(
  clientId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { supabase } = access;

  await supabase.from("notifications").delete().eq("client_id", clientId);

  // Viewer rows go with the client; collect their logins first so those
  // can be deleted too. Best effort: a missing table must not block this.
  const { data: viewerRows } = await supabase
    .from("client_viewers")
    .select("id")
    .eq("client_id", clientId);

  // Never someone who has become a client since: that login is their own portal.
  const viewerLogins = await deletableViewerLogins(supabase, (viewerRows ?? []).map((row) => String(row.id)));

  const { error } = await supabase.from("clients").delete().eq("id", clientId);

  if (error) {
    return { ok: false, error: error.message };
  }

  await supabase.auth.admin.deleteUser(clientId);
  for (const id of viewerLogins) {
    await supabase.auth.admin.deleteUser(id);
  }

  revalidatePath("/admin");
  return { ok: true };
}

export async function updateScopeOfWork(
  clientId: string,
  content: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { error } = await access.supabase
    .from("clients")
    .update({ statement_of_work_content: content })
    .eq("id", clientId);

  if (error) {
    return { ok: false, error: error.message };
  }

  return { ok: true };
}

export async function listAdminNotifications(): Promise<AdminNotification[]> {
  const access = await requireAdminService();
  if (!access.ok) return [];

  // The demo client's are left out here and in the count.
  const { ids: demo } = await demoClients(access.supabase);
  const all = access.supabase.from("notifications").select("id, client_id, type, read, created_at");
  const { data: rows, error } = await (demo.size ? all.or(notTheseClients(demo)) : all).order("created_at", { ascending: false });

  if (error || !rows) return [];

  const clientIds = Array.from(
    new Set(
      rows
        .map((row) => (row.client_id != null ? String(row.client_id) : ""))
        .filter(Boolean),
    ),
  );

  const clientsById = new Map<string, Record<string, unknown>>();
  if (clientIds.length > 0) {
    const { data: clients } = await access.supabase
      .from("clients")
      .select("*")
      .in("id", clientIds);

    for (const client of clients ?? []) {
      const row = client as Record<string, unknown>;
      clientsById.set(String(row.id), row);
    }
  }

  return rows.map((row) => {
    const client = clientsById.get(String(row.client_id ?? ""));
    return {
      id: String(row.id),
      client_id: String(row.client_id ?? ""),
      type: String(row.type ?? ""),
      read: row.read === true,
      created_at: String(row.created_at ?? new Date().toISOString()),
      client_name: client ? clientDisplayName(client) : "Deleted client",
      company_name:
        client?.company_name != null ? String(client.company_name) : "",
    };
  });
}

export async function countUnreadNotifications(): Promise<number> {
  const access = await requireAdminService();
  if (!access.ok) return 0;

  const { ids: demo } = await demoClients(access.supabase);
  const unread = access.supabase.from("notifications").select("id", { count: "exact", head: true }).or("read.eq.false,read.is.null");
  const { count, error } = await (demo.size ? unread.or(notTheseClients(demo)) : unread);

  if (error) {
    const notifications = await listAdminNotifications();
    return notifications.filter((item) => !item.read).length;
  }

  return count ?? 0;
}

export async function markNotificationRead(
  notificationId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { error } = await access.supabase
    .from("notifications")
    .update({ read: true })
    .eq("id", notificationId);

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidatePath("/admin", "layout");
  return { ok: true };
}

/** Removes every admin notification. Does not affect emails already sent. */
export async function clearAllNotifications(): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { error } = await access.supabase
    .from("notifications")
    .delete()
    .not("id", "is", null);

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/admin/notifications");
  return { ok: true };
}

const FORM_DEFAULTS: Record<FormSlug, string> = {
  [STATEMENT_OF_WORK_SLUG]: DEFAULT_STATEMENT_OF_WORK,
  [SERVICE_ORDER_SLUG]: DEFAULT_SERVICE_ORDER,
  [NDA_SLUG]: DEFAULT_NDA,
  [LAUNCH_CONFIRMATION_SLUG]: DEFAULT_LAUNCH_CONFIRMATION,
};

const FORM_PATHS: Record<FormSlug, string> = {
  [STATEMENT_OF_WORK_SLUG]: "/admin/forms/statement-of-work",
  [SERVICE_ORDER_SLUG]: "/admin/forms/service-order",
  [NDA_SLUG]: "/admin/forms/nda",
  [LAUNCH_CONFIRMATION_SLUG]: "/admin/forms/launch-confirmation",
};

export async function getFormTemplate(
  slug: FormSlug = STATEMENT_OF_WORK_SLUG,
): Promise<FormTemplate & { defaultContent: string }> {
  const defaultContent = FORM_DEFAULTS[slug];
  const empty = {
    slug,
    title: FORM_TITLES[slug],
    content: defaultContent,
    updated_at: null,
    defaultContent,
  };

  const access = await requireAdminService();
  if (!access.ok) return empty;

  const { data, error } = await access.supabase
    .from("form_templates")
    .select("slug, title, content, updated_at")
    .eq("slug", slug)
    .maybeSingle();

  if (error || !data) return empty;

  const content = String(data.content ?? "").trim();
  // Early Statement of Work templates used {{merge}} fields that no longer exist.
  const staleMergeTemplate =
    slug === STATEMENT_OF_WORK_SLUG && content.includes("{{");

  return {
    slug,
    title: FORM_TITLES[slug],
    content: content && !staleMergeTemplate ? content : defaultContent,
    updated_at: data.updated_at != null ? String(data.updated_at) : null,
    defaultContent,
  };
}

/**
 * Saves a legal document as its next version and makes that version the one
 * in use. Documents already sent keep the version they were sent with.
 */
export async function saveFormTemplate(
  slug: string,
  content: string,
  note = "",
): Promise<ActionResult & { version?: number; unchanged?: boolean }> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!isFormSlug(slug)) {
    return { ok: false, error: "Unknown form." };
  }

  if (!content.trim()) {
    return { ok: false, error: "The document cannot be empty." };
  }

  const { user } = await getAuthContext();
  const saved = await saveLegalVersion(access.supabase, slug, content, note, user?.email ?? null);
  if (!saved.ok) return { ok: false, error: saved.error };

  revalidatePath(FORM_PATHS[slug]);
  return { ok: true, version: saved.value.version, unchanged: saved.value.unchanged };
}

/** Every version of a legal document, with the clients on each. */
export async function getLegalHistory(
  slug: FormSlug,
): Promise<{ history: LegalHistory | null; error: string | null }> {
  const access = await requireAdminService();
  if (!access.ok) return { history: null, error: access.error };
  const loaded = await loadLegalHistory(access.supabase, slug);
  return loaded.ok ? { history: loaded.value, error: null } : { history: null, error: loaded.error };
}

export async function generateStatementOfWork(
  clientId: string,
): Promise<ActionResult & { content?: string }> {
  const access = await requireAdminService();
  if (!access.ok) return access;
  void clientId;

  const template = await getFormTemplate(STATEMENT_OF_WORK_SLUG);
  const content = template.content.trim() || DEFAULT_STATEMENT_OF_WORK;

  return { ok: true, content };
}

export async function sendStatementOfWork(
  clientId: string,
  content: string,
): Promise<SendToClientResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!content.trim()) {
    return { ok: false, error: "Generate the Statement of Work before sending." };
  }

  const { data: activeSends, error: activeError } = await access.supabase
    .from("statement_of_work_sends")
    .select("id")
    .eq("client_id", clientId)
    .is("archived_at", null)
    .limit(1);

  if (activeError) {
    if (sowSendsTableError(activeError.message, activeError.code)) {
      return {
        ok: false,
        error:
          "The statement_of_work_sends table is missing. Run portal/supabase/sow_sends.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: activeError.message };
  }

  if (activeSends && activeSends.length > 0) {
    return {
      ok: false,
      error:
        "A Statement of Work has already been sent. Archive that record to send again.",
    };
  }

  const { count: priorSends, error: priorError } = await access.supabase
    .from("statement_of_work_sends")
    .select("id", { count: "exact", head: true })
    .eq("client_id", clientId);

  if (priorError) {
    if (sowSendsTableError(priorError.message, priorError.code)) {
      return {
        ok: false,
        error:
          "The statement_of_work_sends table is missing. Run portal/supabase/sow_sends.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: priorError.message };
  }

  // Any earlier row is archived (an active one would have blocked the push).
  const revised = (priorSends ?? 0) > 0;

  const sentAt = new Date().toISOString();
  const { error: insertError } = await access.supabase
    .from("statement_of_work_sends")
    .insert({
      client_id: clientId,
      content,
      sent_at: sentAt,
      ...(await legalStamp(access.supabase, STATEMENT_OF_WORK_SLUG, content)),
    });

  if (insertError) {
    if (sowSendsTableError(insertError.message, insertError.code)) {
      return {
        ok: false,
        error:
          "The statement_of_work_sends table is missing. Run portal/supabase/sow_sends.sql in the Supabase SQL editor, then try again.",
      };
    }
    if (
      insertError.code === "23505" ||
      insertError.message.toLowerCase().includes("duplicate")
    ) {
      return {
        ok: false,
        error:
          "A Statement of Work has already been sent. Archive that record to send again.",
      };
    }
    return { ok: false, error: insertError.message };
  }

  const { error } = await access.supabase
    .from("clients")
    .update({
      statement_of_work_content: content,
      sow_confirmed_at: null,
    })
    .eq("id", clientId);

  if (error) {
    return { ok: false, error: error.message };
  }

  // The first push is not emailed. The welcome email Dori sends is the
  // client's first message, and it already says the SoW is in the portal.
  const clientEmail = revised
    ? await notifyClient(access.supabase, clientId, "statement_of_work_ready", {
        updated: true,
      })
    : {
        ok: false as const,
        reason: "No email sent: it goes with your welcome email.",
      };

  revalidatePath("/admin");
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/portal/statement-of-work");
  return { ok: true, clientEmail, firstPush: !revised };
}

/** Generate & send in one step: the SoW from the Forms template, pushed as is. */
export async function sendDefaultStatementOfWork(
  clientId: string,
): Promise<SendToClientResult> {
  const generated = await generateStatementOfWork(clientId);
  if (!generated.ok) return generated;
  if (!generated.content?.trim()) {
    return { ok: false, error: "The Statement of Work template is empty." };
  }
  return sendStatementOfWork(clientId, generated.content);
}

function sowSendsTableError(message: string, code?: string) {
  return (
    code === "42P01" ||
    message.includes("statement_of_work_sends") ||
    message.toLowerCase().includes("schema cache")
  );
}

export async function archiveSowSend(
  clientId: string,
  sendId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { error } = await access.supabase
    .from("statement_of_work_sends")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", sendId)
    .eq("client_id", clientId);

  if (error) {
    if (sowSendsTableError(error.message, error.code)) {
      return {
        ok: false,
        error:
          "The statement_of_work_sends table is missing. Run portal/supabase/sow_sends.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: error.message };
  }

  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

export async function unarchiveSowSend(
  clientId: string,
  sendId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { data: activeSends, error: activeError } = await access.supabase
    .from("statement_of_work_sends")
    .select("id")
    .eq("client_id", clientId)
    .is("archived_at", null)
    .neq("id", sendId)
    .limit(1);

  if (activeError) {
    if (sowSendsTableError(activeError.message, activeError.code)) {
      return {
        ok: false,
        error:
          "The statement_of_work_sends table is missing. Run portal/supabase/sow_sends.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: activeError.message };
  }

  if (activeSends && activeSends.length > 0) {
    return {
      ok: false,
      error: "Archive the current send before restoring another record.",
    };
  }

  const { error } = await access.supabase
    .from("statement_of_work_sends")
    .update({ archived_at: null })
    .eq("id", sendId)
    .eq("client_id", clientId);

  if (error) {
    if (sowSendsTableError(error.message, error.code)) {
      return {
        ok: false,
        error:
          "The statement_of_work_sends table is missing. Run portal/supabase/sow_sends.sql in the Supabase SQL editor, then try again.",
      };
    }
    return { ok: false, error: error.message };
  }

  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

const SERVICE_ORDER_TABLE_MISSING =
  "The service_order_sends table is missing. Run portal/supabase/service_order.sql in the Supabase SQL editor, then try again.";

function serviceOrderTableError(message: string, code?: string) {
  return (
    code === "42P01" ||
    code === "42703" ||
    message.includes("service_order_sends") ||
    message.includes("setup_invoice_url") ||
    message.toLowerCase().includes("schema cache")
  );
}

function serviceOrderError(
  message: string,
  code?: string,
): { ok: false; error: string } {
  return {
    ok: false,
    error: isTestPilotColumnError(message)
      ? TEST_PILOT_MIGRATION_MISSING
      : serviceOrderTableError(message, code)
        ? SERVICE_ORDER_TABLE_MISSING
        : message,
  };
}

function revalidateServiceOrderPaths(clientId: string) {
  revalidateClientPaths(clientId);
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/onboarding");
  revalidatePath("/portal/service-order");
}

export async function generateServiceOrder(
  clientId: string,
): Promise<ActionResult & { content?: string; source?: "client" | "template" }> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  // A client-specific Service Order (custom pricing) wins over the Forms
  // template. Archiving clears it, so the next generate uses the template.
  // Every column: package may not be in the database yet.
  const { data: client, error } = await access.supabase
    .from("clients")
    .select("*")
    .eq("id", clientId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  const custom = String(client?.service_order_content ?? "").trim();
  if (custom) return { ok: true, content: custom, source: "client" };

  const template = await getFormTemplate(SERVICE_ORDER_SLUG);
  return {
    ok: true,
    content: templateForPackage(template.content.trim() || DEFAULT_SERVICE_ORDER, packageOf(client)),
    source: "template",
  };
}

export type ServiceOrderPreview = {
  setupFee: string | null;
  monthlyFee: string | null;
  sowSetupFee: string | null;
  sowMonthlyFee: string | null;
  package: ClientPackage;
  invoice:
    | { ok: true; amount: string; status: string; customerEmail: string | null; number: string | null }
    | { ok: false; reason: string };
  email:
    | { ok: true; to: string; subject: string; body: string }
    | { ok: false; reason: string };
};

/** Everything the client will receive, without sending anything. */
export async function previewServiceOrderSend(
  clientId: string,
  content: string,
  paymentLink: string,
): Promise<ActionResult & { preview?: ServiceOrderPreview }> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { data: client, error } = await access.supabase
    .from("clients")
    // Every column: package may not be in the database yet.
    .select("*")
    .eq("id", clientId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!client) return { ok: false, error: "Client not found." };

  const { data: sow } = await access.supabase
    .from("statement_of_work_sends")
    .select("content")
    .eq("client_id", clientId)
    .is("archived_at", null)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const sowContent = sow?.content || client.statement_of_work_content || "";

  const pasted = paymentLink.trim();
  const invoice: ServiceOrderPreview["invoice"] = client.is_test_pilot
    ? { ok: false, reason: "Test pilot: no invoice." }
    : !pasted
      ? { ok: false, reason: "No invoice link yet." }
      : await (async () => {
          const found = await findInvoiceByHostedUrl(pasted);
          if (!found.ok) return { ok: false as const, reason: found.error };
          const v = found.value;
          return {
            ok: true as const,
            amount: `$${(v.amount_due / 100).toLocaleString("en-US", {
              minimumFractionDigits: v.amount_due % 100 ? 2 : 0,
            })}`,
            status: v.status ?? "unknown",
            customerEmail: v.customer_email,
            number: v.number,
          };
        })();

  const email = await renderClientTurnEmail(access.supabase, clientId, "service_order_ready", {
    values: { setup_fee: setupFeeLabel(content) },
  });

  return {
    ok: true,
    preview: {
      setupFee: setupFeeOf(content),
      monthlyFee: monthlyFeeOf(content),
      sowSetupFee: setupFeeOf(sowContent),
      sowMonthlyFee: monthlyFeeOf(sowContent),
      package: packageOf(client),
      invoice,
      email,
    },
  };
}

export async function sendServiceOrder(
  clientId: string,
  content: string,
  paymentLink: string,
): Promise<SendToClientResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!content.trim()) {
    return { ok: false, error: "Generate the Service Order before sending." };
  }

  const { supabase } = access;

  const { data: client, error: loadError } = await supabase
    .from("clients")
    .select("id, is_test_pilot")
    .eq("id", clientId)
    .maybeSingle();
  if (loadError) return serviceOrderError(loadError.message, loadError.code);
  if (!client) return { ok: false, error: "Client not found." };
  const testPilot = client.is_test_pilot === true;

  // Test pilots have no invoice. Every other client needs a hosted invoice
  // link; the webhook matches invoice.paid against setup_invoice_url.
  const pasted = paymentLink.trim();
  if (!testPilot && !pasted) {
    return {
      ok: false,
      error: "Add the Stripe invoice link for the Setup Fee invoice.",
    };
  }
  if (pasted && !isStripeInvoiceLink(pasted)) {
    return { ok: false, error: STRIPE_INVOICE_LINK_ERROR };
  }

  const { data: activeSends, error: activeError } = await supabase
    .from("service_order_sends")
    .select("id")
    .eq("client_id", clientId)
    .is("archived_at", null)
    .limit(1);

  if (activeError) return serviceOrderError(activeError.message, activeError.code);

  const alreadySent =
    "A Service Order has already been sent. Archive it to send a new one.";
  if (activeSends && activeSends.length > 0) {
    return { ok: false, error: alreadySent };
  }

  const { error: insertError } = await supabase
    .from("service_order_sends")
    .insert({
      client_id: clientId,
      content,
      payment_link: pasted,
      ...(await legalStamp(supabase, SERVICE_ORDER_SLUG, content)),
    });

  if (insertError) {
    if (insertError.code === "23505") return { ok: false, error: alreadySent };
    return serviceOrderError(insertError.message, insertError.code);
  }

  const { error: clientError } = await supabase
    .from("clients")
    .update({
      service_order_content: content,
      setup_invoice_url: pasted || null,
      stripe_invoice_id: null,
      service_order_agreed_at: null,
    })
    .eq("id", clientId);

  if (clientError) return serviceOrderError(clientError.message, clientError.code);

  // Move a client still at the Statement of Work stage forward.
  await supabase
    .from("clients")
    .update({ stage: "service_order" })
    .eq("id", clientId)
    .or("stage.is.null,stage.eq.sow");

  const clientEmail = await notifyClient(
    supabase,
    clientId,
    "service_order_ready",
  );

  revalidateServiceOrderPaths(clientId);
  return { ok: true, clientEmail };
}

/**
 * Archiving the active Service Order voids it: it disappears from the portal
 * (including any signature) so a new one can be issued. The client's stage
 * and payment status are left as they are.
 */
export async function archiveServiceOrder(
  clientId: string,
  sendId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { supabase } = access;

  const { data: archived, error } = await supabase
    .from("service_order_sends")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", sendId)
    .eq("client_id", clientId)
    .is("archived_at", null)
    .select("id");

  if (error) return serviceOrderError(error.message, error.code);
  if (!archived || archived.length === 0) {
    return { ok: false, error: "That Service Order is already archived." };
  }

  const { data: invoiceRow } = await supabase
    .from("clients")
    .select("stripe_invoice_id, payment_received_at")
    .eq("id", clientId)
    .maybeSingle();

  const { error: clientError } = await supabase
    .from("clients")
    .update({
      service_order_content: null,
      setup_invoice_url: null,
      stripe_invoice_id: null,
      service_order_agreed_at: null,
    })
    .eq("id", clientId);

  if (clientError) return serviceOrderError(clientError.message, clientError.code);

  // An unpaid automatic invoice is voided so it cannot be paid by mistake.
  if (invoiceRow?.stripe_invoice_id && !invoiceRow.payment_received_at) {
    const voided = await voidInvoice(String(invoiceRow.stripe_invoice_id));
    if (!voided.ok) {
      console.error(`Setup Fee invoice not voided: ${voided.error}`);
    }
  }

  revalidateServiceOrderPaths(clientId);
  return { ok: true };
}

/** Sends a test email to the admin address so email setup can be checked. */
export async function sendTestEmail(): Promise<EmailResult> {
  const access = await requireAdminService();
  if (!access.ok) return { ok: false, reason: access.error };

  return sendAdminEmail(
    "Rupert test email",
    "Email notifications from the Rupert portal are working.",
  );
}

// ---------------------------------------------------------------------------
// NDA (stored in signed_documents)

const SIGNED_DOCUMENTS_TABLE_MISSING =
  "The signed_documents table is missing. Run portal/supabase/signed_documents.sql in the Supabase SQL editor, then try again.";

function signedDocumentsError(
  message: string,
  code?: string,
): { ok: false; error: string } {
  const missing =
    code === "42P01" ||
    code === "42703" ||
    message.includes("signed_documents") ||
    message.includes("nda_sent_at") ||
    message.toLowerCase().includes("schema cache");
  return { ok: false, error: missing ? SIGNED_DOCUMENTS_TABLE_MISSING : message };
}

function revalidateNdaPaths(clientId: string) {
  revalidateClientPaths(clientId);
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/onboarding");
  revalidatePath("/portal/nda");
}

export async function generateNda(
  clientId: string,
): Promise<ActionResult & { content?: string }> {
  const access = await requireAdminService();
  if (!access.ok) return access;
  void clientId;

  const template = await getFormTemplate(NDA_SLUG);
  return { ok: true, content: template.content.trim() || DEFAULT_NDA };
}

export async function sendNda(
  clientId: string,
  content: string,
): Promise<SendToClientResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  if (!content.trim()) {
    return { ok: false, error: "Generate the NDA before sending." };
  }

  const { supabase } = access;

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .select("id, service_order_agreed_at, payment_received_at")
    .eq("id", clientId)
    .maybeSingle();

  if (clientError) return { ok: false, error: clientError.message };
  if (!client) return { ok: false, error: "Client not found." };
  if (!isKickoffReady(client)) {
    return {
      ok: false,
      error:
        "The NDA can be sent after kick-off: the Service Order must be signed and the Setup Fee received.",
    };
  }

  const alreadySent = "An NDA has already been sent. Archive it to send a new one.";

  const { data: active, error: activeError } = await supabase
    .from("signed_documents")
    .select("id")
    .eq("client_id", clientId)
    .eq("doc_type", "nda")
    .is("archived_at", null)
    .limit(1);

  if (activeError) return signedDocumentsError(activeError.message, activeError.code);
  if (active && active.length > 0) return { ok: false, error: alreadySent };

  const sentAt = new Date().toISOString();
  const { error: insertError } = await supabase
    .from("signed_documents")
    .insert({
      client_id: clientId,
      doc_type: "nda",
      content,
      sent_at: sentAt,
      ...(await legalStamp(supabase, NDA_SLUG, content)),
    });

  if (insertError) {
    if (insertError.code === "23505") return { ok: false, error: alreadySent };
    return signedDocumentsError(insertError.message, insertError.code);
  }

  const { error: updateError } = await supabase
    .from("clients")
    .update({ nda_sent_at: sentAt, nda_signed_at: null })
    .eq("id", clientId);

  if (updateError) return signedDocumentsError(updateError.message, updateError.code);

  const clientEmail = await notifyClient(supabase, clientId, "nda_ready");

  revalidateNdaPaths(clientId);
  return { ok: true, clientEmail };
}

/**
 * Archiving the active NDA voids it: it disappears from the portal
 * (including any signature) so a new one can be issued.
 */
export async function archiveNda(
  clientId: string,
  sendId: string,
): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const { supabase } = access;

  const { data: archived, error } = await supabase
    .from("signed_documents")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", sendId)
    .eq("client_id", clientId)
    .eq("doc_type", "nda")
    .is("archived_at", null)
    .select("id");

  if (error) return signedDocumentsError(error.message, error.code);
  if (!archived || archived.length === 0) {
    return { ok: false, error: "That NDA is already archived." };
  }

  const { error: clientError } = await supabase
    .from("clients")
    .update({ nda_sent_at: null, nda_signed_at: null })
    .eq("id", clientId);

  if (clientError) return signedDocumentsError(clientError.message, clientError.code);

  revalidateNdaPaths(clientId);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Intake Interviewer settings (stored in form_templates)

export async function getIntakeSettings(): Promise<{
  topics: IntakeTopic[];
  defaults: { topics: IntakeTopic[] };
}> {
  const defaults = { topics: DEFAULT_INTAKE_TOPICS };
  const access = await requireAdminService();
  if (!access.ok) return { ...defaults, defaults };

  const settings = await loadIntakeSettings(access.supabase);
  return { ...settings, defaults };
}

/** Saves the intake topics. The interviewer's instructions are a managed prompt (Agents). */
export async function saveIntakeSettings(topics: IntakeTopic[]): Promise<ActionResult> {
  const access = await requireAdminService();
  if (!access.ok) return access;

  const parsed = parseIntakeTopics(topics);
  if (!parsed) {
    return {
      ok: false,
      error: "Each topic needs a title, and there must be between 1 and 20 topics.",
    };
  }
  // Topics used by matching always stay, required.
  const cleanTopics = withMatchingTopics(parsed);
  if (cleanTopics.length > 20) {
    return { ok: false, error: "Keep to 20 topics, including the ones used by matching." };
  }

  const updatedAt = new Date().toISOString();
  const { error } = await access.supabase.from("form_templates").upsert({
    slug: INTAKE_TOPICS_SLUG,
    title: "Intake Interviewer Topics",
    content: JSON.stringify(cleanTopics),
    updated_at: updatedAt,
  });

  if (error) return { ok: false, error: error.message };

  revalidatePath("/admin/forms/intake");
  return { ok: true };
}

/** Sends a tiny request to Claude so the admin can check the AI setup. */
export async function testClaudeConnection(): Promise<
  { ok: true; reply: string; model: string } | { ok: false; reason: string }
> {
  const access = await requireAdminService();
  if (!access.ok) return { ok: false, reason: access.error };

  const result = await callClaudeTool<{ reply?: unknown }>({
    system:
      "You are a connection test. Reply by calling the respond tool with one short friendly sentence.",
    messages: [{ role: "user", content: "Say hello from Rupert." }],
    tool: {
      name: "respond",
      description: "Send the reply.",
      input_schema: {
        type: "object",
        properties: { reply: { type: "string" } },
        required: ["reply"],
      },
    },
    maxTokens: 200,
    fallbackFromText: (text) => ({ reply: text }),
  });
  if (!result.ok) return { ok: false, reason: result.reason };

  return {
    ok: true,
    reply: String(result.input.reply ?? "").trim() || "(empty reply)",
    model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
  };
}

export type SetupEmailKind = "welcome" | "reset";

/**
 * Sends the welcome or set-password email to the client (the welcome from
 * the tracked sender, the new-password email from the main one), exactly as
 * Rupert edited it, and records it in the client's email
 * history. The welcome email is tracked (delivered, opened, clicked); the
 * new-password email is not.
 * The address is the client's login email on file, never one from the page.
 */
export async function sendSetupEmail(
  clientId: string,
  kind: SetupEmailKind,
  subject: string,
  body: string,
): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  const access = await requireAdminService();
  if (!access.ok) return access;
  const cleanSubject = String(subject ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const text = String(body ?? "").trim().slice(0, 20000);
  if (!cleanSubject || !text) return { ok: false, error: "Write the subject and the email first." };
  if (!/https?:\/\/\S+/.test(text)) return { ok: false, error: "The email has no set-password link. Put it back before sending." };
  // A team draft that reached this single-person send would go out with its placeholders showing.
  if (/\{(greeting|first_name|setup_link|login_email|team_note)\}/.test(text)) {
    return { ok: false, error: "The email still has a placeholder in curly brackets. Replace it before sending." };
  }

  const { data: client, error } = await access.supabase
    .from("clients")
    .select("id, email, is_test_pilot")
    .eq("id", String(clientId))
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!client) return { ok: false, error: "Client not found." };
  const to = String(client.email ?? "").trim();
  if (!to || /@example\.com$/i.test(to)) return { ok: false, error: "This client has no email address to send to." };

  const sent = await sendClientEmail(access.supabase, {
    clientId: String(client.id),
    kind: "manual",
    templateKey: kind === "welcome" ? WELCOME_EMAIL_KEY : "password_reset",
    to: [to],
    subject: cleanSubject,
    // Reads as written by a person: the same words, with the portal link framed.
    text: withoutBoxMarks(text),
    ...(kind === "welcome" ? { html: plainEmailHtml(text) } : {}),
  });
  revalidatePath(`/admin/clients/${client.id}`);
  return sent.ok ? { ok: true, to } : { ok: false, error: sent.reason };
}

/**
 * The Stripe catalog's prices, for the Create invoice picker. For a monthly
 * invoice, also the monthly fee this client pays.
 */
export async function listStripePricesAction(
  clientId: string,
  kind: "setup_fee" | "monthly",
): Promise<{ ok: true; prices: InvoicePrice[]; fee: string | null } | { ok: false; error: string }> {
  const access = await requireAdminService();
  if (!access.ok) return access;
  const demo = await demoRefusal(access.supabase, String(clientId));
  if (demo) return demo;
  if (!isStripeConfigured()) return { ok: false, error: "Stripe isn't connected (STRIPE_SECRET_KEY is not set in Vercel)." };
  const prices = await listInvoicePrices();
  if (!prices.ok) return prices;
  if (prices.value.length === 0) return { ok: false, error: "No active products with a fixed price in Stripe. Add one under Product catalog." };
  if (kind !== "monthly") return { ok: true, prices: prices.value, fee: null };

  const [client, order] = await Promise.all([
    // Every column: package may not be in the database yet.
    access.supabase.from("clients").select("*").eq("id", String(clientId)).maybeSingle(),
    access.supabase
      .from("service_order_sends")
      .select("content, signed_content")
      .eq("client_id", String(clientId))
      .is("archived_at", null)
      .maybeSingle(),
  ]);
  if (client.error) return { ok: false, error: client.error.message };
  if (order.error) return { ok: false, error: order.error.message };
  const fee = agreedMonthlyFee({
    signed: order.data?.signed_content,
    issued: order.data?.content ?? client.data?.service_order_content,
    client: client.data,
  });
  return { ok: true, prices: prices.value, fee };
}

/** Creates and finalizes a Stripe invoice for the client from a catalog price; returns its link. */
export async function createStripeInvoiceAction(
  clientId: string,
  priceId: string,
  kind: "setup_fee" | "monthly",
  attempt: string,
): Promise<{ ok: true; url: string; label: string } | { ok: false; error: string }> {
  const access = await requireAdminService();
  if (!access.ok) return access;
  const demo = await demoRefusal(access.supabase, String(clientId));
  if (demo) return demo;
  if (!isStripeConfigured()) return { ok: false, error: "Stripe isn't connected (STRIPE_SECRET_KEY is not set in Vercel)." };
  const { data: client, error } = await access.supabase
    .from("clients")
    .select("id, email, company_name, first_name, last_name")
    .eq("id", String(clientId))
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!client?.email) return { ok: false, error: "This client has no email address for the invoice." };
  const name = String(client.company_name || [client.first_name, client.last_name].filter(Boolean).join(" ") || client.email);
  const created = await createPriceInvoice({
    clientId: String(client.id),
    email: String(client.email),
    name,
    priceId: String(priceId),
    kind: kind === "monthly" ? "monthly" : "setup_fee",
    attempt: String(attempt).slice(0, 80) || String(Date.now()),
  });
  if (!created.ok) return created;
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: created.value.currency.toUpperCase() }).format(created.value.amount / 100);
  return { ok: true, url: created.value.url, label: `${created.value.product}, ${amount}` };
}
