import { type NextRequest } from "next/server";
import { REDIRECT_HEADER, pathRedirect, safeLocalPath } from "@/lib/path-redirect";

// The middleware's redirects end here (as an internal rewrite, with the path in
// a request header): Next.js only lets middleware send a full address, built
// from this app's own host, which would move www.heyrupert.com visitors to the
// vercel.app address. This answers with a path-only redirect instead. Only
// paths on this site.
function go(request: NextRequest) {
  return pathRedirect(safeLocalPath(request.headers.get(REDIRECT_HEADER) ?? request.nextUrl.searchParams.get("to")));
}

export const GET = go;
// A form post (sign-out with an expired session) is redirected the same way.
export const POST = go;
