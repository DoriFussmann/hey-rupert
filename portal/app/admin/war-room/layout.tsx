import { WarRoomTabs } from "@/app/admin/war-room/tabs";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";

// The War Room is where the live campaigns are run from. Each part is a tab: the overview of every
// campaign, the Daily Check (today and the next sending day), the replies waiting for Rupert, the
// Soft Launch gate, the numbers and the week's preparation. The timeline is linked from the Overview.
// Page titles are smaller here than elsewhere in the admin: the tabs already say where you are.
export const dynamic = "force-dynamic";

async function repliesWaiting() {
  if (!isServiceRoleConfigured()) return 0;
  await requireAdmin();
  try {
    const { count, error } = await createServiceClient().from("outreach_replies").select("id", { count: "exact", head: true }).eq("visibility", "pending");
    return error ? 0 : (count ?? 0);
  } catch {
    return 0;
  }
}

export default async function WarRoomLayout({ children }: { children: React.ReactNode }) {
  const waiting = await repliesWaiting();
  return (
    <>
      <WarRoomTabs
        tabs={[
          { href: "/admin/war-room", label: "Overview" },
          { href: "/admin/war-room/week", label: "This Week" },
          { href: "/admin/war-room/calendar", label: "Calendar" },
          { href: "/admin/war-room/replies", label: "Replies", count: waiting },
          { href: "/admin/war-room/soft-launch", label: "Soft Launch" },
          { href: "/admin/war-room/analytics", label: "Analytics" },
          { href: "/admin/war-room/readiness", label: "Weekly Readiness" },
        ]}
      />
      <div className="[&_h1]:!text-[22px] [&_h1]:!font-normal [&_h1]:!leading-tight [&_h1]:!tracking-[-0.01em]">{children}</div>
    </>
  );
}
