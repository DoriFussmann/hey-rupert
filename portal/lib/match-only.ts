// Matching Only clients: a prospect or partner Rupert only wants to match.
// The admin uploads their files, builds the profile and runs the matching;
// nothing else of the client flow happens. Such a client is also a test pilot
// (is_test_pilot, emails_paused), so every screen and job that leaves test
// pilots out leaves these out too. Pure module (server, browser and tests).

import { DEMO_LABEL, isDemoClient } from "./demo.ts";

export const MATCH_ONLY_LABEL = "Matching Only";

export const MATCH_ONLY_MIGRATION_MISSING =
  "The Matching Only column is missing. Run portal/supabase/match_only.sql in the Supabase SQL editor, then try again.";

/** True when a database error is about the column added by match_only.sql. */
export function isMatchOnlyColumnError(message: string) {
  return /is_match_only/.test(message);
}

type Flags = { is_match_only?: unknown; is_test_pilot?: unknown; is_demo?: unknown };

export function isMatchOnly(client: Flags | null | undefined) {
  return client?.is_match_only === true;
}

/** The badge beside a client's name: Demo, else Matching Only, which wins over the test pilot one. */
export function clientBadge(client: Flags | null | undefined): "Demo" | "Matching Only" | "Test" | null {
  if (isDemoClient(client)) return DEMO_LABEL;
  if (isMatchOnly(client)) return MATCH_ONLY_LABEL;
  return client?.is_test_pilot === true ? "Test" : null;
}

const FILLER = { first: "Matching", last: "Only" };

/** The contact's name as typed, or a filler when nothing was (the columns can't be empty). */
export function matchOnlyNames(first: string, last: string) {
  const firstName = first.trim();
  const lastName = last.trim();
  return firstName || lastName ? { firstName, lastName } : { firstName: FILLER.first, lastName: FILLER.last };
}

/** The client without the filler name, so AI never reads "Matching Only" as a person. */
export function withoutFillerName<T extends Record<string, unknown>>(client: T): T {
  return client.first_name === FILLER.first && client.last_name === FILLER.last
    ? { ...client, first_name: null, last_name: null }
    : client;
}

/**
 * The notes with the contact's email. The email is kept here and not on the
 * client: a client holding a prospect's email would turn that prospect into a
 * client on their next booking (lib/prospects/server.ts), and would stop them
 * being added as a real client later.
 */
export function matchOnlyNotes(notes: string, email: string) {
  const address = email.trim().toLowerCase();
  return [notes.trim(), address ? `Contact email: ${address}` : ""].filter(Boolean).join("\n\n");
}

/** The person's name for lists: a dash when none was typed, never the filler. */
export function contactName(client: Flags & { first_name?: string; last_name?: string }, fallback: string) {
  return isMatchOnly(client) && client.first_name === FILLER.first && client.last_name === FILLER.last ? "" : fallback;
}

/**
 * Whether a signed-in viewer still gets the portal. Archiving a Matching Only
 * company ends its partners' access; a real client's viewers keep theirs.
 */
export function viewerHasAccess(client: (Flags & { archived_at?: unknown }) | null | undefined) {
  return Boolean(client) && !(isMatchOnly(client) && client?.archived_at);
}

export const MATCH_ONLY_OLD_PUSH =
  "For a Matching Only company, push from the matching steps above (Finalize, then Push to Client). These older tools never publish to its portal.";

export const MATCH_ONLY_NO_EMAIL =
  "A Matching Only company gets no emails from here. Use Share With Partner on its page.";

// ---------------------------------------------------------------------------
// The portal

export const MATCH_ONLY_HOME = "/portal";
export const MATCH_ONLY_PAGES = [
  { href: "/portal/setup/investor-list", label: "Investor Matching", hint: "Who fits, and why" },
  { href: "/portal/materials", label: "Company Files", hint: "What the matching is based on" },
] as const;

/** The portal pages a Matching Only client has. Every other one goes to the portal home. */
export function matchOnlyAllows(pathname: string) {
  return pathname === MATCH_ONLY_HOME || MATCH_ONLY_PAGES.some((page) => page.href === pathname);
}

// ---------------------------------------------------------------------------
// The profile

