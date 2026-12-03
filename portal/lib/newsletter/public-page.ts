// The small pages behind the newsletter's public links (confirm, unsubscribe,
// feedback, subscribe without JavaScript), and reading a subscribe request.
// Self-contained HTML: no scripts, no external files. Pure module (relative
// imports only) so tests load it directly.
import { escapeHtml } from "./send.ts";

export const PAGE_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  // The token is in the address: never send it on to another site.
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
};

/** A form with one button that posts to `action` (a path on this site, with its query). */
export type PageForm = { action: string; button: string };

/** A short page in the brand colours. Every value is escaped. */
export function publicPage({ title, message, form, note }: { title: string; message: string; form?: PageForm; note?: string }): string {
  const button = form
    ? `<form method="post" action="${escapeHtml(form.action)}" style="margin:24px 0 0"><button type="submit" style="background:#5C7A5E;color:#FFFFFF;border:0;border-radius:6px;padding:12px 20px;font:inherit;font-size:16px;cursor:pointer">${escapeHtml(form.button)}</button></form>`
    : "";
  const small = note ? `<p style="margin:16px 0 0;font-size:14px;line-height:1.5;color:#2D2D2D">${escapeHtml(note)}</p>` : "";
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)} · Rupert</title></head>` +
    `<body style="margin:0;padding:0;background:#FAF9F5;color:#2D2D2D;font-family:Inter,Helvetica,Arial,sans-serif">` +
    `<main style="max-width:480px;margin:64px auto;padding:32px 24px;background:#FFFFFF;border:1px solid #D9D6CC;border-radius:8px">` +
    `<p style="margin:0 0 16px;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#5C7A5E">Rupert Newsletter</p>` +
    `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.3;font-weight:600;color:#2D2D2D">${escapeHtml(title)}</h1>` +
    `<p style="margin:0;font-size:16px;line-height:1.6;color:#2D2D2D">${escapeHtml(message)}</p>${button}${small}` +
    `</main></body></html>`
  );
}

/** The page a test email's links lead to. */
export const TEST_PAGE = { title: "This Was a Test", message: "This link came from a test email. Nothing was changed." };
/** For a link that is not (or no longer) valid. Says nothing about any address. */
export const NEUTRAL_PAGE = { title: "Link Not Valid", message: "This link is not valid or has expired. If you meant to subscribe, sign up again on heyrupert.com." };

export const MAX_SUBSCRIBE_BODY = 4096;

export type SubscribeFields = { email: string; name: string; website: string };

/** The fields of a subscribe request, from JSON or a plain form. Anything unreadable gives empty fields. */
export function parseSubscribeBody(raw: string, contentType: string | null): SubscribeFields {
  const pick = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const type = (contentType ?? "").toLowerCase();
  if (type.includes("application/json")) {
    try {
      const body = JSON.parse(raw) as Record<string, unknown> | null;
      if (!body || typeof body !== "object" || Array.isArray(body)) return { email: "", name: "", website: "" };
      return { email: pick(body.email), name: pick(body.name).slice(0, 100), website: pick(body.website) };
    } catch {
      return { email: "", name: "", website: "" };
    }
  }
  const form = new URLSearchParams(raw);
  return { email: pick(form.get("email")), name: pick(form.get("name")).slice(0, 100), website: pick(form.get("website")) };
}

/** Whether a POST body is a mail app's one-click unsubscribe (RFC 8058). */
export function isOneClick(raw: string): boolean {
  return new URLSearchParams(raw).get("List-Unsubscribe") === "One-Click";
}

/** Reads at most `max` bytes of a request body; null when it is longer. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The site's own origins. The portal's is added by the caller (from PORTAL_URL). */
export const SITE_ORIGINS = ["https://www.heyrupert.com", "https://heyrupert.com"];

/**
 * Whether a subscribe POST may act. With an Origin header, it must be the
 * site's or the portal's own. Without one (a script or server, not a
 * browser form), only a JSON request may act: browsers always send Origin
 * on a cross-site form post, and a plain form is accepted only from our own pages.
 */
export function subscribeOriginAllowed(origin: string | null, contentType: string | null, portalUrl: string): boolean {
  const allowed = new Set(SITE_ORIGINS);
  try {
    allowed.add(new URL(portalUrl).origin);
  } catch {
    // A broken PORTAL_URL adds nothing.
  }
  const given = (origin ?? "").trim();
  if (given) return allowed.has(given.replace(/\/+$/, "").toLowerCase());
  return (contentType ?? "").toLowerCase().includes("application/json");
}
