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
