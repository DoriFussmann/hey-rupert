import { WarRoomTabs } from "@/app/admin/war-room/tabs";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";

// The War Room is where the live campaigns are run from: the overview of every campaign, and the
// replies waiting for Rupert. Each is a tab.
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
          { href: "/admin/war-room/replies", label: "Replies", count: waiting },
        ]}
      />
      {children}
    </>
  );
}
