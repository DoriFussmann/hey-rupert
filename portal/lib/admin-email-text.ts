// Addresses in Rupert's own emails, written so no mail tool reads them as addresses.
//
// Instantly matches mail in a connected inbox to a campaign's leads by the addresses it finds, and
// stop_on_reply then ends the lead's sequence. On Dec 5, 2026 the pre-send report and the "Not the
// investor" alerts named leads' addresses and reached an inbox connected to Instantly: six leads
// lost their follow-up. The admin inbox is kept out of Instantly; this is the second guard.
// "name@fund.com" becomes "name at fund.com": still readable, no longer an address.

const ADDRESS = /([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

export function maskAddresses(text: string): string {
  return text.replace(ADDRESS, (match, local: string, domain: string, offset: number, whole: string) => {
    // Inside a link (https://…/x@y or mailto:) leave it alone: the link still has to work.
    const before = whole.slice(Math.max(0, whole.lastIndexOf(" ", offset) + 1), offset);
    if (/^(?:https?:\/\/|mailto:)/i.test(before) || /[/?=&]$/.test(before)) return match;
    return `${local} at ${domain}`;
  });
}
