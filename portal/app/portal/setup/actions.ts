"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { randomUUID } from "crypto";
import { loadMaterialFields } from "@/lib/material-fields-server";
import {
  labelledAnswers,
  materialFieldProblems,
  type MaterialField,
} from "@/lib/material-fields";
import { advanceStage } from "@/lib/kickoff";
import { attachMaterialFile, safeFileName } from "@/lib/materials-server";
import { clientFailure } from "@/lib/demo";
import { notifyAdmin, notifyAdminOnce } from "@/lib/notify";
import {
  recordMaterialFile,
  recordMaterialsSubmitted,
  recordStepFeedbackAdded,
  recordStepQuestion,
  recordStepResponse,
} from "@/lib/desk-hooks";
import { requirePortalService, type PortalAccess } from "@/lib/portal-access";
import {
  MATERIALS_BUCKET,
  MATERIAL_EXTENSIONS,
  MATERIAL_MAX_BYTES,
  MATERIAL_MAX_FILES,
  MATERIALS_FEEDBACK_NOTE_KEY,
  NOTE_MAX,
  QUESTION_MAX,
  RESPONSE_NOTE_MAX,
  addQuestion,
  questionsOf,
  asEmailCopy,
  asFeedbackPublished,
  asInvestorList,
  asMaterials,
  fitTiersFor,
  investorFlagsFrom,
  type InvestorFundFlag,
  fileExtension,
  formatBytes,
  isSetupComplete,
  isSharedWithClient,
  type MaterialFile,
  type MaterialsPayload,
  type SetupDecision,
  type SetupResponse,
  type SetupStepState,
} from "@/lib/setup";
import { commitFundFlag, type FlagPatch } from "@/lib/investor-flags";
import { rebuildAfterCopyConfirmed, setWarmIntro } from "@/lib/outreach/campaign-server";
import { markRepliesRead } from "@/lib/outreach/replies-server";
import { connectInboxWithAppPassword, launchProgressDetails, loadLiveState, pollInboxConnect, requestLaunch, sendTest, setInboxWarmup, startInboxConnect } from "@/lib/outreach/live-server";
import { confirmGoLiveStep } from "@/lib/outreach/go-live-step-server";
import { kickPresend } from "@/lib/outreach/presend-kick";
import { answerFounderQuestion } from "@/lib/brief-server";
import { notifyAdmin as notifyGoLive } from "@/lib/notify";
import { inboxConnectedLines } from "@/lib/outreach/inbox-connect";
import { BUCKET_LABEL, asSourceBucket } from "@/lib/outreach/source-copy";
import {
  loadSetupStep,
  loadSetupSteps,
  nowIso,
  saveQuestions,
  setupTableError,
} from "@/lib/setup-server";

export type SetupActionResult = { ok: true } | { ok: false; error: string };

const TEXT_MAX = 20000;

function revalidateSetup(clientId: string) {
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/setup", "layout");
  revalidatePath("/portal/materials");
  revalidatePath("/portal/onboarding");
  revalidatePath("/admin", "layout");
  revalidatePath(`/admin/clients/${clientId}`);
}

/** The client's row, if Setup is open to them. */
async function loadSetupClient({ user, supabase }: PortalAccess) {
  const { data, error } = await supabase
    .from("clients")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (error) return { ok: false as const, error: error.message };
  if (!data) return { ok: false as const, error: "Client record not found." };
  const client = data as Record<string, unknown>;
  if (!client.intake_completed_at) {
    return {
      ok: false as const,
      error: "Setup opens once your intake is complete.",
    };
  }
  return { ok: true as const, client };
}

/** Loads the materials row, creating an empty draft the first time. */
async function loadMaterials(access: PortalAccess) {
  const loaded = await loadSetupStep(access.supabase, access.user.id, "materials");
  if (!loaded.ok) return loaded;
  if (loaded.row) return { ok: true as const, row: loaded.row };

  const { error } = await access.supabase.from("setup_steps").insert({
    client_id: access.user.id,
    step: "materials",
    status: "draft",
    draft: { files: [], fields: {} },
  });
  if (error && error.code !== "23505") {
    return { ok: false as const, error: setupTableError(error.message, error.code) };
  }
  const again = await loadSetupStep(access.supabase, access.user.id, "materials");
  if (!again.ok) return again;
  if (!again.row) return { ok: false as const, error: "Unable to start company materials." };
  return { ok: true as const, row: again.row };
}

