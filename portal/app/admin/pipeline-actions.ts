"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import type { PersonRef } from "@/lib/pipeline/core";
import { cleanPercent } from "@/lib/pipeline/estimate";
import { saveConversionEstimate, savePipelineEntry, snoozeFollowUp, type PipelineSave } from "@/lib/pipeline/server";
import { dayIn } from "@/lib/prospects/core";
import { ADMIN_TIME_ZONE } from "@/lib/prospects/server";
import { createServiceClient } from "@/lib/supabase/admin";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function access() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? null };
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);

/** The person as sent by the browser, checked: exactly one id, well formed. */
function personOf(input: unknown): PersonRef | null {
  if (!input || typeof input !== "object") return null;
  const { prospectId, clientId } = input as { prospectId?: unknown; clientId?: unknown };
  if (validId(clientId) && prospectId == null) return { clientId };
  if (validId(prospectId) && clientId == null) return { prospectId };
  return null;
}

function refresh(person: PersonRef) {
  revalidatePath("/admin");
  if (person.prospectId) revalidatePath(`/admin/prospects/${person.prospectId}`);
}

/** Saves a note and the follow-up (day and next step) for someone in the pipeline. Sends nothing. */
export async function savePipeline(person: PersonRef, save: PipelineSave): Promise<Result<{ changed: boolean }>> {
  const a = await access();
  if (!a.ok) return a;
  const who = personOf(person);
  if (!who) return { ok: false, error: "Unknown person." };
  const result = await savePipelineEntry(
    a.supabase,
    who,
    { note: String(save?.note ?? ""), nextStep: String(save?.nextStep ?? ""), dueOn: String(save?.dueOn ?? "") },
    a.email,
  );
  if (result.ok) refresh(who);
  return result;
}

const SNOOZE_DAYS = [1, 3, 7, 14, 30];

/** Moves the open follow-up to a few days from today. */
export async function snoozePipeline(person: PersonRef, days: number): Promise<Result<object>> {
  const a = await access();
  if (!a.ok) return a;
  const who = personOf(person);
  if (!who) return { ok: false, error: "Unknown person." };
  if (!SNOOZE_DAYS.includes(days)) return { ok: false, error: "Choose how long to wait." };
  const result = await snoozeFollowUp(a.supabase, who, dayIn(ADMIN_TIME_ZONE), days);
  if (result.ok) refresh(who);
  return result;
}

/** Records the admin's estimate (whole percent, 0 to 100) that this person becomes a client. Sends nothing. */
export async function saveEstimate(person: PersonRef, percent: number): Promise<Result<{ changed: boolean }>> {
  const a = await access();
  if (!a.ok) return a;
  const who = personOf(person);
  if (!who) return { ok: false, error: "Unknown person." };
  const value = typeof percent === "number" ? cleanPercent(percent) : null;
  if (value === null) return { ok: false, error: "Enter a whole number from 0 to 100." };
  const result = await saveConversionEstimate(a.supabase, who, value, a.email);
  if (result.ok && result.changed) refresh(who);
  return result;
}
