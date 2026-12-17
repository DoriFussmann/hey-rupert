import "server-only";
import { resolveMx } from "node:dns/promises";
import { classifyMx, mailServerFresh, type MailServer } from "@/lib/outreach/mail-server";
import type { createServiceClient } from "@/lib/supabase/admin";

// Each fund domain's mail server (MX), cached in mail_servers for 30 days. Flag only: never fails a
// contact, and never fails the check that calls it (a DNS or table error is logged and skipped).

type ServiceClient = ReturnType<typeof createServiceClient>;

const DNS_TIMEOUT_MS = 4_000;
const CONCURRENCY = 8;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

async function mxOf(domain: string): Promise<string[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), DNS_TIMEOUT_MS);
      }),
    ]);
    return records.sort((a, b) => a.priority - b.priority).map((r) => r.exchange.toLowerCase().replace(/\.$/, ""));
  } catch (err) {
    // No MX records at all is an answer (empty); anything else (timeout, SERVFAIL) is not cached.
    const code = (err as { code?: string }).code;
    return code === "ENODATA" || code === "ENOTFOUND" ? [] : null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The cached rows only (no DNS): what the Weekly Readiness page shows. */
export async function cachedMailServers(supabase: ServiceClient, domains: string[]): Promise<Map<string, MailServer>> {
  const out = new Map<string, MailServer>();
  const list = Array.from(new Set(domains.map((d) => d.trim().toLowerCase()).filter((d) => DOMAIN.test(d))));
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await supabase.from("mail_servers").select("domain, mx, provider, gateway, checked_at").in("domain", list.slice(i, i + 200));
    if (error) return out;
    for (const row of data ?? []) {
      out.set(String(row.domain), { domain: String(row.domain), mx: (row.mx as string[] | null) ?? [], provider: row.provider ? String(row.provider) : null, gateway: row.gateway ? String(row.gateway) : null });
    }
  }
  return out;
}

/**
 * The mail server of each domain: from the cache when under 30 days old, else looked up (MX) and
 * cached. Best effort: a domain whose lookup fails is left out.
 */
export async function lookupMailServers(supabase: ServiceClient, domains: string[], now = Date.now()): Promise<Map<string, MailServer>> {
  const out = new Map<string, MailServer>();
  const list = Array.from(new Set(domains.map((d) => d.trim().toLowerCase()).filter((d) => DOMAIN.test(d))));
  if (!list.length) return out;
  const fresh = new Set<string>();
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await supabase.from("mail_servers").select("domain, mx, provider, gateway, checked_at").in("domain", list.slice(i, i + 200));
    if (error) {
      console.error(`Mail servers not read: ${error.message}`);
      break;
    }
    for (const row of data ?? []) {
      // A row with no provider (no MX found, or one added by hand for block_override) is looked up again.
      if (!row.provider || !mailServerFresh(row.checked_at ? String(row.checked_at) : null, now)) continue;
      fresh.add(String(row.domain));
      out.set(String(row.domain), { domain: String(row.domain), mx: (row.mx as string[] | null) ?? [], provider: row.provider ? String(row.provider) : null, gateway: row.gateway ? String(row.gateway) : null });
    }
  }
  const todo = list.filter((d) => !fresh.has(d));
  let next = 0;
  const found: MailServer[] = [];
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, todo.length) }, async () => {
      while (next < todo.length) {
        const domain = todo[next++];
        const mx = await mxOf(domain);
        if (!mx) continue;
        const server = { domain, mx, ...classifyMx(mx) };
        found.push(server);
        out.set(domain, server);
      }
    }),
  );
  if (found.length) {
    const checkedAt = new Date(now).toISOString();
    const { error } = await supabase.from("mail_servers").upsert(
      found.map((s) => ({ domain: s.domain, mx: s.mx, provider: s.provider, gateway: s.gateway, checked_at: checkedAt })),
      { onConflict: "domain" },
    );
    if (error) console.error(`Mail servers not saved: ${error.message}`);
  }
  return out;
}

/**
 * lookupMailServers that never throws and waits at most `capMs` (the callers are the nightly check
 * and Weekly Readiness: a flag must not eat their time budget). Lookups still running carry on.
 */
export async function noteMailServers(supabase: ServiceClient, domains: string[], capMs = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lookup = lookupMailServers(supabase, domains).then(
    () => undefined,
    (err) => console.error(`Mail server lookup failed: ${err instanceof Error ? err.message : String(err)}`),
  );
  await Promise.race([lookup, new Promise<void>((resolve) => (timer = setTimeout(resolve, capMs)))]);
  if (timer) clearTimeout(timer);
}
