"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { asIdeaSources } from "@/lib/newsletter/core";
import { loadNewsletter } from "@/lib/newsletter/server";
import {
  MAX_ISSUE_SOURCES,
  PDF_MAX_BYTES,
  PDF_MAX_FILES,
  issueAudience,
  issueProblems,
  issueSourceProblems,
  looksLikePdf,
  mergeSources,
  mergeSourcesTracked,
  asArticle,
  asEmail,
  asLinkedin,
  type IssueInput,
  type NewsletterIssue,
  type SubmittedSource,
} from "@/lib/newsletter/write";
import { applyDataChecks, asPoints, asStep, pointsAfterSourceEdit, pointsProblems, stepBlockedReason, VIEW_MAX } from "@/lib/newsletter/flow";
import { newExportToken, pushIssueRun } from "@/lib/newsletter/push-run";
import { internalLinkSlug } from "@/lib/newsletter/site-rules";
import { addressPatchForArticle, findDataIdeas, issueErrorMessage, loadSiteArticles, loadIssue, readPdf, readingNotes, studySources, suggestAngles, updateIssue, writeDraft } from "@/lib/newsletter/write-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Server actions for a newsletter issue: 1 Sources, 2 Your View, 3 Draft,
// 4 Publish (the push to Night Ventures; the live check and the address are
// in newsletter-send-actions.ts, as is step 5, Send). Admin only, like every
// action in newsletter-actions.ts. The AI work runs on the issue page, which
// allows 300 seconds.

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const LIST_PATH = "/admin/newsletter";
const NO_PERMISSION = "You do not have permission to do that.";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Guard = { ok: true; email: string | null; supabase: ReturnType<typeof createServiceClient> } | { ok: false; error: string };

async function guard(): Promise<Guard> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: NO_PERMISSION };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  return { ok: true, email: user.email ?? null, supabase: createServiceClient() };
}

function refresh(issueId?: string) {
  revalidatePath(LIST_PATH);
  if (issueId) revalidatePath(`${LIST_PATH}/issues/${issueId}`);
}

function text(raw: unknown) {
  return typeof raw === "string" ? raw.trim() : "";
}

type SourcesInput = { audience?: string; sources?: unknown; ideaId?: string; points?: unknown };

/** Reads the form: plain fields, the sources as JSON, and any attached PDFs. */
function readForm(input: FormData | SourcesInput): { fields: SourcesInput; pdfs: File[] } | { error: string } {
  if (!(input instanceof FormData)) return { fields: input ?? {}, pdfs: [] };
  let sources: unknown = [];
  const raw = input.get("sources");
  if (typeof raw === "string" && raw.trim()) {
    try {
      sources = JSON.parse(raw);
    } catch {
      return { error: "The sources could not be read. Reload the page and try again." };
    }
  }
  let points: unknown = undefined;
  const rawPoints = input.get("points");
  if (typeof rawPoints === "string" && rawPoints.trim()) {
    try {
      points = JSON.parse(rawPoints);
    } catch {
      return { error: "The points could not be read. Reload the page and try again." };
    }
  }
  const pdfs = input.getAll("pdf").filter((value): value is File => typeof value === "object" && value !== null && "arrayBuffer" in value && (value as File).size > 0);
  return {
    fields: { audience: typeof input.get("audience") === "string" ? String(input.get("audience")) : undefined, sources, ideaId: text(input.get("ideaId")) || undefined, points },
    pdfs,
  };
}

function pdfProblems(pdfs: File[]): string[] {
  const problems: string[] = [];
  if (pdfs.length > PDF_MAX_FILES) problems.push(`Attach at most ${PDF_MAX_FILES} PDFs at a time.`);
  for (const file of pdfs) {
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") problems.push(`${file.name} is not a PDF.`);
    else if (file.size > PDF_MAX_BYTES) problems.push(`${file.name} is over ${(PDF_MAX_BYTES / 1_000_000).toFixed(0)} MB. Paste its text instead.`);
  }
  return problems;
}

