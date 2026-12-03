import type { NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { NEUTRAL_PAGE, PAGE_HEADERS, TEST_PAGE, publicPage } from "@/lib/newsletter/public-page";
import { TEST_TOKEN, isToken } from "@/lib/newsletter/send";
import { handleConfirm } from "@/lib/newsletter/send-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Public (no login): the link in the confirmation email. A GET only shows a
// button: mail scanners open every link, so opening it must not subscribe
// anyone. The POST (the button) turns the unconfirmed contact found by its
// random token into a subscriber. Safe to repeat. An unknown token gets a
// page that says nothing about any address.
export const dynamic = "force-dynamic";

const page = (body: Parameters<typeof publicPage>[0], status = 200) => new Response(publicPage(body), { status, headers: PAGE_HEADERS });

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? "";
  if (token === TEST_TOKEN) return page(TEST_PAGE);
  if (!isToken(token)) return page(NEUTRAL_PAGE);
  return page({
    title: "Confirm Your Subscription",
    message: "Press the button to start getting the newsletter. It comes on Fridays, and every issue has a link to unsubscribe.",
    form: { action: `/api/newsletter/confirm?t=${encodeURIComponent(token)}`, button: "Confirm My Subscription" },
  });
}

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? "";
  if (token === TEST_TOKEN) return page(TEST_PAGE);
  if (!isToken(token)) return page(NEUTRAL_PAGE);
  if (!isServiceRoleConfigured()) return page({ title: "Not Available", message: "This is not available right now. Try the link again later." }, 503);
  try {
    const outcome = await handleConfirm(createServiceClient(), token);
    if (outcome === "unknown") return page(NEUTRAL_PAGE);
    return page({ title: "You're Subscribed", message: "Thanks for confirming. The newsletter comes on Fridays, and every issue has a link to unsubscribe." });
  } catch {
    return page({ title: "Something Went Wrong", message: "Your subscription could not be confirmed just now. Try again in a few minutes." }, 500);
  }
}
