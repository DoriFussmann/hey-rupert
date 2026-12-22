// Reads what the AI's web fetches came back with. Pure module, no imports.

/** Under this many characters a page holds nothing to work from (an empty app shell, a cookie wall). */
const USABLE_CHARS = 200;

type Block = { type?: string; content?: unknown };

/** Adds the web_fetch results among an answer's blocks to the counts. */
export function countWebFetches(blocks: Block[], counts: { ok: number; failed: number }) {
  for (const block of blocks) {
    if (block.type !== "web_fetch_tool_result") continue;
    const result = (block.content ?? {}) as { type?: string; content?: { source?: { data?: unknown } } };
    const data = result.content?.source?.data;
    const usable = result.type === "web_fetch_result" && typeof data === "string" && data.trim().length >= USABLE_CHARS;
    if (usable) counts.ok += 1;
    else counts.failed += 1;
  }
}