/** The materials row, open for adding files (also after they are submitted). */
async function openMaterialsForFiles() {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const opened = await loadSetupClient(access);
  if (!opened.ok) return opened;
  const loaded = await loadMaterials(access);
  if (!loaded.ok) return loaded;
  return { ok: true as const, access, row: loaded.row };
}

async function openMaterialsDraft() {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const opened = await loadSetupClient(access);
  if (!opened.ok) return opened;
  const loaded = await loadMaterials(access);
  if (!loaded.ok) return loaded;
  if (loaded.row.status === "submitted") {
    return {
      ok: false as const,
      error: "Your materials are submitted. Rupert will reopen them if he needs more.",
    };
  }
  return { ok: true as const, access, row: loaded.row };
}

async function saveDraft(
  access: PortalAccess,
  row: SetupStepState,
  draft: MaterialsPayload,
) {
  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({ draft, updated_at: nowIso() })
    .eq("client_id", access.user.id)
    .eq("step", "materials")
    .eq("status", "draft")
    .eq("updated_at", row.updated_at)
    .select("client_id");

  if (error) return { ok: false as const, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return {
      ok: false as const,
      error: "Your materials changed in another window. Refresh and try again.",
    };
  }
  return { ok: true as const };
}

/**
 * Step 1 of an upload: checks the file and returns a one-time signed URL the
 * browser uploads to directly (large decks never pass through our server).
 */
export async function createMaterialUpload(file: {
  name: string;
  size: number;
}): Promise<
  { ok: true; path: string; token: string } | { ok: false; error: string }
> {
  const opened = await openMaterialsForFiles();
  if (!opened.ok) return opened;

  const name = String(file?.name ?? "").trim();
  const size = Number(file?.size) || 0;
  const extension = fileExtension(name);
  if (!name) return { ok: false, error: "The file has no name." };
  if (!MATERIAL_EXTENSIONS.includes(extension)) {
    return {
      ok: false,
      error: `${name}: this file type is not supported. Use PDF, PowerPoint, Keynote, Word, Excel, CSV, text or images.`,
    };
  }
  if (size <= 0) return { ok: false, error: `${name} is empty.` };
  if (size > MATERIAL_MAX_BYTES) {
    return {
      ok: false,
      error: `${name} is ${formatBytes(size)}. The limit is ${formatBytes(MATERIAL_MAX_BYTES)} per file.`,
    };
  }
  const current = asMaterials(
    opened.row.status === "submitted" ? opened.row.published : opened.row.draft,
  );
  if (current.files.length >= MATERIAL_MAX_FILES) {
    return {
      ok: false,
      error: `You can upload up to ${MATERIAL_MAX_FILES} files. Remove one to add another.`,
    };
  }

  const path = `${opened.access.user.id}/${randomUUID()}/${safeFileName(name)}`;
  const { data, error } = await opened.access.supabase.storage
    .from(MATERIALS_BUCKET)
    .createSignedUploadUrl(path);

  if (error || !data) {
    return {
      ok: false,
      error: `Upload could not start: ${error?.message ?? "unknown error"}. If this keeps happening, use Book a call.`,
    };
  }
  return { ok: true, path: data.path, token: data.token };
}

/**
 * Step 2 of an upload: records the uploaded file. Before the materials are
 * submitted it goes on the draft; after, it is added to what Rupert has and
 * he is notified in the app.
 */
export async function registerMaterialFile(file: {
  path: string;
  name: string;
  size: number;
  type: string;
}): Promise<{ ok: true; file: MaterialFile } | { ok: false; error: string }> {
  const opened = await openMaterialsForFiles();
  if (!opened.ok) return opened;
  const { access } = opened;

  const path = String(file?.path ?? "");
  if (!path.startsWith(`${access.user.id}/`) || path.includes("..")) {
    return { ok: false, error: "That upload does not belong to you." };
  }

  const attached = await attachMaterialFile(access.supabase, access.user.id, {
    path,
    name: String(file?.name ?? "file"),
    size: Number(file?.size) || 0,
    type: String(file?.type ?? ""),
  });
  if (!attached.ok) return attached;
  if (attached.late) {
    const desk = await recordMaterialFile(access.supabase, access.user.id, attached.file, "client");
    await notifyAdminOnce(access.supabase, access.user.id, "materials_added", {
      email: true,
      details: `Files:\n- ${attached.file.name} (${formatBytes(attached.file.size)})`,
      link: desk?.adminLink,
    });
  }

  revalidateSetup(access.user.id);
  return { ok: true, file: attached.file };
}

