import { cache } from "react";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import type { User } from "@supabase/supabase-js";
import { isSupabaseConfigured } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import {
  getRole,
  homePathForRole,
  isAdmin,
  isClient,
  roleFromUser,
  type AppRole,
} from "@/lib/roles";

export type { AppRole };
export { getRole, homePathForRole, isAdmin, isClient, roleFromUser };

export type AuthContext = {
  user: User | null;
  role: AppRole | null;
};

function fromBase64Url(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    "=",
  );
  return Buffer.from(padded, "base64").toString("utf8");
}

function accessTokenFromCookies() {
  const chunks = cookies()
    .getAll()
    .filter(
      (cookie) =>
        cookie.name.includes("auth-token") &&
        !cookie.name.includes("code-verifier"),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  if (chunks.length === 0) return null;

  const raw = chunks.map((cookie) => cookie.value).join("");
  const json = raw.startsWith("base64-")
    ? fromBase64Url(raw.slice("base64-".length))
    : raw;

  try {
    const parsed = JSON.parse(json) as
      | { access_token?: string }
      | [string, ...unknown[]];
    if (Array.isArray(parsed)) return parsed[0] ?? null;
    return parsed.access_token ?? null;
  } catch {
    return null;
  }
}

/**
 * The signed-in user from the session cookie's access token, with the token's
 * signature and expiry checked here against the project's public signing keys
 * (`getClaims`; the keys are fetched once and kept). Asking Supabase Auth
 * instead added a round trip to every page view and server action. The
 * middleware checks the same way, so no layer asks Supabase whether the
 * session was ended elsewhere: it stays good until the token expires, an hour
 * at most (CEO decision, 2026-12-09). Don't rely on a revocation check here.
 * Null when the token can't be verified here: the caller then asks Supabase.
 */
async function userFromToken(
  supabase: ReturnType<typeof createClient>,
  token: string,
): Promise<User | null> {
  try {
    const { data, error } = await supabase.auth.getClaims(token);
    const claims = error ? null : data?.claims;
    if (!claims || typeof claims.sub !== "string" || !claims.sub) return null;
    if (claims.is_anonymous === true) return null;
    return {
      id: claims.sub,
      email: typeof claims.email === "string" ? claims.email : undefined,
      app_metadata: (claims.app_metadata ?? {}) as User["app_metadata"],
      user_metadata: (claims.user_metadata ?? {}) as User["user_metadata"],
      aud: typeof claims.aud === "string" ? claims.aud : "authenticated",
      created_at: "",
    };
  } catch {
    return null;
  }
}

async function loadAuthContext(): Promise<AuthContext> {
  if (!isSupabaseConfigured()) {
    return { user: null, role: null };
  }

  const supabase = createClient();
  const cookieToken = accessTokenFromCookies();

  const verified = cookieToken ? await userFromToken(supabase, cookieToken) : null;
  if (verified) {
    return { user: verified, role: getRole(cookieToken) ?? roleFromUser(verified) };
  }

  const {
    data: { user },
  } = cookieToken
    ? await supabase.auth.getUser(cookieToken)
    : await supabase.auth.getUser();

  if (!user) {
    return { user: null, role: null };
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  const role =
    getRole(session?.access_token) ??
    getRole(cookieToken) ??
    roleFromUser(user);

  return { user, role };
}

/**
 * Who is signed in, worked out once per request: the admin layout, the page and
 * each loader it calls all ask.
 */
export const getAuthContext = cache(loadAuthContext);

export async function requireAdmin() {
  const context = await getAuthContext();

  if (!context.user || context.role !== "admin") {
    redirect("/login");
  }

  return context;
}

export async function requirePortalUser() {
  const context = await getAuthContext();

  if (
    !context.user ||
    (context.role !== "client" &&
      context.role !== "viewer" &&
      context.role !== "admin")
  ) {
    redirect("/login");
  }

  return context;
}
