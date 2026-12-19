// Sector and vertical lists (brief "Changes Needed for the New Matching
// Engine", 4.1): Sector is one of the taxonomy's sector groups, Vertical one
// of the categories under them, or a proposal waiting for approval. A vertical
// is matched before one is proposed: by its label, then a known spelling
// (alias), then by similarity. Pure: no I/O.

export type Vertical = { id: string; label: string; sector: string; sectorId: string | null; status: "active" | "proposed"; aliases: string[] };
export type SectorLists = {
  sectors: { id: string; label: string }[];
  verticals: Vertical[];
  /** Rejected proposals: their label now means the vertical their companies moved to. */
  moved?: { label: string; to: string; sector: string }[];
};
export type VerticalMatch = { vertical: Vertical; by: "label" | "alias" | "similar"; score: number };

/** "Real Estate/Construction" → "real estate construction"; "&" reads as "and". */
export function normalizeLabel(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const STOP = new Set(["and", "the", "of", "for", "tech", "technology", "technologies", "services", "products", "solutions", "platform", "software"]);

function tokens(text: string): Set<string> {
  return new Set(
    normalizeLabel(text)
      .split(" ")
      .filter((token) => token && !STOP.has(token))
      .map((token) => token.replace(/s$/, "")),
  );
}

/** Token overlap (Jaccard) of two labels, ignoring filler words such as "tech" and "services". */
export function similarity(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (!left.size || !right.size) return 0;
  let both = 0;
  left.forEach((token) => {
    if (right.has(token)) both += 1;
  });
  return both / (left.size + right.size - both);
}

/** The vertical a text means, or null: label, then alias, then similarity of at least `threshold`. */
export function matchVertical(text: string | null | undefined, lists: SectorLists, threshold = 0.6): VerticalMatch | null {
  const wanted = normalizeLabel(String(text ?? ""));
  if (!wanted) return null;
  const byLabel = lists.verticals.find((vertical) => normalizeLabel(vertical.label) === wanted);
  if (byLabel) return { vertical: byLabel, by: "label", score: 1 };
  const byAlias = lists.verticals.find((vertical) => vertical.aliases.some((alias) => normalizeLabel(alias) === wanted));
  if (byAlias) return { vertical: byAlias, by: "alias", score: 1 };
  const moved = lists.moved?.find((entry) => normalizeLabel(entry.label) === wanted);
  const movedTo = moved ? lists.verticals.find((vertical) => vertical.label === moved.to) : undefined;
  if (movedTo) return { vertical: movedTo, by: "alias", score: 1 };
  let best: VerticalMatch | null = null;
  for (const vertical of lists.verticals) {
    const score = Math.max(similarity(text ?? "", vertical.label), ...vertical.aliases.map((alias) => similarity(text ?? "", alias)));
    if (score >= threshold && (!best || score > best.score)) best = { vertical, by: "similar", score };
  }
  return best;
}

/** The sector list's own spelling of a sector, or null. */
export function matchSector(text: string | null | undefined, lists: SectorLists): string | null {
  const wanted = normalizeLabel(String(text ?? ""));
  if (!wanted) return null;
  return lists.sectors.find((sector) => normalizeLabel(sector.label) === wanted)?.label ?? null;
}

/** Splits "a; b" into its values. */
export function listValues(value: string | null | undefined): string[] {
  return String(value ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}
