import "server-only";
import { callClaudeAgent, isClaudeConfigured, webFetchTool, type ClaudeTool } from "@/lib/anthropic";
import { promptSystem } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { fetchPublic, parseFeedItems, readPage } from "./fetch-page.ts";
import { newsletterErrorMessage, loadNewsletter } from "./server.ts";
import {
  ANGLES_TOOL,
  DRAFT_TOOL,
  PAGE_TEXT_FIXED,
  PAGE_TEXT_TOOL,
  PDF_TEXT_FIXED,
  PDF_TEXT_TOOL,
  SOURCE_CHARS,
  anglesFixed,
  asAngle,
  asAngles,
  asArticle,
  asEmail,
  asIssueInputs,
  asLinkedin,
  budgetSources,
  draftFixed,
  parseAngles,
  parseDraft,
  siteArticlesFromFeed,
  sourceLabel,
  type BudgetedSource,
  type DraftParts,
  type IssueInput,
  type IssueStatus,
  type IssueSummary,
  type NewsletterIssue,
  type SiteArticle,
} from "./write.ts";
import {
  ADDED_FUNDS_UNREAD,
  DATA_TOOL,
  FLOW_MIGRATION_MISSING,
  isFlowSchemaMissing,
  withResultNote,
  POINTS_TOOL,
  anglesUser,
  asDataIdeas,
  asPoints,
  asStep,
  checkedPoints,
  dataFixed,
  dataUser,
  draftBasis,
  draftUser,
  mergeStudied,
  parseDataIdeas,
  parsePoints,
  pointsFixed,
  pointsUser,
  viewProblems,
} from "./flow.ts";
import { fundDataProfile, runDataSpec } from "./fund-data.ts";
import { loadFundData } from "./fund-data-server.ts";
import { PUSH_MIGRATION_MISSING, isPushSchemaMissing } from "./push-run.ts";
import { clearSavedAddress } from "./article-address.ts";

// The server side of a newsletter issue: issues in the database, reading the
// sources (links through the safe reader, PDFs through Claude), and the AI
// calls of the flow (study the sources, suggest angles, the database angle,
// write the draft). Writes drafts only; nothing here sends or publishes.

type ServiceClient = ReturnType<typeof createServiceClient>;

/** Today's date for the AI requests, so a source's age can be judged. */
const today = () => new Date().toISOString().slice(0, 10);
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export const ISSUES_TABLE_MISSING =
  "The newsletter issues table is missing. Run portal/supabase/newsletter_issues.sql in the Supabase SQL editor, then reload.";

/** A readable message for a database error on issues. */
export function issueErrorMessage(error: { message: string; code?: string }): string {
  if (isFlowSchemaMissing(error)) return FLOW_MIGRATION_MISSING;
  if (isPushSchemaMissing(error)) return PUSH_MIGRATION_MISSING;
  if (error.code === "42P01" || error.code === "PGRST205" || error.message.includes("newsletter_issues")) return ISSUES_TABLE_MISSING;
  return newsletterErrorMessage(error);
}

/** The company's own feed, read through the same safe reader as any link. */
export const SITE_FEED_URL = "https://www.heyrupert.com/rss.xml";
/** The feed carries every article's full text, so it is far larger than a page: read up to 4 MB of it. */
const SITE_FEED_MAX_BYTES = 4_000_000;

const POINTS_TIMEOUT_MS = 180_000;
const ANGLES_TIMEOUT_MS = 150_000;
const DATA_TIMEOUT_MS = 120_000;
const DRAFT_TIMEOUT_MS = 240_000;
const PDF_TIMEOUT_MS = 150_000;
// Short, so a refused page plus the AI call after it still fit the page's 300 seconds.
const REFUSED_PAGE_TIMEOUT_MS = 75_000;

const now = () => new Date().toISOString();

function asStatus(raw: unknown): IssueStatus {
  return raw === "ready" || raw === "published" || raw === "sent" ? raw : "draft";
}

