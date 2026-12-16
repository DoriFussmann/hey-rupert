// Call Guide: the text the admin keeps open during a sales call. Pure module,
// safe in the browser. The guide is one markdown text; this reads it into
// sections (a "## " heading each, in call order) with an optional time box in
// the heading, e.g. "## 3. Discovery (10 min)".

/** The row of public.form_templates that holds the guide. Another feature reads this slug: do not change it. */
export const CALL_GUIDE_SLUG = "call_guide";
export const CALL_GUIDE_TITLE = "Call Guide";
/** The stored limit (call_guide_save_version). */
export const CALL_GUIDE_MAX = 20000;
export const CALL_GUIDE_NOTE_MAX = 300;
/** The length of the call the guide is written for. */
export const CALL_MINUTES = 30;

export const CALL_GUIDE_MIGRATION_MISSING =
  "The Call Guide is not set up in the database yet. Run portal/supabase/call_guide.sql in the Supabase SQL editor, then reload this page.";

export type GuideSection = {
  /** Anchor for the section list: stable for the same title, unique within the guide. */
  id: string;
  /** 1-based position in call order. */
  number: number;
  /** The heading without its number and time box. */
  title: string;
  /** The time box in minutes (30 seconds = 0.5), or null when the section has none. */
  minutes: number | null;
  /** The markdown under the heading. */
  body: string;
};

export type ParsedGuide = {
  /** The "# " title, if any. */
  title: string | null;
  /** The text between the title and the first section. */
  intro: string;
  sections: GuideSection[];
};

const TIME_BOX = /\s*[([]\s*(\d+(?:\.\d+)?)\s*(min|mins|minute|minutes|sec|secs|second|seconds)\s*[)\]]\s*$/i;

/** "Discovery (10 min)" → 10; "Before the call (30 sec)" → 0.5; no time box → null. */
export function timeBoxOf(heading: string): { title: string; minutes: number | null } {
  const match = heading.match(TIME_BOX);
  if (!match) return { title: heading.trim(), minutes: null };
  const amount = Number(match[1]);
  const minutes = /^s/i.test(match[2]) ? amount / 60 : amount;
  return { title: heading.slice(0, match.index).trim(), minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null };
}

/** "10 min", "30 sec", "1 min 30 sec" → shown next to a section's title. */
export function formatMinutes(minutes: number | null): string {
  if (minutes == null || !(minutes > 0)) return "";
  const seconds = Math.round(minutes * 60);
  if (seconds < 60) return `${seconds} sec`;
  const whole = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${whole} min` : `${whole} min ${rest} sec`;
}

function slugOf(title: string) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Reads the guide into sections. Text before the first "## " heading is the intro; "## " inside a code fence is not a heading. */
export function parseCallGuide(text: string): ParsedGuide {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  let title: string | null = null;
  const intro: string[] = [];
  const raw: Array<{ heading: string; body: string[] }> = [];
  let fence = false;

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const section = !fence ? line.match(/^##\s+(.*\S)\s*$/) : null;
    if (section) {
      raw.push({ heading: section[1], body: [] });
      continue;
    }
    if (raw.length > 0) {
      raw[raw.length - 1].body.push(line);
      continue;
    }
    const top = !fence ? line.match(/^#\s+(.*\S)\s*$/) : null;
    if (top && title === null) title = top[1];
    else intro.push(line);
  }

  const used = new Set<string>();
  const sections = raw.map((entry, index): GuideSection => {
    const { title: withNumber, minutes } = timeBoxOf(entry.heading);
    const clean = withNumber.replace(/^\d+[.)]\s+/, "").trim() || withNumber;
    const base = slugOf(clean) || `section-${index + 1}`;
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return { id, number: index + 1, title: clean, minutes, body: entry.body.join("\n").trim() };
  });

  return { title, intro: intro.join("\n").trim(), sections };
}

/** The minutes the time boxes add up to. */
export function totalMinutes(sections: readonly Pick<GuideSection, "minutes">[]): number {
  return sections.reduce((sum, section) => sum + (section.minutes ?? 0), 0);
}

/** Every [CONFIRM: ...] note in the text: facts the writer could not source and the admin still has to settle. */
export function confirmNotes(text: string): string[] {
  return Array.from(String(text ?? "").matchAll(/\[CONFIRM:\s*([^\]]*?)\s*\]/g), (match) => match[1]);
}

/** What stops a guide from being saved. Empty when it can be. */
export function callGuideProblems(text: string): string[] {
  const problems: string[] = [];
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return ["The Call Guide cannot be empty."];
  if (trimmed.length > CALL_GUIDE_MAX) {
    problems.push(`Keep the Call Guide under ${CALL_GUIDE_MAX.toLocaleString("en-US")} characters (now ${trimmed.length.toLocaleString("en-US")}).`);
  }
  if (parseCallGuide(trimmed).sections.length === 0) {
    problems.push('Start each part of the call with a "## " heading, so the page can list the sections.');
  }
  return problems;
}
