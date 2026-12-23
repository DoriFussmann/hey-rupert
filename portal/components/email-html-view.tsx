import { fillEmailHtml, withFooterHtml } from "@/lib/outreach/email-html";

/**
 * A formatted email body (CopyEmail.html, the canonical form) as it is sent: lists, bold and spacing
 * as a mail client shows them. `values`: the fields filled in (a preview), a missing one named by
 * `missing`; without `values` each {{field}} is shown in colour. `footer`: lines added under the body.
 * The HTML comes only from email-html.ts (escaped text, a fixed set of tags, no attribute but a link's href).
 */
export function EmailHtmlView({
  html,
  values,
  missing,
  footer = "",
  className = "",
}: {
  html: string;
  values?: Record<string, string | null | undefined>;
  missing?: (field: string) => string;
  footer?: string;
  className?: string;
}) {
  const whole = withFooterHtml(html, footer);
  const shown = values ? fillEmailHtml(whole, values, { mark: true, missing }) : whole.replace(/\{\{\s*[^{}<>]*?\s*\}\}/g, (field) => `<mark>${field}</mark>`);
  return <div className={`email-html ${className}`} dangerouslySetInnerHTML={{ __html: shown }} />;
}