export function asIssue(row: Record<string, unknown>): NewsletterIssue {
  const inputs = asIssueInputs(row.inputs);
  return {
    id: String(row.id),
    idea_id: typeof row.idea_id === "string" ? row.idea_id : null,
    audience: String(row.audience ?? ""),
    inputs,
    points: asPoints(row.points, inputs.length),
    view: typeof row.view === "string" ? row.view : "",
    data_ideas: asDataIdeas(row.data_ideas),
    step: asStep(row.step),
    draft_basis: typeof row.draft_basis === "string" ? row.draft_basis : "",
    angles: asAngles(row.angles),
    chosen_angle: row.chosen_angle ? asAngle(row.chosen_angle) : null,
    status: asStatus(row.status),
    article: asArticle(row.article),
    email: asEmail(row.email),
    linkedin: asLinkedin(row.linkedin),
    scheduled_for: typeof row.scheduled_for === "string" ? row.scheduled_for : null,
    pushed_at: typeof row.pushed_at === "string" ? row.pushed_at : null,
    pushed_basis: typeof row.pushed_basis === "string" ? row.pushed_basis : "",
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

/** The issues for the list, newest first. Never throws. */
export async function loadIssueList(supabase: ServiceClient): Promise<{ issues: IssueSummary[]; error: string | null }> {
  try {
    const { data, error } = await supabase
      .from("newsletter_issues")
      .select("id, audience, status, step, updated_at, title:article->>title")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) return { issues: [], error: issueErrorMessage(error) };
    const issues = (data ?? []).map((row) => {
      const r = row as Record<string, unknown>;
      return { id: String(r.id), title: typeof r.title === "string" ? r.title : "", audience: String(r.audience ?? ""), status: asStatus(r.status), step: asStep(r.step), updated_at: String(r.updated_at ?? "") };
    });
    return { issues, error: null };
  } catch (err) {
    return { issues: [], error: err instanceof Error ? err.message : "Unable to load the issues." };
  }
}

export async function loadIssue(supabase: ServiceClient, id: string): Promise<Result<{ issue: NewsletterIssue }>> {
  const { data, error } = await supabase.from("newsletter_issues").select("*").eq("id", id).maybeSingle();
  if (error) return { ok: false, error: issueErrorMessage(error) };
  if (!data) return { ok: false, error: "Issue not found." };
  return { ok: true, issue: asIssue(data as Record<string, unknown>) };
}

/** Saves fields on an issue and returns it as saved. */
export async function updateIssue(supabase: ServiceClient, id: string, patch: Record<string, unknown>): Promise<Result<{ issue: NewsletterIssue }>> {
  const { data, error } = await supabase
    .from("newsletter_issues")
    .update({ ...patch, updated_at: now() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) return { ok: false, error: issueErrorMessage(error) };
  if (!data) return { ok: false, error: "Issue not found." };
  return { ok: true, issue: asIssue(data as Record<string, unknown>) };
}

/**
 * What to add to a patch that saves a new article: `article_url: null` when
 * the slug changes and the saved address was the one derived from the old
 * slug (see clearSavedAddress). An address set by hand is kept.
 */
export async function addressPatchForArticle(supabase: ServiceClient, issueId: string, newSlug: unknown): Promise<Result<{ patch: Record<string, unknown> }>> {
  const { data, error } = await supabase.from("newsletter_issues").select("article, article_url").eq("id", issueId).maybeSingle();
  if (error) return { ok: false, error: issueErrorMessage(error) };
  if (!data) return { ok: false, error: "Issue not found." };
  const row = data as Record<string, unknown>;
  const oldSlug = asArticle(row.article)?.slug ?? "";
  const saved = typeof row.article_url === "string" ? row.article_url : null;
  return { ok: true, patch: clearSavedAddress(saved, oldSlug, newSlug) ? { article_url: null } : {} };
}

// ---------------------------------------------------------------------------
// Reading sources

/** Reads every link not read yet (and any that failed before), in parallel. Pasted text and PDFs are kept as they are. */
export async function readLinks(supabase: ServiceClient, inputs: IssueInput[]): Promise<IssueInput[]> {
  return Promise.all(
    inputs.map(async (input): Promise<IssueInput> => {
      if (input.kind !== "link" || !input.url || ((input.status === "read" || input.status === "shortened") && input.text)) return input;
      let page = await readPage(input.url);
      // Some sites turn automated readers away. The address has passed the
      // public-address checks, so Claude's own web fetch gets one try.
      if (!page.ok && page.refused) {
        const fetched = await readRefusedPage(supabase, input.url);
        if (fetched) page = fetched;
      }
      if (!page.ok) return { kind: "link", url: input.url, ...(input.title ? { title: input.title } : {}), status: "failed", problem: page.reason };
      const title = input.title || page.title;
      return {
        kind: "link",
        url: input.url,
        ...(title ? { title } : {}),
        text: page.text.slice(0, SOURCE_CHARS),
        status: page.shortened ? "shortened" : "read",
        ...(page.shortened ? { problem: `The page is long; its first ${SOURCE_CHARS.toLocaleString("en-US")} characters were kept.` } : {}),
      };
    }),
  );
}

/** A page a site refused to show the portal's reader, fetched by Claude's web fetch. Null when that fails too. */
async function readRefusedPage(supabase: ServiceClient, url: string): Promise<{ ok: true; title: string; text: string; finalUrl: string; shortened: boolean } | null> {
  if (!isClaudeConfigured()) return null;
  try {
    const prompt = await loadPrompt(supabase, "newsletter_page_text", { purpose: "Newsletter: read a page a site refused" });
    if (!prompt.ok) return null;
    const result = await callClaudeAgent<{ title?: unknown; text?: unknown; shortened?: unknown }>({
      system: promptSystem(prompt.value, PAGE_TEXT_FIXED),
      content: [{ type: "text", text: `Fetch this address and turn the page into text, then call ${PAGE_TEXT_TOOL.name}.\n\n${url}` }],
      tool: PAGE_TEXT_TOOL as ClaudeTool,
      serverTools: [webFetchTool(1)],
      requireServerTools: true,
      maxTokens: 8000,
      timeoutMs: REFUSED_PAGE_TIMEOUT_MS,
    });
    if (!result.ok) return null;
    const text = typeof result.input.text === "string" ? result.input.text.trim() : "";
    // A few words are a login or block notice, not an article.
    if (text.length < 400) return null;
    const title = typeof result.input.title === "string" ? result.input.title.trim().slice(0, 200) : "";
    return { ok: true, title, text, finalUrl: url, shortened: result.input.shortened === true || text.length > SOURCE_CHARS };
  } catch {
    return null;
  }
}

/** One PDF, read by Claude (the portal's way of reading PDFs: the file goes to the model as a document). */
export async function readPdf(supabase: ServiceClient, bytes: Buffer, name: string): Promise<IssueInput> {
  const fail = (problem: string): IssueInput => ({ kind: "pdf", name, status: "failed", problem });
  if (!isClaudeConfigured()) return fail("The AI is not configured (ANTHROPIC_API_KEY), so the PDF could not be read.");
  const prompt = await loadPrompt(supabase, "newsletter_pdf_text", { purpose: "Newsletter: read a PDF" });
  if (!prompt.ok) return fail(prompt.error);
  const result = await callClaudeAgent<{ title?: unknown; text?: unknown; shortened?: unknown }>({
    system: promptSystem(prompt.value, PDF_TEXT_FIXED),
    content: [
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: bytes.toString("base64") }, title: name.slice(0, 200) },
      { type: "text", text: `Turn this PDF into text, then call ${PDF_TEXT_TOOL.name}.` },
    ],
    tool: PDF_TEXT_TOOL as ClaudeTool,
    maxTokens: 8000,
    timeoutMs: PDF_TIMEOUT_MS,
  });
  if (!result.ok) return fail(`The PDF could not be read: ${result.reason}`);
  const text = typeof result.input.text === "string" ? result.input.text.trim() : "";
  if (!text) return fail("No text was found in the PDF. If it is a scan, paste the text instead.");
  const title = typeof result.input.title === "string" ? result.input.title.trim().slice(0, 200) : "";
  const shortened = result.input.shortened === true || text.length > SOURCE_CHARS;
  return {
    kind: "pdf",
    name,
    ...(title ? { title } : {}),
    text: text.slice(0, SOURCE_CHARS),
    status: shortened ? "shortened" : "read",
    ...(shortened ? { problem: "The PDF is long; parts of it were left out to fit." } : {}),
  };
}

