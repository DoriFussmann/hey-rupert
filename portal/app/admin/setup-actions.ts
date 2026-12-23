"use server";

import { rebuildAfterCopyConfirmed } from "@/lib/outreach/campaign-server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { isClaudeConfigured } from "@/lib/anthropic";
import {
  draftEmailCopyEmail,
  draftInvestorListEmail,
  draftNarrativeEmail,
  summarizeClientFeedback,
} from "@/lib/agents-server";
import { notifyClient } from "@/lib/notify";
import { loadBrief } from "@/lib/brief-server";
import { NARRATIVE_OUT_OF_DATE, narrativeOutOfDate } from "@/lib/brief";
import { handoverBlocked } from "@/lib/feedback-points";
import { loadReplyClient, publishReplies, repliesToSend, saveReplyEdits, type ReplyEdit } from "@/lib/feedback-replies-server";
import { VIEWER_COMMENT_STEP_PATH } from "@/lib/viewer-comments";
import {
  recordLoggedFeedback,
  recordLoggedFeedbackRemoved,
  recordMaterialsReopened,
  recordNarrativeApplied,
  recordQuestionSettled,
  recordStepPublished,
} from "@/lib/desk-hooks";
import { coreReadiness } from "@/lib/outreach/progress-server";
import { copyTierOf } from "@/lib/outreach/copy";
import { createServiceClient } from "@/lib/supabase/admin";
import { FEEDBACK_ABOUT, type FeedbackAbout } from "@/lib/client-feedback";
import { deleteClientFeedback, insertClientFeedback, updateFeedbackSummary } from "@/lib/client-feedback-server";

/** The longest feedback that can be logged (a long email). The step thread keeps the first QUESTION_MAX characters. */
const FEEDBACK_MAX = 12_000;
import type { EmailResult } from "@/lib/email";
import { isHttpUrl } from "@/lib/material-fields";
import {
  INVESTOR_LIST_BLOCKED,
  asClientEmail,
  asEmailCopy,
  asEmailCopyDraft,
  asInvestorList,
  asInvestorListDraft,
  asMaterials,
  asNarrative,
  canPublish,
  NOTE_MAX,
  clientEmailProblem,
  emailCopyProblems,
  investorFlagsFrom,
  investorListForClient,
  investorListProblem,
  retainInvestorFlags,
  isSetupDocumentStep,
  narrativeForClient,
  narrativeProblem,
  questionsOf,
  settleQuestion,
  addQuestion,
  FEEDBACK_CHANNELS,
  QUESTION_MAX,
  type FeedbackChannel,
  type SetupQuestion,
  setupFilesFolder,
  withPublishedQuestions,
  type ClientEmailDraft,
  type EmailCopyDraft,
  type InvestorListDraft,
  type MaterialFile,
  type NarrativePayload,
  type SetupDocumentStep,
  type SetupStepId,
  type SetupStepState,
} from "@/lib/setup";
import {
  STEP_EMAIL_PAUSED_NOTE,
  composeAiEmail,
  renderInvestorListLetter,
  renderStepEmail,
  sendQuestionAnswerEmail,
  sendStepEmail,
} from "@/lib/setup-email-server";
import { carryDuplicateFlags, listedContacts } from "@/lib/match/outreach-dedupe";
import {
  loadSetupStep,
  loadSetupSteps,
  nowIso,
  saveQuestions,
  setupTableError,
} from "@/lib/setup-server";

type ServiceClient = ReturnType<typeof createServiceClient>;

export type AdminSetupResult = { ok: true } | { ok: false; error: string };
export type AdminPublishResult =
  | { ok: true; clientEmail: EmailResult }
  | { ok: false; error: string };
export type AdminPushResult =
  | { ok: true; version: number }
  | { ok: false; error: string };
export type SendDocumentResult =
  | { ok: true; version: number; clientEmail: EmailResult }
  | { ok: false; error: string };
export type StepEmailResult =
  | { ok: true; email: ClientEmailDraft; pausedNote: string | null }
  | { ok: false; error: string };

type PublishableStep = "framing" | "investor_list" | "email_copy";

const PUBLISHABLE = new Set<PublishableStep>([
  "framing",
  "investor_list",
  "email_copy",
]);

/**
 * Steps that build on each one. A confirmed step whose dependents are under
 * way is not replaced. The narrative can be re-pushed: an investor list
 * already sent stays where it is.
 */
const DEPENDENTS: Record<PublishableStep, SetupStepId[]> = {
  framing: [],
  investor_list: ["email_copy"],
  email_copy: [],
};

const BLOCKED: Record<PublishableStep, string> = {
  framing: "Available once the client's intake and materials are in.",
  investor_list: INVESTOR_LIST_BLOCKED,
  email_copy: "Available once the client confirms the investor list.",
};

async function requireAdmin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") {
    return { ok: false as const, error: "You do not have permission to do that." };
  }
  if (!isServiceRoleConfigured()) {
    return { ok: false as const, error: "Service role key is not configured." };
  }
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? null };
}

function revalidateSetup(clientId: string) {
  revalidatePath("/admin", "layout");
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/setup", "layout");
  revalidatePath("/portal/materials");
  revalidatePath("/portal/onboarding");
}

