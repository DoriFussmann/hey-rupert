import { CLIENT_TOKENS } from "./service-order.ts";

// Launch Confirmation: the agreement a client confirms (no signature) as the
// last step of Go Live, after connecting the inbox and paying the first
// Monthly Campaign Fee. It names the Approved Inbox and postal address,
// restates the Sending Plan, and moves a client who signed an earlier Service
// Order onto the current one. Pure module, safe on the server and in the
// browser.

export const LAUNCH_TOKENS = {
  fund_count: "[FUND_COUNT]",
  contact_count: "[CONTACT_COUNT]",
  inbox: "[APPROVED_INBOX]",
  postal_address: "[CLIENT_POSTAL_ADDRESS]",
  plan_months: "[PLAN_MONTHS]",
  monthly_fee: "[MONTHLY_FEE]",
  service_order_version: "[SERVICE_ORDER_VERSION]",
  service_order_signed_date: "[SERVICE_ORDER_SIGNED_DATE]",
} as const;

/** Marks the paragraph that applies only to a client who signed an earlier Service Order. */
export const LEGACY_MARKER = "[Include only for a Client who signed an earlier Service Order version.]";

export type LaunchConfirmationFields = {
  company: string;
  funds: number;
  contacts: number;
  inbox: string;
  monthlyFee: string;
  planMonths: number;
  /** Set when the client signed an earlier Service Order version than the one in use. */
  earlierServiceOrder: { currentVersion: number; signedOn: string } | null;
};

// Client-entered text sits inside markdown, so markdown syntax is escaped.
const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}[\]()<>#+!|~]/g, "\\$&");

/**
 * The Launch Confirmation for one client, with everything filled in except
 * the postal address (see withPostalAddress): the client types that on the
 * Go Live page. The earlier-Service-Order paragraph is kept only for a client
 * it applies to.
 */
export function fillLaunchConfirmation(template: string, fields: LaunchConfirmationFields) {
  const legacy = fields.earlierServiceOrder;
  const paragraphs = template
    .split(/\n{2,}/)
    .filter((paragraph) => legacy || !paragraph.includes(LEGACY_MARKER))
    .map((paragraph) => paragraph.replace(LEGACY_MARKER, "").replace(/ {2,}/g, " "));
  return paragraphs
    .join("\n\n")
    .replaceAll(CLIENT_TOKENS.company_name, escapeMarkdown(fields.company.trim()) || "[Company name]")
    .replaceAll(LAUNCH_TOKENS.fund_count, String(fields.funds))
    .replaceAll(LAUNCH_TOKENS.contact_count, String(fields.contacts))
    .replaceAll(LAUNCH_TOKENS.inbox, escapeMarkdown(fields.inbox.trim()) || "[your inbox]")
    .replaceAll(LAUNCH_TOKENS.monthly_fee, fields.monthlyFee)
    // "about 1 month", "about 2 months"
    .replaceAll(`${LAUNCH_TOKENS.plan_months} months`, monthsText(fields.planMonths))
    .replaceAll(LAUNCH_TOKENS.plan_months, String(Math.max(1, fields.planMonths)))
    .replaceAll(LAUNCH_TOKENS.service_order_version, legacy ? String(legacy.currentVersion) : "")
    .replaceAll(LAUNCH_TOKENS.service_order_signed_date, legacy ? legacy.signedOn : "");
}

function monthsText(months: number) {
  const n = Math.max(1, months);
  return n === 1 ? "1 month" : `${n} months`;
}

/** Puts the postal address in. Blank shows a bracketed label, so a preview still reads clearly. */
export function withPostalAddress(text: string, address: string) {
  const clean = cleanPostalAddress(address);
  return text.replaceAll(LAUNCH_TOKENS.postal_address, clean ? escapeMarkdown(clean) : "[your postal address]");
}

