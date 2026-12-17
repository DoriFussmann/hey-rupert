// A fund's mail server, from its domain's MX records: the provider and any security gateway in
// front of it. Pure module (mail-server-server.ts looks the records up and caches them).
//
// FLAG ONLY (CEO, 2026-12-17): a gateway never fails or blocks a contact. Every domain that refused
// our senders in Dec 2026 runs Mimecast; two weeks of data decide whether that becomes a rule.

export type MailServer = { domain: string; mx: string[]; provider: string | null; gateway: string | null };

/** Security gateways, by the MX host suffix. */
const GATEWAYS: [string, RegExp][] = [
  ["Mimecast", /(^|\.)mimecast\.com$/],
  ["Proofpoint", /(^|\.)(pphosted\.com|ppe-hosted\.com)$/],
  ["Barracuda", /(^|\.)barracudanetworks\.com$/],
  ["Cisco Secure Email", /(^|\.)iphmx\.com$/],
  ["Trend Micro", /(^|\.)tmes\.trendmicro\.[a-z.]+$/],
  ["Sophos", /(^|\.)hydra\.sophos\.com$/],
  ["Forcepoint", /(^|\.)mailcontrol\.com$/],
  ["Symantec", /(^|\.)messagelabs\.com$/],
];

/** Mailbox providers, by the MX host suffix. */
const PROVIDERS: [string, RegExp][] = [
  ["Google", /(^|\.)(google\.com|googlemail\.com)$/],
  ["Microsoft 365", /(^|\.)mail\.protection\.outlook\.com$/],
];

const clean = (host: string) => host.trim().toLowerCase().replace(/\.$/, "");

/** The provider and gateway from a domain's MX hosts. No hosts: both null. */
export function classifyMx(hosts: string[]): { provider: string | null; gateway: string | null } {
  const list = hosts.map(clean).filter(Boolean);
  if (!list.length) return { provider: null, gateway: null };
  const find = (table: [string, RegExp][]) => table.find(([, re]) => list.some((h) => re.test(h)))?.[0] ?? null;
  return { provider: find(PROVIDERS) ?? "Other", gateway: find(GATEWAYS) };
}

/** A cached lookup this old is looked up again. */
export const MAIL_SERVER_TTL_MS = 30 * 86_400_000;

/** Whether a cached row is still fresh. */
export function mailServerFresh(checkedAt: string | null | undefined, now: number) {
  const t = checkedAt ? Date.parse(checkedAt) : NaN;
  return Number.isFinite(t) && now - t < MAIL_SERVER_TTL_MS;
}