/**
 * The investor list draft with the summaries as last pushed from Matching (the
 * stored draft), never the copy a page sent: a page opened before the last
 * Push to Client still holds the older summaries.
 */
async function withPushedSummaries(supabase: ServiceClient, clientId: string, draft: unknown): Promise<unknown> {
  if (!draft || typeof draft !== "object") return draft;
  const stored = await loadSetupStep(supabase, clientId, "investor_list");
  if (!stored.ok) return draft;
  const pushed = asInvestorListDraft(stored.row?.draft).summaries;
  return pushed ? { ...(draft as Record<string, unknown>), summaries: pushed } : draft;
}

async function loadState(supabase: ServiceClient, clientId: string) {
  const { data: client, error } = await supabase
    .from("clients")
    .select("id, stage, intake_completed_at")
    .eq("id", clientId)
    .maybeSingle();
  if (error) return { ok: false as const, error: error.message };
  if (!client) return { ok: false as const, error: "Client not found." };

  const grouped = await loadSetupSteps(supabase, [clientId]);
  const rows = grouped.get(clientId) ?? [];
  return {
    ok: true as const,
    source: {
      stage: client.stage != null ? String(client.stage) : null,
      intake_completed_at:
        client.intake_completed_at != null ? String(client.intake_completed_at) : null,
      setup_steps: rows,
    },
    rows,
  };
}

/** Keeps only files uploaded to this client's Setup folder. */
function ownFiles(clientId: string, files: MaterialFile[]) {
  const folder = setupFilesFolder(clientId);
  return files.filter((file) => file.path.startsWith(folder) && !file.path.includes(".."));
}

type NarrativeDraft = NarrativePayload & { client_email: ClientEmailDraft };

/**
 * The narrative draft (with its Company Materials Feedback): this client's
 * uploads and http(s) links only, with its email. Rupert's reply from before
 * the email went with each push is not carried forward. The client's
 * questions live on the published version, never on the draft.
 */
function cleanNarrative(clientId: string, draft: unknown): NarrativeDraft {
  const narrative = asNarrative(draft);
  const raw = (draft && typeof draft === "object" ? draft : {}) as Record<string, unknown>;
  return {
    ...narrative,
    questions: undefined,
    admin_note: undefined,
    attachments: ownFiles(clientId, narrative.attachments),
    links: narrative.links.filter((link) => isHttpUrl(link.url)),
    client_email: asClientEmail(raw.client_email),
  };
}

/** Cleans a draft to the shape its step stores. */
function normalizeDraft(
  clientId: string,
  step: PublishableStep,
  draft: unknown,
): NarrativeDraft | InvestorListDraft | EmailCopyDraft {
  if (step === "investor_list") {
    const list: InvestorListDraft = { ...asInvestorListDraft(draft), questions: undefined };
    return list;
  }
  if (step === "email_copy") {
    // Rupert's old reply on the page is replaced by the email that goes with each push.
    const copy: EmailCopyDraft = { ...asEmailCopyDraft(draft), admin_note: undefined, questions: undefined };
    return copy;
  }
  return cleanNarrative(clientId, draft);
}

/** What the client sees of a draft: never the analysis notes or the email. */
function publishedPayload(step: PublishableStep, draft: ReturnType<typeof normalizeDraft>) {
  if (step === "framing") return narrativeForClient(draft as NarrativeDraft);
  if (step === "investor_list") return investorListForClient(draft as InvestorListDraft);
  return asEmailCopy(draft);
}

function draftProblem(step: PublishableStep, draft: ReturnType<typeof normalizeDraft>) {
  if (step === "investor_list") return investorListProblem(draft as InvestorListDraft);
  if (step === "email_copy") {
    const problems = emailCopyProblems(draft as ReturnType<typeof asEmailCopy>);
    return problems.length > 0 ? problems.join(" ") : null;
  }
  return narrativeProblem(draft as NarrativeDraft);
}

/** Saves Rupert's work in progress. The client does not see drafts. */
export async function saveSetupDraft(
  clientId: string,
  step: SetupStepId,
  draft: unknown,
): Promise<AdminSetupResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!PUBLISHABLE.has(step as PublishableStep)) {
    return { ok: false, error: "This step has no Rupert draft." };
  }

  // An internal update to a confirmed narrative is kept when the draft is saved.
  let keep: Record<string, unknown> = {};
  if (step === "framing") {
    const stored = await loadSetupStep(access.supabase, clientId, "framing");
    if (!stored.ok) return stored;
    const internal = stored.row?.draft && typeof stored.row.draft === "object"
      ? (stored.row.draft as Record<string, unknown>).internal_update
      : undefined;
    if (internal) keep = { internal_update: internal };
  }

  if (step === "investor_list") draft = await withPushedSummaries(access.supabase, clientId, draft);
  const at = nowIso();
  const { error } = await access.supabase.from("setup_steps").upsert(
    {
      client_id: clientId,
      step,
      draft: { ...normalizeDraft(clientId, step as PublishableStep, draft), ...keep },
      updated_at: at,
    },
    { onConflict: "client_id,step", ignoreDuplicates: false },
  );
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };

  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

