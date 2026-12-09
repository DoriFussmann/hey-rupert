import { createHash } from "node:crypto";
import { asInvestorListDraft, questionsOf, withPublishedQuestions, type SetupStepState } from "@/lib/setup";

/**
 * The investor list row as the panel needs it. The panel runs in the browser
 * and shows the draft when it has a list, otherwise the published version, so
 * only that half is sent (each half is about a megabyte). The published
 * version's questions are kept either way.
 */
export function panelListRow(row: SetupStepState | null): SetupStepState | null {
  if (!row) return null;
  const draft = asInvestorListDraft(row.draft);
  if (draft.rows.length > 0 || draft.summaries) {
    return { ...row, published: withPublishedQuestions(null, questionsOf(row)) };
  }
  const raw = (row.draft && typeof row.draft === "object" ? row.draft : {}) as Record<string, unknown>;
  return { ...row, draft: { admin_note: raw.admin_note, client_email: raw.client_email } };
}

/**
 * Changes whenever the investor list row does. The admin client page sends
 * this instead of the row (megabytes); the panel fetches the row itself and
 * fetches again when the stamp changes (after a save, a push, a client reply).
 */
export function listRowStamp(row: SetupStepState | null): string {
  if (!row) return "none";
  return createHash("sha1").update(JSON.stringify(row)).digest("hex").slice(0, 16);
}
