import { NextResponse } from "next/server";
export { safeLocalPath } from "./safe-local-path.ts";

// A redirect by path only ("Location: /login?next=..."). The browser resolves it
// against the address it is on, so a visitor on www.heyrupert.com (the site
// passes /portal, /admin, /auth and /login through to this app) stays there,
// and one on the vercel.app address stays there too. An absolute redirect built
// from request.url would send www visitors to the vercel.app host.
export function pathRedirect(path: string, status = 307) {
  return new NextResponse(null, { status, headers: { Location: path } });
}

/** The path and query of a URL, for pathRedirect. */
export const pathOf = (url: URL) => `${url.pathname}${url.search}`;

/** Request header that carries a middleware redirect's path to /auth/go. */
export const REDIRECT_HEADER = "x-rupert-redirect";

/** For middleware: Next.js needs a full address there, so hand the redirect to /auth/go. */
export function middlewareRedirect(request: { url: string; headers: Headers }, path: string) {
  const headers = new Headers(request.headers);
  headers.set(REDIRECT_HEADER, path);
  return NextResponse.rewrite(new URL("/auth/go", request.url), { request: { headers } });
}