function dependentsStarted(rows: SetupStepState[], step: PublishableStep) {
  return DEPENDENTS[step].some((id) =>
    rows.some((row) => row.step === id && row.version > 0),
  );
}

/**
 * Writes a new version of a step for the client: it becomes their turn.
 * Shared by every push; neither the email nor revalidation happens here.
 */
async function writePush(
  supabase: ServiceClient,
  clientId: string,
  step: PublishableStep,
  draft: unknown,
): Promise<AdminPushResult> {
  const state = await loadState(supabase, clientId);
  if (!state.ok) return state;
  if (!canPublish(state.source, step)) return { ok: false, error: BLOCKED[step] };

  if (step === "investor_list") draft = await withPushedSummaries(supabase, clientId, draft);
  let payload = normalizeDraft(clientId, step, draft);
  // Email Copy's reply comes with the push; the investor list keeps its own on the draft.
  if (step === "investor_list") {
    const next = payload as InvestorListDraft;
    const stored = state.rows.find((item) => item.step === "investor_list");
    const previous = asInvestorList(stored?.published);
    const previousDraft = asInvestorList(stored?.draft);
    const names = new Map<string, string>();
    for (const item of [...previous.rows, ...previousDraft.rows, ...next.rows]) {
      names.set(item.id, item.fund_name);
    }
    const retained = retainInvestorFlags(
      {
        ...investorFlagsFrom(stored?.published),
        ...investorFlagsFrom(stored?.draft),
        ...(next.client_flags ?? {}),
      },
      [
        ...(previous.removed_flags ?? []),
        ...(previousDraft.removed_flags ?? []),
        ...(next.removed_flags ?? []),
      ],
      names,
      new Set(next.rows.map((item) => item.id)),
    );
    const carried = carryDuplicateFlags(
      next.rows.map((item) => ({
        id: item.id,
        web: item.website ?? "",
        contacts: listedContacts(item.contact_count, item.contact),
      })),
      retained.client_flags,
    );
    payload = { ...next, ...retained, ...(carried ? { client_flags: carried } : {}) };
  }
  const problem = draftProblem(step, payload);
  if (problem) return { ok: false, error: problem };
  // A narrative made from the selling points must be made again after they change.
  if (step === "framing") {
    const stored = asNarrative(state.rows.find((item) => item.step === "framing")?.draft);
    if (stored.statement) {
      const brief = await loadBrief(supabase, clientId);
      if (brief.ok && narrativeOutOfDate(brief.value?.points.confirmed_at, stored.finalized_at)) {
        return { ok: false, error: NARRATIVE_OUT_OF_DATE };
      }
    }
  }
  // Copy by fund type: the client confirms it with every personal Core email in front of them.
  if (step === "email_copy" && asEmailCopy(payload).copy_version === 2) {
    const list = asInvestorList(state.rows.find((item) => item.step === "investor_list")?.published);
    const blocked = await coreReadiness(supabase, clientId, list.rows.filter((item) => copyTierOf(item) === 1).length);
    if (blocked) return { ok: false, error: blocked };
  }

  const row = state.rows.find((item) => item.step === step) ?? null;
  if (row?.status === "confirmed" && dependentsStarted(state.rows, step)) {
    return {
      ok: false,
      error:
        "The client already confirmed this and later steps are under way. Talk to the client before changing it.",
    };
  }

  const at = nowIso();
  const version = (row?.version ?? 0) + 1;
  const values = {
    client_id: clientId,
    step,
    status: "with_client",
    draft: payload,
    // The client's questions stay with the step from version to version.
    published: withPublishedQuestions(publishedPayload(step, payload), questionsOf(row)),
    version,
    published_at: at,
    response: null,
    history: [...(row?.history ?? []), { version, published_at: at, response: null }],
    turn_since: at,
    completed_at: null,
    // Each version is "new" for the client until they open it.
    client_viewed_at: null,
    updated_at: at,
  };

  if (row) {
    const { data, error } = await supabase
      .from("setup_steps")
      .update(values)
      .eq("client_id", clientId)
      .eq("step", step)
      .eq("version", row.version)
      .select("client_id");
    if (error) return { ok: false, error: setupTableError(error.message, error.code) };
    if (!data || data.length === 0) {
      return { ok: false, error: "This step changed meanwhile. Refresh and try again." };
    }
  } else {
    const { error } = await supabase.from("setup_steps").insert(values);
    if (error) {
      return {
        ok: false,
        error:
          error.code === "23505"
            ? "This step changed meanwhile. Refresh and try again."
            : setupTableError(error.message, error.code),
      };
    }
  }

  return { ok: true, version };
}

/**
 * Push to Client Portal & Send, for the Outreach Narrative (with the Company
 * Materials Feedback), the Investor List and the Email Copy: pushes a new version to the client's
 * portal (their turn to confirm), then sends the email Rupert reviewed and records it on that
 * version. The email goes even when automatic emails are paused: Rupert
 * sends it himself. If the email fails, the push stands and the reason is
 * returned.
 */
