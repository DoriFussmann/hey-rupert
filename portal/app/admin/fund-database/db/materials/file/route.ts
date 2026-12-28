import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { checkedWorkbook, loadFile } from "@/lib/fdb/intake-server";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Download of a material's version: as uploaded (a one-minute link), or with
// ?check=1 as a workbook whose first column says what the audit found on each
// row. Admin only.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const fileId = request.nextUrl.searchParams.get("file") ?? "";
  const versionId = request.nextUrl.searchParams.get("version") ?? "";
  const supabase = createServiceClient();
  try {
    if (request.nextUrl.searchParams.get("check") === "1") {
      const book = await checkedWorkbook(supabase, fileId, versionId);
      if (!book) return NextResponse.json({ error: "File not found." }, { status: 404 });
      return new NextResponse(new Uint8Array(book.bytes), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${book.name.replace(/[^A-Za-z0-9 ._()-]/g, "")}"`,
          "Cache-Control": "no-store",
        },
      });
    }
    const loaded = await loadFile(supabase, fileId);
    const version = loaded?.versions.find((entry) => entry.id === versionId);
    if (!version) return NextResponse.json({ error: "File not found." }, { status: 404 });
    const name = version.fileName.replace(/[^A-Za-z0-9 ._()-]/g, "") || "material";
    const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).createSignedUrl(version.path, 60, { download: name });
    if (error || !data?.signedUrl) return NextResponse.json({ error: "File not found." }, { status: 404 });
    return NextResponse.redirect(data.signedUrl, { status: 302, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Download failed." }, { status: 500 });
  }
}
