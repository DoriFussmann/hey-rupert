// One Instantly campaign per copy group (Competitor Investors, Look-alike Investors, Market Fit).
// Pure module: the group's sequence as Instantly reads it, and one contact as a lead of it.
//
// The sequence holds the group's real text, so it reads and previews in Instantly; only the
// personal details are variables: {{firstName}}, {{companyName}} (the fund) and the group's hook
// ({{backed_company}} or {{focus}}), set on each lead. The first email ends with the opt-out line
// and the client's postal address, the same for everyone.

import { renderSourceContact } from "./campaign.ts";
import { BUCKET_LABEL, HOOK_FIELD, type SourceBucket, type SourceGroupCopy } from "./source-copy.ts";
import { optOutFor } from "./copy.ts";
import type { CopyEmail } from "../setup.ts";
import { toInstantlySequenceHtml } from "./live.ts";
import { withFooterHtml } from "./email-html.ts";

/** Rupert's merge fields → Instantly's variables. */
const INSTANTLY_FIELD: Record<string, string> = {
  first_name: "firstName",
  fund_name: "companyName",
  backed_company: "backed_company",
  focus: "focus",
};

/** A copy text with Rupert's merge fields written as Instantly variables. Unknown fields stay as they are. */
export function toInstantlyVariables(text: string) {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, field: string) => (INSTANTLY_FIELD[field] ? `{{${INSTANTLY_FIELD[field]}}}` : match));
}

/** The group's emails that have a body, in order (an empty follow-up is not sent). */
export function groupEmails(group: Pick<SourceGroupCopy, "emails">): CopyEmail[] {
  return group.emails.filter((email) => email.body.trim());
}

/** The group's sequence steps for Instantly: its real text, the footer (when given) under every email. */
export function groupSequenceSteps(
  group: Pick<SourceGroupCopy, "emails">,
  options: { optOutLine: string; postalAddress: string; delays: number[]; delayUnit: "days" | "minutes" },
) {
  const emails = groupEmails(group);
  return emails.map((email, i) => {
    const footer = [optOutFor(i, options.optOutLine).trim(), options.postalAddress.trim()].filter(Boolean).join("\n");
    // Copy written in the formatted editor goes as it is; plain-text copy as a <div> per line, as before.
    const html = email.html
      ? toInstantlyVariables(withFooterHtml(email.html, footer))
      : toInstantlySequenceHtml(toInstantlyVariables(footer ? `${email.body.trimEnd()}\n\n${footer}` : email.body));
    return {
      type: "email",
      delay: i < emails.length - 1 ? options.delays[i] ?? 7 : 0,
      delay_unit: options.delayUnit,
      variants: [{ subject: i === 0 ? toInstantlyVariables(email.subject.trim()) : "", body: html }],
    };
  });
}

export function groupCampaignName(company: string, bucket: SourceBucket, test = false) {
  return `${test ? "TEST · " : ""}${company} · ${BUCKET_LABEL[bucket]}`.slice(0, 200);
}

export type GroupLeadMessage = {
  person: { email: string; name: string; first_name: string; title?: string };
  fund_name: string;
  emails: CopyEmail[];
  bucket: string | null;
  hook: string | null;
};

/** One contact as a lead of its group's campaign: the personal details only. */
export function groupLeadFor(message: GroupLeadMessage, bucket: SourceBucket, overrideEmail?: string) {
  const vars: Record<string, string> = {};
  if (message.hook) vars[HOOK_FIELD[bucket]] = message.hook;
  return {
    email: overrideEmail ?? message.person.email.trim(),
    first_name: message.person.first_name || null,
    last_name: message.person.name.replace(/^(?:mr|mrs|ms|dr|prof)\.?\s+/i, "").replace(message.person.first_name, "").trim() || null,
    company_name: message.fund_name,
    job_title: message.person.title || null,
    custom_variables: vars,
  };
}

const norm = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Whether Instantly's version of a contact's emails (the group's text with their details) is
 * exactly what Rupert built and the client approved for them. A contact whose emails were changed
 * on their own doesn't match: it isn't sent through the group campaign.
 */
export function matchesGroup(message: GroupLeadMessage, group: Pick<SourceGroupCopy, "emails">, bucket: SourceBucket) {
  if (!message.person.first_name.trim()) return false;
  const rendered = renderSourceContact(group, { name: message.fund_name, bucket, hook: message.hook ?? "" }, message.person.first_name);
  if (rendered.missing.length) return false;
  const mine = message.emails.filter((e) => e.body.trim());
  if (mine.length !== rendered.emails.length) return false;
  return rendered.emails.every((e, i) => norm(e.subject) === norm(mine[i].subject) && norm(e.body) === norm(mine[i].body));
}