export async function sendSetupDocument(
  clientId: string,
  step: SetupDocumentStep,
  draft: unknown,
): Promise<SendDocumentResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!isSetupDocumentStep(step)) return { ok: false, error: "This step cannot be sent here." };

  const email = normalizeDraft(clientId, step, draft);
  const emailProblem = clientEmailProblem(email.client_email);
  if (emailProblem) return { ok: false, error: emailProblem };

  const pushed = await writePush(access.supabase, clientId, step, draft);
  if (!pushed.ok) return pushed;
  const desk = await recordStepPublished(access.supabase, clientId, step, pushed.version);

  const clientEmail = await sendStepEmail(
    access.supabase,
    clientId,
    step,
    {
      subject: email.client_email.subject.replace(/\s+/g, " ").trim(),
      body: email.client_email.body.trim(),
      note: email.client_email.note,
    },
    { deskLink: desk?.portalLink },
  );
  if (clientEmail.ok) await recordEmailed(access.supabase, clientId, step, pushed.version);

  revalidateSetup(clientId);
  return { ok: true, version: pushed.version, clientEmail };
}

/**
 * Push to Client Portal, without an email: the same push as above (a new version
 * in the client's portal), for an update the client was already told about.
 */
export async function pushSetupDocument(clientId: string, step: SetupDocumentStep, draft: unknown): Promise<AdminPushResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!isSetupDocumentStep(step)) return { ok: false, error: "This step cannot be pushed here." };
  const pushed = await writePush(access.supabase, clientId, step, draft);
  if (!pushed.ok) return pushed;
  await recordStepPublished(access.supabase, clientId, step, pushed.version);
  revalidateSetup(clientId);
  return { ok: true, version: pushed.version };
}

/**
 * Email Copy, no confirmation needed (CEO, 2026-12-23): the client already agreed to this version
 * with Rupert, so it is pushed to their portal and recorded as confirmed in one step, by Rupert
 * (`response.by`), and they are not asked. `withEmail`: the email Rupert reviewed goes with it, as
 * an update (FYI); without it nothing is sent. Not for a first version (the client confirms that
 * one themselves) and not while their change request is open.
 */
export async function pushCopyNoConfirmation(
  clientId: string,
  draft: unknown,
  withEmail: boolean,
): Promise<{ ok: true; version: number; clientEmail: EmailResult | null } | { ok: false; error: string }> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const step = "email_copy" as const;
  const before = await loadSetupStep(access.supabase, clientId, step);
  if (!before.ok) return before;
  if (!before.row || before.row.version < 1) return { ok: false, error: "The first version needs the client's own confirmation: push it and ask them to confirm." };
  if (before.row.status === "changes_requested") return { ok: false, error: "The client asked for changes: push the new version and ask them to confirm it." };
  const email = normalizeDraft(clientId, step, draft);
  if (withEmail) {
    const emailProblem = clientEmailProblem(email.client_email);
    if (emailProblem) return { ok: false, error: emailProblem };
  }

  const pushed = await writePush(access.supabase, clientId, step, draft);
  if (!pushed.ok) return pushed;
  const after = await loadSetupStep(access.supabase, clientId, step);
  if (!after.ok) return after;
  const row = after.row;
  if (!row || row.version !== pushed.version) return { ok: false, error: "The email copy changed meanwhile. Refresh and try again." };
  const at = nowIso();
  const response = {
    decision: "confirmed" as const,
    note: withEmail ? "Updated by Rupert as agreed with you. No confirmation needed." : "Updated by Rupert as agreed with you. No confirmation needed; no email was sent.",
    item_notes: {},
    item_labels: {},
    version: row.version,
    at,
    by: "rupert" as const,
  };
  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      status: "confirmed",
      response,
      history: row.history.map((entry) => (entry.version === row.version ? { ...entry, response } : entry)),
      turn_since: at,
      completed_at: at,
      updated_at: at,
    })
    .eq("client_id", clientId)
    .eq("step", step)
    .eq("status", "with_client")
    .eq("version", row.version)
    .select("client_id");
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) return { ok: false, error: `Version ${row.version} is in the client's portal, but it could not be recorded as confirmed: it waits for the client. Refresh and check.` };

  const desk = await recordStepPublished(access.supabase, clientId, step, row.version);
  // As when the client confirms: a campaign built and not live yet is rebuilt from the new version.
  await rebuildAfterCopyConfirmed(access.supabase, clientId);

  let clientEmail: EmailResult | null = null;
  if (withEmail) {
    clientEmail = await sendStepEmail(
      access.supabase,
      clientId,
      step,
      { subject: email.client_email.subject.replace(/\s+/g, " ").trim(), body: email.client_email.body.trim(), note: email.client_email.note },
      { deskLink: desk?.portalLink },
    );
    if (clientEmail.ok) await recordEmailed(access.supabase, clientId, step, row.version);
  }
  revalidateSetup(clientId);
  return { ok: true, version: row.version, clientEmail };
}

/**
 * Apply Changes & Move to Matching, for the Outreach Narrative: when the
 * client asked for changes that only fine-tune it, Rupert makes them and
 * records the new version as confirmed, without a second round of
 * confirmation. The client's portal shows the updated narrative as
 * confirmed, and the investor list opens. The email is optional: when a
 * subject and body are given, it tells the client it's done.
 */
