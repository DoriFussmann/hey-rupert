import type { NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { NEUTRAL_PAGE, PAGE_HEADERS, TEST_PAGE, publicPage } from "@/lib/newsletter/public-page";
import { ISSUE_ID, TEST_TOKEN, isFeedbackValue, isToken, type FeedbackValue } from "@/lib/newsletter/send";
import { handleFeedback } from "@/lib/newsletter/send-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Public (no login): "Useful" / "Not useful" at the end of each issue. A GET
// only shows a button (mail scanners open links); the POST records the
// answer for the contact found by its random token, and only for an issue
// that was sent to that contact. A second answer replaces the first.
export const dynamic = "force-dynamic";

const page = (body: Parameters<typeof publicPage>[0], status = 200) => new Response(publicPage(body), { status, headers: PAGE_HEADERS });
const LABEL: Record<FeedbackValue, string> = { useful: "Useful", not_useful: "Not useful" };

function read(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const token = params.get("t") ?? "";
  const issueId = params.get("i") ?? "";
  const value = params.get("v") ?? "";
  return { token, issueId, value };
}

export async function GET(request: NextRequest) {
  const { token, issueId, value } = read(request);
  if (token === TEST_TOKEN) return page(TEST_PAGE);
  if (!isToken(token) || !ISSUE_ID.test(issueId) || !isFeedbackValue(value)) return page(NEUTRAL_PAGE);
  const query = `t=${encodeURIComponent(token)}&i=${encodeURIComponent(issueId)}&v=${value}`;
  return page({
    title: "Was This Issue Useful?",
    message: `Your answer: ${LABEL[value]}. Click the button to send it.`,
    form: { action: `/api/newsletter/feedback?${query}`, button: "Send My Answer" },
    note: "You can also reply to the email to say more.",
  });
}

export async function POST(request: NextRequest) {
  const { token, issueId, value } = read(request);
  if (token === TEST_TOKEN) return page(TEST_PAGE);
  if (!isToken(token) || !ISSUE_ID.test(issueId) || !isFeedbackValue(value)) return page(NEUTRAL_PAGE);
  if (!isServiceRoleConfigured()) return page({ title: "Not Available", message: "This is not available right now. Try again later." }, 503);
  try {
    const outcome = await handleFeedback(createServiceClient(), token, issueId, value);
    if (outcome === "unknown") return page(NEUTRAL_PAGE);
    return page({ title: "Thanks", message: "Your answer is saved. It helps decide what the next issues cover." });
  } catch {
    return page({ title: "Something Went Wrong", message: "Your answer could not be saved just now. Try again in a few minutes." }, 500);
  }
}
