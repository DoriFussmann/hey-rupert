// The sender line of an email. Pure module, so tests load it directly.

/**
 * The configured sender ("Name <address>" or a bare address) with another
 * display name, always as a quoted string: "Dori Fussmann" <address>.
 * Line breaks, quotes, backslashes, commas, angle brackets, @ and the other
 * marks an address is built from are taken out of the name first, so it can
 * never add a header or a second address.
 */
export function withSenderName(configured: string, name: string | undefined) {
  const clean = (name ?? "").replace(/[\x00-\x1f\x7f"\\<>@;:,()[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) return configured;
  const address = (/<([^<>\s]+@[^<>\s]+)>/.exec(configured)?.[1] ?? configured).trim();
  if (!/^[^<>\s@]+@[^<>\s@]+$/.test(address)) return configured;
  return `"${clean}" <${address}>`;
}

/** The bare address of a configured sender ("Name <address>" or an address), lower case. */
export function addressOf(configured: string | undefined) {
  const text = (configured ?? "").trim();
  return (/<([^<>\s]+@[^<>\s]+)>/.exec(text)?.[1] ?? text).trim().toLowerCase();
}

/**
 * Which configured sender an email goes out from.
 * - An email whose every recipient is an admin address (and that copies no one) is an email to
 *   Rupert: it goes from the admin sender when one is set (ADMIN_EMAIL_FROM).
 * - Otherwise a tracked email goes from the tracked sender when one is set, and everything else
 *   from the main sender (EMAIL_FROM).
 * With ADMIN_EMAIL_FROM blank the result is exactly what it was before that setting existed.
 */
export function senderFor(input: {
  recipients: string[];
  bcc?: string[];
  admins: string[];
  tracked: boolean;
  from: string | undefined;
  trackedFrom: string | undefined;
  adminFrom: string | undefined;
}) {
  const adminFrom = (input.adminFrom ?? "").trim();
  const admins = new Set(input.admins.map((address) => address.trim().toLowerCase()).filter(Boolean));
  const toAdminOnly =
    input.recipients.length > 0 &&
    (input.bcc ?? []).length === 0 &&
    input.recipients.every((address) => admins.has(address.trim().toLowerCase()));
  if (adminFrom && toAdminOnly) return adminFrom;
  const trackedFrom = (input.trackedFrom ?? "").trim();
  if (input.tracked && trackedFrom) return trackedFrom;
  return (input.from ?? "").trim();
}

/**
 * Where a reply to an email goes: the reply-to setting (EMAIL_REPLY_TO), else the first admin
 * address, as before that setting existed. An invalid setting is ignored.
 */
export function replyToFor(replyTo: string | undefined, admins: string[]) {
  const address = addressOf(replyTo);
  if (/^[^<>\s@]+@[^<>\s@]+$/.test(address)) return address;
  return admins.map((a) => a.trim()).filter(Boolean)[0];
}