/** Files added after the profile was built: it doesn't know them yet. */
export function filesSinceBuild(files: { name: string; uploaded_at?: string | null }[], builtAt: string | null | undefined) {
  const built = builtAt ? Date.parse(builtAt) : NaN;
  if (Number.isNaN(built)) return [];
  return files.filter((file) => file.uploaded_at && Date.parse(file.uploaded_at) > built).map((file) => file.name);
}

/** The reason a file wasn't read, for Rupert's own upload: there is no client to ask. */
export function ownSkipText(reason: string) {
  return reason.replace(/Ask the client for (.+)\.$/, "Upload $1 instead.");
}

export type WebsiteRead = "read" | "not_read" | "failed";

/** Whether the build really read the website, from what the AI call reports. */
export function websiteRead(result: { serverToolsSkipped: boolean; webFetches: { ok: number; failed: number } }): WebsiteRead {
  if (result.serverToolsSkipped) return "not_read";
  if (result.webFetches.ok > 0) return "read";
  return result.webFetches.failed > 0 ? "failed" : "not_read";
}

/** What to say about a website that gave nothing, or null when it was read (or none was given). */
export function websiteNote(website: string | null, read: WebsiteRead | null) {
  if (!website || read === "read" || read === null) return null;
  return read === "failed"
    ? `The website ${website} was opened, but nothing usable came back`
    : `The website ${website} was not read`;
}

/** What a build is based on, for the version history. */
export function builtFromNote(from: { read: string[]; skipped: string[]; website: string | null; websiteRead: WebsiteRead | null }) {
  const sources = [...from.read, ...(from.website && from.websiteRead === "read" ? [from.website] : [])];
  const note = websiteNote(from.website, from.websiteRead);
  return [
    `built from ${sources.join(", ")}.`,
    note ? `${note}.` : "",
    from.skipped.length > 0 ? `Not read: ${from.skipped.join(" ")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The profile's open points in words that fit a company with no founder
 * interview. Wording only: what is open, and how much it weighs, is unchanged.
 */
export function filesWording(message: string) {
  return message
    .replace(/needs confirmation \((nothing the founder said or shared supports it|saved before evidence was recorded)\)\.$/, "built from the files and website. Check it and confirm.")
    .replace(/a secondary sub-sector needs its own founder evidence and justification\.$/, "built from the files and website. Check it and confirm.")
    .replace(/^Legacy profile: no evidence was recorded\. Rebuild from the intake to collect it\.$/, "Built from the files and website, with no version saved yet.");
}

/** Why the profile can't be built, or null. */
export function buildBlocked(input: { claudeReady: boolean; files: number; website: string }) {
  if (!input.claudeReady) return "ANTHROPIC_API_KEY is not configured.";
  if (input.files === 0 && !input.website.trim()) return "Upload a file or add the website first.";
  return null;
}

// ---------------------------------------------------------------------------
// Sharing with the partner

export type ShareDetails = {
  firstName: string;
  company: string;
  email: string;
  setupUrl: string;
  /** As shown in the email ("Jan 5, 2027"). */
  linkExpires: string;
  portalHost: string;
  signature: string;
};

/** The starting text of the email a partner gets with their link. Rupert edits it before sending. */
export function shareEmail(details: ShareDetails) {
  const name = details.firstName.trim();
  const company = details.company.trim() || "your company";
  return {
    subject: `The investor matching for ${company}`,
    body: `${name ? `Hi ${name},` : "Hi,"}

I've put the investor matching for ${company} in a private portal for you.

///
Set your password here (link valid until ${details.linkExpires}):
${details.setupUrl}

You'll be taken straight to the portal, where you'll see the investor matching and the company files it is based on. After that, log in any time at ${details.portalHost} (Login, top-right corner) with ${details.email} and your new password.
///

If anything doesn't work, just reply to this email and I'll sort it out.

${details.signature.trim()}`.trim(),
  };
}

/** Why the partner's email can't be sent, or null. It must carry this person's own current link and nobody else's. */
export function shareEmailProblem(subject: string, body: string, setupUrl: string | null) {
  if (!subject.trim() || !body.trim()) return "Write the subject and the email first.";
  if (!setupUrl) return "This person has no working link. Get a new one first.";
  const links = body.match(/https?:\/\/\S*\/auth\/setup\?\S+/g) ?? [];
  if (!body.includes(setupUrl) || links.some((link) => !link.startsWith(setupUrl))) {
    return "The email doesn't have this person's current link. Get the link again and send that text.";
  }
  return null;
}
