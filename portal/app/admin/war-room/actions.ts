"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { clearAttention, restoreAttention } from "@/lib/outreach/war-room-cleared-server";
import { createServiceClient } from "@/lib/supabase/admin";

type ActionResult = { ok: true } | { ok: false; error: string };

const LEVELS = new Set(["now", "watch", "soon"]);
const MAX = 500;
const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

/** Clears "Needs attention" lines: they leave the list and the headline until their condition changes. */
export async function clearAttentionAction(items: { key: string; level: string; who: string; what: string }[]): Promise<ActionResult> {
  const { user } = await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false, error: "The War Room needs the service role key." };
  const rows = (Array.isArray(items) ? items : [])
    .slice(0, MAX)
    .map((i) => ({ key: text(i?.key, 300), level: text(i?.level, 10), who: text(i?.who, 200), what: text(i?.what, 1000) }))
    .filter((i): i is { key: string; level: "now" | "watch" | "soon"; who: string; what: string } => Boolean(i.key) && LEVELS.has(i.level));
  const result = await clearAttention(createServiceClient(), rows, user?.id ?? null);
  if (!result.ok) return result;
  // So a copy of the page the browser kept (it keeps one for half a minute) doesn't show the old list.
  revalidatePath("/admin/war-room");
  return { ok: true };
}

/** Puts cleared lines back on the list. */
export async function restoreAttentionAction(keys: string[]): Promise<ActionResult> {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false, error: "The War Room needs the service role key." };
  const list = (Array.isArray(keys) ? keys : []).slice(0, MAX).map((k) => text(k, 300)).filter(Boolean);
  const result = await restoreAttention(createServiceClient(), list);
  if (!result.ok) return result;
  // So a copy of the page the browser kept (it keeps one for half a minute) doesn't show the old list.
  revalidatePath("/admin/war-room");
  return { ok: true };
}
