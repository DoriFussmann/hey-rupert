// Mandate Match (CEO, 22 Dec 2026): funds that back a particular kind of
// founder or business whatever the industry. One list, used by the Funds
// Database (Firms › Mandate), the matching run's Step 1 checkboxes and the
// engine. Pure module.
//
// - Firms › Mandate holds one or more of MANDATES, "; " separated.
// - Firms › Mandate Strength: Exclusive (invests only in them) or Priority.
// - Firms › Mandate Sectors: blank = any industry; filled only when the fund
//   states a sector limit. The fund's other sector columns are not a limit.
// - Blank Mandate = unknown, never "has none".

export const MANDATES = [
  { label: "Women Founders", group: "founder", identity: true },
  { label: "Black Founders", group: "founder", identity: true },
  { label: "Latino Founders", group: "founder", identity: true },
  { label: "Asian / AAPI Founders", group: "founder", identity: true },
  { label: "Indigenous Founders", group: "founder", identity: true },
  { label: "LGBTQ+ Founders", group: "founder", identity: true },
  { label: "Immigrant Founders", group: "founder", identity: true },
  { label: "Veteran Founders", group: "founder", identity: true },
  { label: "Founders With Disabilities", group: "founder", identity: true },
  { label: "Founders 50+", group: "founder", identity: true },
  { label: "Underrepresented Founders", group: "founder", identity: false },
  { label: "Student Founders", group: "founder", identity: false },
  { label: "First-Time Founders", group: "founder", identity: false },
  { label: "Outside Major Hubs", group: "business", identity: false },
  { label: "Serves Underserved Communities", group: "business", identity: false },
] as const;

export type MandateLabel = (typeof MANDATES)[number]["label"];

export const MANDATE_LABELS: readonly string[] = MANDATES.map((m) => m.label);
export const MANDATE_STRENGTHS = ["Exclusive", "Priority"] as const;
export type MandateStrength = (typeof MANDATE_STRENGTHS)[number];

/** The umbrella: a fund with it matches a client with any identity box ticked. */
export const UMBRELLA: MandateLabel = "Underrepresented Founders";

const IDENTITY = new Set<string>(MANDATES.filter((m) => m.identity).map((m) => m.label));
const BY_KEY = new Map(MANDATE_LABELS.map((label) => [label.toLowerCase(), label]));

/** "women founders; Black Founders" → the list's own spellings, in list order, once each. Unknown values are returned apart. */
export function readMandates(value: string | readonly string[] | null | undefined): { labels: string[]; unknown: string[] } {
  const raw = Array.isArray(value) ? (value as readonly string[]) : String(value ?? "").split(";");
  const found = new Set<string>();
  const unknown: string[] = [];
  for (const item of raw) {
    const text = String(item ?? "").trim();
    if (!text) continue;
    const label = BY_KEY.get(text.toLowerCase());
    if (label) found.add(label);
    else if (!unknown.includes(text)) unknown.push(text);
  }
  return { labels: MANDATE_LABELS.filter((label) => found.has(label)), unknown };
}

export function readStrength(value: string | null | undefined): MandateStrength | null {
  const text = String(value ?? "").trim().toLowerCase();
  return text === "exclusive" ? "Exclusive" : text === "priority" ? "Priority" : null;
}

/**
 * Which of the fund's mandates the client meets: the same box, or the
 * umbrella when the client ticked any identity box. Empty = no match.
 */
export function mandateMatch(fundMandates: readonly string[], clientMandates: readonly string[]): string[] {
  const client = new Set(clientMandates);
  const out = fundMandates.filter((label) => client.has(label));
  if (fundMandates.includes(UMBRELLA) && !out.includes(UMBRELLA) && clientMandates.some((label) => IDENTITY.has(label))) out.push(UMBRELLA);
  return out;
}

/**
 * The three firm fields as they may be stored, or what is wrong with them.
 * Strength and sectors mean nothing without a mandate, so they need one.
 */
export function checkMandateFields(fields: Record<string, string | null | undefined>): { ok: true; values: Record<string, string | null> } | { ok: false; error: string } {
  const values: Record<string, string | null> = {};
  const has = (header: string) => header in fields && fields[header] != null && String(fields[header]).trim() !== "";
  if (has("Mandate")) {
    const { labels, unknown } = readMandates(fields["Mandate"]);
    if (unknown.length) return { ok: false, error: `Mandate must come from the list: "${unknown.join('", "')}" is not on it.` };
    values["Mandate"] = labels.join("; ");
  }
  if (has("Mandate Strength")) {
    const strength = readStrength(fields["Mandate Strength"]);
    if (!strength) return { ok: false, error: "Mandate Strength is Exclusive or Priority." };
    values["Mandate Strength"] = strength;
  }
  if (has("Mandate Sectors")) {
    values["Mandate Sectors"] = String(fields["Mandate Sectors"])
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .join("; ");
  }
  return { ok: true, values };
}
