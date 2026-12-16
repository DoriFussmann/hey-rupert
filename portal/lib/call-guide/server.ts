import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { CALL_GUIDE_MIGRATION_MISSING, CALL_GUIDE_NOTE_MAX, CALL_GUIDE_SLUG } from "./core";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function guideError(message: string, code?: string) {
  if (
    code === "42P01" ||
    code === "42703" ||
    code === "42883" ||
    code === "PGRST202" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    /call_guide_save_version|form_template_versions|active_version/.test(message)
  ) {
    return CALL_GUIDE_MIGRATION_MISSING;
  }
  return message;
}

export type CallGuideVersion = {
  version: number;
  note: string;
  createdBy: string | null;
  createdAt: string;
  content: string;
};

export type CallGuide = {
  /** The active text; empty when the SQL has not been run. */
  content: string;
  version: number | null;
  updatedAt: string | null;
  /** Newest first. */
  versions: CallGuideVersion[];
};

/** The active text of the guide, as plain markdown; null when it has not been set up. For features that read the guide as a standard. */
export async function loadCallGuideText(supabase: ServiceClient): Promise<string | null> {
  const { data, error } = await supabase.from("form_templates").select("content").eq("slug", CALL_GUIDE_SLUG).maybeSingle();
  if (error || !data) return null;
  const content = String(data.content ?? "").trim();
  return content || null;
}

/** The guide with its saved versions. */
export async function loadCallGuide(supabase: ServiceClient): Promise<Result<CallGuide>> {
  const [template, versions] = await Promise.all([
    supabase.from("form_templates").select("content, active_version, updated_at").eq("slug", CALL_GUIDE_SLUG).maybeSingle(),
    supabase
      .from("form_template_versions")
      .select("version, content, note, created_by, created_at")
      .eq("slug", CALL_GUIDE_SLUG)
      .order("version", { ascending: false })
      .limit(50),
  ]);
  if (template.error) return { ok: false, error: guideError(template.error.message, template.error.code) };
  if (versions.error) return { ok: false, error: guideError(versions.error.message, versions.error.code) };
  const row = template.data;
  return {
    ok: true,
    value: {
      content: String(row?.content ?? "").trim(),
      version: row?.active_version != null ? Number(row.active_version) : null,
      updatedAt: row?.updated_at != null ? String(row.updated_at) : null,
      versions: (versions.data ?? []).map((entry) => ({
        version: Number(entry.version),
        note: String(entry.note ?? ""),
        createdBy: entry.created_by != null ? String(entry.created_by) : null,
        createdAt: String(entry.created_at ?? ""),
        content: String(entry.content ?? ""),
      })),
    },
  };
}

/** Saves the text as the next version and makes it active. The same text again is not a new version. */
export async function saveCallGuideVersion(
  supabase: ServiceClient,
  content: string,
  note: string,
  actor: string | null,
): Promise<Result<{ version: number; unchanged: boolean }>> {
  const { data, error } = await supabase.rpc("call_guide_save_version", {
    p_content: content,
    p_note: note.trim().slice(0, CALL_GUIDE_NOTE_MAX),
    p_actor: actor,
  });
  if (error) return { ok: false, error: guideError(error.message, error.code) };
  const row = (data ?? {}) as { version?: number; unchanged?: boolean };
  return { ok: true, value: { version: Number(row.version ?? 0), unchanged: row.unchanged === true } };
}
