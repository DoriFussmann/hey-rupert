import "server-only";
import { callClaudeAgent, isClaudeConfigured, type ClaudeTool } from "@/lib/anthropic";
import { promptSystem } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { asIdeaSources, isHttpUrl, normalizeUrl, type NewsletterSource } from "./core.ts";
import { fetchPublic, isFeed } from "./fetch-page.ts";
import { loadNewsletter, newsletterErrorMessage } from "./server.ts";
import {
  SCAN_TOOL,
  findFeedUrl,
  labelItems,
  pageLinksFallback,
  parseFeedEntries,
  parseScanIdeas,
  recentEntries,
  scanFixed,
  scanUser,
  type FeedEntry,
  type ScanResult,
  type SourceScan,
} from "./scan.ts";

// The server side of "Scan for Potential Topics": reads the saved sites (a
// feed when the site has one, else the headline links on its page), asks the
// AI for scored ideas and puts them in the Idea Bank. Reading goes only
// through the safe reader. Nothing here sends or publishes.

type ServiceClient = ReturnType<typeof createServiceClient>;

const SCAN_TIMEOUT_MS = 150_000;
/** At most this many sites are read at the same time. */
const CONCURRENCY = 6;
const NO_RECENT = "No recent posts were found.";
/** The titles of the ideas and issues the AI is told not to repeat. */
const MAX_EXISTING_TITLES = 80;
/** At most this many sites are read in one scan, and this many posts go to the AI: the scan has to finish inside the page's 300 seconds. */
const MAX_SOURCES = 30;
const MAX_ITEMS = 120;
/** No new site is started after this long; the ones left are reported as not reached. */
const READ_BUDGET_MS = 80_000;

const today = () => new Date().toISOString().slice(0, 10);

/** Runs `work` on each item, at most `limit` at a time; results keep the input order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The recent posts of one site. A feed when the site has one, else the headline links on its page. Never throws. */
async function readSource(url: string, day: string): Promise<{ entries: FeedEntry[]; error: string | null }> {
  try {
    const got = await fetchPublic(url);
    if (!got.ok) return { entries: [], error: got.reason };
    let entries: FeedEntry[];
    if (got.kind === "xml") {
      if (!isFeed(got.body)) return { entries: [], error: "That address is an XML file, not a web page or a feed." };
      entries = parseFeedEntries(got.body);
    } else if (got.kind === "html") {
      const feedUrl = findFeedUrl(got.body, got.finalUrl);
      let fromFeed: FeedEntry[] | null = null;
      if (feedUrl) {
        const feed = await fetchPublic(feedUrl);
        if (feed.ok && feed.kind === "xml" && isFeed(feed.body)) {
          const parsed = parseFeedEntries(feed.body);
          if (parsed.length > 0) fromFeed = parsed;
        }
      }
      entries = fromFeed ?? pageLinksFallback(got.body, got.finalUrl);
    } else {
      return { entries: [], error: "That address is plain text, not a web page or a feed." };
    }
    const recent = recentEntries(entries, day);
    return { entries: recent, error: recent.length === 0 ? NO_RECENT : null };
  } catch (err) {
    return { entries: [], error: err instanceof Error ? err.message : "The site could not be read." };
  }
}

/** Titles of what is already in hand, so the AI does not propose them again: open ideas, and every issue's article or chosen angle. */
async function existingIssueTitles(supabase: ServiceClient): Promise<string[]> {
  try {
    const { data, error } = await supabase
      .from("newsletter_issues")
      .select("title:article->>title, angle_title:chosen_angle->>title")
      .limit(200);
    if (error) return [];
    return (data ?? []).flatMap((row) => {
      const r = row as Record<string, unknown>;
      return [r.title, r.angle_title].filter((t): t is string => typeof t === "string" && t.trim() !== "");
    });
  } catch {
    return [];
  }
}

