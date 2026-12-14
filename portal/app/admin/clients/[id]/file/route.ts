import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { MATERIALS_BUCKET } from "@/lib/setup";
import { createServiceClient } from "@/lib/supabase/admin";

// A client's uploaded file, for the admin: signs the download link when the
// link is clicked and sends the browser there. The admin client page used to
// sign every file's link on every load (one call to Storage per file, 0.3 s
// each and sometimes 1-2 s, and the page waited for the slowest). Admin only.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return new NextResponse("Unauthorized.", { status: 401 });
  if (!isServiceRoleConfigured()) return new NextResponse("Service role key is not configured.", { status: 500 });
  const path = request.nextUrl.searchParams.get("path") ?? "";
  const name = request.nextUrl.searchParams.get("name") ?? "";
  // Only this client's own folder in the bucket, and no way out of it.
  const own = UUID.test(params.id) && path.startsWith(`${params.id}/`) && !path.split("/").some((part) => part === ".." || part === "." || part === "");
  if (!own || path.length > 1000) return new NextResponse("Unknown file.", { status: 404 });
  const { data } = await createServiceClient()
    .storage.from(MATERIALS_BUCKET)
    .createSignedUrl(path, 60 * 60, name ? { download: name.slice(0, 300) } : undefined);
  if (!data?.signedUrl) return new NextResponse("That file is not there any more.", { status: 404 });
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: { "Cache-Control": "no-store" } });
}
