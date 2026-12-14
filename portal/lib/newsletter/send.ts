// Newsletter Send step: the email as it goes out (markdown to HTML and plain
// text, the ending, feedback and unsubscribe links), the checks before a
// send, contact sync planning and the per-issue numbers. Pure module
// (relative imports only, no server code, no Node-only modules): the issue
// page builds the preview in the browser with it, and tests load it directly.
import type { NewsletterSettings } from "./core.ts";
import type { IssueEmail } from "./write.ts";

// ---------------------------------------------------------------------------
// Contacts

export const CONTACT_TAGS = ["client", "onboarding", "prospect", "subscriber"] as const;
export type ContactTag = (typeof CONTACT_TAGS)[number];
/** Tags the sync owns: worked out again from Clients and Prospects on each sync. */
export const SYSTEM_TAGS: readonly ContactTag[] = ["client", "onboarding", "prospect"];
export const TAG_LABEL: Record<ContactTag, string> = { client: "Client", onboarding: "Onboarding", prospect: "Prospect", subscriber: "Subscriber" };

export type ContactStatus = "pending" | "subscribed" | "unsubscribed" | "bounced";
export const CONTACT_STATUSES: readonly ContactStatus[] = ["subscribed", "pending", "unsubscribed", "bounced"];
export const STATUS_LABEL: Record<ContactStatus, string> = { pending: "Not Confirmed", subscribed: "Subscribed", unsubscribed: "Unsubscribed", bounced: "Bounced" };
export type ContactSource = "system" | "website" | "manual";
export const SOURCE_LABEL: Record<ContactSource, string> = { system: "Clients and Prospects", website: "Website", manual: "Added by Hand" };

/** A contact as the admin sees it. The token never leaves the server. */
export type NewsletterContact = {
  id: string;
  email: string;
  name: string | null;
  tags: ContactTag[];
  status: ContactStatus;
  source: ContactSource;
  confirmed_at: string | null;
  unsubscribed_at: string | null;
  created_at: string;
};

export const MAX_CONTACT_NAME = 100;
export const MAX_EMAIL = 254;

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

const str = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");
const isoOrNull = (raw: unknown) => (typeof raw === "string" && raw ? raw : null);

/** Known tags only, each once, in the standard order. */
export function asTags(raw: unknown): ContactTag[] {
  const given = new Set(Array.isArray(raw) ? raw.map((t) => String(t)) : []);
  return CONTACT_TAGS.filter((tag) => given.has(tag));
}

export function asContactStatus(raw: unknown): ContactStatus {
  return raw === "pending" || raw === "unsubscribed" || raw === "bounced" ? raw : "subscribed";
}

export function asContact(raw: unknown): NewsletterContact {
  const v = record(raw);
  const source = v.source === "website" || v.source === "manual" ? v.source : "system";
  return {
    id: String(v.id ?? ""),
    email: str(v.email),
    name: str(v.name) || null,
    tags: asTags(v.tags),
    status: asContactStatus(v.status),
    source,
    confirmed_at: isoOrNull(v.confirmed_at),
    unsubscribed_at: isoOrNull(v.unsubscribed_at),
    created_at: String(v.created_at ?? ""),
  };
}

/**
 * A plausible email address, from a deliberately small set of characters:
 * letters, digits and . _ + ' - before the @, letters, digits, dots and
 * hyphens after it, and a top-level domain of letters. Anything else (spaces,
 * control characters, * % , ( ) and so on) is refused, so an address can
 * never act as a pattern or a filter in a query. Not proof it exists.
 */
