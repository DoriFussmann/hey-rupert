import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import {
  isHttpUrl,
  DEFAULT_SETTINGS,
  asIdeaSources,
  asSettings,
  sortIdeas,
  type IdeaOrigin,
  type IdeaStatus,
  type NewsletterIdea,
  type NewsletterSettings,
  type NewsletterSource,
} from "./core.ts";
import { DEFAULT_SOURCES } from "./defaults.ts";

type ServiceClient = ReturnType<typeof createServiceClient>;

export const NEWSLETTER_TABLES_MISSING =
  "The newsletter tables are missing. Run portal/supabase/newsletter.sql in the Supabase SQL editor, then reload.";

export function newsletterTableError(message: string, code?: string) {
  return code === "42P01" || message.includes("newsletter_") || message.toLowerCase().includes("schema cache");
}

/** A readable message for a database error. */
export function newsletterErrorMessage(error: { message: string; code?: string }) {
  return newsletterTableError(error.message, error.code) ? NEWSLETTER_TABLES_MISSING : error.message;
}

export type NewsletterData = {
  settings: NewsletterSettings;
  /** Which settings have a saved value (the rest use the default). */
  settingsSaved: Record<keyof NewsletterSettings, boolean>;
  sources: NewsletterSource[];
  /** True when nothing is saved and `sources` is the suggested default list. */
  sourcesAreDefaults: boolean;
  ideas: NewsletterIdea[];
  error: string | null;
};

function defaultSources(): NewsletterSource[] {
  return DEFAULT_SOURCES.map((source, index) => ({
    id: `default-${index}`,
    name: source.name,
    url: source.url,
    enabled: true,
    last_scanned_at: null,
    last_error: null,
    created_at: "",
  }));
}

function asIdea(row: Record<string, unknown>): NewsletterIdea {
  const status = row.status === "used" || row.status === "dismissed" ? row.status : "open";
  const origin = row.origin === "scan" || row.origin === "suggested" ? row.origin : "manual";
  return {
    id: String(row.id),
    title: String(row.title ?? ""),
    notes: String(row.notes ?? ""),
    audience: typeof row.audience === "string" && row.audience ? row.audience : null,
    status: status as IdeaStatus,
    origin: origin as IdeaOrigin,
    score: typeof row.score === "number" ? row.score : null,
    score_reason: typeof row.score_reason === "string" ? row.score_reason : null,
    sources: asIdeaSources(row.sources),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

/**
 * Everything the Newsletter page shows. Never fails: when a table is missing
 * or unreadable the defaults apply, and `error` says why.
 */
export async function loadNewsletter(supabase: ServiceClient): Promise<NewsletterData> {
  const empty: NewsletterData = {
    settings: DEFAULT_SETTINGS,
    settingsSaved: { audience: false, voice: false, ending: false, from_name: false, postal_address: false },
    sources: defaultSources(),
    sourcesAreDefaults: true,
    ideas: [],
    error: null,
  };
  try {
    const [settingsRes, sourcesRes, ideasRes] = await Promise.all([
      supabase.from("newsletter_settings").select("key, value"),
      supabase.from("newsletter_sources").select("*").order("created_at", { ascending: true }),
      supabase.from("newsletter_ideas").select("*").order("created_at", { ascending: false }),
    ]);
    const failed = settingsRes.error ?? sourcesRes.error ?? ideasRes.error;
    if (failed) return { ...empty, error: newsletterErrorMessage(failed) };

    const raw: Record<string, unknown> = {};
    for (const row of settingsRes.data ?? []) raw[row.key as string] = row.value;
    const saved = (key: keyof NewsletterSettings) => {
      const value = raw[key];
      return Boolean(value && typeof value === "object" && typeof (value as { text?: unknown }).text === "string" && (value as { text: string }).text.trim());
    };

    // Saved addresses are checked again on the way out: only http(s) reaches a link.
    const sourceRows = ((sourcesRes.data ?? []) as NewsletterSource[]).filter((row) => isHttpUrl(row.url));
    const sources = sourceRows.length > 0 ? sourceRows.map((row) => ({ ...row, last_scanned_at: row.last_scanned_at ?? null, last_error: row.last_error ?? null })) : defaultSources();
    return {
      settings: asSettings(raw),
      settingsSaved: {
        audience: saved("audience"),
        voice: saved("voice"),
        ending: saved("ending"),
        from_name: saved("from_name"),
        postal_address: saved("postal_address"),
      },
      sources,
      sourcesAreDefaults: sourceRows.length === 0,
      ideas: sortIdeas((ideasRes.data ?? []).map((row) => asIdea(row as Record<string, unknown>))),
      error: null,
    };
  } catch (err) {
    return { ...empty, error: err instanceof Error ? err.message : "Unable to load the newsletter." };
  }
}
