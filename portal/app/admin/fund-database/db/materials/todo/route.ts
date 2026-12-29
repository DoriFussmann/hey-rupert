import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { todoFile } from "@/lib/fdb/intake-server";
import { createServiceClient } from "@/lib/supabase/admin";

// A material's to-do list as a Markdown file: ?file=<id> for the whole list,
// &task=<key> for one to-do. Built from a fresh audit of the latest version,
// so it lists every row. Admin only.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  // No task = the whole list; one = that to-do; several = one file with just those.
  const tasks = request.nextUrl.searchParams.getAll("task").map((key) => key.slice(0, 200)).slice(0, 60);
  try {
    const file = await todoFile(createServiceClient(), request.nextUrl.searchParams.get("file") ?? "", tasks.length ? tasks : null);
    if (!file) return NextResponse.json({ error: "To-do not found: it may have been cleared by a newer version." }, { status: 404 });
    return new NextResponse(file.text, {
      headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${file.name}"`, "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Download failed." }, { status: 500 });
  }
}
