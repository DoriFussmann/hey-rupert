import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Download of a Funds Database workbook kept under fdb/ (a published version or
// an export): ?path=fdb/…xlsx&name=… Admin only; redirects to a one-minute link.
export const dynamic = "force-dynamic";

const PATH = /^fdb\/[A-Za-z0-9._/-]+\.xlsx$/;

export async function GET(request: NextRequest) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const path = request.nextUrl.searchParams.get("path") ?? "";
  const name = (request.nextUrl.searchParams.get("name") ?? "Hey Rupert Funds Database.xlsx").replace(/[^A-Za-z0-9 ._-]/g, "");
  if (!PATH.test(path) || path.includes("..")) return NextResponse.json({ error: "Unknown file." }, { status: 404 });
  const { data, error } = await createServiceClient().storage.from(FUND_DB_BUCKET).createSignedUrl(path, 60, { download: name });
  if (error || !data?.signedUrl) return NextResponse.json({ error: "File not found." }, { status: 404 });
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: { "Cache-Control": "no-store" } });
}
