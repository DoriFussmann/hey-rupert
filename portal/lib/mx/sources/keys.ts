// Name keys shared by the engine and its sources.

const FIRM_WORDS = /\b(ventures?|capital|partners?|vc|fund|funds|investments?|management|group|holdings?|llc|llp|lp|ltd|inc|the)\b/g;

/** "Seedcamp Ventures LLP" and "seedcamp" are the same fund name. */
export function firmKey(name: string) {
  return name.toLowerCase().replace(/&/g, " and ").replace(FIRM_WORDS, " ").replace(/[^a-z0-9]+/g, " ").trim();
}