/** Reads attached PDFs into inputs. A file that is not really a PDF, or cannot be read, comes back as a failed input saying why. */
async function readPdfs(supabase: ReturnType<typeof createServiceClient>, pdfs: File[]): Promise<IssueInput[]> {
  return Promise.all(
    pdfs.map(async (file) => {
      const name = file.name.slice(0, 200) || "Attached PDF";
      const bytes = Buffer.from(await file.arrayBuffer());
      if (!looksLikePdf(bytes)) return { kind: "pdf" as const, name, status: "failed" as const, problem: "The file is not a PDF." };
      return readPdf(supabase, bytes, name);
    }),
  );
}

/**
 * Starts an issue. From an idea (`ideaId`), the idea's sources and audience
 * are used unless others are given, and the idea is marked Used. Send
 * FormData when PDFs are attached (field `pdf`, sources as JSON in
 * `sources`). Links are read later, when the sources are studied.
 */
export async function createNewsletterIssue(input: FormData | SourcesInput): Promise<Result<{ id: string }>> {
  const g = await guard();
  if (!g.ok) return g;
  const form = readForm(input);
  if ("error" in form) return { ok: false, error: form.error };
  const { fields, pdfs } = form;

  let ideaId: string | null = null;
  let ideaSources: SubmittedSource[] = [];
  let ideaAudience = "";
  if (fields.ideaId) {
    if (!ID.test(fields.ideaId)) return { ok: false, error: "Unknown idea." };
    const idea = await g.supabase.from("newsletter_ideas").select("id, audience, sources").eq("id", fields.ideaId).maybeSingle();
    if (idea.error) return { ok: false, error: issueErrorMessage(idea.error) };
    if (!idea.data) return { ok: false, error: "That idea no longer exists." };
    ideaId = String(idea.data.id);
    ideaAudience = text(idea.data.audience);
    ideaSources = asIdeaSources(idea.data.sources).map((s): SubmittedSource => (s.kind === "link" ? { kind: "link", url: s.url ?? "", title: s.title } : { kind: "text", text: s.text ?? "", title: s.title }));
  }

  const given = Array.isArray(fields.sources) && fields.sources.length > 0 ? fields.sources : undefined;
  const problems = [...issueSourceProblems(given, pdfs.length), ...pdfProblems(pdfs)];
  if (text(fields.audience).length > 200) problems.push("Keep the audience to 200 characters.");
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  const settings = (await loadNewsletter(g.supabase)).settings;
  const inputs = [...mergeSources((given as SubmittedSource[] | undefined) ?? ideaSources, []), ...(await readPdfs(g.supabase, pdfs))].slice(0, MAX_ISSUE_SOURCES);
  const audience = issueAudience(text(fields.audience) || ideaAudience, settings.audience);

  const { data, error } = await g.supabase.from("newsletter_issues").insert({ idea_id: ideaId, audience, inputs }).select("id").single();
  if (error) return { ok: false, error: issueErrorMessage(error) };
  if (ideaId) {
    await g.supabase.from("newsletter_ideas").update({ status: "used", updated_at: new Date().toISOString() }).eq("id", ideaId);
  }
  refresh();
  return { ok: true, id: String(data.id) };
}

/**
 * Saves step 1: the audience and the sources, and (field `points`, JSON) the
 * admin's edited points in the same step, so they are moved with their
 * sources and never overwrite the re-numbered ones. Links already read keep
 * their text; PDFs attached here are read now. Send FormData when PDFs are
 * attached.
 */
