import { speedLog } from "@/lib/speed-log";
import { NextResponse, type NextRequest } from "next/server";
import { loadPreviewLeadsAction, loadSourceWorkspaceAction } from "@/app/admin/outreach-actions";
import { loadCampaignAction } from "@/app/admin/outreach-campaign-actions";
import { loadCoreAction } from "@/app/admin/outreach-core-actions";
import { PANEL_PARTS, type PanelPart } from "@/app/admin/clients/[id]/setup/panel-load";
import { withSharedReads } from "@/lib/shared-reads";

// What the admin client page's outreach panels read when they open, one part
// per request. As server actions the browser sent them one at a time, each
// waiting for the one before (seconds each for a client with a few thousand
// contacts). Plain GETs go out side by side. Read only: each loader checks the
// admin session itself and changes nothing. The Go Live panel's load stays a
// server action: it can rebuild the campaign. Nothing that writes may be added
// here: parts asked for together share their reads (`lib/shared-reads`).
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const loaders: Record<PanelPart, (clientId: string) => Promise<unknown>> = {
  campaign: (clientId) => loadCampaignAction(clientId),
  core: (clientId) => loadCoreAction(clientId),
  leads: (clientId) => loadPreviewLeadsAction(clientId),
  source: (clientId) => loadSourceWorkspaceAction(clientId),
};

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
    const results = await withSharedReads(() => Promise.all(parts.map((part) => loaders[part](params.id).catch(failed))));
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
    const result = await loaders[part](params.id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store", "Server-Timing": `load;dur=${Date.now() - started}` } });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "That did not load." });
  }
}
