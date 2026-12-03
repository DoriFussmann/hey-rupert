// Newsletter core: types, validators and normalizers. Pure module (no server
// imports, relative imports only) so tests can load it directly.
import { DEFAULT_AUDIENCE, DEFAULT_ENDING, DEFAULT_FROM_NAME, DEFAULT_VOICE } from "./defaults.ts";

/**
 * `from_name` is the sender's name on the newsletter. `postal_address` has no
 * default: sending is blocked until it is set (bulk email needs a postal
 * address in the footer).
 */
export type NewsletterSettings = { audience: string; voice: string; ending: string; from_name: string; postal_address: string };
export type SettingKey = keyof NewsletterSettings;
export const SETTING_KEYS: readonly SettingKey[] = ["audience", "voice", "ending", "from_name", "postal_address"];

export const SETTING_LIMITS: Record<SettingKey, number> = { audience: 200, voice: 12000, ending: 4000, from_name: 100, postal_address: 300 };
export const DEFAULT_SETTINGS: NewsletterSettings = {
  audience: DEFAULT_AUDIENCE,
  voice: DEFAULT_VOICE,
  ending: DEFAULT_ENDING,
  from_name: DEFAULT_FROM_NAME,
  postal_address: "",
};
/** Settings that have no default: empty until saved. */
export const SETTINGS_WITHOUT_DEFAULT: readonly SettingKey[] = ["postal_address"];

export const MAX_IDEA_SOURCES = 12;
export const MAX_URL = 2000;
export const MAX_SOURCE_TEXT = 20000;
export const MAX_TITLE = 200;
export const MAX_NOTES = 10000;

export type IdeaSource = { kind: "link" | "text"; url?: string; title?: string; text?: string };
export type IdeaStatus = "open" | "used" | "dismissed";
export type IdeaOrigin = "manual" | "scan" | "suggested";

export type NewsletterSource = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  last_scanned_at: string | null;
  last_error: string | null;
  created_at: string;
};

export type NewsletterIdea = {
  id: string;
  title: string;
  notes: string;
  audience: string | null;
  status: IdeaStatus;
  origin: IdeaOrigin;
  score: number | null;
  score_reason: string | null;
  sources: IdeaSource[];
  created_at: string;
  updated_at: string;
};

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function str(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

/** The saved text of one setting: accepts `{text}` or a bare string. */
function settingText(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : str(record(raw).text);
}

/** Settings with defaults for anything empty, each cut to its cap. */
export function asSettings(raw: unknown): NewsletterSettings {
  const value = record(raw);
  const pick = (key: SettingKey) => (settingText(value[key]) || DEFAULT_SETTINGS[key]).slice(0, SETTING_LIMITS[key]);
  return { audience: pick("audience"), voice: pick("voice"), ending: pick("ending"), from_name: pick("from_name"), postal_address: pick("postal_address") };
}

/** Parses an http(s) URL, or null. */
/** Whether a web address is one a link may point to: http or https only. */
export function isHttpUrl(raw: unknown): boolean {
  return typeof raw === "string" && parseHttpUrl(raw) !== null;
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** Cleaned idea sources: at most 12; anything invalid is dropped. */
export function asIdeaSources(raw: unknown): IdeaSource[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaSource[] = [];
  for (const item of raw) {
    if (out.length >= MAX_IDEA_SOURCES) break;
    const value = record(item);
    const title = str(value.title).slice(0, MAX_TITLE);
    if (value.kind === "link") {
      const url = str(value.url);
      if (!url || url.length > MAX_URL || !parseHttpUrl(url)) continue;
      out.push(title ? { kind: "link", url, title } : { kind: "link", url });
    } else if (value.kind === "text") {
      const text = str(value.text);
      if (!text || text.length > MAX_SOURCE_TEXT) continue;
      out.push(title ? { kind: "text", text, title } : { kind: "text", text });
    }
  }
  return out;
}

/** What stops an idea from being saved, in plain words. */
export function ideaProblems(raw: unknown): string[] {
  const value = record(raw);
  const problems: string[] = [];
  const title = str(value.title);
  if (!title) problems.push("Give the idea a title.");
  else if (title.length > MAX_TITLE) problems.push(`Keep the title to ${MAX_TITLE} characters.`);
  if (typeof value.notes === "string" && value.notes.length > MAX_NOTES) problems.push(`Keep the notes to ${MAX_NOTES.toLocaleString("en-US")} characters.`);
  if (typeof value.audience === "string" && value.audience.trim().length > SETTING_LIMITS.audience) {
    problems.push(`Keep the audience to ${SETTING_LIMITS.audience} characters.`);
  }
  if (Array.isArray(value.sources)) {
    if (value.sources.length > MAX_IDEA_SOURCES) problems.push(`Keep it to ${MAX_IDEA_SOURCES} sources.`);
    value.sources.forEach((item, index) => {
      const source = record(item);
      const n = index + 1;
      if (source.kind === "link") {
        const url = str(source.url);
        if (!url) problems.push(`Source ${n} needs a link.`);
        else if (url.length > MAX_URL) problems.push(`Source ${n}: keep the link to ${MAX_URL.toLocaleString("en-US")} characters.`);
        else if (!parseHttpUrl(url)) problems.push(`Source ${n}: the link must start with http:// or https://.`);
      } else if (source.kind === "text") {
        const text = str(source.text);
        if (!text) problems.push(`Source ${n} needs some text.`);
        else if (text.length > MAX_SOURCE_TEXT) problems.push(`Source ${n}: keep the text to ${MAX_SOURCE_TEXT.toLocaleString("en-US")} characters.`);
      } else {
        problems.push(`Source ${n} must be a link or text.`);
      }
    });
  }
  return problems;
}

/** What stops a source from being saved, in plain words. */
export function sourceProblems(raw: unknown): string[] {
  const value = record(raw);
  const problems: string[] = [];
  const name = str(value.name);
  if (!name) problems.push("Give the source a name.");
  else if (name.length > MAX_TITLE) problems.push(`Keep the name to ${MAX_TITLE} characters.`);
  const url = str(value.url);
  if (!url) problems.push("Add the source's web address.");
  else if (url.length > MAX_URL) problems.push(`Keep the web address to ${MAX_URL.toLocaleString("en-US")} characters.`);
  else if (!parseHttpUrl(url)) problems.push("The web address must start with http:// or https://.");
  return problems;
}

/** A URL in a form for duplicate checks: lowercase host, no hash, no trailing slash. Unparseable input is just trimmed and lowercased. */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  const parsed = parseHttpUrl(trimmed);
  if (!parsed) return trimmed.toLowerCase().replace(/#.*$/, "").replace(/\/+$/, "");
  parsed.hash = "";
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${parsed.search}`;
}

const STATUS_RANK: Record<string, number> = { open: 0, used: 1, dismissed: 2 };

/** Open ideas first, then by score (highest first, unscored last), then newest. Does not change the input. */
export function sortIdeas<T extends Pick<NewsletterIdea, "status" | "score" | "created_at">>(ideas: readonly T[]): T[] {
  return [...ideas].sort((a, b) => {
    const open = (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1);
    if (open) return open;
    const byStatus = (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3);
    if (byStatus) return byStatus;
    const sa = a.score ?? -1;
    const sb = b.score ?? -1;
    if (sa !== sb) return sb - sa;
    return b.created_at.localeCompare(a.created_at);
  });
}
