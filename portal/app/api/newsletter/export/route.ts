import type { NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { ALLOWED_METHODS, EXPIRED_MESSAGE, exportHeaders, isExportToken, originAllowed } from "@/lib/newsletter/push";
import { claimExportRun } from "@/lib/newsletter/push-run";
import { createServiceClient } from "@/lib/supabase/admin";

// Public (no login; CEO yes, 2026-12-05): Night Ventures reads a finished
// letter here once, from its page in the admin's browser, after the admin
// clicked "Push to Night Ventures" (a single-use link, valid ten minutes).
// Only a GET whose Origin header is exactly TNV's is served (a request with no
// Origin, such as curl, is refused). HEAD gets 405 without touching the
// database (Next would otherwise answer it by running GET, using the token
// up); other methods are not exported, so Next answers them 405. It never
// reads or needs a session, never logs the token, and answers an unknown,
// expired or used link, a refused origin and a letter that changed since the
// push all with the same 404, so it never says whether an issue exists. Only the article's named fields are served (push.ts). Rules and the
// single-use claim: lib/newsletter/push-run.ts.
export const dynamic = "force-dynamic";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: exportHeaders() });
const expired = () => json(404, { error: EXPIRED_MESSAGE });

export function OPTIONS() {
  return new Response(null, { status: 204, headers: exportHeaders() });
}

export function HEAD() {
  return new Response(null, { status: 405, headers: { ...exportHeaders(), Allow: ALLOWED_METHODS } });
}

export async function GET(request: NextRequest) {
  // Another site's page cannot use the link up: refused before the token is looked at.
  if (!originAllowed(request.headers.get("origin"))) return expired();
  const token = request.nextUrl.searchParams.get("t") ?? "";
  if (!isExportToken(token)) return expired();
  if (!isServiceRoleConfigured()) return json(503, { error: "This is not available right now. Try again later." });
  try {
    const result = await claimExportRun(createServiceClient(), token, { now: () => new Date() });
    if (result.kind === "letter") return json(200, result.payload);
    if (result.kind === "expired") return expired();
    return json(500, { error: "The letter could not be read just now. Push again from Rupert." });
  } catch {
    return json(500, { error: "The letter could not be read just now. Push again from Rupert." });
  }
}
