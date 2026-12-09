import type { loadPreviewLeadsAction, loadSourceWorkspaceAction } from "@/app/admin/outreach-actions";
import type { loadCampaignAction } from "@/app/admin/outreach-campaign-actions";
import type { loadCoreAction } from "@/app/admin/outreach-core-actions";

/** What each outreach panel reads when it opens (see `../panel/route.ts`). */
type Parts = {
  campaign: Awaited<ReturnType<typeof loadCampaignAction>>;
  core: Awaited<ReturnType<typeof loadCoreAction>>;
  leads: Awaited<ReturnType<typeof loadPreviewLeadsAction>>;
  source: Awaited<ReturnType<typeof loadSourceWorkspaceAction>>;
};

export type PanelPart = keyof Parts;

export const PANEL_PARTS: PanelPart[] = ["campaign", "core", "leads", "source"];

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

/**
 * Reads one panel's data. Unlike a server action, several of these run at the
 * same time. Same result as the action of the same name.
 */
export async function loadPanel<P extends PanelPart>(part: P, clientId: string): Promise<Parts[P]> {
  const failed = { ok: false, error: "That did not load. Reload the page to try again." } as Parts[P];
  try {
    const response = await fetch(`/admin/clients/${clientId}/panel?part=${part}`, { cache: "no-store", credentials: "same-origin" });
    const body = (await response.json()) as Parts[P] | null;
    return body && typeof body === "object" && "ok" in body ? body : failed;
  } catch {
    return failed;
  }
}