export async function removeMaterialFile(path: string): Promise<SetupActionResult> {
  const opened = await openMaterialsDraft();
  if (!opened.ok) return opened;
  const { access, row } = opened;

  const draft = asMaterials(row.draft);
  if (!draft.files.some((item) => item.path === path)) {
    return { ok: false, error: "That file is no longer attached." };
  }

  const saved = await saveDraft(access, row, {
    ...draft,
    files: draft.files.filter((item) => item.path !== path),
  });
  if (!saved.ok) return saved;

  // Best effort: a leftover file in private storage is harmless.
  await access.supabase.storage.from(MATERIALS_BUCKET).remove([path]);

  revalidateSetup(access.user.id);
  return { ok: true };
}

/**
 * Merges the client's answers into the draft. Only fields that exist in
 * Forms → Company Materials are taken; answers to fields removed since are
 * kept as they were.
 */
function mergeFields(
  fields: MaterialField[],
  current: Record<string, string>,
  input: unknown,
) {
  const values =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const merged = { ...current };
  for (const field of fields) {
    if (values[field.id] !== undefined) {
      merged[field.id] = String(values[field.id] ?? "").trim().slice(0, TEXT_MAX);
    }
  }
  return merged;
}

export async function saveMaterialsFields(
  input: Record<string, string>,
): Promise<SetupActionResult> {
  const opened = await openMaterialsDraft();
  if (!opened.ok) return opened;
  const { access, row } = opened;

  const fields = await loadMaterialFields(access.supabase);
  const draft = asMaterials(row.draft);
  const saved = await saveDraft(access, row, {
    ...draft,
    fields: mergeFields(fields, draft.fields, input),
  });
  if (!saved.ok) return saved;

  revalidateSetup(access.user.id);
  return { ok: true };
}

/** Submits the materials: the turn passes to Rupert. */
export async function submitMaterials(
  input: Record<string, string>,
): Promise<SetupActionResult> {
  const opened = await openMaterialsDraft();
  if (!opened.ok) return opened;
  const { access, row } = opened;

  const fields = await loadMaterialFields(access.supabase);
  const draft = asMaterials(row.draft);
  const payload: MaterialsPayload = {
    ...draft,
    fields: mergeFields(fields, draft.fields, input),
  };

  const problems = materialFieldProblems(fields, payload.fields);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  const answers = labelledAnswers(fields, payload.fields);
  if (payload.files.length === 0 && answers.length === 0) {
    return {
      ok: false,
      error: "Upload your pitch deck or tell us about the company before submitting.",
    };
  }

  const at = nowIso();
  const version = row.version + 1;
  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      status: "submitted",
      draft: payload,
      published: payload,
      version,
      published_at: at,
      history: [...row.history, { version, published_at: at, response: null }],
      turn_since: at,
      completed_at: at,
      updated_at: at,
    })
    .eq("client_id", access.user.id)
    .eq("step", "materials")
    .eq("status", "draft")
    .eq("version", row.version)
    .select("client_id");

  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return { ok: false, error: "Already submitted. Refresh to see the latest." };
  }

  const details = [
    payload.files.length > 0
      ? `Files:\n${payload.files.map((file) => `- ${file.name} (${formatBytes(file.size)})`).join("\n")}`
      : "No files uploaded.",
    ...answers.map((answer) => `${answer.label}:\n${excerpt(answer.value)}`),
  ]
    .filter(Boolean)
    .join("\n\n");

  await advanceStage(access.supabase, access.user.id, ["nda", "intake"], "setup");
  const desk = await recordMaterialsSubmitted(access.supabase, access.user.id, version, payload.files, details);
  await notifyAdmin(access.supabase, access.user.id, "materials_submitted", {
    email: true,
    details,
    link: desk?.adminLink,
  });

  revalidateSetup(access.user.id);
  return { ok: true };
}

