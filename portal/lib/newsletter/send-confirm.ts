// The two confirmations required before an issue goes to real people. Pure
// module, shared by the send step (browser) and the send actions (server).

export type SendConfirmation = {
  /** First confirmation: the admin reviewed the subject and the list of people. */
  reviewed: boolean;
  /** Second confirmation: the final yes in the dialog. */
  final: boolean;
  /** How many people the admin confirmed. */
  count: number;
};

/** Why a send may not start, or null when both confirmations are in and match the list about to be used. */
export function confirmationProblem(confirmed: unknown, recipients: number): string | null {
  const c = (confirmed && typeof confirmed === "object" ? confirmed : {}) as Partial<SendConfirmation>;
  if (c.reviewed !== true || c.final !== true) return "Review the recipients and confirm twice before sending.";
  if (!Number.isInteger(c.count) || c.count !== recipients) {
    return `The list changed after you confirmed it (${String(c.count ?? 0)} confirmed, ${recipients} to send). Review it again.`;
  }
  return null;
}
