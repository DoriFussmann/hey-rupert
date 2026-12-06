"use server";

import { confirmationProblem, type SendConfirmation } from "@/lib/newsletter/send-confirm";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { isArticleUrl, type ContactStatus } from "@/lib/newsletter/send";
import type { CancelResult, RunResult } from "@/lib/newsletter/send-run";
import {
  addContact,
  cancelScheduled,
  checkArticleLive,
  type LiveCheck,
  saveArticleUrl,
  sendIssue,
  sendTest,
  setContactStatus as setStatus,
  syncContacts,
  updateContact,
} from "@/lib/newsletter/send-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Server actions for the newsletter's contacts and Send step. Admin only,
// like every action in newsletter-actions.ts. Sending runs on the issue
// page, which allows 300 seconds.

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const LIST_PATH = "/admin/newsletter";
const NO_PERMISSION = "You do not have permission to do that.";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Guard = { ok: true; supabase: ReturnType<typeof createServiceClient> } | { ok: false; error: string };

async function guard(): Promise<Guard> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: NO_PERMISSION };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  return { ok: true, supabase: createServiceClient() };
}

function refresh(issueId?: string) {
  revalidatePath(LIST_PATH);
  if (issueId) revalidatePath(`${LIST_PATH}/issues/${issueId}`);
}

function ids(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const list = raw.map(String);
  return list.every((id) => ID.test(id)) ? list : null;
}

/** Adds and tags contacts from Clients and Prospects. Nobody's subscription status changes. */
export async function syncNewsletterContacts(): Promise<Result<{ added: number; updated: number }>> {
  const g = await guard();
  if (!g.ok) return g;
  const result = await syncContacts(g.supabase);
  if (result.ok) refresh();
  return result;
}

export async function addNewsletterContact(raw: { email: string; name?: string; tags?: string[] }): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  const result = await addContact(g.supabase, raw ?? { email: "" });
  if (result.ok) refresh();
  return result;
}

export async function updateNewsletterContact(id: string, raw: { name?: string; tags?: string[] }): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(id))) return { ok: false, error: "Unknown contact." };
  const result = await updateContact(g.supabase, id, raw ?? {});
  if (result.ok) refresh();
  return result;
}

/** Unsubscribes or resubscribes. Resubscribing someone who unsubscribed themselves needs `confirmed` (they asked for it). */
export async function setContactStatus(id: string, status: ContactStatus, confirmed = false): Promise<Result> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(id))) return { ok: false, error: "Unknown contact." };
  const result = await setStatus(g.supabase, id, status, confirmed === true);
  if (result.ok) refresh();
  return result;
}

/** Saves the address of the issue's article on heyrupert.com. An empty value clears it. */
export async function saveIssueArticleUrl(issueId: string, url: string): Promise<Result<{ article_url: string | null }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const value = typeof url === "string" ? url.trim() : "";
  if (value && !isArticleUrl(value)) return { ok: false, error: "The article's web address must start with https://www.heyrupert.com/ or https://heyrupert.com/." };
  const result = await saveArticleUrl(g.supabase, issueId, value || null);
  if (!result.ok) return result;
  refresh(issueId);
  return { ok: true, article_url: value || null };
}

/** Whether the letter is on heyrupert.com yet: reads its address (saved by hand, else from the slug) and compares the page's title with the letter's. Admin only. */
export async function checkIssueArticleLive(issueId: string): Promise<Result<LiveCheck>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  return checkArticleLive(g.supabase, issueId);
}

/** The issue to the admin addresses only. */
export async function sendIssueTest(issueId: string): Promise<Result<{ to: string[] }>> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  return sendTest(g.supabase, issueId);
}

// Nothing goes to real people without two separate confirmations by the admin
// (CEO, 2026-12-05): the review of who gets it, then the final yes. The
// action itself checks for both, and that the number confirmed is the number
// about to be sent to, so no other caller can skip them.

/** Sends the issue now to the chosen contacts who are subscribed. Refused while the letter is not on the site (checked in sendIssue). A second call continues where a stopped one left off. */
export async function sendIssueNow(issueId: string, contactIds: string[], confirmed: SendConfirmation): Promise<RunResult> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const list = ids(contactIds);
  if (!list) return { ok: false, error: "Unknown recipients. Reload the page." };
  const unconfirmed = confirmationProblem(confirmed, list.length);
  if (unconfirmed) return { ok: false, error: unconfirmed };
  try {
    return await sendIssue(g.supabase, issueId, list);
  } finally {
    refresh(issueId);
  }
}

/** Schedules the issue through Resend for `at` (ISO time, within 30 days). */
export async function scheduleIssue(issueId: string, contactIds: string[], at: string, confirmed: SendConfirmation): Promise<RunResult> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const list = ids(contactIds);
  if (!list) return { ok: false, error: "Unknown recipients. Reload the page." };
  const unconfirmed = confirmationProblem(confirmed, list.length);
  if (unconfirmed) return { ok: false, error: unconfirmed };
  if (typeof at !== "string" || !at) return { ok: false, error: "Choose a date and time." };
  try {
    return await sendIssue(g.supabase, issueId, list, { scheduledFor: at });
  } finally {
    refresh(issueId);
  }
}

export async function cancelIssueSchedule(issueId: string): Promise<CancelResult> {
  const g = await guard();
  if (!g.ok) return g;
  if (!ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  try {
    return await cancelScheduled(g.supabase, issueId);
  } finally {
    refresh(issueId);
  }
}