function excerpt(value: string, max = 1200) {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// ---------------------------------------------------------------------------
// Reviews: the narrative, the investor list, the email copy

type ReviewStep = "framing" | "investor_list" | "email_copy";

const REVIEW_STEPS = new Set<ReviewStep>(["framing", "investor_list", "email_copy"]);

function itemLabel(
  step: ReviewStep,
  row: SetupStepState,
): (key: string) => string {
  if (step === "investor_list") {
    const rows = asInvestorList(row.published).rows;
    return (key) => rows.find((item) => item.id === key)?.fund_name ?? key;
  }
  if (step === "email_copy") {
    const copy = asEmailCopy(row.published);
    if (copy.copy_version === 3) {
      // Group keys are "source:competitor", "source:market".
      return (key) => {
        const bucket = asSourceBucket(key.split(":")[1]);
        return key.startsWith("source:") && bucket ? BUCKET_LABEL[bucket] : key;
      };
    }
    if (copy.copy_version === 2) {
      // Group keys are "core:VC", "others:Angel group".
      return (key) => {
        const [section, type] = key.split(":");
        if ((section === "core" || section === "others") && type) {
          return `${section === "core" ? "Core" : "Sphere, Tier 3 and Tier 4"} · ${type}`;
        }
        return key;
      };
    }
    const tiers = fitTiersFor(copy.tier_scheme);
    return (key) => tiers.find((tier) => `tier_${tier.tier}` === key)?.label ?? key;
  }
  // The narrative takes one comment beside it: on the Company Materials Feedback.
  return (key) => (key === MATERIALS_FEEDBACK_NOTE_KEY ? "Company Materials Feedback" : key);
}

/** How the item notes are introduced in Rupert's notification. */
const ITEM_NOTES_HEADING: Record<ReviewStep, string> = {
  framing: "On the feedback",
  investor_list: "On specific funds",
  email_copy: "By group",
};

export async function respondToSetupStep(input: {
  step: string;
  version: number;
  decision: SetupDecision;
  note: string;
  itemNotes?: Record<string, string>;
}): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const opened = await loadSetupClient(access);
  if (!opened.ok) return opened;

  const step = input?.step as ReviewStep;
  if (!REVIEW_STEPS.has(step)) return { ok: false, error: "Unknown step." };
  if (input.decision !== "confirmed" && input.decision !== "changes_requested") {
    return { ok: false, error: "Choose confirm or request changes." };
  }
  const loaded = await loadSetupStep(access.supabase, access.user.id, step);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (!row || row.status !== "with_client") {
    return { ok: false, error: "There is nothing waiting for your review here." };
  }
  if (Number(input.version) !== row.version) {
    return {
      ok: false,
      error: "Rupert has updated this since you opened it. Refresh to see the latest.",
    };
  }

  const note = String(input.note ?? "").trim().slice(0, NOTE_MAX);
  // Only notes on items that exist in this version (funds or tiers) are kept.
  const label = itemLabel(step, row);
  const itemNotes: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.itemNotes ?? {})) {
    const text = String(value ?? "").trim().slice(0, NOTE_MAX);
    if (text && label(key) !== key) itemNotes[key] = text;
  }
  // A comment on the feedback alone doesn't ask for narrative changes.
  const changeNotes = Object.keys(itemNotes).filter((key) => key !== MATERIALS_FEEDBACK_NOTE_KEY);
  if (input.decision === "changes_requested" && !note && changeNotes.length === 0) {
    return {
      ok: false,
      error:
        step === "framing"
          ? "Tell Rupert what to change in the narrative, in the comment box."
          : "Tell Rupert what to change or what you'd like to ask.",
    };
  }

  const itemLabels: Record<string, string> = {};
  for (const key of Object.keys(itemNotes)) itemLabels[key] = label(key);

  const at = nowIso();
  const response: SetupResponse = {
    decision: input.decision,
    note,
    item_notes: itemNotes,
    item_labels: itemLabels,
    version: row.version,
    at,
  };
  const history = row.history.map((entry) =>
    entry.version === row.version ? { ...entry, response } : entry,
  );
  const confirmed = input.decision === "confirmed";

  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      status: confirmed ? "confirmed" : "changes_requested",
      response,
      history,
      turn_since: at,
      completed_at: confirmed ? at : null,
      updated_at: at,
    })
    .eq("client_id", access.user.id)
    .eq("step", step)
    .eq("status", "with_client")
    .eq("version", row.version)
    .select("client_id");

  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return { ok: false, error: "This was already answered. Refresh to see the latest." };
  }

  const notesText = Object.entries(itemNotes)
    .map(([key, value]) => `- ${label(key)}: ${value}`)
    .join("\n");

  // Setup complete? Then say so in the admin email.
  const all = await loadSetupSteps(access.supabase, [access.user.id]);
  const complete = isSetupComplete({
    stage: String(opened.client.stage ?? ""),
    intake_completed_at: String(opened.client.intake_completed_at ?? ""),
    setup_steps: all.get(access.user.id) ?? [],
  });

  const details = [
    note ? `Their note:\n${note}` : confirmed ? "No note." : "",
    notesText ? `${ITEM_NOTES_HEADING[step]}:\n${notesText}` : "",
    complete
      ? "Setup is complete: every step is confirmed. Next: issue the first monthly invoice."
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  // A new copy version confirmed after the campaign was built: rebuild it now, not on the admin's turn.
  if (confirmed && step === "email_copy") await rebuildAfterCopyConfirmed(access.supabase, access.user.id);

  const desk = await recordStepResponse(access.supabase, access.user.id, step, response);
  await notifyAdmin(
    access.supabase,
    access.user.id,
    `${step}_${confirmed ? "confirmed" : "changes_requested"}`,
    { email: true, details, link: desk?.adminLink },
  );

  revalidateSetup(access.user.id);
  return { ok: true };
}