/** Plain lines on what was read, shortened or failed. */
export function readingNotes(inputs: IssueInput[]): string[] {
  return inputs.flatMap((input, index) => {
    if (input.status === "failed") return [`${sourceLabel(input, index)} could not be read: ${input.problem ?? "unknown reason"}`];
    if (input.status === "shortened") return [`${sourceLabel(input, index)} was shortened: ${input.problem ?? "it was long."}`];
    // Some sites show only the start of an article to a reader that is not a browser. The count lets the admin notice.
    const words = input.kind === "link" && input.text ? input.text.trim().split(/\s+/).length : 0;
    if (words > 0 && words < 1200) return [`${sourceLabel(input, index)}: about ${Math.round(words / 10) * 10} words were read. If the article is longer than that, the site showed only part of it: paste the rest as text.`];
    return [];
  });
}

/** Articles on heyrupert.com, for internal links. Never throws; on failure, `error` says why. */
export async function loadSiteArticles(): Promise<{ articles: SiteArticle[]; error: string | null }> {
  const got = await fetchPublic(SITE_FEED_URL, { maxBytes: SITE_FEED_MAX_BYTES });
  if (!got.ok) return { articles: [], error: got.reason };
  const articles = siteArticlesFromFeed(parseFeedItems(got.body));
  if (articles.length === 0) return { articles: [], error: "The feed had no articles." };
  return { articles, error: null };
}