export async function applyNarrativeChanges(
  clientId: string,
  draft: unknown,
): Promise<
  | { ok: true; version: number; clientEmail: EmailResult | null }
  | { ok: false; error: string }
> {
  const access = await requireAdmin();
  if (!access.ok) return access;

  const loaded = await loadSetupStep(access.supabase, clientId, "framing");
  if (!loaded.ok) return loaded;
  const before = loaded.row;
  if (!before || before.status !== "changes_requested") {
    return { ok: false, error: "This is only for a narrative the client asked to change." };
  }
  const askedIn = before.version;

  const pushed = await writePush(access.supabase, clientId, "framing", draft);
  if (!pushed.ok) return pushed;

  const after = await loadSetupStep(access.supabase, clientId, "framing");
  if (!after.ok) return after;
  const row = after.row;
  if (!row || row.version !== pushed.version) {
    return { ok: false, error: "The narrative changed meanwhile. Refresh and try again." };
  }
  const at = nowIso();
  const response = {
    decision: "confirmed" as const,
    note: `Rupert made the changes you asked for in version ${askedIn}.`,
    item_notes: {},
    item_labels: {},
    version: row.version,
    at,
  };
  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      status: "confirmed",
      response,
      history: row.history.map((entry) =>
        entry.version === row.version ? { ...entry, response } : entry,
      ),
      turn_since: at,
      completed_at: at,
      updated_at: at,
    })
    .eq("client_id", clientId)
    .eq("step", "framing")
    .eq("status", "with_client")
    .eq("version", row.version)
    .select("client_id");
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return { ok: false, error: "The narrative changed meanwhile. Refresh and try again." };
  }

  await recordStepPublished(access.supabase, clientId, "framing", row.version);
  const desk = await recordNarrativeApplied(access.supabase, clientId, row.version, askedIn);

  const email = asClientEmail((draft as { client_email?: unknown } | null)?.client_email);
  let clientEmail: EmailResult | null = null;
  if (email.subject.trim() && email.body.trim()) {
    clientEmail = await sendStepEmail(
      access.supabase,
      clientId,
      "framing",
      {
        subject: email.subject.replace(/\s+/g, " ").trim(),
        body: email.body.trim(),
        note: email.note,
      },
      { deskLink: desk?.portalLink },
    );
    if (clientEmail.ok) await recordEmailed(access.supabase, clientId, "framing", row.version);
  }

  revalidateSetup(clientId);
  return { ok: true, version: row.version, clientEmail };
}

/**
 * The feedback card's two replies that also move the Outreach Narrative on,
 * when the client asked for changes and Rupert has made them:
 * - "client": the replies go out and the narrative is pushed as a new version
 *   for the client to confirm (their turn);
 * - "apply":  the replies go out and the new version is recorded as confirmed,
 *   without a second confirmation, and the investor list opens.
 * One email carries both the replies and what happened to the narrative; the
 * step's own drafted email is not sent. The narrative is pushed first: if
 * that fails, nothing is sent.
 */
export async function respondAndHandOver(
  clientId: string,
  edits: ReplyEdit[],
  mode: "client" | "apply",
): Promise<{ ok: true; version: number; sent: number; emailed: boolean } | { ok: false; error: string }> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (mode !== "client" && mode !== "apply") return { ok: false, error: "Unknown choice." };
  const step = "framing" as const;

  const client = await loadReplyClient(access.supabase, clientId);
  if (!client.ok) return client;
  const saved = await saveReplyEdits(access.supabase, clientId, step, client.firstName, Array.isArray(edits) ? edits : []);
  if (!saved.ok) return saved;
  const ready = await repliesToSend(clientId, step);
  if (!ready.ok) return ready;
  // The one email is how the client hears about the new version: no address, no push.
  if (!client.email) {
    return { ok: false, error: "The client has no email address on file. Add one, or use Respond and then Send to Client." };
  }
  // A confirmed narrative has nowhere for the client to answer.
  if (mode === "apply" && ready.rows.some((row) => row.status === "needs_input")) {
    return { ok: false, error: `A reply says "Need your input". Use Respond & Client's Turn, or change that reply, before applying.` };
  }

  const loaded = await loadSetupStep(access.supabase, clientId, step);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (!row || row.status !== "changes_requested") {
    return { ok: false, error: "This is only for a narrative the client asked to change. Use Respond." };
  }
  const narrative = asNarrative(row.draft ?? row.published);
  if (!narrative.statement) {
    return { ok: false, error: "This narrative was not built in the Company Brief. Use Respond, then push it from the step." };
  }
  const brief = await loadBrief(access.supabase, clientId);
  if (!brief.ok) return { ok: false, error: brief.error };
  const blocked = handoverBlocked({
    pointsConfirmed: Boolean(brief.value?.points.confirmed_at),
    narrativeFinalized: Boolean(narrative.finalized_at),
    feedbackConfirmed: Boolean(brief.value?.deck.confirmed_at),
    questionsConfirmed: Boolean(narrative.questions_confirmed_at),
    narrativeCurrent: !narrativeOutOfDate(brief.value?.points.confirmed_at, narrative.finalized_at),
  });
  if (blocked) return { ok: false, error: blocked };

  // The step's own email is not sent: the replies email says what happened.
  const draft = { ...((row.draft ?? row.published ?? {}) as Record<string, unknown>), client_email: { subject: "", body: "" } };
  const pushed = mode === "client" ? await pushSetupDocument(clientId, step, draft) : await applyNarrativeChanges(clientId, draft);
  if (!pushed.ok) return pushed;

  const sent = await publishReplies(access.supabase, clientId, step, client, ready.rows, {
    kind: mode === "client" ? "client" : "applied",
    version: pushed.version,
  });
  if (!sent.ok) {
    revalidateSetup(clientId);
    return {
      ok: false,
      error: `Version ${pushed.version} is in the client's portal${mode === "apply" ? " and confirmed" : ""}, but the replies did not all go out and no email was sent: ${sent.error} Check the feedback card, and tell the client about version ${pushed.version} yourself.`,
    };
  }
  if (sent.emailed) await recordEmailed(access.supabase, clientId, step, pushed.version);

  revalidateSetup(clientId);
  revalidatePath(VIEWER_COMMENT_STEP_PATH[step]);
  return { ok: true, version: pushed.version, sent: sent.sent, emailed: sent.emailed };
}