/**
 * More feedback on the email copy while Rupert is working on the client's
 * request. It is added to what they sent (the note, and each group's note);
 * the turn stays Rupert's and he is notified.
 */
export async function addSetupFeedback(input: {
  version: number;
  note: string;
  itemNotes?: Record<string, string>;
}): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const opened = await loadSetupClient(access);
  if (!opened.ok) return opened;

  const step: ReviewStep = "email_copy";
  const note = String(input.note ?? "").trim().slice(0, NOTE_MAX);

  // One retry when another write landed between the read and the save.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const loaded = await loadSetupStep(access.supabase, access.user.id, step);
    if (!loaded.ok) return loaded;
    const row = loaded.row;
    if (row?.status === "with_client") {
      return { ok: false, error: "Rupert has sent a new version. Refresh to see it; your feedback can go on that one." };
    }
    const sent = row?.response;
    if (!row || row.status !== "changes_requested" || !sent || sent.version !== row.version) {
      return { ok: false, error: "There is nothing open for feedback here." };
    }
    if (Number(input.version) !== row.version) {
      return { ok: false, error: "Rupert has updated this since you opened it. Refresh to see the latest." };
    }

    const label = itemLabel(step, row);
    const added: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.itemNotes ?? {})) {
      const text = String(value ?? "").trim().slice(0, NOTE_MAX);
      if (text && label(key) !== key) added[key] = text;
    }
    if (!note && Object.keys(added).length === 0) {
      return { ok: false, error: "Write your feedback first." };
    }

    const itemNotes = { ...sent.item_notes };
    const itemLabels = { ...sent.item_labels };
    for (const [key, text] of Object.entries(added)) {
      itemNotes[key] = [itemNotes[key], text].filter(Boolean).join("\n");
      itemLabels[key] = label(key);
    }
    const fullNote = [sent.note, note].filter(Boolean).join("\n\n");
    if ([fullNote, ...Object.values(itemNotes)].some((text) => text.length > RESPONSE_NOTE_MAX)) {
      return { ok: false, error: "That's more than fits in one round. Use Book a call, or wait for Rupert's next version." };
    }

    const at = nowIso();
    const response: SetupResponse = { ...sent, note: fullNote, item_notes: itemNotes, item_labels: itemLabels };
    const history = row.history.map((entry) =>
      entry.version === row.version ? { ...entry, response } : entry,
    );
    const { data, error } = await access.supabase
      .from("setup_steps")
      .update({ response, history, updated_at: at })
      .eq("client_id", access.user.id)
      .eq("step", step)
      .eq("status", "changes_requested")
      .eq("version", row.version)
      .eq("updated_at", row.updated_at)
      .select("client_id");

    if (error) return { ok: false, error: setupTableError(error.message, error.code) };
    if (!data || data.length === 0) continue;

    const notesText = Object.entries(added)
      .map(([key, value]) => `${label(key)}:\n${value}`)
      .join("\n\n");
    const details = [
      "More feedback, added to what they already sent on this version.",
      note ? `Their note:\n${note}` : "",
      notesText,
    ]
      .filter(Boolean)
      .join("\n\n");
    const desk = await recordStepFeedbackAdded(
      access.supabase,
      access.user.id,
      step,
      row.version,
      [note, notesText].filter(Boolean).join("\n\n"),
    );
    await notifyAdmin(access.supabase, access.user.id, "email_copy_changes_requested", {
      email: true,
      details,
      link: desk?.adminLink,
    });

    revalidateSetup(access.user.id);
    return { ok: true };
  }
  return { ok: false, error: "Your feedback could not be saved. Please try again." };
}

const QUESTION_HEADING: Record<ReviewStep, string> = {
  framing: "the outreach narrative",
  investor_list: "the investor list",
  email_copy: "the email copy",
};

