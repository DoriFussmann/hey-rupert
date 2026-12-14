import type { loadPreviewLeadsAction, loadSourceWorkspaceAction } from "@/app/admin/outreach-actions";
import type { loadCampaignAction } from "@/app/admin/outreach-campaign-actions";
import type { loadCoreAction } from "@/app/admin/outreach-core-actions";
import type { LiveState } from "@/lib/outreach/live-server";

/** What each outreach panel reads when it opens (see `../panel/route.ts`). */
type Parts = {
  campaign: Awaited<ReturnType<typeof loadCampaignAction>>;
  core: Awaited<ReturnType<typeof loadCoreAction>>;
  leads: Awaited<ReturnType<typeof loadPreviewLeadsAction>>;
  /** The Go Live panel's state: the answer `loadLiveAction` gives, spelled out so the plain-data check below sees inside it. */
  live: { ok: true; state: LiveState } | { ok: false; error: string };
  source: Awaited<ReturnType<typeof loadSourceWorkspaceAction>>;
};

export type PanelPart = keyof Parts;

export const PANEL_PARTS: PanelPart[] = ["campaign", "core", "leads", "live", "source"];

// The results travel as JSON, so they must be plain data: a Date, Map or Set in
// one of them fails the build here instead of arriving changed in the browser.
type NotPlain<T> = T extends Date | Map<unknown, unknown> | Set<unknown> | bigint
  ? true
  : T extends (infer U)[]
    ? NotPlain<U>
    : T extends object
      ? { [K in keyof T]-?: NotPlain<T[K]> }[keyof T]
      : never;
const plain: [NotPlain<Parts>] extends [never] ? true : false = true;
void plain;

type Waiting = { part: PanelPart; done: (value: unknown) => void };
const waiting = new Map<string, Waiting[]>();
/** Long enough for the panels of one page to ask, too short to notice. */
const GATHER_MS = 10;

async function send(clientId: string) {
  const asked = waiting.get(clientId) ?? [];
  waiting.delete(clientId);
  if (asked.length === 0) return;
  const failed = { ok: false, error: "That did not load. Reload the page to try again." };
  const parts = Array.from(new Set(asked.map((item) => item.part)));
  let answers: Partial<Record<PanelPart, unknown>> = {};
  try {
    const response = await fetch(`/admin/clients/${clientId}/panel?parts=${parts.join(",")}`, { cache: "no-store", credentials: "same-origin" });
    const body = (await response.json()) as { ok?: boolean; parts?: Partial<Record<PanelPart, unknown>> } | null;
    if (body && body.ok && body.parts && typeof body.parts === "object") answers = body.parts;
  } catch {
    answers = {};
  }
  const usable = (answer: unknown) => Boolean(answer && typeof answer === "object" && "ok" in answer);
  // A part with no answer (the joint request failed, or its answer was too
  // large to send together) is asked for by itself, as each part was before.
  const missing = parts.filter((part) => !usable(answers[part]));
  await Promise.all(
    missing.map(async (part) => {
      try {
        const response = await fetch(`/admin/clients/${clientId}/panel?part=${part}`, { cache: "no-store", credentials: "same-origin" });
        answers[part] = await response.json();
      } catch {
        // Left without an answer: reported as failed below.
      }
    }),
  );
  for (const item of asked) {
    const answer = answers[item.part];
    item.done(usable(answer) ? answer : failed);
  }
}

/**
 * Reads one panel's data. Unlike a server action, several of these run at the
 * same time; the panels that ask together (the ones on a page as it opens) go
 * out as one request, so the server reads what they share once. Same result as
 * the action of the same name.
 */
export function loadPanel<P extends PanelPart>(part: P, clientId: string): Promise<Parts[P]> {
  return new Promise<Parts[P]>((resolve) => {
    const asked = waiting.get(clientId);
    const item: Waiting = { part, done: (value) => resolve(value as Parts[P]) };
    if (asked) {
      asked.push(item);
      return;
    }
    waiting.set(clientId, [item]);
    setTimeout(() => void send(clientId), GATHER_MS);
  });
}