/** Marks a version as emailed. Best effort: the email is already out. */
async function recordEmailed(
  supabase: ServiceClient,
  clientId: string,
  step: SetupDocumentStep,
  version: number,
) {
  const loaded = await loadState(supabase, clientId);
  if (!loaded.ok) return;
  const row = loaded.rows.find((item) => item.step === step);
  if (!row || row.version !== version) return;
  const at = nowIso();
  const { error } = await supabase
    .from("setup_steps")
    .update({
      history: row.history.map((entry) =>
        entry.version === version ? { ...entry, emailed_at: at } : entry,
      ),
    })
    .eq("client_id", clientId)
    .eq("step", step)
    .eq("version", version);
  if (error) console.error(`Setup email not recorded: ${error.message}`);
}

/**
 * Drafts the email for the next send from the draft as it stands (unsaved
 * edits included): written by Claude from Rupert's edited content and the
 * company information, or filled from Forms → Emails when Claude is not set up.
 */
export async function draftSetupEmail(
  clientId: string,
  step: SetupDocumentStep,
  draft: unknown,
  /** Email Copy only. "fyi": the client already agreed; the email is an update, not a request to confirm. */
  mode: "confirm" | "fyi" = "confirm",
): Promise<StepEmailResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!isSetupDocumentStep(step)) return { ok: false, error: "Unknown step." };

  const state = await loadState(access.supabase, clientId);
  if (!state.ok) return state;
  const row = state.rows.find((item) => item.step === step) ?? null;
  const version = (row?.version ?? 0) + 1;

  if (step === "investor_list") draft = await withPushedSummaries(access.supabase, clientId, draft);
  // The new matching's summaries are written up by Claude (below); lists from the older tools use the fixed letter.
  const withSummaries = step === "investor_list" && Boolean(asInvestorListDraft(draft).summaries);
  if (step === "investor_list" && !(withSummaries && isClaudeConfigured())) {
    const rendered = await renderInvestorListLetter(access.supabase, clientId, asInvestorListDraft(draft));
    if (!rendered.ok) return rendered;
    return {
      ok: true,
      email: rendered.email,
      pausedNote: rendered.paused ? STEP_EMAIL_PAUSED_NOTE : null,
    };
  }

  if (!isClaudeConfigured()) {
    const rendered = await renderStepEmail(access.supabase, clientId, step, version);
    if (!rendered.ok) return rendered;
    return {
      ok: true,
      email: rendered.email,
      pausedNote: rendered.paused ? STEP_EMAIL_PAUSED_NOTE : null,
    };
  }

  const drafted =
    step === "framing"
      ? await draftNarrativeEmail(access.supabase, clientId, cleanNarrative(clientId, draft), version)
      : step === "email_copy"
        ? await draftEmailCopyEmail(access.supabase, clientId, asEmailCopy(draft), version, null, mode === "fyi" ? "fyi" : "confirm")
        : await draftInvestorListEmail(access.supabase, clientId, asInvestorListDraft(draft), version);
  if (!drafted.ok) return drafted;

  const composed = await composeAiEmail(access.supabase, clientId, step, drafted.value, { fyi: step === "email_copy" && mode === "fyi" });
  if (!composed.ok) return composed;
  return {
    ok: true,
    email: composed.email,
    pausedNote: composed.paused ? STEP_EMAIL_PAUSED_NOTE : null,
  };
}

// ---------------------------------------------------------------------------
// The client's questions

/**
 * Answers a client's question (they are emailed the answer) or, with an
 * empty answer, marks it resolved without one. The turn does not change:
 * the client can still confirm.
 */