/**
 * The client asks Rupert a question on a review step. It never changes the
 * turn: they can still confirm. Rupert is notified in-app and by email.
 */
export async function askSetupQuestion(input: {
  step: string;
  version: number;
  question: string;
}): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const opened = await loadSetupClient(access);
  if (!opened.ok) return opened;

  const step = input?.step as ReviewStep;
  if (!REVIEW_STEPS.has(step)) return { ok: false, error: "Unknown step." };
  const text = String(input.question ?? "").trim();
  if (!text) return { ok: false, error: "Write your question first." };
  if (text.length > QUESTION_MAX) {
    return { ok: false, error: `Please keep your question under ${QUESTION_MAX} characters.` };
  }

  // One retry when another write landed between the read and the save.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const loaded = await loadSetupStep(access.supabase, access.user.id, step);
    if (!loaded.ok) return loaded;
    const row = loaded.row;
    if (!row || row.status !== "with_client") {
      return { ok: false, error: "There is nothing waiting for your review here." };
    }
    if (Number(input.version) !== row.version) {
      return { ok: false, error: "Rupert has updated this since you opened it. Refresh to see the latest." };
    }
    const questionId = randomUUID();
    const added = addQuestion(questionsOf(row), {
      id: questionId,
      question: text,
      at: nowIso(),
      version: row.version,
    });
    if (!added.ok) return added;
    const saved = await saveQuestions(access.supabase, row, added.questions);
    if (!saved.ok) return saved;
    if (!saved.saved) continue;

    const desk = await recordStepQuestion(access.supabase, access.user.id, step, questionId, text);
    await notifyAdmin(access.supabase, access.user.id, `${step}_question`, {
      email: true,
      details: `Their question on ${QUESTION_HEADING[step]}:\n${text}\n\nAnswer it on the client page. They can still confirm meanwhile.`,
      link: desk?.adminLink,
    });
    revalidateSetup(access.user.id);
    return { ok: true };
  }
  return { ok: false, error: "Your question could not be saved. Please try again." };
}

/** Saves exclude, "I know them", or a note on one fund. Does not change the turn. */
export async function saveInvestorFundFlag(input: {
  version: number;
  fundId: string;
  excluded?: boolean;
  known?: boolean;
  note?: string;
}): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;

  const fundId = String(input.fundId ?? "").trim().slice(0, 200);
  const version = Number(input.version);
  const patch: FlagPatch = {};
  if (input.excluded === true || input.excluded === false) patch.excluded = input.excluded;
  if (input.known === true || input.known === false) patch.known = input.known;
  if (input.note !== undefined) patch.note = String(input.note).slice(0, NOTE_MAX);

  type Snap = {
    flags: Record<string, InvestorFundFlag>;
    stamp: string;
    draft: unknown;
    published: unknown;
  };

  function withFlags(value: unknown, flags: Record<string, InvestorFundFlag>) {
    const base = value && typeof value === "object" ? { ...(value as Record<string, unknown>) } : {};
    if (Object.keys(flags).length > 0) base.client_flags = flags;
    else delete base.client_flags;
    return base;
  }

  let saved: Record<string, InvestorFundFlag> | null;
  try {
    saved = await commitFundFlag<Snap>(
      async () => {
        const loaded = await loadSetupStep(access.supabase, access.user.id, "investor_list");
        if (!loaded.ok) throw new Error(loaded.error);
        const row = loaded.row;
        if (!row || row.status !== "with_client") {
          throw new Error("This list is not open for review.");
        }
        if (version !== row.version) {
          throw new Error("Rupert has updated this since you opened it. Refresh to see the latest.");
        }
        const published = asInvestorList(row.published);
        if (!published.rows.some((item) => item.id === fundId)) {
          throw new Error("That fund is not on this list.");
        }
        return {
          flags: { ...investorFlagsFrom(row.draft), ...investorFlagsFrom(row.published) },
          stamp: row.updated_at,
          draft: row.draft,
          published: row.published,
        };
      },
      async (snapshot, flags) => {
        const { data, error } = await access.supabase
          .from("setup_steps")
          .update({
            draft: withFlags(snapshot.draft, flags),
            published: withFlags(snapshot.published, flags),
            updated_at: nowIso(),
          })
          .eq("client_id", access.user.id)
          .eq("step", "investor_list")
          .eq("status", "with_client")
          .eq("version", version)
          .eq("updated_at", snapshot.stamp)
          .select("client_id");
        if (error) throw new Error(setupTableError(error.message, error.code));
        return Boolean(data && data.length > 0);
      },
      fundId,
      patch,
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Your change could not be saved.",
    };
  }
  if (!saved) {
    return { ok: false, error: "Couldn't save, try again" };
  }

  revalidateSetup(access.user.id);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Analysis & Feedback: the client's own checklist

