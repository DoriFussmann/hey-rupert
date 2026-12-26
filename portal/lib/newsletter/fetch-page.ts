// Reads one web page, safely, for the newsletter's Write step. The addresses
// come from whoever fills in the form and from the pages they point to, so
// nothing about them is trusted:
// - only http(s) addresses without a user name or password;
// - the name must resolve only to public addresses, and the check happens at
//   connection time (the address checked is the one connected to), so a name
//   cannot resolve to a public address for the check and a private one for the
//   request;
// - redirects are followed by hand, at most 3, and each hop is checked again;
// - 10 seconds in all, at most 500 KB read, only web pages, plain text and
//   RSS/Atom feeds; no cookies, no credentials;
// - what comes back is text to read, never instructions.
// The checks and the HTML-to-text are pure functions, tested in
// fetch-page.test.ts. Port of TNV's lib/fan-out/pages.js, in TypeScript.
// No `server-only` import so the tests can load it; only server code uses it.

import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { Readable } from "node:stream";
import zlib from "node:zlib";

export const PAGE_MAX_BYTES = 500_000;
export const PAGE_MAX_CHARS = 20_000;
export const PAGE_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 3;
export const USER_AGENT = "Mozilla/5.0 (compatible; RupertNewsletter/1.0; +https://www.heyrupert.com)";

// ---------------------------------------------------------------------------
// Addresses

