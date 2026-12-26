import "server-only";
import { errorSentence } from "@/lib/linkedin/core";

// A thin client for Unipile's API v2: one shared base URL, key in X-API-KEY.
// The key is never logged or returned.

const BASE_URL = "https://api.unipile.com/v2";
const TIMEOUT_MS = 30_000;

/** `raw` is the response body as returned, for the page to show. */
export type ApiResult = { ok: true; raw: unknown } | { ok: false; error: string; raw: unknown };

export const isUnipileConfigured = () => Boolean(process.env.UNIPILE_API_KEY);

export async function unipile(path: string, body?: unknown, method: "GET" | "POST" = body === undefined ? "GET" : "POST"): Promise<ApiResult> {
  const key = process.env.UNIPILE_API_KEY;
  if (!key) return { ok: false, error: "UNIPILE_API_KEY is not set in this environment.", raw: null };
  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        "X-API-KEY": key,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    let raw: unknown = text;
    try {
      raw = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: shown as text.
    }
    return response.ok ? { ok: true, raw } : { ok: false, error: errorSentence(response.status, raw), raw };
  } catch (err) {
    const reason = err instanceof Error && err.name === "TimeoutError" ? "did not answer in 30 seconds" : "could not be reached";
    const unsure = method === "POST" ? " The action may or may not have happened: check on LinkedIn before trying again." : "";
    return { ok: false, error: `Unipile ${reason}.${unsure}`, raw: null };
  }
}
