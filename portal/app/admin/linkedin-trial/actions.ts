"use server";

import { getAuthContext } from "@/lib/auth";
import {
  chatIdFrom,
  noteProblem,
  paths,
  profileIdentifier,
  requestBody,
  searchBody,
} from "@/lib/linkedin/core";
import { unipile, type ApiResult } from "@/lib/linkedin/unipile";

// The LinkedIn trial: admin only, nothing stored. Every write needs `confirmed`.

const refuse = (error: string): ApiResult => ({ ok: false, error, raw: null });

async function asAdmin(run: () => Promise<ApiResult>): Promise<ApiResult> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return refuse("You do not have permission to do that.");
  try {
    return await run();
  } catch (err) {
    return refuse(err instanceof Error ? err.message : "Something went wrong.");
  }
}

const UNCONFIRMED = "Tick the box to confirm first.";

export async function findByUrl(accountId: string, url: string) {
  return asAdmin(async () => {
    const identifier = profileIdentifier(url);
    if (!identifier) return refuse("Paste a profile URL like https://www.linkedin.com/in/name.");
    return unipile(paths.profile(accountId, identifier));
  });
}

export async function openProfile(accountId: string, userId: string) {
  return asAdmin(() => unipile(paths.profile(accountId, userId)));
}

export async function searchPeople(accountId: string, name: string, company: string) {
  return asAdmin(async () => {
    if (!name.trim()) return refuse("Type a name.");
    return unipile(paths.peopleSearch(accountId), searchBody(name, company));
  });
}

export async function sendConnectionRequest(accountId: string, userId: string, note: string, confirmed: boolean) {
  return asAdmin(async () => {
    if (confirmed !== true) return refuse(UNCONFIRMED);
    if (!userId) return refuse("Find a person first.");
    const problem = noteProblem(note);
    if (problem) return refuse(problem);
    return unipile(paths.relationRequests(accountId), requestBody(userId, note));
  });
}

export async function listSentRequests(accountId: string) {
  return asAdmin(() => unipile(paths.sentRequests(accountId)));
}

export async function withdrawRequest(accountId: string, requestId: string, confirmed: boolean) {
  return asAdmin(async () => {
    if (confirmed !== true) return refuse(UNCONFIRMED);
    return unipile(paths.cancelRequest(accountId, requestId), undefined, "POST");
  });
}

/** Writes in the existing chat with this person, or starts one in the classic inbox. */
export async function sendMessage(accountId: string, userId: string, text: string, confirmed: boolean) {
  return asAdmin(async () => {
    if (confirmed !== true) return refuse(UNCONFIRMED);
    const message = text.trim();
    if (!userId) return refuse("Find a person first.");
    if (!message) return refuse("Type a message.");
    const lookup = await unipile(paths.userChat(accountId, userId));
    const chatId = lookup.ok ? chatIdFrom(lookup.raw) : null;
    const sent = chatId
      ? await unipile(paths.sendInChat(accountId, chatId), { text: message })
      : await unipile(paths.startChat(accountId), { users_ids: userId, text: message });
    return { ...sent, raw: { chatLookup: lookup.raw, ...(lookup.ok ? {} : { chatLookupError: lookup.error }), send: sent.raw } };
  });
}

export async function listConnections(accountId: string) {
  return asAdmin(() => unipile(paths.relations(accountId)));
}

export async function listProfileViews(accountId: string) {
  return asAdmin(async () => {
    const tried: { path: string; error: string; raw: unknown }[] = [];
    for (const path of paths.profileViews(accountId)) {
      const result = await unipile(path);
      if (result.ok) return { ok: true, raw: { path_that_answered: path, response: result.raw } };
      tried.push({ path, error: result.error, raw: result.raw });
    }
    return { ok: false, error: tried[0]?.error ?? "No path to try.", raw: { tried } };
  });
}

export async function listChats(accountId: string) {
  return asAdmin(() => unipile(paths.chats(accountId)));
}

export async function listMessages(accountId: string, chatId: string) {
  return asAdmin(() => unipile(paths.messages(accountId, chatId)));
}
