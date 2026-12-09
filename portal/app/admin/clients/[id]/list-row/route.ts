import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { panelListRow } from "@/lib/setup-list-row";
import { loadSetupSteps } from "@/lib/setup-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The investor list row for the admin client page's list panel. The page used
// to send it with every load (about 2.5 MB of HTML for a client with a full
// list); the panel now asks for it here. Read only. Admin only.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  if (!isServiceRoleConfigured()) return NextResponse.json({ ok: false, error: "Service role key is not configured." }, { status: 500 });
  if (!UUID.test(params.id)) return NextResponse.json({ ok: false, error: "Unknown client." }, { status: 400 });
  const steps = await loadSetupSteps(createServiceClient(), [params.id]);
  const row = (steps.get(params.id) ?? []).find((step) => step.step === "investor_list") ?? null;
  return NextResponse.json({ ok: true, row: panelListRow(row) }, { headers: { "Cache-Control": "no-store" } });
}