export async function settleSetupQuestion(
  clientId: string,
  step: SetupDocumentStep,
  questionId: string,
  answer: string,
): Promise<AdminPublishResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!isSetupDocumentStep(step)) return { ok: false, error: "Unknown step." };
  const text = String(answer ?? "").trim();
  if (text.length > NOTE_MAX) {
    return { ok: false, error: `Keep the answer under ${NOTE_MAX} characters.` };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const loaded = await loadSetupStep(access.supabase, clientId, step);
    if (!loaded.ok) return loaded;
    const row = loaded.row;
    if (!row) return { ok: false, error: "This step has no questions." };
    const asked = questionsOf(row).find((item) => item.id === questionId);
    const next = settleQuestion(questionsOf(row), String(questionId), text, nowIso());
    if (!asked || !next) return { ok: false, error: "That question is no longer here. Refresh the page." };
    const saved = await saveQuestions(access.supabase, row, next);
    if (!saved.ok) return saved;
    if (!saved.saved) continue;

    const desk = await recordQuestionSettled(access.supabase, clientId, String(questionId), text);
    const clientEmail: EmailResult = text
      ? await sendQuestionAnswerEmail(access.supabase, clientId, step, {
          question: asked.question,
          answer: text,
          deskLink: desk?.portalLink,
        })
      : { ok: false, reason: "Resolved without an answer: no email sent." };
    revalidateSetup(clientId);
    return { ok: true, clientEmail };
  }
  return { ok: false, error: "The step changed meanwhile. Refresh and try again." };
}

/**
 * Log client feedback: what the client said outside the portal (an email, a
 * call), with the AI's summary, kept for the client (What Rupert Knows) and
 * used by drafting and the Step 3 search. About a step the client has open, it
 * also joins that step's thread (same id), to be answered there. Emails nobody.
 */
export async function logClientFeedback(
  clientId: string,
  input: { text: string; channel: string; on: string; about: string },
): Promise<AdminSetupResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const text = String(input?.text ?? "").trim();
  if (!text) return { ok: false, error: "Paste or summarize what they said first." };
  if (text.length > FEEDBACK_MAX) return { ok: false, error: `Keep it under ${FEEDBACK_MAX.toLocaleString("en-US")} characters (summarize the rest).` };
  const channel = FEEDBACK_CHANNELS.includes(input?.channel as FeedbackChannel) ? (input.channel as FeedbackChannel) : null;
  if (!channel) return { ok: false, error: "Pick how they sent it." };
  const on = String(input?.on ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(new Date(on).getTime())) return { ok: false, error: "Pick the date." };
  const about = (FEEDBACK_ABOUT as readonly string[]).includes(input?.about) ? (input.about as FeedbackAbout) : "general";

  // The AI's summary, which drafting uses; the original is kept. Without Claude (or on a failure) it is logged without one.
  const summarized = isClaudeConfigured()
    ? await summarizeClientFeedback(access.supabase, clientId, about === "general" ? "the client's raise in general" : STEP_LABEL[about], text)
    : null;
  const summary = summarized?.ok ? summarized.value : null;
  const id = crypto.randomUUID();
  const saved = await insertClientFeedback(access.supabase, clientId, { id, about, channel, on, original: text, summary, by: access.email });
  if (!saved.ok) return saved;
  // Also on the client's Desk, with its real date. Same id as the thread's, so answering it there closes it here.
  await recordLoggedFeedback(access.supabase, clientId, { id, step: about, channel, on, text, by: access.email });

  // About a step the client has: also in its thread, to answer there.
  if (about !== "general") {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const loaded = await loadSetupStep(access.supabase, clientId, about);
      if (!loaded.ok || !loaded.row || loaded.row.version < 1) break;
      const added = addQuestion(questionsOf(loaded.row), {
        id,
        question: text.slice(0, QUESTION_MAX),
        at: nowIso(),
        version: loaded.row.version,
        via: { channel, on, ...(access.email ? { by: access.email } : {}) },
        ...(summary ? { summary } : {}),
      });
      if (!added.ok) break;
      const put = await saveQuestions(access.supabase, loaded.row, added.questions);
      if (!put.ok || put.saved) break;
    }
  }
  revalidateSetup(clientId);
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

const STEP_LABEL: Record<SetupDocumentStep, string> = {
  framing: "the outreach narrative",
  investor_list: "the investor matching",
  email_copy: "the outreach email copy",
};

/** Rupert's edit of a feedback's summary (the original never changes), wherever it shows. */
export async function saveFeedbackSummary(clientId: string, feedbackId: string, summary: string): Promise<AdminSetupResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const value = String(summary ?? "").trim();
  if (value.length > NOTE_MAX) return { ok: false, error: `Keep it under ${NOTE_MAX} characters.` };
  const updated = await updateFeedbackSummary(access.supabase, clientId, String(feedbackId), value);
  if (!updated.ok) return updated;
  await syncThread(access.supabase, clientId, String(feedbackId), (q) => {
    const rest = { ...q };
    delete rest.summary;
    return value ? { ...rest, summary: value } : rest;
  });
  revalidateSetup(clientId);
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

/** Removes feedback logged by mistake (and, if still unanswered, from the step's thread). */
export async function removeClientFeedback(clientId: string, feedbackId: string): Promise<AdminSetupResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const done = await deleteClientFeedback(access.supabase, clientId, String(feedbackId));
  if (!done.ok) return done;
  await syncThread(access.supabase, clientId, String(feedbackId), (q) => (q.answered_at ? q : null));
  await recordLoggedFeedbackRemoved(access.supabase, clientId, String(feedbackId));
  revalidateSetup(clientId);
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