/** One line, single spaces. */
export function cleanPostalAddress(value: string | null | undefined) {
  return String(value ?? "")
    .replace(/\s*\n+\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

export const POSTAL_ADDRESS_MAX = 200;

/** Why the address can't be used, or null. It goes into every campaign email, so it must look like one. */
export function postalAddressProblem(value: string | null | undefined) {
  const clean = cleanPostalAddress(value);
  if (!clean) return "Enter your company's postal address.";
  if (clean.length < 10 || !/\d/.test(clean) || !/[A-Za-z]/.test(clean)) {
    return "Enter a full postal address: street or P.O. box, city, state or region, and postal code.";
  }
  if (clean.length > POSTAL_ADDRESS_MAX) return `Keep the address under ${POSTAL_ADDRESS_MAX} characters.`;
  return null;
}

/** Months the sending plan takes, for the illustration: a 4-week month (20 Business Days), rounded up to whole months. */
export function planMonthsOf(weeks: number) {
  return Math.max(1, Math.ceil(weeks / 4));
}

export const DEFAULT_LAUNCH_CONFIRMATION = `# Hey Rupert - Launch Confirmation

This Launch Confirmation is between The Night Ventures, LLC, doing business as Hey Rupert ("Rupert"), and ${CLIENT_TOKENS.company_name} ("Client"), under the Service Order between them. Setup is complete. By confirming it in the Rupert Client Portal, Client confirms its decision to launch on the terms below. No signature is needed. Terms defined in the Service Order mean the same here.

**1. What Client has approved.** Client has reviewed and approved, as shown in the Rupert Client Portal on the date of confirmation: the investor target list ([FUND_COUNT] funds, [CONTACT_COUNT] contacts), the Outreach Narrative, the campaign positioning, and the exact text of every campaign email. The only details that change from one contact to the next are filled in from Rupert's data: the recipient's first name, the fund's name, and either a company the fund backed or the fund's sector.

**2. Client's campaign and Client's responsibility.** Client confirms that:

- (a) the approved emails are Client's own statements to investors, made in Client's name (Service Order 7.2);
- (b) every campaign email is sent from Client's own inbox, in Client's name, and Client is the sender for the purposes of the CAN-SPAM Act and any similar law (Service Order 7.5);
- (c) Client chose to contact the investors on the approved list, and Client alone is responsible for its offering and its compliance with securities laws, including whether this campaign is general solicitation (Service Order 7.4);
- (d) the approved list may include contacts outside the United States, and Client is responsible for compliance with the laws that apply to them (Service Order 7.5);
- (e) Rupert relies on the information and approvals Client has given, and has no duty to verify them (Service Order 7.1);
- (f) Client has read and accepts its indemnity (Service Order 9.2) and the limits on Rupert's liability (Service Order 9.3 and 9.4), and they apply to this campaign.

**3. Approved Inbox.** The campaign is sent from one inbox: [APPROVED_INBOX]. Client owns it, authorizes Rupert to access and send from it, will keep that access working, and will not use it for other bulk or automated sending during the campaign. Client also authorizes Rupert's sending platform to send and receive warm-up emails from the Approved Inbox and to measure delivery and opens.

**4. Test emails.** Before launch, Client may send itself a test from the Rupert Client Portal. A test sends two emails from the Approved Inbox to Client's own address only: one contact's first email, then its follow-up a few minutes later in the same thread. No investor receives a test.

**5. Inbox reputation and provider action.** Rupert takes reasonable measures to protect the Approved Inbox: checked contact addresses, warm-up, a gradual start, daily limits, sending on Business Days only, an opt-out in each email, and no further emails to anyone who replies or opts out. Email providers (such as Google or Microsoft) decide on their own whether to filter, limit, suspend or block an inbox or domain, and Rupert does not control or guarantee their decisions. Client accepts that risk as the owner of the Approved Inbox and sender of the campaign. Rupert is not responsible for any such action or its effects, as set out in the Service Order (Sections 4.6, 6.4, 7.6 and 9.3). Client will tell Rupert promptly of any warning or restriction it receives from its provider.

**6. Postal address.** Each campaign email carries an opt-out line and this postal address for Client: [CLIENT_POSTAL_ADDRESS]. Client confirms the address is valid and its own.

**7. Sending Plan.** Client confirms it understands and accepts how the campaign is sent:

- Emails are sent on Business Days only (Monday to Friday, excluding US federal holidays).
- For the first 10 Business Days: up to 15 emails sent per Business Day.
- After that: up to 30 emails sent per Business Day.
- A bounced email counts as sent.
- When an email bounces, Rupert may try to send to another contact at the same fund in its place, the same day (in addition to the limit) or later. Rupert does not guarantee a replacement.
- Each contact receives a first email and at most one follow-up, 5 Business Days later. Both count toward the daily limits.
- Rupert decides the order, timing and daily volume. The limits are maximums, not commitments.
- Client may not require faster sending, or the campaign compressed into a shorter period.
- Unused capacity does not carry over. Sending stops at the end of the last paid Service Month. A contact whose follow-up would fall after that date does not receive it.
- A pause requested by Client, or caused by a problem with the Approved Inbox, does not extend or credit the Service Month.

**8. Contact data and bounces.** Contact addresses come from Rupert's own database. Before an address is used, Rupert checks it by web search and, where that does not confirm it, with a third-party email verification service. No check is perfect and people change jobs and addresses, so some emails will bounce. Client accepts this, and Rupert does not commit to any bounce rate. A bounce is not a breach of the Service Order and gives no credit, extension or refund. Rupert monitors bounce rates. Rupert may slow or pause sending, including because of bounces, to protect the Approved Inbox and its domain (Service Order 4.4 and 4.6).

**9. Investor matching.** Rupert selects investors using criteria such as stage, sector, geography and competitors, applied to data that may be incomplete or out of date. Matching is a judgment made in good faith, not a guarantee of fit, and some recipients may turn out not to be relevant. Client has approved the list and accepts this; it is not a breach and gives no credit, refund or claim (Service Order 2.8).

**10. Illustrative plan.** At this pace, as an estimate and not a commitment, based on a 4-week month of 20 Business Days:

- Month 1 (includes warm-up): about 450 emails, reaching about 225 contacts
- Month 2: about 600 emails, about 500 contacts reached in total
- Month 3: about 600 emails, about 800 contacts reached in total

Client's approved list of [CONTACT_COUNT] contacts would take about [PLAN_MONTHS] months at this pace. This plan commits neither party beyond the Service Month Client has paid for.

**11. Month to month.** The Monthly Campaign Fee is [MONTHLY_FEE] per Service Month, paid in advance. The first Service Month begins on the Launch Date. The fee pays for a Service Month of campaign management, not for a number of emails or contacts. Client decides each month whether to continue, by paying the next invoice or giving notice under the Service Order.

**12. Fund names and contact details.** The names of the funds on the approved list are Client's to keep. The contact details of individuals at those funds are Rupert's property and are used only inside the campaign Rupert runs; Client will not extract or use them outside it. When an investor replies, that reply and that contact belong to Client. Client can see the people it emailed in the Approved Inbox, but will contact only those who replied. Any other use is Client's own responsibility, and Rupert has none (Service Order 8.7 and 9.2).

**13. Investor replies.** Each investor reply arrives in the Approved Inbox when the investor sends it, and Client may act on it at once. Rupert reviews each reply and releases it to the Rupert Client Portal with a Recommended Action; a Recommended Action is a suggestion, not a reply, and Rupert does not reply to investors. Rupert aims to release replies each Business Day, and releases the replies received by 12:00 pm Pacific Time on Friday no later than 5:00 pm Pacific Time that Friday. Client is notified by email when replies are released, and Rupert aims to send a weekly summary between Friday 5:00 pm and Monday 9:00 am Pacific Time. From the moment a reply arrives, Client owns the relationship with that investor, starting with replying. A substantive reply stops further emails to every other contact at that fund (Service Order 2.3 and 2.4).

**14. Release.** To the fullest extent the law allows, Client releases Rupert from all claims arising from the content Client approved, the investors on the approved list, Client's offering, the use of the Approved Inbox, actions by email providers, and investor responses or the lack of them. Any other claim remains subject to Sections 9.3 and 9.4 of the Service Order.

**15. Authority and record.** The person confirming represents that they are authorized to confirm this Launch Confirmation on Client's behalf and to bind Client to it. The Rupert Client Portal records who confirmed it, when, and from where, together with the text confirmed and its version; that record is evidence of Client's confirmation.

**16. Launch.** The campaign launches after Client confirms this Launch Confirmation and pays the first Monthly Campaign Fee invoice.

**17. Part of the Service Order.** This Launch Confirmation is part of the Service Order. Rupert issues it through the Rupert Client Portal, which is Rupert's signature to it.

**18. Current terms.** [Include only for a Client who signed an earlier Service Order version.] Service Order version [SERVICE_ORDER_VERSION], available in the Rupert Client Portal, replaces the Service Order Client signed on [SERVICE_ORDER_SIGNED_DATE]. The Setup Fee and Monthly Campaign Fee stay as Client signed them. The NDA between the parties is unchanged.
`;