// ---------------------------------------------------------------------------
// The AI calls

/** Reads any unread links, saves them, and shares the text budget. Fails when nothing can be read. */
async function readSources(supabase: ServiceClient, issue: NewsletterIssue): Promise<Result<{ inputs: IssueInput[]; sources: BudgetedSource[]; budgetNotes: string[] }>> {
  const inputs = await readLinks(supabase, issue.inputs);
  if (inputs.some((input, i) => input !== issue.inputs[i])) {
    const saved = await updateIssue(supabase, issue.id, { inputs });
    if (!saved.ok) return saved;
  }
  const { sources, notes } = budgetSources(inputs);
  return { ok: true, inputs, sources, budgetNotes: notes };
}

/** Step 1: reads the sources and studies them into points. Replaces the AI's earlier points; the admin's own points are kept. Never throws. */
export async function studySources(supabase: ServiceClient, issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[]; audienceNote: string }>> {
  const loaded = await loadIssue(supabase, issueId);
  if (!loaded.ok) return loaded;
  if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };
  try {
    const issue = loaded.issue;
    if (issue.inputs.length === 0) return { ok: false, error: "Add a link, some text or a PDF first." };
    const settings = (await loadNewsletter(supabase)).settings;
    const read = await readSources(supabase, issue);
    if (!read.ok) return read;
    const { inputs, sources, budgetNotes } = read;
    if (sources.length === 0) return { ok: false, error: `None of the sources could be read. ${readingNotes(inputs).join(" ")} Paste the text instead.` };

    const prompt = await loadPrompt(supabase, "newsletter_points", { purpose: "Newsletter: study the sources" });
    if (!prompt.ok) return { ok: false, error: prompt.error };
    const result = await callClaudeAgent<unknown>({
      system: promptSystem(prompt.value, pointsFixed()),
      content: [{ type: "text", text: pointsUser({ audience: issue.audience || settings.audience, sources, today: today() }) }],
      tool: POINTS_TOOL as ClaudeTool,
      maxTokens: 8000,
      timeoutMs: POINTS_TIMEOUT_MS,
    });
    if (!result.ok) return { ok: false, error: `The sources could not be studied: ${result.reason}` };
    const parsed = parsePoints(result.input, sources.map((s) => s.index));
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const done = await updateIssue(supabase, issueId, { points: mergeStudied(parsed.points, issue.points) });
    if (!done.ok) return done;
    return {
      ok: true,
      issue: done.issue,
      notes: [...readingNotes(inputs), ...budgetNotes.filter((n) => !/could not be read/.test(n)), ...parsed.notes],
      audienceNote: parsed.audienceNote,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The sources could not be studied." };
  }
}

