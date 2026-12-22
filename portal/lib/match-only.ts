// Matching Only clients: a prospect or partner Rupert only wants to match.
// The admin uploads their files, builds the profile and runs the matching;
// nothing else of the client flow happens. Such a client is also a test pilot
// (is_test_pilot, emails_paused), so every screen and job that leaves test
// pilots out leaves these out too. Pure module (server, browser and tests).

export const MATCH_ONLY_LABEL = "Matching Only";

export const MATCH_ONLY_MIGRATION_MISSING =
  "The Matching Only column is missing. Run portal/supabase/match_only.sql in the Supabase SQL editor, then try again.";

/** True when a database error is about the column added by match_only.sql. */
export function isMatchOnlyColumnError(message: string) {
  return /is_match_only/.test(message);
}

type Flags = { is_match_only?: unknown; is_test_pilot?: unknown };

export function isMatchOnly(client: Flags | null | undefined) {
  return client?.is_match_only === true;
}

/** The badge beside a client's name: Matching Only wins over the test pilot one. */
export function clientBadge(client: Flags | null | undefined): "Matching Only" | "Test" | null {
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
