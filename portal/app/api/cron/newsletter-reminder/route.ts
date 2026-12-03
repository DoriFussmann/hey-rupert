import { NextResponse, type NextRequest } from "next/server";
import { cronLogged } from "@/lib/cron-log";
import { sendAdminEmail } from "@/lib/email";
import { isServiceRoleConfigured } from "@/lib/env";
import { reminderEmail, type ReminderIssue } from "@/lib/newsletter/reminder";
import { claimReminderDay, releaseReminderDay } from "@/lib/newsletter/send-run";
import { loadNewsletter } from "@/lib/newsletter/server";
import { PORTAL_URL } from "@/lib/portal-url";

// Vercel Cron, Wednesdays 16:00 UTC (vercel.json): one email to the admin
// (ADMIN_NOTIFY_EMAIL) with where Friday's issue stands and the top five open
// ideas. Sends nothing to anyone else. Refuses callers without CRON_SECRET.
// Sent at most once a day: each run first claims the day (newsletter_settings
// key reminder_sent_on, one conditional update); a run that cannot is skipped.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const JOB = "newsletter-reminder";

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });

  try {
    const run = await cronLogged(JOB, async (supabase) => {
      const now = new Date();
      const day = now.toISOString().slice(0, 10);
      // Claimed before anything is sent, in one conditional update: two runs at once send one email.
      const claim = await claimReminderDay(supabase, day);
      if (claim.error) throw new Error(claim.error);
      if (!claim.claimed) return { sent: false, skipped: "A reminder was already sent today." };
      try {
        const newsletter = await loadNewsletter(supabase);
        if (newsletter.error) throw new Error(newsletter.error);
        const issuesRes = await supabase
          .from("newsletter_issues")
          .select("title:article->>title, email, sent_at, scheduled_for, updated_at")
          .order("created_at", { ascending: false })
          .limit(50);
        if (issuesRes.error) throw new Error(issuesRes.error.message);
        const issues: ReminderIssue[] = (issuesRes.data ?? []).map((row: Record<string, unknown>) => ({
          title: typeof row.title === "string" ? row.title : "",
          has_email: Boolean(row.email && typeof row.email === "object" && String((row.email as { body_md?: unknown }).body_md ?? "").trim()),
          sent_at: typeof row.sent_at === "string" ? row.sent_at : null,
          scheduled_for: typeof row.scheduled_for === "string" ? row.scheduled_for : null,
          updated_at: String(row.updated_at ?? ""),
        }));

        const email = reminderEmail({ ideas: newsletter.ideas, issues, now, baseUrl: PORTAL_URL });
        const result = await sendAdminEmail(email.subject, email.text);
        if (!result.ok) throw new Error(result.reason);
        return { sent: true, subject: email.subject };
      } catch (err) {
        // Not sent: give the day back so a retry can send it.
        await releaseReminderDay(supabase, day);
        throw err;
      }
    });
    return NextResponse.json(run);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error(`Newsletter reminder: ${error}`);
    return NextResponse.json({ sent: false, error }, { status: 500 });
  }
}