/** The four numbers of a dotted IPv4 address, or null. Only the plain form: URL parsing has already turned decimal and hex forms into it. */
export function parseIPv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** The eight 16-bit groups of an IPv6 address (brackets and a zone allowed), or null. */
export function parseIPv6(raw: string): number[] | null {
  let ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (!ip.includes(":") || ip.length > 64) return null;
  // A dotted IPv4 tail (::ffff:1.2.3.4) is rewritten as two hex groups.
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    ip = `${ip.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  for (const g of [...head, ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
  }
  const hex = (list: string[]) => list.map((g) => parseInt(g, 16));
  if (halves.length === 1) return head.length === 8 ? hex(head) : null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...hex(head), ...new Array<number>(fill).fill(0), ...hex(rest)];
}

function blockedV4([a, b, c]: number[]): boolean {
  return (
    a === 0 || // "this network"
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF, documentation
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/**
 * True when an address must never be fetched: private, loopback, link-local,
 * carrier-grade NAT, cloud metadata, documentation, multicast and reserved
 * ranges, in IPv4 and IPv6 (IPv4-mapped, NAT64 and 6to4 forms are checked by
 * the IPv4 address inside them). Anything that is not an address is blocked.
 */
export function blockedAddress(ip: string): boolean {
  const v4 = parseIPv4(ip);
  if (v4) return blockedV4(v4);
  const g = parseIPv6(ip);
  if (!g) return true;
  const embedded = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0) {
    if (g[5] === 0xffff) return blockedV4(embedded(g[6], g[7])); // IPv4-mapped
    if (g[5] === 0) return true; // ::, ::1 and the old IPv4-compatible form
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true; // IPv4-translated (::ffff:0:a.b.c.d)
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64: reaches IPv4 through a gateway
  if (g[0] === 0x2002) return blockedV4(embedded(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local (incl. fd00:ec2::254)
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // old site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|localdomain|home\.arpa)$/i;

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * Whether an address may be fetched, judged by its form alone (the name is
 * checked again when it resolves). The URL returned is cleaned: no fragment,
 * no trailing dot on the host.
 */
export function checkUrl(raw: unknown, blocked: (ip: string) => boolean = blockedAddress): UrlCheck {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: false, reason: "There is no web address." };
  if (text.length > 2000) return { ok: false, reason: "The web address is too long." };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "That is not a valid web address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "Only http:// and https:// addresses can be read." };
  if (url.username || url.password) return { ok: false, reason: "Addresses with a user name or password are not read." };
  let host = url.hostname.toLowerCase();
  while (host.endsWith(".")) host = host.slice(0, -1);
  if (!host) return { ok: false, reason: "That is not a valid web address." };
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (blocked(bare)) return { ok: false, reason: "That address is not a public website." };
  } else if (LOCAL_NAME.test(host) || !host.includes(".") || host === "metadata.google.internal") {
    return { ok: false, reason: "That address is not a public website." };
  }
  if (host !== url.hostname) url.hostname = host;
  url.hash = "";
  return { ok: true, url };
}

/** The next address of a redirect, checked like the first one. */
export function redirectTarget(from: URL, location: string | null | undefined, blocked: (ip: string) => boolean = blockedAddress): UrlCheck {
  if (!location) return { ok: false, reason: "The site sent a redirect with no address." };
  let next: string;
  try {
    next = new URL(location, from).toString();
  } catch {
    return { ok: false, reason: "The site redirects to an address that is not valid." };
  }
  const checked = checkUrl(next, blocked);
  if (!checked.ok) return { ok: false, reason: `The site redirects somewhere that cannot be read. ${checked.reason}` };
  return checked;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
type Resolve = (host: string) => Promise<string[]>;

const systemResolve: Resolve = (host) =>
  new Promise((resolve, reject) => {
    dnsLookup(host, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolve(addresses.map((a) => a.address))));
  });

/**
 * A `lookup` for http(s).request that refuses a name unless every address it
 * resolves to is public. The connection then uses the address checked here.
 */
export function guardedLookup(resolve: Resolve = systemResolve, blocked: (ip: string) => boolean = blockedAddress) {
  return (hostname: string, options: { all?: boolean; family?: number } | number | undefined, callback: LookupCallback) => {
    const all = typeof options === "object" && options !== null && options.all === true;
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => blocked(a))) {
          const err = new Error("not a public address") as NodeJS.ErrnoException;
          err.code = "ENOTPUBLIC";
          callback(err, all ? [] : "", 4);
          return;
        }
        if (all) callback(null, addresses.map((address) => ({ address, family: isIP(address) })));
        else callback(null, addresses[0], isIP(addresses[0]));
      },
      (err: NodeJS.ErrnoException) => callback(err, all ? [] : "", 4),
    );
  };
}

// ---------------------------------------------------------------------------
// Content

export type ContentKind = "html" | "text" | "xml";

/** What a Content-Type allows: a web page, plain text, or XML (read only when it is an RSS or Atom feed). Anything else: null. */
export function contentKind(contentType: string | null | undefined): ContentKind | null {
  const mime = String(contentType ?? "").split(";")[0].trim().toLowerCase();
  if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
  if (mime === "text/plain") return "text";
  if (mime === "application/rss+xml" || mime === "application/atom+xml" || mime === "application/rdf+xml" || mime === "application/xml" || mime === "text/xml") return "xml";
  return null;
}

/** Whether an XML body is an RSS, RDF or Atom feed (judged from its start). */
export function isFeed(xml: string): boolean {
  const start = xml.slice(0, 4000).toLowerCase();
  return /<rss[\s>]/.test(start) || /<feed[\s>]/.test(start) || /<rdf:rdf[\s>]/.test(start);
}

/** The charset named in a Content-Type, or utf-8. */
export function charsetOf(contentType: string | null | undefined): string {
  const match = /charset\s*=\s*"?([\w.:-]{1,40})/i.exec(String(contentType ?? ""));
  return match ? match[1].toLowerCase() : "utf-8";
}

const NAMED: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  bull: "•",
};

function codePoint(n: number): string {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return " ";
  return String.fromCodePoint(n);
}

/** HTML entities to text, in one pass. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === "#") return codePoint(body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : Number(body.slice(1)));
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** Elements dropped whole, with everything inside them. */
const SKIP = ["script", "style", "noscript", "svg", "nav", "footer", "form", "iframe", "template", "head", "select", "button"];

/** Comments out, in one pass. An unclosed comment hides the rest. */
export function dropComments(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const start = html.indexOf("<!--", i);
    if (start === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, start);
    const end = html.indexOf("-->", start + 4);
    if (end === -1) break;
    i = end + 3;
  }
  return out;
}

/** Removes whole elements (script, style, nav ...) in one pass, so a broken page cannot slow it down. */
export function dropElements(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = lower.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const tag = SKIP.find((t) => lower.startsWith(t, lt + 1) && /[\s>/]/.test(lower[lt + 1 + t.length] ?? ">"));
    if (!tag) {
      out += "<";
      i = lt + 1;
      continue;
    }
    const close = lower.indexOf(`</${tag}`, lt + 1);
    if (close === -1) break; // never closed: the rest of the page is inside it
    const end = lower.indexOf(">", close);
    i = end === -1 ? html.length : end + 1;
    out += " ";
  }
  return out;
}

const BREAK_AFTER = new Set(["br", "/p", "/div", "/tr", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6", "/section", "/article", "/blockquote", "/ul", "/ol", "/table", "/header"]);

/** Tags out, in one pass: each "<" is matched with the next ">" once, so no input can make it slow. */
export function stripTags(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const gt = html.indexOf(">", lt);
    if (gt === -1) break; // an unclosed tag: nothing readable follows
    const name = (/^<\s*(\/?[a-z0-9]+)/i.exec(html.slice(lt, lt + 16))?.[1] ?? "").toLowerCase();
    if (/^h[1-6]$/.test(name)) out += `\n${"#".repeat(Number(name[1]))} `;
    else if (name === "/td" || name === "/th") out += " | ";
    else if (name === "li") out += "\n- ";
    else if (name === "p" || name === "blockquote") out += "\n";
    else if (BREAK_AFTER.has(name)) out += "\n";
    else out += " ";
    i = gt + 1;
  }
  return out;
}

/** Collapses spaces and blank lines. Linear: runs are squeezed before the line pass. */
export function tidy(text: string): string {
  return text
    .replace(/[ \t\r\f\v ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** HTML to readable text: scripts, styles, navigation and footers dropped; headings and list items keep their own lines. */
export function htmlToText(html: string, max = PAGE_MAX_CHARS): string {
  const body = stripTags(dropElements(dropComments(String(html ?? "").slice(0, PAGE_MAX_BYTES * 2))));
  return tidy(decodeEntities(body)).slice(0, max);
}

/**
 * The part of a page marked as its main content: from the first <article> to
 * the last </article>, else the same for <main>. Null when neither is there.
 * Plain index searches, so hostile input cannot slow it down.
 */
export function mainRegion(html: string): string | null {
  const lower = html.toLowerCase();
  for (const tag of ["article", "main"]) {
    let at = lower.indexOf(`<${tag}`);
    while (at !== -1 && !/[\s>]/.test(lower[at + 1 + tag.length] ?? "")) at = lower.indexOf(`<${tag}`, at + 1);
    if (at === -1) continue;
    const end = lower.lastIndexOf(`</${tag}`);
    if (end > at) return html.slice(at, end);
  }
  return null;
}

/** The page's <title>, decoded and squeezed, or "". */
export function pageTitle(html: string): string {
  const lower = html.slice(0, 200_000).toLowerCase();
  let at = lower.indexOf("<title");
  while (at !== -1 && !/[\s>]/.test(lower[at + 6] ?? "")) at = lower.indexOf("<title", at + 6);
  if (at === -1) return "";
  const open = lower.indexOf(">", at);
  if (open === -1) return "";
  const close = lower.indexOf("</title", open);
  const raw = html.slice(open + 1, close === -1 ? open + 1 + 300 : Math.min(close, open + 1 + 600));
  return tidy(decodeEntities(raw.replace(/\s+/g, " "))).slice(0, 300);
}

/** The text of a page's first <h1>, tags stripped and entities decoded; "" when it has none. Linear. */
export function pageH1(html: string): string {
  const lower = html.slice(0, 400_000).toLowerCase();
  let at = lower.indexOf("<h1");
  while (at !== -1 && !/[\s>]/.test(lower[at + 3] ?? "")) at = lower.indexOf("<h1", at + 3);
  if (at === -1) return "";
  const open = lower.indexOf(">", at);
  if (open === -1) return "";
  const close = lower.indexOf("</h1", open);
  const raw = html.slice(open + 1, close === -1 ? open + 1 + 600 : Math.min(close, open + 1 + 2000));
  return tidy(decodeEntities(raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "))).slice(0, 300);
}

export type FeedItem = { title: string; link: string };

export function between(block: string, lowerBlock: string, tag: string): string | null {
  let at = lowerBlock.indexOf(`<${tag}`);
  while (at !== -1 && !/[\s>/]/.test(lowerBlock[at + 1 + tag.length] ?? "")) at = lowerBlock.indexOf(`<${tag}`, at + 1);
  if (at === -1) return null;
  const open = lowerBlock.indexOf(">", at);
  if (open === -1) return null;
  if (block[open - 1] === "/") return ""; // self-closing
  const close = lowerBlock.indexOf(`</${tag}`, open);
  if (close === -1) return null;
  return block.slice(open + 1, close);
}

export function attribute(tag: string, name: string): string {
  const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return match ? (match[2] ?? match[3] ?? "") : "";
}

export function cdata(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("<![CDATA[")) {
    const end = trimmed.indexOf("]]>");
    return end === -1 ? trimmed.slice(9) : trimmed.slice(9, end);
  }
  return trimmed;
}

/**
 * The items of an RSS or Atom feed: title and link of each, in order. Linear
 * (indexOf only). Tolerates a feed cut off at the size cap: an item that never
 * closes is left out. Links must be http(s).
 */
export function parseFeedItems(xml: string, max = 500): FeedItem[] {
  const text = String(xml ?? "");
  const lower = text.toLowerCase();
  const out: FeedItem[] = [];
  const seen = new Set<string>();
  for (const tag of ["item", "entry"]) {
    let i = 0;
    while (out.length < max) {
      let at = lower.indexOf(`<${tag}`, i);
      while (at !== -1 && !/[\s>]/.test(lower[at + 1 + tag.length] ?? "")) at = lower.indexOf(`<${tag}`, at + 1);
      if (at === -1) break;
      const close = lower.indexOf(`</${tag}>`, at);
      if (close === -1) break;
      const block = text.slice(at, close);
      const lowerBlock = lower.slice(at, close);
      i = close + tag.length + 3;
      const title = tidy(decodeEntities(stripTags(cdata(between(block, lowerBlock, "title") ?? ""))));
      let link = cdata(between(block, lowerBlock, "link") ?? "");
      if (!link) {
        // Atom: <link href="..." rel="alternate"/>; the first alternate (or plain) link.
        let from = 0;
        while (!link) {
          const l = lowerBlock.indexOf("<link", from);
          if (l === -1) break;
          const end = lowerBlock.indexOf(">", l);
          if (end === -1) break;
          const tagText = block.slice(l, end + 1);
          const rel = attribute(tagText, "rel").toLowerCase();
          if (!rel || rel === "alternate") link = attribute(tagText, "href");
          from = end + 1;
        }
      }
      link = decodeEntities(link.trim());
      if (!title || !/^https?:\/\//i.test(link) || seen.has(link)) continue;
      seen.add(link);
      out.push({ title: title.slice(0, 300), link: link.slice(0, 2000) });
    }
  }
  return out;
}

/** A feed as readable text: one line per item. */
function feedToText(xml: string, max: number): string {
  return parseFeedItems(xml)
    .map((item) => `- ${item.title} (${item.link})`)
    .join("\n")
    .slice(0, max);
}

// ---------------------------------------------------------------------------
// Network

/** Reads a stream up to `maxBytes`; the rest is not read and the stream is closed. */
export function readCapped(stream: Readable, maxBytes: number): Promise<{ data: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (truncated: boolean) => {
      if (done) return;
      done = true;
      stream.removeAllListeners("data");
      resolve({ data: Buffer.concat(chunks).subarray(0, maxBytes), truncated });
    };
    stream.on("data", (chunk: Buffer | string) => {
      if (done) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      chunks.push(buf);
      size += buf.length;
      if (size >= maxBytes) {
        finish(size > maxBytes);
        stream.destroy();
      }
    });
    stream.on("end", () => finish(false));
    stream.on("error", (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
    stream.on("close", () => finish(false));
  });
}

export type FetchOptions = {
  maxBytes?: number;
  timeoutMs?: number;
  /** Another job's own name for itself (default: the newsletter's). */
  userAgent?: string;
  /** Hosts this job must never request: checked on the first address and on every redirect. */
  refuseHost?: (host: string) => boolean;
  /** For tests only: replace DNS and the address check. Never set in app code. */
  testHooks?: { resolve?: Resolve; blocked?: (ip: string) => boolean };
};

export type FetchResult =
  | { ok: true; body: string; kind: ContentKind; finalUrl: string; truncated: boolean }
  | {
      ok: false;
      reason: string;
      /** The site answered, and turned this reader away (a login wall or a block on automated readers). */ refused?: boolean;
      /** The HTTP status when the site answered with an error (absent for timeouts, DNS failures and the like). */ status?: number;
    };

type Response = { status: number; headers: http.IncomingHttpHeaders; stream: http.IncomingMessage };

function request(url: URL, lookup: ReturnType<typeof guardedLookup>, signal: AbortSignal, userAgent: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(
      url,
      {
        method: "GET",
        lookup: lookup as never,
        signal,
        agent: false,
        headers: {
          "User-Agent": userAgent,
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/rss+xml,application/atom+xml,application/xml;q=0.8",
          "Accept-Encoding": "gzip, deflate, br",
          "Accept-Language": "en",
        },
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, stream: res }),
    );
    req.on("error", reject);
    req.end();
  });
}

/** The body, decompressed. The size cap applies to what comes out, so a small compressed bomb cannot grow past it. */
function decompressed(res: Response): Readable {
  const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoder =
    encoding === "gzip" || encoding === "x-gzip"
      ? zlib.createGunzip()
      : encoding === "deflate"
        ? zlib.createInflate()
        : encoding === "br"
          ? zlib.createBrotliDecompress()
          : null;
  if (!decoder) return res.stream;
  // pipe() does not pass on a failure of its source: without these, a
  // response that is aborted or cut off part-way leaves the decoder waiting
  // for ever, and the reader with it.
  const source = res.stream as Readable & { complete?: boolean };
  source.on("error", (err) => decoder.destroy(err));
  source.on("close", () => {
    if (!source.complete && !decoder.destroyed) decoder.destroy(new Error("The response ended early."));
  });
  return source.pipe(decoder);
}

function decodeBody(data: Buffer, contentType: string | undefined): string {
  try {
    return new TextDecoder(charsetOf(contentType), { fatal: false }).decode(data);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(data);
  }
}

function networkReason(err: unknown, timedOut: boolean): string {
  if (timedOut) return "The site took too long to answer.";
  const code = (err as NodeJS.ErrnoException)?.code ?? "";
  if (code === "ENOTPUBLIC") return "That address is not a public website.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "The site's name could not be found.";
  if (/CERT|SSL|TLS/i.test(code)) return "The site's security certificate is not valid.";
  return "The site could not be reached.";
}

/**
 * One public address, fetched with every check above. Never throws. The body
 * is the first `maxBytes` (default 500 KB) after decompression.
 */
export async function fetchPublic(raw: string, options: FetchOptions = {}): Promise<FetchResult> {
  const maxBytes = options.maxBytes ?? PAGE_MAX_BYTES;
  const blocked = options.testHooks?.blocked ?? blockedAddress;
  const lookup = guardedLookup(options.testHooks?.resolve ?? systemResolve, blocked);
  const first = checkUrl(raw, blocked);
  if (!first.ok) return first;
  let at = first.url;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? PAGE_TIMEOUT_MS);
  try {
    for (let hop = 0; ; hop += 1) {
      if (options.refuseHost?.(at.hostname)) return { ok: false, reason: "That address is not read by this job." };
      const res = await request(at, lookup, controller.signal, options.userAgent ?? USER_AGENT);
      if (res.status >= 300 && res.status < 400) {
        res.stream.resume();
        res.stream.destroy();
        if (hop >= MAX_REDIRECTS) return { ok: false, reason: "The site redirects too many times." };
        const next = redirectTarget(at, res.headers.location, blocked);
        if (!next.ok) return next;
        at = next.url;
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        res.stream.resume();
        res.stream.destroy();
        const refused = [401, 403, 429, 503].includes(res.status);
        return { ok: false, status: res.status, ...(refused ? { refused } : {}), reason: res.status === 401 || res.status === 403 ? "The site refused to show the page (it needs a login or blocks automated readers)." : res.status === 404 ? "The page was not found." : `The site answered with an error (${res.status}).` };
      }
      const kind = contentKind(res.headers["content-type"]);
      if (!kind) {
        res.stream.resume();
        res.stream.destroy();
        return { ok: false, reason: "That address is not a web page, plain text or a feed (PDFs can be attached as files instead)." };
      }
      const body = decompressed(res);
      // The timer ends the read too, whatever state the streams are in.
      const onAbort = () => body.destroy(new Error("The request was stopped."));
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener("abort", onAbort, { once: true });
      const { data, truncated } = await readCapped(body, maxBytes).finally(() => {
        controller.signal.removeEventListener("abort", onAbort);
        res.stream.destroy();
      });
      return { ok: true, body: decodeBody(data, res.headers["content-type"]), kind, finalUrl: at.toString(), truncated };
    }
  } catch (err) {
    return { ok: false, reason: networkReason(err, timedOut) };
  } finally {
    clearTimeout(timer);
  }
}

export type PageResult =
  | { ok: true; title: string; text: string; finalUrl: string; shortened: boolean }
  | { ok: false; reason: string; refused?: boolean };

/** Turns a fetched body into a title and text. Pure. */
export function pageFromBody(body: string, kind: ContentKind, max = PAGE_MAX_CHARS): { ok: true; title: string; text: string; shortened: boolean } | { ok: false; reason: string } {
  if (kind === "xml") {
    if (!isFeed(body)) return { ok: false, reason: "That address is an XML file, not a web page or a feed." };
    const full = feedToText(body, max + 1);
    if (!full) return { ok: false, reason: "The feed has no items." };
    const lower = body.slice(0, 4000).toLowerCase();
    const channel = between(body.slice(0, 4000), lower, "title");
    return { ok: true, title: channel ? tidy(decodeEntities(cdata(channel))).slice(0, 300) : "", text: full.slice(0, max), shortened: full.length > max };
  }
  if (kind === "text") {
    const text = tidy(body);
    if (text.length < 50) return { ok: false, reason: "The page has almost no text." };
    return { ok: true, title: "", text: text.slice(0, max), shortened: text.length > max };
  }
  const title = pageTitle(body);
  // The article itself when the page marks it, so menus and promotions around it are left out.
  const region = mainRegion(body);
  const regionText = region ? htmlToText(region, max + 1) : "";
  const full = regionText.length >= 1500 ? regionText : htmlToText(body, max + 1);
  if (full.length < 200) return { ok: false, reason: "The page has no readable text. It may need a browser to load; paste the text instead." };
  return { ok: true, title, text: full.slice(0, max), shortened: full.length > max };
}

/**
 * One page, read: `{ ok, title, text, finalUrl, shortened }`, the text capped
 * at 20,000 characters; or `{ ok: false, reason }` in plain words. Never throws.
 */
export async function readPage(url: string, options: FetchOptions & { maxChars?: number } = {}): Promise<PageResult> {
  const got = await fetchPublic(url, options);
  if (!got.ok) return got;
  const page = pageFromBody(got.body, got.kind, options.maxChars ?? PAGE_MAX_CHARS);
  if (!page.ok) return page;
  return { ...page, finalUrl: got.finalUrl, shortened: page.shortened || got.truncated };
}
