// The welcome email for a company with more than one person: one signer (the
// client login, who confirms and signs) and view-only colleagues (viewers).
// Everyone gets the same email with their own name, link and login.
// Pure module (no imports): the Add Client window and the tests load it.

export type TeamPersonInput = { first_name: string; last_name: string; email: string };

/** Colleagues added beside the signer in one go. */
export const TEAM_MAX = 8;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The colleagues typed into Add Client, cleaned: empty rows dropped, emails
 * lower-cased. Refused before anything is created when a row is incomplete,
 * an email is invalid, repeats, or is the signer's own.
 */
export function cleanTeam(
  signerEmail: string,
  team: TeamPersonInput[] | undefined,
): { ok: true; team: TeamPersonInput[] } | { ok: false; error: string } {
  const signer = signerEmail.trim().toLowerCase();
  const out: TeamPersonInput[] = [];
  const seen = new Set<string>();
  for (const row of team ?? []) {
    const first_name = String(row?.first_name ?? "").trim();
    const last_name = String(row?.last_name ?? "").trim();
    const email = String(row?.email ?? "").trim().toLowerCase();
    if (!first_name && !last_name && !email) continue;
    if (!first_name || !last_name || !email) {
      return { ok: false, error: "Each additional person needs a first name, a last name and an email." };
    }
    if (!EMAIL_PATTERN.test(email)) return { ok: false, error: `"${email}" is not a valid email address.` };
    if (email === signer) {
      return { ok: false, error: `${email} is the signer's email. Each additional person needs their own.` };
    }
    if (seen.has(email)) return { ok: false, error: `${email} is listed twice.` };
    seen.add(email);
    out.push({ first_name, last_name, email });
  }
  if (out.length > TEAM_MAX) return { ok: false, error: `Add up to ${TEAM_MAX} additional people at once.` };
  return { ok: true, team: out };
}

/** "Ana", "Ana and Ben", "Ana, Ben and Cal". */
export function listNames(names: string[]) {
  const clean = names.map((name) => name.trim()).filter(Boolean);
  if (clean.length <= 1) return clean[0] ?? "";
  return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
}

/**
 * The {team_note} line: who else has access and who confirms. Blank when the
 * signer is the only person.
 */
export function teamNote(
  role: "signer" | "viewer",
  input: { signerFirstName: string; viewerFirstNames: string[] },
) {
  const viewers = input.viewerFirstNames.map((name) => name.trim()).filter(Boolean);
  if (role === "signer") {
    if (viewers.length === 0) return "";
    return `I've also given ${listNames(viewers)} access to the portal, so you can all review it. They can read everything and leave comments; only you can confirm the Statement of Work.`;
  }
  const signer = input.signerFirstName.trim();
  return `A note on access: you can read everything in the portal and leave comments. ${signer || "Your colleague"} is the one who confirms the Statement of Work.`;
}

/** The fill-ins that differ per person. In a team draft they stay as written until the email is sent. */
export const PERSON_TOKENS = ["greeting", "first_name", "setup_link", "link_expires", "login_email", "team_note"] as const;
export type PersonToken = (typeof PERSON_TOKENS)[number];

/** Values that keep each per-person fill-in as its own placeholder, for the draft. */
export function personPlaceholders(): Record<PersonToken, string> {
  return Object.fromEntries(PERSON_TOKENS.map((token) => [token, `{${token}}`])) as Record<PersonToken, string>;
}

export type TeamRecipient = {
  role: "signer" | "viewer";
  firstName: string;
  email: string;
  setupUrl: string;
  /** When this person's own link stops working, as shown in the email ("Dec 30, 2026"). */
  linkExpires: string;
};

/** One person's email from the team draft. Blank lines left by an empty fill-in are closed up. */
export function personalize(
  draft: string,
  person: TeamRecipient,
  team: { signerFirstName: string; viewerFirstNames: string[] },
) {
  const firstName = person.firstName.trim();
  const values: Record<PersonToken, string> = {
    greeting: firstName ? `Hi ${firstName},` : "Hi,",
    first_name: firstName || "there",
    setup_link: person.setupUrl,
    link_expires: person.linkExpires,
    login_email: person.email,
    team_note: teamNote(person.role, team),
  };
  return draft
    .replace(/\{([a-z_]+)\}/g, (match, name: string) => (name in values ? values[name as PersonToken] : match))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Why a team draft can't be sent, or null. The link must be the placeholder:
 * a pasted link would send one person's one-time link to everyone.
 */
export function teamDraftProblem(subject: string, draft: string): string | null {
  if (!subject.trim() || !draft.trim()) return "Write the subject and the email first.";
  if (!draft.includes("{setup_link}")) {
    return "The email has no {setup_link}. Put it back: it becomes each person's own set-password link.";
  }
  if (/\/auth\/setup\?/.test(draft)) {
    return "The email contains a set-password link written out. Use {setup_link} instead, so each person gets their own.";
  }
  return null;
}
