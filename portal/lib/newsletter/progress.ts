// Progress for the newsletter's long actions. Each action is one request to
// the server, so the browser cannot see which stage the server is on: the
// stage and the percentage shown are an ESTIMATE from how long each stage
// usually takes. Pure module (relative imports only) so tests load it.

export type Stage = { label: string; seconds: number };

export type ProgressAt = {
  /** 0 to 99: it reaches 100 only when the action really finishes. */
  percent: number;
  /** The stage most likely running now. */
  label: string;
  /** 1-based position of that stage, and how many there are. */
  step: number;
  steps: number;
  /** Past the usual total: still working, and saying so. */
  overdue: boolean;
};

/** Stages fill up to this share of the bar within their usual time; the rest is closed slowly while an action runs long. */
const USUAL_SHARE = 90;

/**
 * Where an action probably is after `elapsedMs`. Within the usual total the
 * bar moves stage by stage up to 90%. Past it, the bar keeps creeping toward
 * 99% (never reaching it), so a slow run never looks frozen or finished.
 */
export function progressAt(stages: readonly Stage[], elapsedMs: number): ProgressAt {
  const list = stages.filter((stage) => stage.seconds > 0);
  if (list.length === 0) return { percent: 0, label: "Working", step: 1, steps: 1, overdue: false };
  const total = list.reduce((sum, stage) => sum + stage.seconds, 0);
  const elapsed = Math.max(0, elapsedMs) / 1000;
  if (elapsed >= total) {
    const over = elapsed - total;
    // Half the remaining gap closes every `total` seconds past the usual time.
    const percent = USUAL_SHARE + (99 - USUAL_SHARE) * (1 - Math.pow(0.5, over / Math.max(total, 1)));
    return { percent: Math.min(99, Math.floor(percent)), label: list[list.length - 1].label, step: list.length, steps: list.length, overdue: over > Math.max(10, total * 0.25) };
  }
  let before = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (elapsed < before + list[i].seconds) {
      return { percent: Math.floor((elapsed / total) * USUAL_SHARE), label: list[i].label, step: i + 1, steps: list.length, overdue: false };
    }
    before += list[i].seconds;
  }
  return { percent: USUAL_SHARE, label: list[list.length - 1].label, step: list.length, steps: list.length, overdue: false };
}

/** Elapsed time as m:ss. */
export function clock(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The stages of each long action, with their usual times (measured on the first live runs, December 2026). */
export const STAGES = {
  study: (links: number, pdfs: number): Stage[] => [
    ...(pdfs > 0 ? [{ label: `Reading ${plural(pdfs, "PDF", "PDFs")}`, seconds: 25 * pdfs }] : []),
    ...(links > 0 ? [{ label: `Reading ${plural(links, "link", "links")}`, seconds: 6 + 2 * links }] : []),
    { label: "Studying the sources", seconds: 45 },
    { label: "Sorting the points", seconds: 4 },
  ],
  angles: (): Stage[] => [
    { label: "Reading your points", seconds: 5 },
    { label: "Writing angles", seconds: 35 },
  ],
  database: (): Stage[] => [
    { label: "Loading Rupert's database", seconds: 8 },
    { label: "Choosing what to count", seconds: 35 },
    { label: "Counting", seconds: 3 },
  ],
  draft: (): Stage[] => [
    { label: "Reading the site's articles", seconds: 6 },
    { label: "Writing the article", seconds: 70 },
    { label: "Writing the email and LinkedIn posts", seconds: 35 },
    { label: "Checking links and rules", seconds: 4 },
  ],
  scan: (sources: number): Stage[] => [
    { label: sources > 0 ? `Reading ${plural(sources, "source", "sources")}` : "Reading the sources", seconds: 25 },
    { label: "Choosing ideas", seconds: 55 },
    { label: "Saving to the Idea Bank", seconds: 3 },
  ],
  testSend: (): Stage[] => [{ label: "Sending the test", seconds: 5 }],
  /** About two emails a second is the pace the sender keeps. */
  send: (people: number, scheduling: boolean): Stage[] => [
    { label: "Checking the list", seconds: 2 },
    { label: `${scheduling ? "Scheduling" : "Sending"} ${plural(people, "email", "emails")}`, seconds: Math.max(3, people * 0.7) },
  ],
  sync: (): Stage[] => [{ label: "Reading clients and prospects", seconds: 5 }],
} as const;
