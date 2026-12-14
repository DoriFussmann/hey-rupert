import "server-only";

/**
 * One line in the function log per measured load, to see where a slow page spends its time:
 * `[speed] admin/client reads=1234ms up=3s`. `up` is how long this server instance has been running:
 * a few seconds means the request waited for a cold start first. Read with the Vercel runtime logs
 * (query "[speed]"). No names, ids or content: only labels and milliseconds.
 */
export function speedLog(label: string, startedAt: number, parts: Record<string, number> = {}) {
  const extra = Object.entries(parts)
    .map(([name, ms]) => ` ${name}=${Math.round(ms)}ms`)
    .join("");
  console.log(`[speed] ${label} total=${Date.now() - startedAt}ms${extra} up=${Math.round(process.uptime())}s`);
}
