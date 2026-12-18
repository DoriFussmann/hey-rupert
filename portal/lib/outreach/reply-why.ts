// Why Rupert chose a fund, in plain lines, for the reply brief: when an investor answers "not a fit",
// the recommendation can tell the founder why the outreach was still a reasonable bet. Pure: the
// server module (reply-why-server.ts) gathers the inputs.

export type WhyInput = {
  /** How the fund reached the Final Roster. */
  source: "dry" | "brought_back" | "added" | null;
  /** The client's choices at each Dry Match step, as labels ("Series A"). */
  criteria: { step: string; labels: string[] }[];
  /** Competitors and comparable companies the fund backed, by name. */
  backed: string[];
  comparables: string[];
  clientNamed: boolean;
  /** Recorded investments in those companies. */
  investments: { company: string; round: string; date: string; url: string }[];
  /** What the Fund Database says the fund does. */
  profile: { type: string; stages: string[]; financing: string[]; industries: string[]; verticals: string[]; geography: string[]; hq: string } | null;
  /** The fund's website as last checked. */
  site: { at: string; description: string; stages: string[]; sectors: string[] } | null;
  /** For a fund added by hand: what was recorded when it was added. */
  added: { description: string; notes: string; sources: string[] } | null;
  /** Older lists (four tiers from a match run): the criteria chips and the why sentence. */
  listReasons: string[];
  listWhy: string;
};

const STEP_LABEL: Record<string, string> = { financing: "financing", stage: "stage", geography: "geography", sector: "sector" };
const join = (values: string[], max = 6) => values.filter(Boolean).slice(0, max).join(", ");
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

export function whyLines(input: WhyInput): string[] {
  const lines: string[] = [];
  if (input.source === "dry") {
    const passed = input.criteria
      .filter((c) => c.labels.length)
      .map((c) => `${STEP_LABEL[c.step] ?? c.step} ${join(c.labels)}`)
      .join("; ");
    lines.push(passed ? `It passed every filter of the client's search: ${passed}.` : "It passed the client's search filters.");
  } else if (input.source === "brought_back") {
    lines.push("It fell outside one of the search filters, and Rupert brought it back by hand because of who it backed.");
  } else if (input.source === "added") {
    lines.push("Rupert added it by hand during the research.");
  }
  if (input.clientNamed) lines.push("The founder named this fund as one to pitch.");
  const backedOne = (name: string) => {
    const deal = input.investments.find((i) => i.company.toLowerCase() === name.toLowerCase());
    const parts = deal ? [deal.round, deal.date, deal.url].filter(Boolean) : [];
    return parts.length ? `${name} (${parts.join(", ")})` : name;
  };
  if (input.backed.length) lines.push(`It backed a competitor of the founder's company: ${input.backed.slice(0, 4).map(backedOne).join("; ")}.`);
  if (input.comparables.length) lines.push(`It backed a company like the founder's: ${input.comparables.slice(0, 4).map(backedOne).join("; ")}.`);
  if (input.listReasons.length) lines.push(`Matched on: ${join(input.listReasons)}.`);
  if (input.listWhy.trim()) lines.push(`Why it was on the list: ${clip(input.listWhy.trim(), 300)}`);
  const p = input.profile;
  if (p) {
    const parts = [
      p.type && `type ${p.type}`,
      p.stages.length && `stages ${join(p.stages)}`,
      p.financing.length && `financing ${join(p.financing)}`,
      (p.industries.length || p.verticals.length) && `sectors ${join([...p.industries, ...p.verticals], 8)}`,
      p.geography.length && `invests in ${join(p.geography)}`,
      p.hq && `based in ${p.hq}`,
    ].filter(Boolean);
    if (parts.length) lines.push(`The Fund Database lists it as: ${parts.join("; ")}.`);
  }
  const s = input.site;
  if (s && (s.description || s.stages.length || s.sectors.length)) {
    const parts = [
      s.description && `"${clip(s.description, 220)}"`,
      s.stages.length && `stages ${join(s.stages)}`,
      s.sectors.length && `sectors ${join(s.sectors)}`,
    ].filter(Boolean);
    lines.push(`Its website${s.at ? ` (checked ${s.at})` : ""} said: ${parts.join("; ")}.`);
  }
  const a = input.added;
  if (a) {
    if (a.description.trim()) lines.push(`Recorded when added: ${clip(a.description.trim(), 300)}`);
    if (a.notes.trim()) lines.push(`Rupert's note: ${clip(a.notes.trim(), 300)}`);
    if (a.sources.length) lines.push(`Sources: ${join(a.sources, 3)}`);
  }
  return lines;
}
