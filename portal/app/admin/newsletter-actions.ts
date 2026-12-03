"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import {
  SETTING_KEYS,
  SETTING_LIMITS,
  SETTINGS_WITHOUT_DEFAULT,
  asIdeaSources,
  ideaProblems,
  normalizeUrl,
  sourceProblems,
  type IdeaStatus,
  type IdeaSource,
  type SettingKey,
} from "@/lib/newsletter/core";
import { DEFAULT_SOURCES } from "@/lib/newsletter/defaults";
import type { ScanResult } from "@/lib/newsletter/scan";
import { scanSources } from "@/lib/newsletter/scan-server";
import { newsletterErrorMessage } from "@/lib/newsletter/server";
import { createServiceClient } from "@/lib/supabase/admin";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const PATH = "/admin/newsletter";
const NO_PERMISSION = "You do not have permission to do that.";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Guard = { ok: true; email: string | null; supabase: ReturnType<typeof createServiceClient> } | { ok: false; error: string };

async function guard(): Promise<Guard> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: NO_PERMISSION };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  return { ok: true, email: user.email ?? null, supabase: createServiceClient() };
}

function fail(error: { message: string; code?: string }): { ok: false; error: string } {
  if (error.code === "23505") return { ok: false, error: "That web address is already in the list." };
  return { ok: false, error: newsletterErrorMessage(error) };
}

function text(raw: unknown) {
  return typeof raw === "string" ? raw.trim() : "";
}

const SETTING_LABEL: Record<SettingKey, string> = {
  audience: "The default audience",
  voice: "The voice",
  ending: "The standard ending",
  from_name: "The from name",
  postal_address: "The postal address",
};

/** Saves the settings given (any of the setting keys). A field left out is not touched. */
export async function saveNewsletterSettings(raw: Partial<Record<SettingKey, string>>): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  const rows: { key: SettingKey; value: { text: string } }[] = [];
  const problems: string[] = [];
  for (const key of SETTING_KEYS) {
    if (!raw || raw[key] === undefined) continue;
    const value = text(raw[key]);
    if (!value) problems.push(`${SETTING_LABEL[key]} cannot be empty. Use ${SETTINGS_WITHOUT_DEFAULT.includes(key) ? "Clear" : "Reset to Default"} instead.`);
    else if (value.length > SETTING_LIMITS[key]) problems.push(`${SETTING_LABEL[key]} is too long. Keep it to ${SETTING_LIMITS[key].toLocaleString("en-US")} characters.`);
    else rows.push({ key, value: { text: value } });
  }
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  if (rows.length === 0) return { ok: false, error: "Nothing to save." };
  const now = new Date().toISOString();
  const { error } = await g.supabase
    .from("newsletter_settings")
    .upsert(rows.map((row) => ({ ...row, updated_by: g.email, updated_at: now })), { onConflict: "key" });
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

/** Deletes the saved value so the default applies again. */
export async function resetNewsletterSetting(key: SettingKey): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!SETTING_KEYS.includes(key)) return { ok: false, error: "Unknown setting." };
  const { error } = await g.supabase.from("newsletter_settings").delete().eq("key", key);
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

export async function addNewsletterSource(raw: { name: string; url: string }): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  const problems = sourceProblems(raw);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  const url = text(raw.url);
  const existing = await g.supabase.from("newsletter_sources").select("url");
  if (existing.error) return fail(existing.error);
  if ((existing.data ?? []).some((row) => normalizeUrl(String(row.url)) === normalizeUrl(url))) {
    return { ok: false, error: "That web address is already in the list." };
  }
  const { error } = await g.supabase.from("newsletter_sources").insert({ name: text(raw.name), url });
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

export async function updateNewsletterSource(id: string, raw: { name: string; url: string; enabled: boolean }): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(id))) return { ok: false, error: "Unknown source." };
  const problems = sourceProblems(raw);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  const url = text(raw.url);
  const existing = await g.supabase.from("newsletter_sources").select("id, url");
  if (existing.error) return fail(existing.error);
  if ((existing.data ?? []).some((row) => row.id !== id && normalizeUrl(String(row.url)) === normalizeUrl(url))) {
    return { ok: false, error: "That web address is already in the list." };
  }
  const { error } = await g.supabase
    .from("newsletter_sources")
    .update({ name: text(raw.name), url, enabled: raw.enabled === true })
    .eq("id", id);
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

export async function deleteNewsletterSource(id: string): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(id))) return { ok: false, error: "Unknown source." };
  const { error } = await g.supabase.from("newsletter_sources").delete().eq("id", id);
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

/** Saves the suggested list. Only when nothing is saved yet, so it never doubles up. */
export async function saveDefaultSources(): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  const existing = await g.supabase.from("newsletter_sources").select("id", { count: "exact", head: true });
  if (existing.error) return fail(existing.error);
  if ((existing.count ?? 0) > 0) return { ok: false, error: "Sources are already saved." };
  const { error } = await g.supabase.from("newsletter_sources").insert(DEFAULT_SOURCES.map((source) => ({ name: source.name, url: source.url })));
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

type IdeaInput = { title: string; notes: string; audience: string; sources: IdeaSource[] };

function ideaFields(raw: IdeaInput) {
  return {
    title: text(raw.title),
    notes: typeof raw.notes === "string" ? raw.notes.trim() : "",
    audience: text(raw.audience) || null,
    sources: asIdeaSources(raw.sources),
  };
}

export async function addNewsletterIdea(raw: IdeaInput): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  const problems = ideaProblems(raw);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  const { error } = await g.supabase.from("newsletter_ideas").insert({ ...ideaFields(raw), origin: "manual" });
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

/** Changes an idea. Send the fields to change; the title, notes, audience and sources are checked when given. */
export async function updateNewsletterIdea(
  id: string,
  raw: Partial<IdeaInput> & { status?: IdeaStatus },
): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(id))) return { ok: false, error: "Unknown idea." };
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (raw.status !== undefined) {
    if (raw.status !== "open" && raw.status !== "used" && raw.status !== "dismissed") return { ok: false, error: "Unknown status." };
    patch.status = raw.status;
  }
  if (raw.title !== undefined || raw.notes !== undefined || raw.audience !== undefined || raw.sources !== undefined) {
    const problems = ideaProblems({ title: raw.title ?? "kept", notes: raw.notes, audience: raw.audience, sources: raw.sources });
    if (problems.length > 0) return { ok: false, error: problems.join(" ") };
    if (raw.title !== undefined) patch.title = text(raw.title);
    if (raw.notes !== undefined) patch.notes = String(raw.notes ?? "").trim();
    if (raw.audience !== undefined) patch.audience = text(raw.audience) || null;
    if (raw.sources !== undefined) patch.sources = asIdeaSources(raw.sources);
  }
  const { error } = await g.supabase.from("newsletter_ideas").update(patch).eq("id", id);
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

export async function deleteNewsletterIdea(id: string): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(id))) return { ok: false, error: "Unknown idea." };
  const { error } = await g.supabase.from("newsletter_ideas").delete().eq("id", id);
  if (error) return fail(error);
  revalidatePath(PATH);
  return { ok: true };
}

/** Reads the saved source sites and puts scored topic ideas into the Idea Bank. Never throws. */
export async function scanForTopics(): Promise<ScanResult> {
  const g = await guard();
  if (!g.ok) return g;
  try {
    return await scanSources(g.supabase);
  } finally {
    // The sources' last scan times change even when the scan fails.
    revalidatePath(PATH);
  }
}
