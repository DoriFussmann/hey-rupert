"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { callGuideProblems } from "@/lib/call-guide/core";
import { saveCallGuideVersion } from "@/lib/call-guide/server";
import { PREP_BUSY, writeCallPrep } from "@/lib/call-guide/prep-server";

export type SaveCallGuideResult = { ok: true; version: number; unchanged: boolean } | { ok: false; error: string };

/** Saves the Call Guide as its next version and makes it the one in use. */
export async function saveCallGuide(content: string, note = ""): Promise<SaveCallGuideResult> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };

  const problems = callGuideProblems(content);
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  const saved = await saveCallGuideVersion(createServiceClient(), content, note, user.email ?? null);
  if (!saved.ok) return saved;
  revalidatePath("/admin/call-guide");
  return { ok: true, version: saved.value.version, unchanged: saved.value.unchanged };
}

/** `running`: another run already holds the claim (another tab, a reload mid-run); nothing was started. */
export type TalkingPointsResult = { ok: true } | { ok: false; error: string; running?: boolean };

/** Writes (or rewrites) the talking points for one company. Saved on the page; nothing is sent. */
export async function writeTalkingPoints(prospectId: string): Promise<TalkingPointsResult> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  if (typeof prospectId !== "string" || !/^[0-9a-f-]{36}$/i.test(prospectId)) return { ok: false, error: "Pick a company first." };

  const result = await writeCallPrep(createServiceClient(), prospectId, user.email ?? null);
  revalidatePath("/admin/call-guide");
  if (result.ok) return { ok: true };
  return { ok: false, error: result.error, running: result.error === PREP_BUSY };
}
