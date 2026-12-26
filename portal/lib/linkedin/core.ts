// Pure helpers for the LinkedIn trial (Unipile API v2). No network, no env.
// Docs: https://developer.unipile.com/v2.0/reference

/** LinkedIn's limit on the note sent with a connection request. */
export const NOTE_LIMIT = 300;

export type Json = Record<string, unknown>;

export const asObject = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
export const asText = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** The `data` array of a Unipile list response. */
export const listOf = (body: unknown): Json[] => {
  const data = asObject(body).data;
  return Array.isArray(data) ? data.map(asObject) : [];
};

export const isAccountId = (v: string) => /^acc_[A-Za-z0-9_-]+$/.test(v);

/** One path segment, encoded. Dot segments would change the route, so they are refused. */
function segment(value: string) {
  if (!value || value === "." || value === "..") throw new Error("Missing or invalid id.");
  return encodeURIComponent(value);
}

function account(accountId: string) {
  if (!isAccountId(accountId)) throw new Error("Pick an account first.");
  return `/${accountId}`;
}

export const paths = {
  accounts: () => "/accounts/?limit=100",
  profile: (a: string, userId: string) => `${account(a)}/users/${segment(userId)}?with_sections=linkedin_experience`,
  peopleSearch: (a: string) => `${account(a)}/linkedin/search/people`,
  relationRequests: (a: string) => `${account(a)}/users/me/relation-requests`,
  sentRequests: (a: string) => `${account(a)}/users/me/relation-requests?type=sent&limit=50`,
  cancelRequest: (a: string, requestId: string) => `${account(a)}/users/me/relation-requests/${segment(requestId)}/cancel`,
  userChat: (a: string, userId: string) => `${account(a)}/users/${segment(userId)}/chat`,
  startChat: (a: string) => `${account(a)}/inboxes/CLASSIC_PRIMARY/chats/send`,
  sendInChat: (a: string, chatId: string) => `${account(a)}/chats/${segment(chatId)}/messages/send`,
  // LinkedIn refuses the plain chat list (501): its chats are listed per inbox.
  chats: (a: string) => `${account(a)}/inboxes/CLASSIC_PRIMARY/chats?limit=20`,
  // Not confirmed in the docs: by analogy with "List Relations of a User".
  // "List Profile Views": the reference names it but its page would not load, so the
  // trial tries the likely paths in turn and shows which one answered.
  profileViews: (a: string) => [
    `${account(a)}/users/me/profile-views?limit=20`,
    `${account(a)}/linkedin/profile-views?limit=20`,
    `${account(a)}/users/profile-views?limit=20`,
  ],
  relations: (a: string) => `${account(a)}/users/me/relations?limit=20`,
  messages: (a: string, chatId: string) => `${account(a)}/chats/${segment(chatId)}/messages?limit=20`,
};

/**
 * The profile identifier in a pasted LinkedIn profile URL (the part after /in/).
 * Null for anything else: company pages, Sales Navigator links, other sites.
 */
export function profileIdentifier(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
  const match = url.pathname.match(/^\/in\/([^/]+)/i);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return /[/\\?#]/.test(id) || id === "." || id === ".." ? null : id;
  } catch {
    return null;
  }
}

/** People search body: name and company as LinkedIn's own keyword fields. */
export function searchBody(name: string, company: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const employer = company.trim();
  const advanced: Record<string, string> = {};
  if (words.length > 1) {
    advanced.first_name = words[0];
    advanced.last_name = words.slice(1).join(" ");
  }
  if (employer) advanced.company = employer;
  return {
    ...(words.length === 1 ? { keywords: words[0] } : {}),
    ...(Object.keys(advanced).length ? { advanced_keywords: advanced } : {}),
  };
}

/** Why a note can't be sent, or null. */
export function noteProblem(note: string): string | null {
  const length = note.trim().length;
  return length > NOTE_LIMIT ? `The note is ${length} characters; LinkedIn allows ${NOTE_LIMIT}.` : null;
}

