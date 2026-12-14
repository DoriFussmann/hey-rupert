import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * One read per request for loaders that ask for the same rows.
 *
 * The admin client page's outreach panels each read the client's setup steps,
 * campaign row and every contact row (megabytes for a live client). Loaded in
 * one request inside `withSharedReads`, a read marked with `sharedRead` runs
 * once and every loader gets the same answer.
 *
 * Only for requests that change nothing: a write followed by the same read
 * would get the rows from before the write. Outside `withSharedReads` (every
 * cron, webhook and server action) `sharedRead` just runs the read, as before.
 * Callers must not change what they get back: it is shared.
 */
const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function withSharedReads<T>(work: () => Promise<T>): Promise<T> {
  // Inside a request that already shares its reads, join it: a loader with a scope of its own
  // (the Go Live state) then reads the contacts the other panels of that request read, once.
  if (store.getStore()) return work();
  return store.run(new Map(), work);
}

export function sharedRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const memo = store.getStore();
  if (!memo) return read();
  const kept = memo.get(key);
  if (kept) return kept as Promise<T>;
  const started = read();
  memo.set(key, started);
  return started;
}
