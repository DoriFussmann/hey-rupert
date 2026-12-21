import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { middlewareRedirect, pathOf } from "@/lib/path-redirect";
import { getRole, homePathForRole, roleFromUser } from "@/lib/roles";
import { isSupabaseConfigured } from "@/lib/env";
import { isPublicPath } from "@/lib/public-paths";

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (!isSupabaseConfigured()) {
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, options);
          });
        },
      },
    },
  );

  // Who is signed in, from the session cookie. `getClaims` refreshes an expired
  // session (the one case that goes to Supabase) and checks the access token's
  // signature and expiry here, against the project's public signing keys, which
  // are fetched once and kept. Asking Supabase about every request (`getUser`)
  // added 0.1 to 0.5 s to each page, prefetch and server action. The cost: a
  // session ended elsewhere (sign-out on another device, a removed user) stays
  // good until its token expires, an hour at most (CEO decision, 2026-12-09).
  // A token that can't be verified here is still put to Supabase.
  let user: { app_metadata?: Record<string, unknown> | null } | null = null;
  try {
    const { data, error } = await supabase.auth.getClaims();
    const claims = error ? null : data?.claims;
    if (claims && typeof claims.sub === "string" && claims.sub) {
      user = { app_metadata: (claims.app_metadata ?? null) as Record<string, unknown> | null };
    }
  } catch {
    user = null;
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!user && session) {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  }

  const role = getRole(session?.access_token) ?? roleFromUser(user);

  const isAdminRoute = pathname === "/admin" || pathname.startsWith("/admin/");
  const isPortalRoute =
    pathname === "/portal" || pathname.startsWith("/portal/");

  if (!user && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return middlewareRedirect(request, pathOf(url));
  }

  if (user && pathname === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = homePathForRole(role);
    url.search = "";
    return middlewareRedirect(request, pathOf(url));
  }

  if (user && isAdminRoute && role !== "admin") {
    const url = request.nextUrl.clone();
    url.pathname = homePathForRole(role);
    return middlewareRedirect(request, pathOf(url));
  }

  if (
    user &&
    isPortalRoute &&
    role !== "client" &&
    role !== "viewer" &&
    role !== "admin"
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return middlewareRedirect(request, pathOf(url));
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