/** Applies a change to the thread item with this id, in whichever step holds it (null removes it). Best effort. */
async function syncThread(supabase: ServiceClient, clientId: string, id: string, change: (q: SetupQuestion) => SetupQuestion | null) {
  for (const step of ["framing", "investor_list", "email_copy"] as SetupDocumentStep[]) {
    const loaded = await loadSetupStep(supabase, clientId, step);
    if (!loaded.ok || !loaded.row) continue;
    const questions = questionsOf(loaded.row);
    if (!questions.some((q) => q.id === id)) continue;
    const next = questions.map((q) => (q.id === id ? change(q) : q)).filter((q): q is SetupQuestion => q !== null);
    await saveQuestions(supabase, loaded.row, next);
  }
}

// ---------------------------------------------------------------------------
// Outreach Narrative: internal update after the client confirmed

/**
 * Saves Rupert's update to a narrative the client already confirmed, without
 * asking them to confirm again and without emailing them. The email copy is
 * written from it; the client's page keeps the version they confirmed.
 */
export async function saveNarrativeInternalUpdate(
  clientId: string,
  draft: unknown,
): Promise<{ ok: true; at: string } | { ok: false; error: string }> {
  const access = await requireAdmin();
  if (!access.ok) return access;

  const loaded = await loadSetupStep(access.supabase, clientId, "framing");
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (!row || row.status !== "confirmed") {
    return { ok: false, error: "Only a narrative the client confirmed can be updated internally. Push it instead." };
  }
  const narrative = cleanNarrative(clientId, draft);
  const problem = narrativeProblem(narrative);
  if (problem) return { ok: false, error: problem };

  const at = nowIso();
  // The email saved with the draft is kept as it was.
  const stored = row.draft && typeof row.draft === "object" ? (row.draft as Record<string, unknown>) : {};
  const { client_email: _unused, ...content } = narrative;
  void _unused;
  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      draft: {
        ...content,
        client_email: asClientEmail(stored.client_email),
        internal_update: { at, narrative: narrativeForClient(content) },
      },
      updated_at: at,
    })
    .eq("client_id", clientId)
    .eq("step", "framing")
    .eq("status", "confirmed")
    .eq("version", row.version)
    .select("client_id");
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return { ok: false, error: "The narrative changed meanwhile. Refresh and try again." };
  }

  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true, at };
}

// ---------------------------------------------------------------------------
// Materials

/**
 * Sends the materials back to the client (for example a deck is missing).
 * Only before the outreach narrative has been pushed.
 */
export async function reopenMaterials(
  clientId: string,
  note: string,
): Promise<AdminPublishResult> {
  const access = await requireAdmin();
  if (!access.ok) return access;

  const message = String(note ?? "").trim();
  if (!message) {
    return { ok: false, error: "Tell the client what you need from them." };
  }

  const state = await loadState(access.supabase, clientId);
  if (!state.ok) return state;
  const row = state.rows.find((item) => item.step === "materials");
  if (!row || row.status !== "submitted") {
    return { ok: false, error: "The materials are not submitted yet." };
  }
  if (state.rows.some((item) => item.step === "framing" && item.version > 0)) {
    return {
      ok: false,
      error:
        "The outreach narrative is already with the client. Ask for extra materials by email instead.",
    };
  }

  const at = nowIso();
  const history = row.history.map((entry) =>
    entry.version === row.version
      ? {
          ...entry,
          response: {
            decision: "changes_requested" as const,
            note: message.slice(0, 4000),
            item_notes: {},
            item_labels: {},
            version: row.version,
            at,
          },
        }
      : entry,
  );

  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      status: "draft",
      draft: asMaterials(row.published ?? row.draft),
      history,
      turn_since: at,
      completed_at: null,
      updated_at: at,
    })
    .eq("client_id", clientId)
    .eq("step", "materials")
    .eq("status", "submitted")
    .select("client_id");

  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return { ok: false, error: "The materials changed meanwhile. Refresh and try again." };
  }

  const desk = await recordMaterialsReopened(access.supabase, clientId, message);
  const clientEmail = await notifyClient(
    access.supabase,
    clientId,
    "materials_reopened",
    { note: message, portalLink: desk?.portalLink },
  );

  revalidateSetup(clientId);
  return { ok: true, clientEmail };
}

/** Runs the reminder check now (the cron runs the same thing on schedule). */
export async function runRemindersNow(): Promise<
  | { ok: true; checked: number; ready: string[]; stalled: string[]; errors: string[] }
  | { ok: false; error: string }
> {
  const access = await requireAdmin();
  if (!access.ok) return access;

  const { runClientReminders } = await import("@/lib/reminders");
  const run = await runClientReminders(access.supabase);
  revalidatePath("/admin/notifications");
  revalidatePath("/admin/nudge");
  return {
    ok: true,
    checked: run.checked,
    ready: run.ready.map(
      (entry) => `${entry.client}: ${entry.turns.join("; ")}`,
    ),
    stalled: run.stalled.map(
      (entry) => `${entry.client}: ${entry.turns.join("; ")}`,
    ),
    errors: run.errors,
  };
}
