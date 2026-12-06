// Push to Night Ventures in the database: making the single-use export link
// (the push action) and claiming it (the public export route). The database
// client is passed in, so tests run both against fake-db.ts. Relative imports
// only, no server code. Only the SHA-256 hash of a token is ever stored; the
// token itself exists only in the link that is opened.
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./send-run.ts";
import { EXPORT_TTL_MS, articleFingerprint, buildExportPayload, isExportToken, nightVenturesImportUrl, type ExportPayload } from "./push.ts";
import { siteRuleProblems } from "./site-rules.ts";
import { asArticle } from "./write.ts";

type DbError = { message: string; code?: string } | null;
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export const PUSH_MIGRATION_MISSING = "Pushing to Night Ventures is not set up in the database yet. Run portal/supabase/newsletter_push.sql in the Supabase SQL editor, then try again.";

/** Whether a database error means newsletter_push.sql has not been run. */
export function isPushSchemaMissing(error: { message: string; code?: string }): boolean {
  const named = /newsletter_exports|pushed_at|pushed_basis|newsletter_issues_step_check/.test(error.message);
  if (["42P01", "PGRST205", "42703", "PGRST204", "23514"].includes(error.code ?? "")) return named;
  return named && /does not exist|could not find|violates check constraint/i.test(error.message);
}

function message(error: { message: string; code?: string }): string {
  return isPushSchemaMissing(error) ? PUSH_MIGRATION_MISSING : error.message;
}

/** A new export token: 32 random bytes as hex. */
export function newExportToken(): string {
  return randomBytes(32).toString("hex");
}

/** What is stored for a token: its SHA-256, as hex. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export type PushDeps = {
  now: () => Date;
  newToken: () => string;
  /** The slugs of the site's articles (from its feed), so links to unknown articles are caught; null when the list could not be loaded (then only the links' form is checked). */
  siteSlugs?: () => Promise<string[] | null>;
};

/** Export rows older than this are removed at each push (all long expired or used). */
export const EXPORT_ROWS_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * The push: the issue must have a draft that meets every site rule, and the
 * article the admin was looking at (`shownBasis`, its fingerprint) must be
 * the one saved, so what was previewed is what is pushed. Links to site
 * articles are checked against the site's list when `siteSlugs` can load it.
 * Then rows over a day old are removed, the issue's
 * older unused links are removed, a new token is stored as its hash with a
 * ten-minute expiry, and `pushed_at` and `pushed_basis` are set (not
 * `updated_at`: a push is not an edit). Returns TNV's page to open.
 */
export async function pushIssueRun(db: Db, issueId: string, shownBasis: string | null, deps: PushDeps): Promise<Result<{ url: string; pushed_at: string; pushed_basis: string }>> {
  const loaded = await db.from("newsletter_issues").select("id, article").eq("id", issueId).maybeSingle();
  if (loaded.error) return { ok: false, error: message(loaded.error) };
  if (!loaded.data) return { ok: false, error: "Issue not found." };
  const article = asArticle((loaded.data as Record<string, unknown>).article);
  if (!article) return { ok: false, error: "Write the draft first." };
  const basis = articleFingerprint(article);
  if (shownBasis !== null && shownBasis !== basis) return { ok: false, error: "The draft was changed somewhere else since this page loaded. Reload the page to see the version that would be pushed." };
  const slugs = deps.siteSlugs ? await deps.siteSlugs().catch(() => null) : null;
  const problems = siteRuleProblems(article, slugs && slugs.length > 0 ? { siteSlugs: slugs } : {});
  if (problems.length > 0) return { ok: false, error: `Fix the Site Rules first. ${problems.join(" ")}` };

  const now = deps.now();
  const token = deps.newToken();
  if (!isExportToken(token)) return { ok: false, error: "The link could not be made. Try again." };
  const cleared = (await db.from("newsletter_exports").delete().eq("issue_id", issueId).is("used_at", null)) as { error: DbError };
  if (cleared.error) return { ok: false, error: message(cleared.error) };
  // Housekeeping: rows over a day old (every issue's) are long expired or used.
  const old = (await db.from("newsletter_exports").delete().lt("created_at", new Date(now.getTime() - EXPORT_ROWS_KEPT_MS).toISOString())) as { error: DbError };
  if (old.error) return { ok: false, error: message(old.error) };
  const stored = (await db
    .from("newsletter_exports")
    .insert({ token_hash: hashToken(token), issue_id: issueId, expires_at: new Date(now.getTime() + EXPORT_TTL_MS).toISOString(), created_at: now.toISOString() })) as { error: DbError };
  if (stored.error) return { ok: false, error: message(stored.error) };
  const pushedAt = now.toISOString();
  const marked = await db.from("newsletter_issues").update({ pushed_at: pushedAt, pushed_basis: basis }).eq("id", issueId).select("id");
  if (marked.error) return { ok: false, error: message(marked.error) };
  if (!marked.data || (marked.data as unknown[]).length === 0) return { ok: false, error: "Issue not found." };
  return { ok: true, url: nightVenturesImportUrl(token), pushed_at: pushedAt, pushed_basis: basis };
}

/** What the export route answers: the letter, a link that is not (or no longer) valid, or a failure on our side. */
export type ClaimResult = { kind: "letter"; payload: ExportPayload } | { kind: "expired" } | { kind: "error" };

/**
 * The export route's work for a token, after the origin check. The token's
 * shape is checked before any database call. A token that is unknown,
 * expired or used, an issue that is gone, and a letter that no longer meets
 * the site rules or was edited since the push all give "expired" (the route
 * says the same for each). The token is used up by ONE conditional update
 * (still unused and unexpired), and the letter is served only when that
 * update changed a row: of two requests at once, exactly one gets it.
 */
export async function claimExportRun(db: Db, token: string, deps: { now: () => Date }): Promise<ClaimResult> {
  if (!isExportToken(token)) return { kind: "expired" };
  const hash = hashToken(token);
  const now = deps.now();
  const nowIso = now.toISOString();

  const found = await db.from("newsletter_exports").select("issue_id, expires_at, used_at").eq("token_hash", hash).maybeSingle();
  if (found.error) return { kind: "error" };
  const row = found.data as { issue_id?: unknown; expires_at?: unknown; used_at?: unknown } | null;
  if (!row || row.used_at || typeof row.expires_at !== "string" || !(Date.parse(row.expires_at) > now.getTime())) return { kind: "expired" };
  const issueId = String(row.issue_id ?? "");

  const issue = await db.from("newsletter_issues").select("id, article, pushed_basis").eq("id", issueId).maybeSingle();
  if (issue.error) return { kind: "error" };
  if (!issue.data) return { kind: "expired" };
  const data = issue.data as Record<string, unknown>;
  const article = asArticle(data.article);
  if (!article || siteRuleProblems(article).length > 0 || articleFingerprint(article) !== String(data.pushed_basis ?? "")) return { kind: "expired" };

  const claimed = await db.from("newsletter_exports").update({ used_at: nowIso }).eq("token_hash", hash).is("used_at", null).gt("expires_at", nowIso).select("token_hash");
  if (claimed.error) return { kind: "error" };
  if (!Array.isArray(claimed.data) || claimed.data.length !== 1) return { kind: "expired" };
  return { kind: "letter", payload: buildExportPayload(article, issueId, now) };
}