export function isLikelyEmail(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const value = raw.trim();
  if (!value || value.length > MAX_EMAIL) return false;
  return /^[A-Za-z0-9._+'-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}$/.test(value) && !value.includes("..") && !value.startsWith(".") && !value.includes(".@") && !value.includes("@-");
}

/** The one form an address is stored and looked up in: trimmed and lowercase. */
export const normaliseEmail = (email: string) => email.trim().toLowerCase();
export const emailKey = normaliseEmail;

/**
 * What the admin may do to a contact. Unsubscribe: only someone subscribed
 * or not yet confirmed. Resubscribe: only someone unsubscribed, never a
 * bounced address, never a sign-up from the site that was never confirmed;
 * and when the person unsubscribed themselves (`unsubscribed_at` is set) only
 * with an explicit "they asked for it".
 */
export function contactActions(contact: Pick<NewsletterContact, "status" | "source" | "confirmed_at" | "unsubscribed_at">) {
  const canUnsubscribe = contact.status === "subscribed" || contact.status === "pending";
  const canResubscribe = contact.status === "unsubscribed" && !(contact.source === "website" && !contact.confirmed_at);
  return { canUnsubscribe, canResubscribe, needsConfirm: canResubscribe && Boolean(contact.unsubscribed_at) };
}

/** The tag a client gets from its stage: Live is a client, any earlier stage is onboarding. */
export function tagsForClient(stage: string | null | undefined): ContactTag[] {
  return stage === "live" ? ["client"] : ["onboarding"];
}

export type SyncClient = { email: string | null | undefined; name?: string | null; stage?: string | null; archived?: boolean; internal?: boolean };
export type SyncProspect = { email: string | null | undefined; name?: string | null; client_id?: string | null; status?: string | null; archived?: boolean };
/** Prospects in these states are not added to the newsletter. */
// "potential": people to check on later, who never asked to hear from us.
export const SKIPPED_PROSPECT_STATUSES: readonly string[] = ["not_a_fit", "cancelled", "no_show", "potential"];
export type SyncExisting = { id: string; email: string; tags: readonly string[]; status: string };
export type ContactSyncPlan = {
  inserts: { email: string; name: string | null; tags: ContactTag[] }[];
  updates: { id: string; tags: ContactTag[] }[];
};

/**
 * What "Refresh from Clients and Prospects" changes. Clients not archived
 * get `client` (Live) or `onboarding`; prospects not yet a client get
 * `prospect` (not archived, and not a poor fit, cancelled or a no-show). A
 * new address is added as subscribed, in lowercase. An existing contact only
 * has its client / onboarding / prospect tags brought up to date: its status
 * is never touched (so an unsubscribed, bounced or unconfirmed contact stays
 * so) and its other tags, `subscriber` included, are kept. When a client is
 * archived, its contact loses the client / onboarding tag (it stays a
 * contact with its other tags and status). Other contacts no longer matched
 * are left as they are.
 */
export function planContactSync({ clients, prospects, existing }: { clients: SyncClient[]; prospects: SyncProspect[]; existing: SyncExisting[] }): ContactSyncPlan {
  const wanted = new Map<string, { email: string; name: string | null; tags: Set<ContactTag>; fromClient: boolean }>();
  const archivedClients = new Set<string>();
  for (const client of clients) {
    const email = normaliseEmail(str(client.email));
    if (!isLikelyEmail(email) || client.internal) continue;
    if (client.archived) {
      archivedClients.add(email);
      continue;
    }
    const key = email;
    const entry = wanted.get(key) ?? { email, name: str(client.name) || null, tags: new Set<ContactTag>(), fromClient: true };
    for (const tag of tagsForClient(client.stage)) entry.tags.add(tag);
    wanted.set(key, entry);
  }
  for (const prospect of prospects) {
    const email = normaliseEmail(str(prospect.email));
    if (prospect.client_id || prospect.archived || SKIPPED_PROSPECT_STATUSES.includes(String(prospect.status ?? "")) || !isLikelyEmail(email)) continue;
    const key = email;
    const entry = wanted.get(key);
    if (entry?.fromClient) continue;
    if (entry) entry.tags.add("prospect");
    else wanted.set(key, { email, name: str(prospect.name) || null, tags: new Set<ContactTag>(["prospect"]), fromClient: false });
  }
  // A client who is Live and also onboarding under another company counts as a client.
  for (const entry of Array.from(wanted.values())) if (entry.tags.has("client")) entry.tags.delete("onboarding");

  const byEmail = new Map(existing.map((row) => [emailKey(row.email), row]));
  const plan: ContactSyncPlan = { inserts: [], updates: [] };
  for (const [key, entry] of Array.from(wanted.entries())) {
    const row = byEmail.get(key);
    if (!row) {
      plan.inserts.push({ email: entry.email, name: entry.name, tags: asTags(Array.from(entry.tags)) });
      continue;
    }
    const kept = asTags(row.tags).filter((tag) => !SYSTEM_TAGS.includes(tag));
    const tags = asTags([...kept, ...Array.from(entry.tags)]);
    const current = asTags(row.tags);
    if (tags.join(",") !== current.join(",") || current.length !== row.tags.length) plan.updates.push({ id: row.id, tags });
  }
  // Archived clients no longer matched by anything else: drop only their client / onboarding tag.
  for (const row of existing) {
    const key = emailKey(row.email);
    if (wanted.has(key) || !archivedClients.has(key)) continue;
    const current = asTags(row.tags);
    const tags = current.filter((tag) => tag !== "client" && tag !== "onboarding");
    if (tags.length !== current.length) plan.updates.push({ id: row.id, tags });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Links

/** Real tokens: 32 random bytes as hex, made on the server. */
export const TOKEN_PATTERN = /^[0-9a-f]{64}$/;
/** The token in a test email's links: those links answer "this was a test" and change nothing. */
export const TEST_TOKEN = "test";

export function isToken(raw: unknown): raw is string {
  return typeof raw === "string" && TOKEN_PATTERN.test(raw);
}

const base = (baseUrl: string) => baseUrl.replace(/\/+$/, "");

export function subscribeUrl(baseUrl: string) {
  return `${base(baseUrl)}/newsletter`;
}
export function confirmUrl(baseUrl: string, token: string) {
  return `${base(baseUrl)}/api/newsletter/confirm?t=${encodeURIComponent(token)}`;
}
export function unsubscribeUrl(baseUrl: string, token: string) {
  return `${base(baseUrl)}/api/newsletter/unsubscribe?t=${encodeURIComponent(token)}`;
}
export type FeedbackValue = "useful" | "not_useful";
export function isFeedbackValue(raw: unknown): raw is FeedbackValue {
  return raw === "useful" || raw === "not_useful";
}
export function feedbackUrl(baseUrl: string, token: string, issueId: string, value: FeedbackValue) {
  return `${base(baseUrl)}/api/newsletter/feedback?t=${encodeURIComponent(token)}&i=${encodeURIComponent(issueId)}&v=${value}`;
}

export const ISSUE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The article's address on the site: https, heyrupert.com or www.heyrupert.com, with a path. */
export function isArticleUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 2000) return false;
  try {
    const url = new URL(raw.trim());
    return (
      url.protocol === "https:" &&
      (url.hostname === "www.heyrupert.com" || url.hostname === "heyrupert.com") &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Markdown to email

const TEXT_COLOR = "#2D2D2D";
const LINK_COLOR = "#5C7A5E";
const BORDER_COLOR = "#D9D6CC";
const BACKGROUND = "#FAF9F5";

const P_STYLE = `margin:0 0 16px;font-size:16px;line-height:1.6;color:${TEXT_COLOR}`;
const H2_STYLE = `margin:28px 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:${TEXT_COLOR}`;
const H3_STYLE = `margin:24px 0 8px;font-size:17px;line-height:1.4;font-weight:600;color:${TEXT_COLOR}`;
const LIST_STYLE = `margin:0 0 16px;padding-left:24px;font-size:16px;line-height:1.6;color:${TEXT_COLOR}`;
const LI_STYLE = "margin:0 0 8px";
const QUOTE_STYLE = `margin:0 0 16px;padding:0 0 0 16px;border-left:3px solid ${BORDER_COLOR};color:${TEXT_COLOR};font-style:italic`;
const QUOTE_P_STYLE = "margin:0 0 8px;font-size:16px;line-height:1.6";
const HR_STYLE = `border:none;border-top:1px solid ${BORDER_COLOR};margin:24px 0`;
const LINK_STYLE = `color:${LINK_COLOR}`;

export function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The href for a link, or null: only http and https addresses become links. */
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 2000 || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

type Piece = { h: string; t: string };
type Unit = { c: string } | { atom: Piece };

const MAX_LABEL = 500;
const MAX_TARGET = 2000;
/** Characters that end a bare web address. */
const URL_STOP = /[\s<>"]/;
const TRAILING = new Set([".", ",", ";", ":", "!", "?", ")", "]", "'", '"', "*", "_"]);

/** The address without punctuation after it ("see https://x.com." keeps the dot outside). */
function trimTrailing(url: string) {
  let end = url.length;
  while (end > 0 && TRAILING.has(url[end - 1])) end -= 1;
  return url.slice(0, end);
}
const WORD = /[A-Za-z0-9]/;
const SPACE = /\s/;

/** For each position, the index of the next `ch` at or after it (-1 if none). One pass, so lookups stay linear. */
function nextIndex(src: string, ch: string): Int32Array {
  const out = new Int32Array(src.length + 1);
  let next = -1;
  out[src.length] = -1;
  for (let i = src.length - 1; i >= 0; i -= 1) {
    if (src[i] === ch) next = i;
    out[i] = next;
  }
  return out;
}

/** Links and bare addresses become whole pieces; everything else stays one character at a time. Linear in the input. */
function units(src: string): Unit[] {
  const out: Unit[] = [];
  const closeBracket = nextIndex(src, "]");
  const closeParen = nextIndex(src, ")");
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "[") {
      const j = closeBracket[i + 1];
      if (j > i && j - i <= MAX_LABEL && src[j + 1] === "(") {
        let k = closeParen[j + 2];
        // An address with its own parentheses, e.g. /wiki/Seed_(finance): take the matching ")".
        // Only for short addresses, so a crafted input cannot make every "[" cost much.
        for (let extra = 0; extra < 3 && k > j && k - (j + 2) <= 300; extra += 1) {
          const inside = src.slice(j + 2, k);
          const opens = inside.split("(").length - 1;
          const closes = inside.split(")").length - 1;
          if (opens <= closes) break;
          const further = closeParen[k + 1];
          if (further < 0) break;
          k = further;
        }
        if (k > j && k - (j + 2) <= MAX_TARGET) {
          const label = src.slice(i + 1, j).replace(/\s+/g, " ").trim();
          const target = src.slice(j + 2, k).trim().split(/\s+/)[0]?.replace(/^<|>$/g, "") ?? "";
          const href = safeHref(target);
          const shown = label || (href ? target : "");
          if (href) {
            out.push({ atom: { h: `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">${escapeHtml(shown)}</a>`, t: shown === target ? target : `${shown} (${target})` } });
          } else {
            // Not a web address (javascript:, mailto:, a placeholder…): only its words are kept.
            out.push({ atom: { h: escapeHtml(shown), t: shown } });
          }
          i = k + 1;
          continue;
        }
      }
    }
    if ((ch === "h" || ch === "H") && (i === 0 || !WORD.test(src[i - 1]))) {
      const head = src.slice(i, i + 8).toLowerCase();
      if (head.startsWith("http://") || head === "https://") {
        let end = i;
        while (end < src.length && !URL_STOP.test(src[end])) end += 1;
        const url = trimTrailing(src.slice(i, end));
        const href = safeHref(url);
        if (href && url.length > "https://".length) {
          out.push({ atom: { h: `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">${escapeHtml(url)}</a>`, t: url } });
          i += url.length;
          continue;
        }
        // Not a usable address: all of it stays plain text, and is not looked at again.
        for (let j = i; j < end; j += 1) out.push({ c: src[j] });
        i = end;
        continue;
      }
    }
    out.push({ c: ch });
    i += 1;
  }
  return out;
}

const charOf = (unit: Unit | undefined) => (!unit ? " " : "c" in unit ? unit.c : "a");

/** Bold (`**` or `__`) and italic (`*` or `_`), always properly nested; an unmatched marker stays as typed. Linear. */
function inline(src: string): Piece {
  const list = units(src);
  const out: Piece[] = [];
  let strong: { pos: number; ch: string } | null = null;
  let em: { pos: number; ch: string } | null = null;
  for (let i = 0; i < list.length; i += 1) {
    const unit = list[i];
    if (!("c" in unit)) {
      out.push(unit.atom);
      continue;
    }
    const c = unit.c;
    if (c === "*" || c === "_") {
      const double = charOf(list[i + 1]) === c && "c" in list[i + 1];
      const prev = charOf(list[i - 1]);
      const next = charOf(list[i + (double ? 2 : 1)]);
      const canOpen = !SPACE.test(next) && (c === "*" || !WORD.test(prev));
      const canClose = !SPACE.test(prev) && (c === "*" || !WORD.test(next));
      if (double) {
        if (strong && strong.ch === c && canClose && strong.pos < out.length - 1) {
          out[strong.pos] = { h: "<strong>", t: "" };
          out.push({ h: "</strong>", t: "" });
          if (em && em.pos > strong.pos) em = null;
          strong = null;
          i += 1;
          continue;
        }
        if (!strong && canOpen) {
          strong = { pos: out.length, ch: c };
          out.push({ h: escapeHtml(c + c), t: c + c });
          i += 1;
          continue;
        }
      } else {
        if (em && em.ch === c && canClose && em.pos < out.length - 1) {
          out[em.pos] = { h: "<em>", t: "" };
          out.push({ h: "</em>", t: "" });
          if (strong && strong.pos > em.pos) strong = null;
          em = null;
          continue;
        }
        if (!em && canOpen) {
          em = { pos: out.length, ch: c };
          out.push({ h: escapeHtml(c), t: c });
          continue;
        }
      }
    }
    out.push({ h: escapeHtml(c), t: c });
  }
  let h = "";
  let t = "";
  for (const piece of out) {
    h += piece.h;
    t += piece.t;
  }
  return { h, t };
}

type Block =
  | { type: "p"; lines: string[] }
  | { type: "h"; level: 2 | 3; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "quote"; lines: string[] }
  | { type: "hr" };

const HEADING = /^(#{1,6})[ \t]+(.*)$/;
const UL_ITEM = /^[-*+][ \t]+(.*)$/;
const OL_ITEM = /^\d{1,9}[.)][ \t]+(.*)$/;

function blocks(md: string): Block[] {
  const out: Block[] = [];
  let current: Block | null = null;
  const close = () => {
    current = null;
  };
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      close();
      continue;
    }
    const heading = HEADING.exec(trimmed);
    if (heading) {
      close();
      out.push({ type: "h", level: heading[1].length <= 2 ? 2 : 3, text: heading[2].replace(/[ \t]#+$/, "").trim() });
      continue;
    }
    const compact = trimmed.replace(/\s+/g, "");
    if (compact.length >= 3 && /^(?:-+|\*+|_+)$/.test(compact)) {
      close();
      out.push({ type: "hr" });
      continue;
    }
    if (trimmed.startsWith(">")) {
      const inner = trimmed.replace(/^>[ \t]?/, "");
      const block = current as Block | null;
      if (block && block.type === "quote") block.lines.push(inner);
      else {
        const quote: Block = { type: "quote", lines: [inner] };
        out.push(quote);
        current = quote;
      }
      continue;
    }
    const ul = UL_ITEM.exec(trimmed);
    const ol = ul ? null : OL_ITEM.exec(trimmed);
    if (ul || ol) {
      const type = ul ? "ul" : "ol";
      const text = (ul ?? ol)![1];
      const block = current as Block | null;
      if (block && block.type === type) block.items.push(text);
      else {
        const list: Block = { type, items: [text] };
        out.push(list);
        current = list;
      }
      continue;
    }
    const block = current as Block | null;
    if (block && (block.type === "ul" || block.type === "ol")) {
      if (/^\s/.test(line)) {
        block.items[block.items.length - 1] += `\n${trimmed}`;
        continue;
      }
    } else if (block && (block.type === "p" || block.type === "quote")) {
      block.lines.push(trimmed);
      continue;
    }
    const paragraph: Block = { type: "p", lines: [trimmed] };
    out.push(paragraph);
    current = paragraph;
  }
  return out;
}

/**
 * Email HTML and plain text from the markdown the drafts use: paragraphs,
 * ## and ### headings, bold, italic, links, bare web addresses, lists,
 * quotes and rules. Everything is escaped; only http and https links are
 * made; raw HTML in the input shows as text. Linear in the input's length.
 * The HTML is a fragment with inline styles (wrap it with `emailDocument`).
 */
export function markdownToEmail(md: string): { html: string; text: string } {
  const html: string[] = [];
  const text: string[] = [];
  for (const block of blocks(md)) {
    if (block.type === "p") {
      const piece = inline(block.lines.join("\n"));
      html.push(`<p style="${P_STYLE}">${piece.h.replace(/\n/g, "<br>")}</p>`);
      text.push(piece.t);
    } else if (block.type === "h") {
      const piece = inline(block.text);
      html.push(block.level === 2 ? `<h2 style="${H2_STYLE}">${piece.h}</h2>` : `<h3 style="${H3_STYLE}">${piece.h}</h3>`);
      text.push(piece.t);
    } else if (block.type === "ul" || block.type === "ol") {
      const pieces = block.items.map((item) => inline(item));
      html.push(`<${block.type} style="${LIST_STYLE}">${pieces.map((p) => `<li style="${LI_STYLE}">${p.h.replace(/\n/g, " ")}</li>`).join("")}</${block.type}>`);
      text.push(pieces.map((p, index) => `${block.type === "ul" ? "-" : `${index + 1}.`} ${p.t.replace(/\n/g, " ")}`).join("\n"));
    } else if (block.type === "quote") {
      const paragraphs: string[][] = [[]];
      for (const line of block.lines) {
        if (!line.trim()) paragraphs.push([]);
        else paragraphs[paragraphs.length - 1].push(line);
      }
      const pieces = paragraphs.filter((p) => p.length).map((p) => inline(p.join("\n")));
      html.push(`<blockquote style="${QUOTE_STYLE}">${pieces.map((p) => `<p style="${QUOTE_P_STYLE}">${p.h.replace(/\n/g, "<br>")}</p>`).join("")}</blockquote>`);
      text.push(pieces.map((p) => p.t.split("\n").map((l) => `> ${l}`).join("\n")).join("\n>\n"));
    } else {
      html.push(`<hr style="${HR_STYLE}">`);
      text.push("---");
    }
  }
  return { html: html.join(""), text: text.join("\n\n") };
}

// ---------------------------------------------------------------------------
// The issue email

export type SendSettings = Pick<NewsletterSettings, "ending" | "from_name" | "postal_address">;
/** What sending needs from an issue. */
export type SendIssue = { id: string; email: IssueEmail | null; article_url: string | null; sent_at: string | null; scheduled_for: string | null };
export type SendContact = { token: string };
export type BuiltEmail = { subject: string; preview: string; html: string; text: string; headers: Record<string, string>; unsubscribeUrl: string };

const PLACEHOLDER = /\{\{\s*(article_url|subscribe_url|feedback_url)\s*\}\}/g;

/** The first "{{ … }}" left in a text, whatever its length or line breaks, or null. Linear. */
export function leftoverPlaceholder(value: string): string | null {
  const open = value.indexOf("{{");
  if (open < 0) return null;
  const close = value.indexOf("}}", open + 2);
  if (close < 0) return null;
  const found = value.slice(open, close + 2).replace(/\s+/g, " ");
  return found.length > 60 ? `${found.slice(0, 57)}…` : found;
}

/** The email with its body, ending, feedback links and footer, for one contact. Throws when anything is missing or a placeholder would go out unfilled. */
export function buildIssueEmail({ issue, settings, contact, baseUrl }: { issue: SendIssue; settings: SendSettings; contact: SendContact; baseUrl: string }): BuiltEmail {
  const email = issue.email;
  if (!email || !email.subject.trim() || !email.body_md.trim()) throw new Error("The issue has no email draft yet.");
  if (!isArticleUrl(issue.article_url)) throw new Error("Add the article's web address on heyrupert.com first.");
  const postal = settings.postal_address.trim();
  if (!postal) throw new Error("Add a postal address in Newsletter Settings. A postal address in the footer is required for bulk email.");

  const useful = feedbackUrl(baseUrl, contact.token, issue.id, "useful");
  const notUseful = feedbackUrl(baseUrl, contact.token, issue.id, "not_useful");
  const unsubscribe = unsubscribeUrl(baseUrl, contact.token);
  const values: Record<string, string> = { article_url: issue.article_url.trim(), subscribe_url: subscribeUrl(baseUrl), feedback_url: useful };
  const fill = (value: string) => value.replace(PLACEHOLDER, (_, key: string) => values[key]);

  const subject = fill(email.subject.trim());
  const preview = fill(email.preview.trim());
  const body = fill(email.body_md.trim());
  const ending = fill(settings.ending.trim());
  for (const [label, value] of [
    ["subject", subject],
    ["preview line", preview],
    ["email body", body],
    ["standard ending", ending],
  ] as const) {
    const left = leftoverPlaceholder(value);
    if (left) throw new Error(`The ${label} has a placeholder that cannot be filled: ${left}. Remove it or use {{article_url}}, {{subscribe_url}} or {{feedback_url}}.`);
  }
  if (!body.includes(values.article_url)) throw new Error("The email body has no link to the article. Add {{article_url}} where the reader should go to read it.");

  const md = [body, ending, `Was this issue useful? [Useful](${useful}) · [Not useful](${notUseful})`].filter(Boolean).join("\n\n");
  const content = markdownToEmail(md);
  const fromName = settings.from_name.trim();
  const postalLines = postal.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const footerStyle = `margin:0 0 8px;font-size:13px;line-height:1.5;color:${TEXT_COLOR}`;
  const footerHtml =
    `<hr style="${HR_STYLE}">` +
    `<p style="${footerStyle}">${fromName ? `${escapeHtml(fromName)}<br>` : ""}${postalLines.map(escapeHtml).join("<br>")}</p>` +
    `<p style="${footerStyle}">You get this newsletter from Rupert. <a href="${escapeHtml(unsubscribe)}" style="${LINK_STYLE}">Unsubscribe</a></p>`;
  const footerText = ["--", ...(fromName ? [fromName] : []), ...postalLines, "", `Unsubscribe: ${unsubscribe}`].join("\n");

  const html = emailDocument(subject, preview, content.html + footerHtml);
  const text = `${content.text}\n\n${footerText}\n`;
  return {
    subject,
    preview,
    html,
    text,
    headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    unsubscribeUrl: unsubscribe,
  };
}

/** A whole HTML email around a fragment, with the preview line as hidden preheader text. */
export function emailDocument(title: string, preview: string, fragment: string) {
  const preheader = preview
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${BACKGROUND};mso-hide:all">${escapeHtml(preview)}</div>`
    : "";
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>` +
    `<body style="margin:0;padding:0;background:${BACKGROUND};color:${TEXT_COLOR};font-family:Inter,Helvetica,Arial,sans-serif">${preheader}` +
    `<div style="max-width:600px;margin:0 auto;padding:24px">${fragment}</div></body></html>`
  );
}

// ---------------------------------------------------------------------------
// Checks before a send

export const MAX_RECIPIENTS = 200;
/** Resend allows scheduling up to 30 days ahead. */
export const MAX_SCHEDULE_DAYS = 30;

/** What stops an issue from going out, in plain words. Empty means it can be sent. */
export function sendProblems({
  issue,
  settings,
  recipients,
  baseUrl = "https://www.heyrupert.com",
  now = Date.now(),
  test = false,
}: {
  issue: SendIssue;
  settings: SendSettings;
  recipients: number;
  baseUrl?: string;
  now?: number;
  /** A test send: the recipient count and the schedule do not apply. */
  test?: boolean;
}): string[] {
  const problems: string[] = [];
  const email = issue.email;
  if (!email || !email.subject.trim() || !email.body_md.trim()) problems.push("Write the email draft first.");
  if (!issue.article_url || !issue.article_url.trim()) problems.push("Add the article's web address.");
  else if (!isArticleUrl(issue.article_url)) problems.push("The article's web address must start with https://www.heyrupert.com/ or https://heyrupert.com/.");
  if (!settings.postal_address.trim()) problems.push("Add a postal address in Newsletter Settings. A postal address in the footer is required for bulk email.");
  if (!test) {
    if (recipients <= 0) problems.push("Choose at least one recipient.");
    else if (recipients > MAX_RECIPIENTS) problems.push(`Send to at most ${MAX_RECIPIENTS} recipients at a time. The limit is ${MAX_RECIPIENTS}.`);
    // A sent issue can go to people who have not had it yet: the per-person claim stops a second copy.
    if (issue.scheduled_for && Date.parse(issue.scheduled_for) > now) problems.push("This issue is scheduled. Cancel the schedule first to change it.");
  }
  if (problems.length === 0) {
    try {
      buildIssueEmail({ issue, settings, contact: { token: TEST_TOKEN }, baseUrl });
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  return problems;
}

/** What stops a schedule time, in plain words. */
export function scheduleProblems(iso: string, now = Date.now()): string[] {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return ["Choose a date and time."];
  if (at < now + 2 * 60_000) return ["Choose a time at least a few minutes from now."];
  if (at > now + MAX_SCHEDULE_DAYS * 86_400_000) return [`Choose a time within ${MAX_SCHEDULE_DAYS} days.`];
  return [];
}

// ---------------------------------------------------------------------------
// Times

/** The next Friday at `hourUtc`:00 UTC. A Friday before that hour gives the same day. */
export function nextFridayAt(now: Date, hourUtc: number): Date {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc, 0, 0, 0));
  const ahead = (5 - day.getUTCDay() + 7) % 7;
  day.setUTCDate(day.getUTCDate() + ahead);
  if (day.getTime() <= now.getTime()) day.setUTCDate(day.getUTCDate() + 7);
  return day;
}

/** Minutes the time zone is ahead of UTC at that moment (Los Angeles in December: -480). */
export function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** A wall-clock time in a time zone ("2026-12-11", "08:00") as a UTC instant. */
export function zonedToUtc(date: string, time: string, timeZone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const guess = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(guess)) return null;
  let at = guess - zoneOffsetMinutes(new Date(guess), timeZone) * 60_000;
  // Near a clock change the offset at the answer can differ from the guess's.
  at = guess - zoneOffsetMinutes(new Date(at), timeZone) * 60_000;
  return new Date(at);
}

/** A UTC instant as the wall-clock date and time in a time zone. */
export function utcToZoned(at: Date, timeZone: string): { date: string; time: string } {
  const shifted = new Date(at.getTime() + zoneOffsetMinutes(at, timeZone) * 60_000);
  const iso = shifted.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

export const SEND_TIME_ZONE = "America/Los_Angeles";

/** The default schedule: the next Friday at 8:00 in Los Angeles. */
export function defaultScheduleTime(now: Date): Date {
  for (let days = 0; days <= 8; days += 1) {
    const candidate = new Date(now.getTime() + days * 86_400_000);
    const local = utcToZoned(candidate, SEND_TIME_ZONE);
    const weekday = new Date(`${local.date}T12:00:00Z`).getUTCDay();
    if (weekday !== 5) continue;
    const at = zonedToUtc(local.date, "08:00", SEND_TIME_ZONE);
    if (at && at.getTime() > now.getTime()) return at;
  }
  return nextFridayAt(now, 16);
}

// ---------------------------------------------------------------------------
// Numbers for an issue

export type SendRow = { id: string; contact_id: string | null; email: string; resend_id: string | null; status: string; scheduled_for?: string | null; error?: string | null };
export type EventRow = { resend_id: string; type: string; link?: string | null };

/**
 * Resend's click tracking is set for the whole sending domain, with no way
 * to leave single links out, so it rewrites the unsubscribe and feedback
 * links too. Clicks on those are not counted as clicks.
 */
const UNCOUNTED_CLICK = /\/api\/newsletter\/(?:unsubscribe|feedback|confirm)(?:[?#/]|$)/;
export function countsAsClick(event: EventRow): boolean {
  return event.type !== "clicked" || !UNCOUNTED_CLICK.test(String(event.link ?? ""));
}
export type FeedbackRow = { contact_id: string; value: string };

export type IssueStats = {
  sent: number;
  scheduled: number;
  failed: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  useful: number;
  not_useful: number;
};

/** Event types per Resend id. */
function eventsById(events: readonly EventRow[]) {
  const map = new Map<string, Set<string>>();
  for (const event of events) {
    if (!countsAsClick(event)) continue;
    const set = map.get(event.resend_id) ?? new Set<string>();
    set.add(event.type);
    map.set(event.resend_id, set);
  }
  return map;
}

/** A scheduled email whose time has passed has gone out (Resend sent it). */
export function sendState(row: SendRow, now = Date.now()): string {
  if (row.status === "scheduled" && row.scheduled_for && Date.parse(row.scheduled_for) <= now) return "sent";
  return row.status;
}

/** Counts for one issue, each recipient counted once however many times they opened or clicked. */
export function issueStats(sends: readonly SendRow[], events: readonly EventRow[], feedback: readonly FeedbackRow[], now = Date.now()): IssueStats {
  const byId = eventsById(events);
  const stats: IssueStats = { sent: 0, scheduled: 0, failed: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0, useful: 0, not_useful: 0 };
  const seenIds = new Set<string>();
  for (const row of sends) {
    const state = sendState(row, now);
    if (state === "sent") stats.sent += 1;
    else if (state === "scheduled") stats.scheduled += 1;
    else if (state === "failed") stats.failed += 1;
    if (!row.resend_id || seenIds.has(row.resend_id)) continue;
    seenIds.add(row.resend_id);
    const types = byId.get(row.resend_id);
    if (!types) continue;
    if (types.has("delivered")) stats.delivered += 1;
    if (types.has("opened")) stats.opened += 1;
    if (types.has("clicked")) stats.clicked += 1;
    if (types.has("bounced")) stats.bounced += 1;
    if (types.has("complained")) stats.complained += 1;
  }
  const recipients = new Set(sends.map((row) => row.contact_id).filter(Boolean));
  const useful = new Set<string>();
  const notUseful = new Set<string>();
  for (const row of feedback) {
    if (!recipients.has(row.contact_id)) continue;
    if (row.value === "useful") useful.add(row.contact_id);
    else if (row.value === "not_useful") notUseful.add(row.contact_id);
  }
  stats.useful = useful.size;
  stats.not_useful = notUseful.size;
  return stats;
}

export type RecipientRow = {
  id: string;
  contact_id: string | null;
  email: string;
  status: string;
  error: string | null;
  /** Failed for certain (Resend said no): choosing this person again sends to them. */
  retryable: boolean;
  delivered: boolean;
  opened: boolean;
  clicked: boolean;
  bounced: boolean;
  feedback: FeedbackValue | null;
};

/** Written by the send loop on a failure where Resend certainly did not take the email. */
export const NOT_SENT_PREFIX = "Not sent: ";

/** One line per recipient for the table under the numbers. */
export function recipientRows(sends: readonly SendRow[], events: readonly EventRow[], feedback: readonly FeedbackRow[], now = Date.now()): RecipientRow[] {
  const byId = eventsById(events);
  const answers = new Map(feedback.map((row) => [row.contact_id, row.value]));
  return sends
    .map((row) => {
      const types = (row.resend_id && byId.get(row.resend_id)) || new Set<string>();
      const answer = row.contact_id ? answers.get(row.contact_id) : undefined;
      const status = sendState(row, now);
      return {
        id: row.id,
        contact_id: row.contact_id,
        email: row.email,
        status,
        error: row.error ?? null,
        retryable: status === "failed" && String(row.error ?? "").startsWith(NOT_SENT_PREFIX),
        delivered: types.has("delivered"),
        opened: types.has("opened"),
        clicked: types.has("clicked"),
        bounced: types.has("bounced") || types.has("complained"),
        feedback: isFeedbackValue(answer) ? answer : null,
      };
    })
    .sort((a, b) => a.email.localeCompare(b.email));
}

/** Everything the issue page's Send step shows, loaded on the server. */
export type SendState = {
  article_url: string | null;
  sent_at: string | null;
  scheduled_for: string | null;
  /** Everyone except unconfirmed sign-ups, who cannot be chosen. */
  contacts: NewsletterContact[];
  /** Unconfirmed sign-ups, counted only. */
  pendingCount: number;
  stats: IssueStats;
  recipients: RecipientRow[];
  /** Admin addresses a test goes to. */
  testTo: string[];
  error: string | null;
};

/**
 * Subscribed contacts who have not had this issue yet (no send row, or only
 * a certain failure). After a send, these are who another send would reach.
 */
export function contactsLeft(contacts: readonly Pick<NewsletterContact, "id" | "status">[], recipients: readonly Pick<RecipientRow, "contact_id" | "retryable">[]): string[] {
  const handled = new Set(recipients.filter((r) => r.contact_id && !r.retryable).map((r) => String(r.contact_id)));
  return contacts.filter((c) => c.status === "subscribed" && !handled.has(c.id)).map((c) => c.id);
}
