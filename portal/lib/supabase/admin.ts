import "server-only";
import { createClient } from "@supabase/supabase-js";
import { isServiceRoleConfigured } from "@/lib/env";

export function createServiceClient() {
  if (!isServiceRoleConfigured()) {
    throw new Error(
      "Supabase service role is not configured. Set SUPABASE_SERVICE_ROLE_KEY in .env.local.",
    );
  }

  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      // Never serve a read from Next's fetch cache. Without this, a cron route's reads were
      // replayed from its first run: the Day done email kept Dec 2's events and replies
      // ("0 sent today", "15 sent so far") while the rows in the database were right.
      global: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, cache: "no-store" }),
      },
    },
  );
}