/** Step 2 helper: 3 to 5 angles built from the checked points and the view so far. Replaces earlier suggestions. Never throws. */
export async function suggestAngles(supabase: ServiceClient, issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[] }>> {
  const loaded = await loadIssue(supabase, issueId);
  if (!loaded.ok) return loaded;
  if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };
  try {
    const issue = loaded.issue;
    const points = checkedPoints(issue.points);
    if (points.length === 0) return { ok: false, error: "Check at least one point in step 1 first." };
    const settings = (await loadNewsletter(supabase)).settings;
    const read = await readSources(supabase, issue);
    if (!read.ok) return read;

    const prompt = await loadPrompt(supabase, "newsletter_angles", { purpose: "Newsletter: suggest angles" });
    if (!prompt.ok) return { ok: false, error: prompt.error };
    const result = await callClaudeAgent<unknown>({
      system: promptSystem(prompt.value, anglesFixed(settings.voice)),
      content: [{ type: "text", text: anglesUser({ audience: issue.audience || settings.audience, view: issue.view, points, sources: read.sources, today: today() }) }],
      tool: ANGLES_TOOL as ClaudeTool,
      maxTokens: 4000,
      timeoutMs: ANGLES_TIMEOUT_MS,
    });
    if (!result.ok) return { ok: false, error: `The angles could not be written: ${result.reason}` };
    const parsed = parseAngles(result.input, read.inputs.length);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const done = await updateIssue(supabase, issueId, { angles: parsed.angles });
    if (!done.ok) return done;
    return { ok: true, issue: done.issue, notes: parsed.notes };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The angles could not be written." };
  }
}

/**
 * Step 2: proposes 0 to 3 statistics from Rupert's fund database for this
 * letter. The AI sees counts only (the profile) and returns specs; the code
 * checks each spec, counts it and drops thin results. Replaces earlier
 * ideas; all start unchecked. Never throws.
 */