export function requestBody(userId: string, note: string) {
  const message = note.trim();
  return { user_id: userId, ...(message ? { message } : {}) };
}

/** An API error `{status,type,title,detail}` as a plain sentence. */
export function errorSentence(status: number, body: unknown): string {
  const error = asObject(body);
  const type = asText(error.type);
  const title = asText(error.title);
  const detail = asText(error.detail);
  const said = [title, detail && detail !== title ? detail : ""].filter(Boolean).join(": ").replace(/\.$/, "");
  const code = Number(error.status) || status;
  const hint =
    type === "provider/invalid_authorization"
      ? " LinkedIn refused the connection: reconnect the account in the Unipile dashboard."
      : type === "api/inactive_subscription"
        ? " The account is locked because there is no active Unipile subscription."
        : code === 401
          ? " Check the API key and the account's connection in Unipile."
          : code === 429
            ? " A rate limit was reached: wait before trying again."
            : "";
  return `Unipile returned ${code}${type ? ` (${type})` : ""}${said ? `: ${said}` : ""}.${hint}`;
}

/** Connection degree from a profile (`specifics.network_distance`) or a search result (`network_distance`). */
export function degreeOf(person: unknown): { label: string; connected: boolean | null } {
  const p = asObject(person);
  const raw = asText(asObject(p.specifics).network_distance) || asText(p.network_distance);
  const known: Record<string, string> = {
    SELF: "This is you",
    FIRST_DEGREE: "Connected (1st degree)",
    "1": "Connected (1st degree)",
    SECOND_DEGREE: "Not connected (2nd degree)",
    "2": "Not connected (2nd degree)",
    THIRD_DEGREE: "Not connected (3rd degree)",
    "3": "Not connected (3rd degree)",
    OUT_OF_NETWORK: "Not connected (out of network)",
  };
  if (!raw) return { label: "Connection not reported", connected: null };
  return { label: known[raw] ?? raw, connected: raw === "FIRST_DEGREE" || raw === "1" };
}

export type Person = {
  id: string;
  name: string;
  headline: string;
  company: string;
  identifier: string;
  degree: string;
  connected: boolean | null;
  requestStatus: string;
};

/** The fields the page shows, from a profile or a search result. Current company: experience with no end date. */
export function personOf(body: unknown): Person {
  const p = asObject(body);
  const specifics = asObject(p.specifics);
  const experience = Array.isArray(specifics.experience) ? specifics.experience.map(asObject) : [];
  const companies = experience
    .filter((e) => !e.ended_on)
    .map((e) => [asText(e.job_title), asText(asObject(e.company).name)].filter(Boolean).join(" at "))
    .filter(Boolean);
  const degree = degreeOf(p);
  return {
    id: asText(p.id),
    name: asText(p.display_name) || [asText(p.first_name), asText(p.last_name)].filter(Boolean).join(" "),
    headline: asText(p.headline) || asText(p.description),
    company: companies.join("; "),
    identifier: asText(p.public_identifier),
    degree: degree.label,
    connected: degree.connected,
    requestStatus: asText(specifics.relation_request_status) || (specifics.relation_request ? "PENDING" : ""),
  };
}

/** The chat to write in, from a user chat lookup: the classic inbox's if there are several. */
export function chatIdFrom(body: unknown): string | null {
  const chats = listOf(body);
  const chat = chats.find((c) => c.inbox_id === "CLASSIC_PRIMARY") ?? chats[0];
  return chat ? asText(chat.chat_id) || null : null;
}

/** Messages oldest first, each marked as ours or theirs (`is_sender` is true for the account's own). */
export function messagesOf(body: unknown) {
  return listOf(body)
    .map((m) => ({
      id: asText(m.id),
      at: asText(m.timestamp),
      text: asText(m.text),
      from: (m.is_sender === true || m.is_sender === 1 ? "us" : m.is_sender === false || m.is_sender === 0 ? "them" : "unknown") as "us" | "them" | "unknown",
      event: m.is_event === true,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
}
