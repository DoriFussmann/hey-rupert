import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { loadCampaignData } from "@/lib/outreach/analytics-server";
import { computeAnalytics } from "@/lib/outreach/analytics";
import { goLiveFrom, softLaunchProgress, softLaunchResults, todayDone } from "@/lib/outreach/soft-launch";
import { MAX_DAILY_EMAILS, nthSendingDay } from "@/lib/outreach/live";
import { buildStory, daysToFinish, type SoftLaunchStory, type StoryFund } from "@/lib/outreach/soft-launch-story";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type StoryState =
  | { kind: "not_live" }
  /** The Soft Launch isn't over, or Rupert hasn't released the summary yet. */
  | { kind: "not_ready"; completed: number; days: number }
  | { kind: "ready"; story: SoftLaunchStory; releasedAt: string | null };

/**
 * The client's Soft Launch story. Shown once Rupert has released the summary ("Release summary + Go
 * Live"); `preview` (Rupert viewing as the client) shows it as soon as the 10 days are done.
 */
export async function loadSoftLaunchStory(supabase: ServiceClient, clientId: string, company: string, options: { preview?: boolean; now?: number } = {}): Promise<Result<StoryState>> {
  const now = options.now ?? Date.now();
  const [campaign, review] = await Promise.all([
    loadCampaignData(supabase, clientId),
    supabase.from("soft_launch_reviews").select("summary_approved_at").eq("client_id", clientId).maybeSingle(),
  ]);
  if (!campaign.ok) return campaign;
  const data = campaign.value;
  if (!data) return { ok: true, value: { kind: "not_live" } };
  const { settings, paceStart: start, holds, today } = data;
  const progress = softLaunchProgress({ start, today, todayDone: todayDone({ now, settings }), settings, holds });
  const releasedAt = review.error ? null : ((review.data?.summary_approved_at as string | null | undefined) ?? null);
  const over = progress.days > 0 && progress.completed >= progress.days;
  if (!over || (!releasedAt && !options.preview)) return { ok: true, value: { kind: "not_ready", completed: progress.completed, days: progress.days } };

  const lastDay = progress.lastDay ?? today;
  const doneDays = Array.from({ length: progress.days }, (_, i) => nthSendingDay(start, i + 1, holds));
  // The client counts only the replies Rupert passed on.
  const released = data.replies.filter((r) => r.visibility === "released");
  const results = softLaunchResults({ messages: data.messages, events: data.events, replies: released, timeZone: settings.timezone, windowTo: settings.to, from: start, to: lastDay, days: doneDays });
  const analytics = computeAnalytics({ messages: data.messages, events: data.events, replies: released, timeZone: settings.timezone, period: { from: start, to: lastDay }, days: doneDays });

  const { data: rows, error } = await supabase
    .from("outreach_messages")
    .select("fund_name, bucket, hook, first_sent_at, sent_at, slot, status, pushed_at, fund_stopped_at, send_check")
    .eq("client_id", clientId)
    .limit(10000);
  if (error) return { ok: false, error: error.message };
  type Row = { fund_name: string | null; bucket: string | null; hook: string | null; first_sent_at: string | null; sent_at: string | null; slot: string | null; status: string | null; pushed_at: string | null; fund_stopped_at: string | null; send_check: string | null };
  const all = (rows ?? []) as Row[];
  const sentAt = (r: Row) => r.first_sent_at ?? r.sent_at;
  const reached: StoryFund[] = all
    .filter((r) => sentAt(r) && String(sentAt(r)).slice(0, 10) <= lastDay)
    .sort((a, b) => String(sentAt(a)).localeCompare(String(sentAt(b))))
    .map((r) => ({ fund: String(r.fund_name ?? ""), bucket: r.bucket, hook: r.hook }));
  const remaining = all.filter((r) => r.slot === "active" && r.status === "approved" && !sentAt(r) && !r.pushed_at && !r.fund_stopped_at && r.send_check !== "fail").length;

  const softPace = settings.ramp[settings.ramp.length - 1] ?? 15;
  const fullPace = Math.min(MAX_DAILY_EMAILS, settings.daily_limit);
  const liveFrom = settings.full_pace_from ?? (options.preview ? goLiveFrom(start, settings, now, holds) : null);
  const firstFull = liveFrom ?? goLiveFrom(start, settings, now, holds);
  const need = daysToFinish(remaining, fullPace, 1 + Math.max(1, data.followups));
  const doneBy = need > 0 ? nthSendingDay(firstFull, need, holds) : null;

  const story = buildStory({
    company,
    days: progress.days,
    softPace,
    fullPace,
    liveFrom,
    results,
    opened: analytics.totals.opened,
    replies: released.filter((r) => !r.auto && r.at.slice(0, 10) <= lastDay).map((r) => ({ fund: r.fund_name, label: r.label })),
    reached,
    remaining,
    doneBy,
  });
  return { ok: true, value: { kind: "ready", story, releasedAt } };
}

/** Whether Rupert has released the client's Soft Launch summary (the page and its link open then). */
export async function softLaunchReleased(supabase: ServiceClient, clientId: string) {
  const { data, error } = await supabase.from("soft_launch_reviews").select("summary_approved_at").eq("client_id", clientId).maybeSingle();
  return !error && Boolean(data?.summary_approved_at);
}
