"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isClaudeConfigured } from "@/lib/anthropic";
import { isServiceRoleConfigured } from "@/lib/env";
import { buildProfileFromFiles, loadMatchOnlyClient, type BuiltFrom } from "@/lib/match-only-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The Matching Only client page (lib/match-only.ts).

async function openClient(clientId: string) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") {
    return { ok: false as const, error: "You do not have permission to do that." };
  }
  if (!isServiceRoleConfigured()) {
    return { ok: false as const, error: "Service role key is not configured." };
  }
  if (!/^[0-9a-f-]{36}$/i.test(String(clientId ?? ""))) return { ok: false as const, error: "Unknown client." };
  const supabase = createServiceClient();
  const loaded = await loadMatchOnlyClient(supabase, clientId);
  if (!loaded.ok) return loaded;
  return { ok: true as const, supabase, client: loaded.client, actor: user.email ?? null };
}

/** Build Profile: AI reads the files and the website and saves the company profile. */
export async function buildMatchOnlyProfile(
  clientId: string,
): Promise<{ ok: true; from: BuiltFrom } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };
  try {
    const built = await buildProfileFromFiles(access.supabase, access.client, access.actor);
    if (!built.ok) return built;
    revalidatePath(`/admin/clients/${clientId}`);
    revalidatePath(`/admin/clients/${clientId}/profile`);
    revalidatePath("/admin/matching");
    revalidatePath("/portal", "layout");
    return built;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The profile could not be built." };
  }
}
