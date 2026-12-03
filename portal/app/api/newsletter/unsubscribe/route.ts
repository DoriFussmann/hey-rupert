import type { NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { NEUTRAL_PAGE, PAGE_HEADERS, TEST_PAGE, isOneClick, publicPage, readLimited } from "@/lib/newsletter/public-page";
import { TEST_TOKEN, isToken } from "@/lib/newsletter/send";
import { handleUnsubscribe } from "@/lib/newsletter/send-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Public (no login): the unsubscribe link in every issue, and the
// List-Unsubscribe header. A GET only shows a button: mail scanners open
// links, so opening the link must not unsubscribe anyone. The POST (the
// button, or a mail app's one-click with "List-Unsubscribe=One-Click")
// unsubscribes the contact found by its random token. Safe to repeat.
export const dynamic = "force-dynamic";

const page = (body: Parameters<typeof publicPage>[0], status = 200) => new Response(publicPage(body), { status, headers: PAGE_HEADERS });

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? "";
  if (token === TEST_TOKEN) return page(TEST_PAGE);
  if (!isToken(token)) return page(NEUTRAL_PAGE);
  return page({
    title: "Unsubscribe",
    message: "Click the button to stop getting the Rupert newsletter.",
    form: { action: `/api/newsletter/unsubscribe?t=${encodeURIComponent(token)}`, button: "Unsubscribe" },
  });
}

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? "";
  const raw = (await readLimited(request.body, 2048)) ?? "";
  const oneClick = isOneClick(raw);
  const plain = (message: string, status = 200) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  if (token === TEST_TOKEN) return oneClick ? plain("This was a test. Nothing was changed.") : page(TEST_PAGE);
  if (!isToken(token)) return oneClick ? plain("Link not valid.", 400) : page(NEUTRAL_PAGE);
  if (!isServiceRoleConfigured()) return oneClick ? plain("Not available.", 503) : page({ title: "Not Available", message: "This is not available right now. Try again later." }, 503);
  try {
    const outcome = await handleUnsubscribe(createServiceClient(), token);
    if (oneClick) return plain(outcome === "unsubscribed" ? "Unsubscribed." : "Link not valid.", outcome === "unsubscribed" ? 200 : 400);
    if (outcome === "unknown") return page(NEUTRAL_PAGE);
    return page({ title: "You're Unsubscribed", message: "You will not get the newsletter again. If this was a mistake, subscribe again on heyrupert.com." });
  } catch {
    return oneClick
      ? plain("Try again later.", 500)
      : page({ title: "Something Went Wrong", message: "The change could not be saved just now. Try again in a few minutes." }, 500);
  }
}