/** Ticks a recommendation as done (or not) for the client's own tracking. */
export async function toggleFeedbackItem(
  itemId: string,
  done: boolean,
): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;

  const loaded = await loadSetupStep(access.supabase, access.user.id, "deck_review");
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (!isSharedWithClient(row)) {
    return { ok: false, error: "There is no feedback to track yet." };
  }
  const id = String(itemId ?? "");
  if (!row || !asFeedbackPublished(row.published).items.some((item) => item.id === id)) {
    return { ok: false, error: "That recommendation is no longer in the feedback. Refresh to see the latest." };
  }

  const checks = { ...row.client_checks };
  if (done) checks[id] = nowIso();
  else delete checks[id];

  const { error } = await access.supabase
    .from("setup_steps")
    .update({ client_checks: checks })
    .eq("client_id", access.user.id)
    .eq("step", "deck_review");
  if (error) {
    console.error(`Feedback check not saved: ${error.message}`);
    return { ok: false, error: "Your tick could not be saved. Please try again." };
  }

  revalidatePath("/portal/setup/deck-review");
  revalidatePath(`/admin/clients/${access.user.id}`);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Warm intros: the client's progress on funds they know

export async function updateWarmIntro(firmId: string, status: string, note: string): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const saved = await setWarmIntro(access.supabase, access.user.id, String(firmId).slice(0, 200), status, note);
  if (!saved.ok) return saved;
  revalidatePath("/portal/setup/warm-intros");
  revalidatePath(`/admin/clients/${access.user.id}`);
  return { ok: true };
}

/** The client opened a reply in the Investor Inbox. */
export async function markReplyRead(replyId: string): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  await markRepliesRead(access.supabase, access.user.id, [String(replyId).slice(0, 40)]);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Go Live: the client's inbox and the launch

/** Starts the Google or Microsoft sign-in that connects the client's inbox. */
export async function startInboxConnectAction(provider: string): Promise<{ ok: true; authUrl: string } | { ok: false; error: string }> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const started = await startInboxConnect(access.supabase, access.user.id, provider === "microsoft" ? "microsoft" : "google");
  return started.ok ? { ok: true, authUrl: started.value.authUrl } : clientFailure(started);
}

/** Connects the inbox with a Google app password, when Google blocked the sign-in. The password is passed on, never stored. */
export async function connectInboxAppPasswordAction(input: { email: string; name: string; password: string }): Promise<{ ok: true; email: string } | { ok: false; error: string }> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const connected = await connectInboxWithAppPassword(access.supabase, access.user.id, {
    email: String(input?.email ?? ""),
    name: String(input?.name ?? ""),
    password: String(input?.password ?? ""),
  });
  if (!connected.ok) return clientFailure(connected);
  await notifyInboxConnected(access.supabase, access.user.id, access.user.email ?? null, "app-password");
  revalidatePath("/portal/setup/go-live");
  return { ok: true, email: connected.value.email };
}

export async function pollInboxConnectAction(wantedInbox?: string): Promise<
  { ok: true; state: "pending" | "connected" | "failed"; message?: string } | { ok: false; error: string }
> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const polled = await pollInboxConnect(access.supabase, access.user.id, typeof wantedInbox === "string" ? wantedInbox : undefined);
  if (!polled.ok) return clientFailure(polled);
  if (polled.value.justConnected) await notifyInboxConnected(access.supabase, access.user.id, access.user.email ?? null, "sign-in");
  if (polled.value.state === "connected") revalidatePath("/portal/setup/go-live");
  return { ok: true, state: polled.value.state, ...(polled.value.message ? { message: polled.value.message } : {}) };
}

/**
 * The client switches inbox warm-up on or off (Go Live, step 1). Off by
 * default. Rupert sees the change in his notifications.
 */
export async function setInboxWarmupAction(on: boolean): Promise<{ ok: true; warmup: boolean } | { ok: false; error: string }> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const set = await setInboxWarmup(access.supabase, access.user.id, Boolean(on));
  if (!set.ok) return clientFailure(set);
  // Emailed too: the warm-up changes the sending pace Rupert plans for.
  await notifyGoLive(access.supabase, access.user.id, set.value.warmup ? "warmup_on" : "warmup_off", {
    email: true,
    details: set.value.warmup ? "They turned the inbox warm-up on (the default is off)." : "They turned the inbox warm-up back off (the default).",
  });
  revalidatePath("/portal/setup/go-live");
  revalidatePath("/admin", "layout");
  return { ok: true, warmup: set.value.warmup };
}