export async function findDataIdeas(supabase: ServiceClient, issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[]; emptyNote: string }>> {
  const loaded = await loadIssue(supabase, issueId);
  if (!loaded.ok) return loaded;
  if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };
  try {
    const issue = loaded.issue;
    const viewIssues = viewProblems(issue.view);
    if (viewIssues.length > 0) return { ok: false, error: viewIssues[0] };
    const points = checkedPoints(issue.points);
    if (points.length === 0) return { ok: false, error: "Check at least one point in step 1 first." };
    const [settings, data] = await Promise.all([loadNewsletter(supabase).then((d) => d.settings), loadFundData(supabase)]);
    if (!data.ok) return { ok: false, error: data.error };
    const profile = fundDataProfile(data.db);
    if (profile.total_funds === 0) return { ok: false, error: "The fund database has no funds." };

    const prompt = await loadPrompt(supabase, "newsletter_data", { purpose: "Newsletter: database angle" });
    if (!prompt.ok) return { ok: false, error: prompt.error };
    const result = await callClaudeAgent<unknown>({
      system: promptSystem(prompt.value, dataFixed()),
      content: [{ type: "text", text: dataUser({ audience: issue.audience || settings.audience, view: issue.view, points, profile, today: today() }) }],
      tool: DATA_TOOL as ClaudeTool,
      maxTokens: 3000,
      timeoutMs: DATA_TIMEOUT_MS,
    });
    if (!result.ok) return { ok: false, error: `The database could not be checked for an angle: ${result.reason}` };
    const parsed = parseDataIdeas(result.input, profile, (spec) => runDataSpec(data.db, spec, data.asOf));
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const ideas = data.addedUnread ? withResultNote(parsed.ideas, ADDED_FUNDS_UNREAD) : parsed.ideas;
    const done = await updateIssue(supabase, issueId, { data_ideas: ideas });
    if (!done.ok) return done;
    return { ok: true, issue: done.issue, notes: [...(data.addedUnread ? [ADDED_FUNDS_UNREAD] : []), ...parsed.notes], emptyNote: parsed.emptyNote };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The database could not be checked for an angle." };
  }
}

/** Step 3: writes the draft from the view, the checked points and the checked tables, and saves it, replacing any earlier draft. Never throws. */
export async function writeDraft(supabase: ServiceClient, issueId: string): Promise<Result<{ issue: NewsletterIssue; notes: string[] }>> {
  const loaded = await loadIssue(supabase, issueId);
  if (!loaded.ok) return loaded;
  const issue = loaded.issue;
  const points = checkedPoints(issue.points);
  if (points.length === 0) return { ok: false, error: "Check at least one point in step 1 first." };
  const viewIssues = viewProblems(issue.view);
  if (viewIssues.length > 0) return { ok: false, error: viewIssues[0] };
  if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };
  try {
    const [settings, site] = await Promise.all([loadNewsletter(supabase).then((d) => d.settings), loadSiteArticles()]);
    const read = await readSources(supabase, issue);
    if (!read.ok) return read;
    const { inputs, sources, budgetNotes } = read;
    const tables = issue.data_ideas.filter((idea) => idea.checked);
    const user = draftUser({
      audience: issue.audience || settings.audience,
      ending: settings.ending,
      view: issue.view,
      points,
      tables,
      sources,
      siteArticles: site.articles,
      angle: issue.chosen_angle,
      today: today(),
    });
    const prompt = await loadPrompt(supabase, "newsletter_draft", { purpose: "Newsletter: write the draft" });
    if (!prompt.ok) return { ok: false, error: prompt.error };
    const result = await callClaudeAgent<unknown>({
      system: promptSystem(prompt.value, draftFixed(settings.voice)),
      content: [{ type: "text", text: user }],
      tool: DRAFT_TOOL as ClaudeTool,
      maxTokens: 12_000,
      timeoutMs: DRAFT_TIMEOUT_MS,
    });
    if (!result.ok) return { ok: false, error: `The draft could not be written: ${result.reason}` };
    const sourceUrls = inputs.flatMap((input) => (input.kind === "link" && input.url && input.text ? [input.url] : []));
    const parsed = parseDraft(result.input, { siteArticles: site.articles, sourceUrls });
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const parts: DraftParts = { article: parsed.article, email: parsed.email, linkedin: parsed.linkedin };
    const address = await addressPatchForArticle(supabase, issueId, parsed.article.slug);
    if (!address.ok) return address;
    const done = await updateIssue(supabase, issueId, { ...parts, ...address.patch, draft_basis: draftBasis(issue) });
    if (!done.ok) return done;
    const notes = [
      ...(site.error ? [`The list of site articles could not be loaded (${site.error}), so the draft has no internal links. Add them by hand.`] : []),
      ...budgetNotes,
      ...parsed.notes,
    ];
    return { ok: true, issue: done.issue, notes };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The draft could not be written." };
  }
}