export async function updateIssueSources(issueId: string, input: FormData | SourcesInput): Promise<Result<{ issue: NewsletterIssue; notes: string[] }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const form = readForm(input);
  if ("error" in form) return { ok: false, error: form.error };
  const { fields, pdfs } = form;
  const problems = [...issueSourceProblems(fields.sources ?? [], pdfs.length), ...pdfProblems(pdfs), ...(fields.points !== undefined ? pointsProblems(fields.points) : [])];
  if (text(fields.audience).length > 200) problems.push("Keep the audience to 200 characters.");
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  const loaded = await loadIssue(g.supabase, issueId);
  if (!loaded.ok) return loaded;
  const settings = (await loadNewsletter(g.supabase)).settings;
  const added = await readPdfs(g.supabase, pdfs);
  const merged = mergeSourcesTracked((fields.sources as SubmittedSource[] | undefined) ?? [], loaded.issue.inputs);
  const inputs = [...merged.inputs, ...added].slice(0, MAX_ISSUE_SOURCES);
  // Points follow their source to its new place; a removed source takes its points with it.
  const points = pointsAfterSourceEdit(fields.points, loaded.issue.points, loaded.issue.inputs, merged.from);
  const saved = await updateIssue(g.supabase, issueId, {
    inputs,
    points,
    audience: fields.audience === undefined ? loaded.issue.audience : issueAudience(fields.audience, settings.audience),
  });
  if (!saved.ok) return saved;
  refresh(issueId);
  return { ok: true, issue: saved.issue, notes: readingNotes(added) };
}

/** Step 1: reads any unread links and studies the sources into points. The AI's earlier points are replaced; your own are kept. */
export async function studyIssueSources(issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[]; audienceNote: string }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const result = await studySources(g.supabase, issueId);
  if (result.ok) refresh(issueId);
  return result;
}

/** Step 1: saves the points as edited: checks, text, your own points. */
export async function saveIssuePoints(issueId: string, points: unknown): Promise<Result<{ issue: NewsletterIssue }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const problems = pointsProblems(points);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  const loaded = await loadIssue(g.supabase, issueId);
  if (!loaded.ok) return loaded;
  const saved = await updateIssue(g.supabase, issueId, { points: asPoints(points, loaded.issue.inputs.length) });
  if (!saved.ok) return saved;
  refresh(issueId);
  return saved;
}

/**
 * Step 2: saves your view. `angleIndex` is the suggested angle you used in
 * it (Use This), if any: it is kept as the issue's chosen angle.
 */
export async function saveIssueView(issueId: string, view: string, angleIndex?: number | null): Promise<Result<{ issue: NewsletterIssue }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const clean = text(view);
  if (clean.length > VIEW_MAX) return { ok: false, error: `Keep your view to ${VIEW_MAX.toLocaleString("en-US")} characters.` };
  const patch: Record<string, unknown> = { view: clean };
  if (typeof angleIndex === "number") {
    const loaded = await loadIssue(g.supabase, issueId);
    if (!loaded.ok) return loaded;
    const angle = Number.isInteger(angleIndex) ? loaded.issue.angles[angleIndex] : undefined;
    if (angle) patch.chosen_angle = angle;
  }
  const saved = await updateIssue(g.supabase, issueId, patch);
  if (!saved.ok) return saved;
  refresh(issueId);
  return saved;
}

/** Step 2 helper: 3 to 5 angles from the checked points and the saved view. Replaces earlier suggestions. */
export async function suggestIssueAngles(issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[] }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const result = await suggestAngles(g.supabase, issueId);
  if (result.ok) refresh(issueId);
  return result;
}

/** Step 2: up to 3 statistics from Rupert's fund database for this letter, counted by the code. Replaces earlier ones; all start unchecked. */
export async function findIssueDataIdeas(issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[]; emptyNote: string }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const result = await findDataIdeas(g.supabase, issueId);
  if (result.ok) refresh(issueId);
  return result;
}

/** Step 2: which database tables go into the letter. `checks` is [{ id, checked }]; only the checks change. */
export async function saveIssueDataChecks(issueId: string, checks: unknown): Promise<Result<{ issue: NewsletterIssue }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  if (!Array.isArray(checks) || checks.length > 10) return { ok: false, error: "The checks could not be read. Reload the page and try again." };
  const loaded = await loadIssue(g.supabase, issueId);
  if (!loaded.ok) return loaded;
  const saved = await updateIssue(g.supabase, issueId, { data_ideas: applyDataChecks(loaded.issue.data_ideas, checks) });
  if (!saved.ok) return saved;
  refresh(issueId);
  return saved;
}

