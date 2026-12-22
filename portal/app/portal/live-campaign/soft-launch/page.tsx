import Link from "next/link";
import { getPortalClient } from "@/lib/data";
import { getPortalSetup } from "@/lib/portal-setup";
import { isSupabaseConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { loadSoftLaunchStory } from "@/lib/outreach/soft-launch-story-server";
import { SoftLaunchStoryView } from "@/components/soft-launch-story";
import { redirectMatchOnly } from "@/lib/match-only-portal";

export const dynamic = "force-dynamic";

const note = "max-w-prose rounded-card border border-border bg-surface px-lg py-md text-body-sm text-muted";

// The client's Soft Launch Summary (CEO 2026-12-15). Open once Rupert releases the summary; Rupert,
// viewing as the client, sees it as soon as the 10 sending days are done (a preview).
export default async function SoftLaunchSummaryPage() {
  await redirectMatchOnly();
  const [client, { viewAs }] = await Promise.all([getPortalClient(), getPortalSetup()]);
  const back = (
    <Link prefetch={false} href="/portal/live-campaign" className="text-body-sm text-primary underline underline-offset-2 hover:text-primary-hover">
      Back to Live Campaign
    </Link>
  );
  if (!client || client.stage !== "live" || !isSupabaseConfigured()) {
    return (
      <div className="space-y-md">
        <p className={note}>Your Soft Launch Summary opens once your campaign has been live for its first 10 sending days.</p>
        {back}
      </div>
    );
  }
  const read = await loadSoftLaunchStory(createServiceClient(), client.id, client.company_name, { preview: viewAs });
  if (!read.ok) {
    return (
      <div className="space-y-md">
        <p className={note}>Your Soft Launch Summary couldn&apos;t load. Rupert has been told.</p>
        {back}
      </div>
    );
  }
  const state = read.value;
  if (state.kind !== "ready") {
    return (
      <div className="space-y-md">
        <p className={note}>
          {state.kind === "not_ready"
            ? `Your Soft Launch Summary will be here once your first ${state.days} sending days are done and Rupert has reviewed them (${state.completed} of ${state.days} done).`
            : "Your Soft Launch Summary opens once your campaign is live."}
        </p>
        {back}
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1040px] space-y-lg pb-xl">
      <div className="flex items-center justify-between">
        {back}
        {viewAs && !state.releasedAt ? <span className="text-body-sm text-warning">Preview: the client sees this once the summary is released.</span> : null}
      </div>
      <SoftLaunchStoryView story={state.story} />
    </div>
  );
}
