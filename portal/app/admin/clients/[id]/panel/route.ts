import { speedLog } from "@/lib/speed-log";
import { NextResponse, type NextRequest } from "next/server";
import { loadPreviewLeadsAction, loadSourceWorkspaceAction } from "@/app/admin/outreach-actions";
import { loadCampaignAction } from "@/app/admin/outreach-campaign-actions";
import { loadCoreAction } from "@/app/admin/outreach-core-actions";
import { PANEL_PARTS, type PanelPart } from "@/app/admin/clients/[id]/setup/panel-load";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { rebuildAfterCopyConfirmed } from "@/lib/outreach/campaign-server";
import { loadLiveState } from "@/lib/outreach/live-server";
import { withSharedReads } from "@/lib/shared-reads";
import { createServiceClient } from "@/lib/supabase/admin";

// What the admin client page's outreach panels read when they open. As server
// actions the browser sent them one at a time, each waiting for the one before
// (seconds each for a client with a few thousand contacts). Each loader checks
// the admin session itself and changes nothing, and parts asked for together
// share their reads (`lib/shared-reads`): nothing that writes may run inside.
// The Go Live panel's state is here too, so the contacts it reads are the ones
// the other panels read. Its one write, rebuilding a campaign whose copy the
// client re-confirmed, runs first, before any shared read starts (`prepare`).
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function adminClient() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin" || !isServiceRoleConfigured()) return null;
  return createServiceClient();
}

const loaders: Record<PanelPart, (clientId: string) => Promise<unknown>> = {
  campaign: (clientId) => loadCampaignAction(clientId),
  core: (clientId) => loadCoreAction(clientId),
  leads: (clientId) => loadPreviewLeadsAction(clientId),
  live: async (clientId) => {
    const supabase = await adminClient();
    if (!supabase) return { ok: false, error: "You do not have permission to do that." };
    const loaded = await loadLiveState(supabase, clientId, { rebuilt: true });
    return loaded.ok ? { ok: true, state: loaded.value } : loaded;
  },
  source: (clientId) => loadSourceWorkspaceAction(clientId),
};

/** What has to happen before the parts are read. Throws when it fails; the caller reports that part as not loaded. */
async function prepare(parts: PanelPart[], clientId: string) {
  if (!parts.includes("live")) return;
  const supabase = await adminClient();
  // Not an admin: the loader says so. A rebuild that wasn't needed changes nothing.
  if (supabase) await rebuildAfterCopyConfirmed(supabase, clientId);
}

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) {
    return NextResponse.json({ ok: false, error: "Unknown request." }, { status: 400 });
  }
  // `parts=a,b`: the panels that open together ask in one request, so the rows
  // they all read (setup steps, campaign row, every contact) are read once.
  const many = request.nextUrl.searchParams.get("parts");
  if (many !== null) {
    const parts = Array.from(new Set(many.split(","))) as PanelPart[];
    if (parts.length === 0 || parts.some((part) => !PANEL_PARTS.includes(part))) {
      return NextResponse.json({ ok: false, error: "Unknown request." }, { status: 400 });
    }
    const started = Date.now();
    const failed = (err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : "That did not load." });
    // When the rebuild fails, only the Go Live part is reported as not loaded, as its own request would be.
    const unprepared = await prepare(parts, params.id).then(() => null, failed);
    const results = await withSharedReads(() =>
      Promise.all(parts.map((part) => (part === "live" && unprepared ? Promise.resolve(unprepared) : loaders[part](params.id).catch(failed)))),
    );
    const body = Object.fromEntries(parts.map((part, index) => [part, results[index]]));
    speedLog(`admin/client-panels(${parts.length})`, started);
    return NextResponse.json({ ok: true, parts: body }, { headers: { "Cache-Control": "no-store", "Server-Timing": `load;dur=${Date.now() - started}` } });
  }

  const part = request.nextUrl.searchParams.get("part") as PanelPart | null;
  if (!part || !PANEL_PARTS.includes(part)) {
    return NextResponse.json({ ok: false, error: "Unknown request." }, { status: 400 });
  }
  try {
    const started = Date.now();
    await prepare([part], params.id);
    const result = await loaders[part](params.id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store", "Server-Timing": `load;dur=${Date.now() - started}` } });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "That did not load." });
  }
}