/**
 * A Go Live step: Rupert is told the client's sending inbox is connected: which inbox (and whether
 * it is the default, the email they sign in to the portal with), how it was connected, and the
 * warm-up setting (off unless they turned it on), with what is still open.
 */
async function notifyInboxConnected(
  supabase: Parameters<typeof launchProgressDetails>[0],
  clientId: string,
  accountEmail: string | null,
  method: "sign-in" | "app-password",
) {
  const live = await loadLiveState(supabase, clientId);
  const inbox = live.ok ? live.value.inbox?.email ?? null : null;
  const warmup = live.ok ? live.value.warmup : false;
  const details = [
    inboxConnectedLines({ inbox, accountEmail, method, warmup }).join("\n"),
    await launchProgressDetails(supabase, clientId),
  ]
    .filter(Boolean)
    .join("\n\n");
  await notifyGoLive(supabase, clientId, "inbox_connected", { email: true, details });
  revalidatePath("/admin", "layout");
}

/**
 * The client approves the launch: they authorize sending, Rupert is told by
 * email and in the app, and he clicks Go Live within 24 hours. Nothing is
 * sent until then.
 */
export async function approveLaunchAction(consent: boolean, postalAddress: string): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const opened = await loadSetupStep(access.supabase, access.user.id, "go_live");
  if (!opened.ok) return opened;
  if (!opened.row || opened.row.version === 0) return { ok: false, error: "Go Live opens once Rupert sends you your campaign." };
  const origin = headers();
  const requested = await requestLaunch(access.supabase, access.user.id, access.user.email ?? null, Boolean(consent), {
    postalAddress: String(postalAddress ?? ""),
    ip: origin.get("x-forwarded-for")?.split(",")[0]?.trim() || origin.get("x-real-ip"),
    userAgent: origin.get("user-agent")?.slice(0, 500) || null,
  });
  if (!requested.ok) return clientFailure(requested);
  if (!requested.value.already) {
    await confirmGoLiveStep(access.supabase, access.user.id, access.user.email ?? null);
    await notifyGoLive(access.supabase, access.user.id, "launch_requested", {
      email: true,
      details: `They were told the campaign goes live within 24 hours, and that they'll be emailed when it does.\n\nThe pre-send email check for the first batch has started; its summary comes by email. Then Add Leads from the client's Setup page, Go Live panel.`,
    });
    // Check the first batch now, not at tonight's run: Add Leads only adds contacts that passed.
    await kickPresend(access.user.id);
  }
  revalidateSetup(access.user.id);
  return { ok: true };
}


/** Sends the client one investor's three emails, from their own inbox, to themselves. */
export async function sendMeTestAction(): Promise<{ ok: true; to: string; fund: string } | { ok: false; error: string }> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const state = await loadLiveState(access.supabase, access.user.id);
  if (!state.ok) return state;
  if (!state.value.step) return { ok: false, error: "Go Live isn't open yet." };
  if (state.value.live) return { ok: false, error: "Your campaign is already live." };
  const to = state.value.inbox?.email ?? access.user.email ?? "";
  if (!to) return { ok: false, error: "Connect your inbox first." };
  if (state.value.testSentAt && Date.now() - Date.parse(state.value.testSentAt) < 10 * 60_000) {
    return { ok: false, error: "A test went out a few minutes ago. Check your inbox; you can send another in ten minutes." };
  }
  const sent = await sendTest(access.supabase, access.user.id, to);
  if (!sent.ok) return clientFailure(sent);
  revalidatePath("/portal/setup/go-live");
  return { ok: true, to, fund: sent.value.fund };
}

/** The founder answers one of Rupert's questions on the Outreach Narrative page. */
export async function answerFounderQuestionAction(questionId: string, answer: string): Promise<SetupActionResult> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const saved = await answerFounderQuestion(access.supabase, access.user.id, String(questionId ?? ""), String(answer ?? ""));
  if (!saved.ok) return saved;
  await notifyAdminOnce(access.supabase, access.user.id, "founder_answered", { email: false });
  revalidatePath("/portal/setup/framing");
  revalidatePath(`/admin/clients/${access.user.id}/framing`);
  return { ok: true };
}