/** Opens a step and saves it, so a reload returns there. Every step before it must be done. */
export async function setIssueStep(issueId: string, step: number): Promise<Result<{ issue: NewsletterIssue }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const target = asStep(step);
  if (target !== step) return { ok: false, error: "Unknown step." };
  const loaded = await loadIssue(g.supabase, issueId);
  if (!loaded.ok) return loaded;
  const blocked = stepBlockedReason(loaded.issue, target);
  if (blocked) return { ok: false, error: blocked };
  if (loaded.issue.step === target) return loaded;
  const saved = await updateIssue(g.supabase, issueId, { step: target });
  if (!saved.ok) return saved;
  refresh(issueId);
  return saved;
}

/** Step 3: writes the draft from the view, the checked points and the checked tables. Replaces the article, email and LinkedIn drafts. */
export async function writeIssueDraft(issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[] }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const result = await writeDraft(g.supabase, issueId);
  if (result.ok) refresh(issueId);
  return result;
}

/** Saves manual edits to the draft. Send the parts that changed; each is checked whole. */
export async function saveIssueDraft(issueId: string, parts: { article?: unknown; email?: unknown; linkedin?: unknown }): Promise<Result<{ issue: NewsletterIssue }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const given = parts ?? {};
  const problems = issueProblems(given);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  const patch: Record<string, unknown> = {};
  if (given.article !== undefined) {
    const article = asArticle(given.article);
    patch.article = article;
    // A new slug: an address saved from the old slug would win over it, so it goes (one set by hand stays).
    const address = await addressPatchForArticle(g.supabase, issueId, article?.slug ?? "");
    if (!address.ok) return address;
    Object.assign(patch, address.patch);
  }
  if (given.email !== undefined) patch.email = asEmail(given.email);
  if (given.linkedin !== undefined) patch.linkedin = asLinkedin(given.linkedin) ?? { profile: "", page: "" };
  if (Object.keys(patch).length === 0) return { ok: false, error: "Nothing to save." };
  const saved = await updateIssue(g.supabase, issueId, patch);
  if (!saved.ok) return saved;
  refresh(issueId);
  return saved;
}

/**
 * Step 4: hands the letter to Night Ventures. Needs a draft that meets every
 * site rule, and `shownBasis` (the fingerprint of the article the page shows)
 * must match the saved article, so what the admin previewed is what is
 * pushed. Makes a new single-use link valid for ten minutes (older unused
 * ones for this issue stop working), records the push, and returns TNV's
 * page to open in a new tab. Pushing again is allowed.
 */
export async function pushIssueToNightVentures(issueId: string, shownBasis: string): Promise<Result<{ url: string; issue: NewsletterIssue }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  if (typeof shownBasis !== "string" || !/^[0-9a-f]{8}$/.test(shownBasis)) return { ok: false, error: "Reload the page and try again." };
  const pushed = await pushIssueRun(g.supabase, issueId, shownBasis, {
    now: () => new Date(),
    newToken: newExportToken,
    // The site's articles from its feed, as the draft step reads them: a link to an unknown article is caught here, not by Night Ventures at publish time.
    siteSlugs: async () => {
      const site = await loadSiteArticles();
      return site.error ? null : site.articles.flatMap((a) => internalLinkSlug(a.url) ?? []);
    },
  });
  if (!pushed.ok) return pushed;
  const loaded = await loadIssue(g.supabase, issueId);
  if (!loaded.ok) return loaded;
  refresh(issueId);
  return { ok: true, url: pushed.url, issue: loaded.issue };
}

export async function deleteNewsletterIssue(issueId: string): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const { error } = await g.supabase.from("newsletter_issues").delete().eq("id", issueId);
  if (error) return { ok: false, error: issueErrorMessage(error) };
  refresh();
  return { ok: true };
}
