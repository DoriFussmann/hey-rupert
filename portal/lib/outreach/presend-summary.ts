// The nightly "next send day" email (the evening run, /api/cron/presend; and the admin "Check next
// batch" button). Rewritten 2026-12-17 to be a 60-second read: the subject says how full the next day
// is and who needs a look; "Check" holds only what needs Rupert (a short day with its reason, push
// problems, errors); "Ready" is one line per client; failed contacts collapse to the funds that closed
// tonight; the check's cost is one total line. Pure module: presend-server.ts runs the check,
// presend-report-server.ts sends.

export type SummaryOutcome = {
  fund: string;
  person?: string;
  pass: boolean;
  /** A Swapped-in contact (replacing one that failed or bounced). */
  replacement?: boolean;
  /** The contact that took this one's place, when there was one. */
  replacedBy?: string;
};

export type SummaryCampaign = {
  clientId: string;
  company: string;
  /** The send day this batch is for, YYYY-MM-DD. */
  day: string;
  room: number;
  ready: number;
  outcomes: SummaryOutcome[];
  cost: { usd: number; searches: number; hunter: number };
  errors: string[];
  outOfTime: boolean;
};

/** The evening push's result (route.ts), when this run pushed. */
export type PushSummary = { added: number; clients: number; problems: string[] };

const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const dayText = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`));
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Funds with no contact left after tonight's check: every one tried failed and no Swap passed. */
export function closedFunds(c: SummaryCampaign): { fund: string; tried: number }[] {
  const byFund = new Map<string, SummaryOutcome[]>();
  for (const o of c.outcomes) byFund.set(o.fund, [...(byFund.get(o.fund) ?? []), o]);
  const out: { fund: string; tried: number }[] = [];
  for (const [fund, list] of Array.from(byFund)) {
    if (list.some((o) => o.pass)) continue;
    // Replaced by someone who isn't among tonight's failures (settled earlier, reused proof): the fund is still open.
    const failedPeople = new Set(list.map((o) => o.person));
    if (list.some((o) => o.replacedBy && !failedPeople.has(o.replacedBy))) continue;
    out.push({ fund, tried: list.length });
  }
  return out.sort((a, b) => a.fund.localeCompare(b.fund));
}

/** Why a day is short, in one sentence; null when it's full. */
export function shortReason(c: SummaryCampaign): string | null {
  if (c.ready >= c.room) return null;
  if (c.outOfTime) return "the check ran out of time; the 5am run checks the rest before the morning push.";
  const failed = c.outcomes.filter((o) => !o.pass).length;
  if (failed > 0) return `${plural(failed, "contact")} failed the check and the queue had no more to take their place.`;
  return "nothing else in the queue has passed the check (expected if this client's wave is done).";
}

/** Everything in this campaign that needs Rupert. */
function campaignChecks(c: SummaryCampaign): string[] {
  const out: string[] = [];
  const reason = shortReason(c);
  if (reason) out.push(`${c.ready} of ${c.room} ready: ${reason}`);
  for (const e of Array.from(new Set(c.errors)).slice(0, 5)) out.push(`Error: ${e}`);
  return out;
}

export function summarySubject(campaigns: SummaryCampaign[], push?: PushSummary | null, notes: string[] = []) {
  const day = campaigns[0]?.day;
  const ready = campaigns.reduce((n, c) => n + c.ready, 0);
  const room = campaigns.reduce((n, c) => n + c.room, 0);
  const looking = campaigns.filter((c) => campaignChecks(c).length > 0).map((c) => c.company);
  if (push?.problems.length) looking.push("push");
  if (notes.length) looking.push("the run");
  const head = `Next send day · ${day ? dayText(day) : "not set"} · ${ready} of ${room} ready`;
  return `${head} · ${looking.length ? `Check: ${looking.join(", ")}` : "All clear"}`;
}

export function summaryText(campaigns: SummaryCampaign[], options: { portalUrl: string; push?: PushSummary | null; /** What went wrong for no client in particular. */ notes?: string[] }) {
  const { push, portalUrl } = options;
  const sections: string[] = [];
  if (push) sections.push(`Pushed to Instantly: ${plural(push.added, "contact")} for ${plural(push.clients, "client")}.`);

  const checks: string[] = [];
  for (const c of campaigns) {
    const list = campaignChecks(c);
    if (list.length) checks.push([`${c.company}`, ...list.map((l) => `- ${l}`), `Open: ${portalUrl}/admin/clients/${c.clientId}/setup`].join("\n"));
  }
  if (push?.problems.length) checks.push(["Push to Instantly", ...push.problems.map((p) => `- ${p}`)].join("\n"));
  if (options.notes?.length) checks.push(["The run", ...options.notes.map((n) => `- ${n}`)].join("\n"));
  sections.push(checks.length ? `CHECK\n\n${checks.join("\n\n")}` : "Nothing to check.");

  const ready = campaigns.filter((c) => campaignChecks(c).length === 0);
  if (ready.length) {
    sections.push(
      `READY\n${ready
        .map((c) => {
          const swapped = c.outcomes.filter((o) => o.replacement && o.pass).map((o) => o.fund);
          return `- ${c.company}: ${c.ready} of ${c.room}${swapped.length ? ` · Swapped in at ${Array.from(new Set(swapped)).join(", ")}` : ""}`;
        })
        .join("\n")}`,
    );
  }

  const closed = campaigns.flatMap((c) => closedFunds(c).map((f) => `- ${f.fund} (${c.company}): ${plural(f.tried, "contact")} tried`));
  if (closed.length) sections.push(`FUNDS CLOSED TONIGHT (no address could be verified)\n${closed.join("\n")}`);

  const cost = campaigns.reduce((t, c) => ({ usd: t.usd + c.cost.usd, searches: t.searches + c.cost.searches, hunter: t.hunter + c.cost.hunter }), { usd: 0, searches: 0, hunter: 0 });
  sections.push(`Check cost tonight: $${cost.usd.toFixed(2)} (${plural(cost.searches, "search", "searches")}, ${plural(cost.hunter, "Hunter credit")})`);
  return sections.join("\n\n");
}
