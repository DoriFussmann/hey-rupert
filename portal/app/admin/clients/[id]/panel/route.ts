import { NextResponse, type NextRequest } from "next/server";
import { loadPreviewLeadsAction, loadSourceWorkspaceAction } from "@/app/admin/outreach-actions";
import { loadCampaignAction } from "@/app/admin/outreach-campaign-actions";
import { loadCoreAction } from "@/app/admin/outreach-core-actions";
import { PANEL_PARTS, type PanelPart } from "@/app/admin/clients/[id]/setup/panel-load";

// What the admin client page's outreach panels read when they open, one part
// per request. As server actions the browser sent them one at a time, each
// waiting for the one before (seconds each for a client with a few thousand
// contacts). Plain GETs go out side by side. Read only: each loader checks the
// admin session itself and changes nothing. The Go Live panel's load stays a
// server action: it can rebuild the campaign.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const loaders: Record<PanelPart, (clientId: string) => Promise<unknown>> = {
  campaign: (clientId) => loadCampaignAction(clientId),
  core: (clientId) => loadCoreAction(clientId),
  leads: (clientId) => loadPreviewLeadsAction(clientId),
  source: (clientId) => loadSourceWorkspaceAction(clientId),
};

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const part = request.nextUrl.searchParams.get("part") as PanelPart | null;
  if (!part || !PANEL_PARTS.includes(part) || !/^[0-9a-f-]{36}$/i.test(params.id)) {
    return NextResponse.json({ ok: false, error: "Unknown request." }, { status: 400 });
  }
  try {
    const started = Date.now();
    const result = await loaders[part](params.id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store", "Server-Timing": `load;dur=${Date.now() - started}` } });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "That did not load." });
  }
}
