import { waitUntil } from "@vercel/functions";
import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { MAX_SUBSCRIBE_BODY, PAGE_HEADERS, parseSubscribeBody, publicPage, readLimited, subscribeOriginAllowed } from "@/lib/newsletter/public-page";
import { isLikelyEmail } from "@/lib/newsletter/send";
import { handleSubscribe } from "@/lib/newsletter/send-server";
import { PORTAL_URL } from "@/lib/portal-url";
import { createServiceClient } from "@/lib/supabase/admin";

// Public (no login): the site's subscribe form. JSON or a plain form with
// `email`, optional `name`, and `website`, a honeypot that people leave
// empty. A request from another site's page (its Origin is not ours), or a
// plain form with no Origin, gets the same answer and does nothing. The
// answer is the same whatever the address's state, and the work (and any
// confirmation email, within the limits in contacts-run.ts) happens after
// the answer, so neither the words nor the timing say whether an address is
// on the list.
export const dynamic = "force-dynamic";

const DONE_TITLE = "Check Your Inbox";
const DONE = "Thanks. If the address can receive the newsletter, an email to confirm your subscription is on its way.";
const INVALID = "Enter a valid email address.";

export async function POST(request: NextRequest) {
  const type = request.headers.get("content-type");
  const wantsJson = (type ?? "").toLowerCase().includes("application/json");
  const answer = (status: number, title: string, message: string) =>
    wantsJson
      ? NextResponse.json(status === 200 ? { ok: true, message } : { error: message }, { status, headers: { "Cache-Control": "no-store" } })
      : new Response(publicPage({ title, message }), { status, headers: PAGE_HEADERS });

  if (!isServiceRoleConfigured()) return answer(503, "Not Available", "Subscribing is not available right now. Try again later.");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_SUBSCRIBE_BODY) return answer(413, "Too Long", "The request is too long.");
  const raw = await readLimited(request.body, MAX_SUBSCRIBE_BODY);
  if (raw === null) return answer(413, "Too Long", "The request is too long.");

  const fields = parseSubscribeBody(raw, type);
  // A filled honeypot is a bot, and a post from another site is not ours: the same answer, nothing done.
  if (fields.website || !subscribeOriginAllowed(request.headers.get("origin"), type, PORTAL_URL)) return answer(200, DONE_TITLE, DONE);
  if (!isLikelyEmail(fields.email)) return answer(400, "Check the Address", INVALID);

  const supabase = createServiceClient();
  waitUntil(
    handleSubscribe(supabase, fields.email, fields.name || null).catch((err) => {
      console.error(`Newsletter subscribe failed: ${err instanceof Error ? err.message : String(err)}`);
    }),
  );
  return answer(200, DONE_TITLE, DONE);
}