/** Reads the enabled sources, asks for ideas and saves them to the Idea Bank. Never throws. */
export async function scanSources(supabase: ServiceClient): Promise<ScanResult> {
  try {
    const sourcesRes = await supabase.from("newsletter_sources").select("*").order("created_at", { ascending: true });
    if (sourcesRes.error) return { ok: false, error: newsletterErrorMessage(sourcesRes.error) };
    const saved = ((sourcesRes.data ?? []) as NewsletterSource[]).filter((row) => isHttpUrl(row.url));
    if (saved.length === 0) return { ok: false, error: "No sources are saved yet. Save the list in the Sources section first, then scan." };
    const sources = saved.filter((row) => row.enabled);
    if (sources.length === 0) return { ok: false, error: "Every source is turned off. Turn at least one on in the Sources section, then scan." };
    if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };

    // The prompt first: without it nothing else is worth doing.
    const prompt = await loadPrompt(supabase, "newsletter_scan", { purpose: "Newsletter: scan for topics" });
    if (!prompt.ok) return { ok: false, error: prompt.error };

    const day = today();
    const started = Date.now();
    const notReached = { entries: [] as FeedEntry[], error: "Not reached this time: the scan ran out of time. It will be read on the next scan." };
    const read = await mapLimit(sources.slice(0, MAX_SOURCES), CONCURRENCY, async (source) => ({
      source,
      ...(Date.now() - started > READ_BUDGET_MS ? notReached : await readSource(source.url, day)),
    }));

    // What each site gave is written back to its row. A row that cannot be updated does not stop the scan.
    const scannedAt = new Date().toISOString();
    await Promise.all(
      read.map(async ({ source, error }) => {
        try {
          const saved = await supabase.from("newsletter_sources").update({ last_scanned_at: scannedAt, last_error: error }).eq("id", source.id);
          if (saved.error) console.error(`Newsletter scan: source ${source.id} not updated: ${saved.error.message}`);
        } catch {
          // The result below still tells the admin what happened.
        }
      }),
    );
    const perSource: SourceScan[] = read.map(({ source, entries, error }) => ({ name: source.name, ok: error === null, count: entries.length, error }));

    // With many sources, each gives fewer posts, so the request stays a size the AI reads well.
    const withPosts = read.filter((r) => r.entries.length > 0);
    const each = Math.max(2, Math.floor(MAX_ITEMS / Math.max(1, withPosts.length)));
    const labelled = labelItems(withPosts.map((r) => ({ name: r.source.name, entries: r.entries.slice(0, each) })));
    const items = labelled.flatMap((source) => source.items);
    if (items.length === 0) {
      return { ok: false, error: "No recent posts could be read from any source. The reason for each is below.", perSource };
    }

    const [settings, existing, issueTitles] = await Promise.all([
      loadNewsletter(supabase).then((d) => d.settings),
      supabase.from("newsletter_ideas").select("title, status, sources"),
      existingIssueTitles(supabase),
    ]);
    if (existing.error) return { ok: false, error: newsletterErrorMessage(existing.error), perSource };
    const existingRows = (existing.data ?? []) as { title: unknown; status: unknown; sources: unknown }[];
    const knownLinks = new Set<string>();
    for (const row of existingRows) for (const source of asIdeaSources(row.sources)) if (source.kind === "link" && source.url) knownLinks.add(normalizeUrl(source.url));
    const existingTitles = [
      ...existingRows.filter((row) => row.status === "open" && typeof row.title === "string").map((row) => row.title as string),
      ...issueTitles,
    ].slice(0, MAX_EXISTING_TITLES);

    const result = await callClaudeAgent<unknown>({
      system: promptSystem(prompt.value, scanFixed(settings.voice)),
      content: [{ type: "text", text: scanUser({ today: day, audience: settings.audience, sourcesWithItems: labelled, existingTitles }) }],
      tool: SCAN_TOOL as ClaudeTool,
      maxTokens: 4000,
      timeoutMs: SCAN_TIMEOUT_MS,
    });
    if (!result.ok) return { ok: false, error: `The ideas could not be written: ${result.reason}`, perSource };

    const parsed = parseScanIdeas(result.input, items);
    const notes = [...parsed.notes];
    if (sources.length > MAX_SOURCES) notes.push(`Only the first ${MAX_SOURCES} sources were read. Turn some off to reach the others.`);
    const fresh = parsed.ideas.filter((idea) => idea.sources.some((source) => !knownLinks.has(normalizeUrl(source.url))));
    const skipped = parsed.ideas.length - fresh.length;
    if (fresh.length > 0) {
      const { error } = await supabase.from("newsletter_ideas").insert(
        fresh.map((idea) => ({
          title: idea.title,
          notes: idea.why_now ? `${idea.angle}\n\nWhy now: ${idea.why_now}` : idea.angle,
          audience: settings.audience,
          origin: "scan",
          score: idea.score,
          score_reason: idea.score_reason || null,
          sources: idea.sources,
        })),
      );
      if (error) return { ok: false, error: newsletterErrorMessage(error), perSource };
    }
    if (parsed.ideas.length === 0 && notes.length === 0) notes.push("The scan found no strong ideas in the posts it read.");
    return { ok: true, added: fresh.length, skipped, perSource, notes };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The scan did not finish." };
  }
}
