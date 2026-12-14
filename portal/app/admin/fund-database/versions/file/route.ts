import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { dbVersionFileName, dbVersionPath } from "@/lib/fund-db-versions";
import { loadVersions } from "@/lib/fund-db/store-server";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Download of one stored Fund Database version: ?v=7.2. Admin only. The file is
// larger than a hosted response may be, so the answer is a redirect to a
// storage link that works for one minute.
export const dynamic = "force-dynamic";

const LINK_SECONDS = 60;

export async function GET(request: NextRequest) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });

  const supabase = createServiceClient();
  const wanted = request.nextUrl.searchParams.get("v") ?? "";
  const version = (await loadVersions(supabase)).versions.find((item) => item.label === wanted);
  if (!version) return NextResponse.json({ error: "Unknown version." }, { status: 404 });

  const { data, error } = await supabase.storage
    .from(FUND_DB_BUCKET)
    .createSignedUrl(dbVersionPath(version.label), LINK_SECONDS, { download: dbVersionFileName(version.label) });
  if (error || !data?.signedUrl) {
    return NextResponse.json({ error: `v${version.label} has no stored file.` }, { status: 404 });
  }
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: { "Cache-Control": "no-store" } });
}
