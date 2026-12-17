"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { checkMeetCall } from "@/lib/calls/meet-server";
import { analyzeTranscript, decideFacts, followUpFromCall, notePromises, saveTranscript, type FactChoice } from "@/lib/prospects/call-review-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Call transcripts on the prospect page. Admin only. Nothing here sends anything.

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function access() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? null };
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);

function refresh(prospectId: string) {
  revalidatePath(`/admin/prospects/${prospectId}`);
  revalidatePath("/admin");
}

/** Saves (or replaces) the transcript of a call. The review is run by a separate call, so a failed review never loses the text. */
export async function saveCallTranscript(prospectId: string, callId: string, body: string): Promise<Result<{ id: string }>> {
  const a = await access();
  if (!a.ok) return a;
  if (!validId(prospectId) || !validId(callId)) return { ok: false, error: "Unknown call." };
  const result = await saveTranscript(a.supabase, { prospectId, callId, body, actor: a.email });
  if (result.ok) revalidatePath(`/admin/prospects/${prospectId}`);
  return result;
}

/** Runs the AI review of a transcript (a minute or two for a long call). */
export async function analyzeCallTranscript(prospectId: string, transcriptId: string): Promise<Result<object>> {
  const a = await access();
  if (!a.ok) return a;
  if (!validId(prospectId) || !validId(transcriptId)) return { ok: false, error: "Unknown transcript." };
  const result = await analyzeTranscript(a.supabase, transcriptId, a.email);
  revalidatePath(`/admin/prospects/${prospectId}`);
  return result;
}

/** Accepts or dismisses proposed facts. */
export async function decideCallFacts(prospectId: string, transcriptId: string, choices: FactChoice[]): Promise<Result<{ decided: number; conflicts: number }>> {
  const a = await access();
  if (!a.ok) return a;
  if (!validId(prospectId) || !validId(transcriptId) || !Array.isArray(choices)) return { ok: false, error: "Unknown transcript." };
  const clean = choices
    .slice(0, 50)
    .filter((c) => c && typeof c.key === "string" && (c.decision === "accept" || c.decision === "dismiss"))
    .map((c) => ({ key: c.key.slice(0, 600), decision: c.decision, choice: c.choice === "keep" || c.choice === "replace" ? c.choice : null }));
  const result = await decideFacts(a.supabase, transcriptId, clean, a.email);
  if (result.ok) refresh(prospectId);
  return result;
}

/** Sets the next step agreed on the call as the open follow-up. */
export async function setFollowUpFromCall(prospectId: string, transcriptId: string, pickedDay: string | null): Promise<Result<{ dueOn: string }>> {
  const a = await access();
  if (!a.ok) return a;
  if (!validId(prospectId) || !validId(transcriptId)) return { ok: false, error: "Unknown transcript." };
  const result = await followUpFromCall(a.supabase, transcriptId, typeof pickedDay === "string" ? pickedDay : null, a.email);
  if (result.ok) refresh(prospectId);
  return result;
}

/** Adds the promises made on the call as a pipeline note. */
export async function addPromisesNote(prospectId: string, transcriptId: string): Promise<Result<object>> {
  const a = await access();
  if (!a.ok) return a;
  if (!validId(prospectId) || !validId(transcriptId)) return { ok: false, error: "Unknown transcript." };
  const result = await notePromises(a.supabase, transcriptId, a.email);
  if (result.ok) refresh(prospectId);
  return result;
}

/**
 * Check Now: looks for this call's transcript in Google Meet (the scheduled fetch, for one call).
 * When one is saved, the page starts its review the same way as after a paste.
 */
export async function checkMeetTranscript(prospectId: string, callId: string): Promise<Result<{ transcriptId: string | null; message: string }>> {
  const a = await access();
  if (!a.ok) return a;
  if (!validId(prospectId) || !validId(callId)) return { ok: false, error: "Unknown call." };
  const { data: call } = await a.supabase.from("prospect_calls").select("prospect_id").eq("id", callId).maybeSingle<{ prospect_id: string }>();
  if (!call || call.prospect_id !== prospectId) return { ok: false, error: "Unknown call." };
  const result = await checkMeetCall(a.supabase, callId);
  revalidatePath(`/admin/prospects/${prospectId}`);
  if (!result.ok) return result;
  if (result.status === "saved") return { ok: true, transcriptId: result.transcriptId, message: "Transcript fetched from Google Meet." };
  return { ok: true, transcriptId: null, message: result.message };
}
