// The Wednesday reminder to the admin: where Friday's issue stands and the
// best open ideas. Pure module (relative imports only) so tests load it.
import { sortIdeas, type NewsletterIdea } from "./core.ts";
import { SEND_TIME_ZONE, utcToZoned } from "./send.ts";

export type ReminderIssue = { title: string; has_email: boolean; sent_at: string | null; scheduled_for: string | null; updated_at: string };

/** The "Why now:" line of an idea (scan ideas keep it in the notes), else its score reason. */
export function whyNow(idea: Pick<NewsletterIdea, "notes" | "score_reason">): string {
  const line = idea.notes.split(/\r?\n/).find((l) => /^why now:/i.test(l.trim()));
  return (line ? line.trim().replace(/^why now:\s*/i, "") : idea.score_reason ?? "").trim();
}

/** The coming Friday as a Los Angeles date (today, when it is Friday). */
export function comingFriday(now: Date): string {
  for (let days = 0; days < 7; days += 1) {
    const local = utcToZoned(new Date(now.getTime() + days * 86_400_000), SEND_TIME_ZONE).date;
    if (new Date(`${local}T12:00:00Z`).getUTCDay() === 5) return local;
  }
  return utcToZoned(now, SEND_TIME_ZONE).date;
}

const longDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const localTime = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: SEND_TIME_ZONE });

export function reminderEmail({ ideas, issues, now, baseUrl }: { ideas: NewsletterIdea[]; issues: ReminderIssue[]; now: Date; baseUrl: string }): { subject: string; text: string } {
  const friday = comingFriday(now);
  const recentCutoff = now.getTime() - 14 * 86_400_000;
  const scheduled = issues.find((i) => !i.sent_at && i.scheduled_for && utcToZoned(new Date(i.scheduled_for), SEND_TIME_ZONE).date === friday);
  const sentThisWeek = issues.find((i) => i.sent_at && Date.parse(i.sent_at) > now.getTime() - 6 * 86_400_000);
  const drafted = issues.find((i) => i.has_email && !i.sent_at && !i.scheduled_for && Date.parse(i.updated_at) > recentCutoff);
  const name = (i: ReminderIssue) => `"${i.title || "Untitled draft"}"`;

  let subject: string;
  let status: string;
  if (scheduled) {
    subject = "Newsletter: Friday's issue is scheduled";
    status = `Scheduled: ${name(scheduled)} goes out ${longDate(friday)} at ${localTime(scheduled.scheduled_for!)} (Los Angeles time).`;
  } else if (sentThisWeek) {
    subject = "Newsletter: this week's issue is sent";
    status = `Sent this week: ${name(sentThisWeek)}.`;
  } else if (drafted) {
    subject = "Newsletter: Friday's issue is drafted, not scheduled";
    status = `Drafted, not scheduled yet: ${name(drafted)}. Finish it and schedule it for ${longDate(friday)}.`;
  } else {
    subject = "Newsletter: nothing drafted for Friday yet";
    status = `Nothing is drafted or scheduled for ${longDate(friday)} yet.`;
  }

  const top = sortIdeas(ideas.filter((idea) => idea.status === "open")).slice(0, 5);
  const ideaLines = top.length
    ? [
        "Top ideas in the Idea Bank:",
        ...top.map((idea, index) => {
          const reason = whyNow(idea);
          return `${index + 1}. ${idea.title}${idea.score !== null ? ` (score ${idea.score})` : ""}${reason ? `\n   Why now: ${reason}` : ""}`;
        }),
      ].join("\n")
    : "The Idea Bank has no open ideas. Scan for Potential Topics to find some.";

  const text = [`Newsletter for ${longDate(friday)}.`, status, ideaLines, `Open the newsletter: ${baseUrl.replace(/\/+$/, "")}/admin/newsletter`].join("\n\n");
  return { subject, text };
}
