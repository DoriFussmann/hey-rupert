import { ENGAGEMENT_STAGES, type AcknowledgementType } from "@/lib/types";

// Built once: building a formatter costs far more than using it, and tables call these per row.
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const dateTimeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

export function formatDate(value: string) {
  return dateFormat.format(new Date(value));
}

export function formatDateTime(value: string) {
  return dateTimeFormat.format(new Date(value));
}

export function formatDateAtTime(value: string) {
  const date = new Date(value);
  return `${dateFormat.format(date)} at ${timeFormat.format(date)}`;
}

export function statusLabel(status: string) {
  const stage = ENGAGEMENT_STAGES.find((item) => item.value === status);
  if (stage) return stage.label;
  return status.replaceAll("_", " ");
}

export function notificationLabel(type: string) {
  if (type === "sow_confirmed" || type === "scope_acknowledged") {
    return "Confirmed Statement of Work";
  }
  if (type === "service_order_agreed") return "Signed Service Order";
  if (type === "send_days_changed") return "Send Days Changed";
  if (type === "nda_signed") return "Signed NDA";
  if (type === "password_set") return "Set Portal Password";
  if (type === "viewer_password_set") return "Viewer Set Portal Password";
  if (type === "viewer_commented") return "Viewer Left a Comment";
  if (type === "kickoff_ready") return "Ready for Kick-off";
  if (type === "setup_fee_paid") return "Paid Setup Fee";
  if (type === "intake_completed") return "Completed Client Intake";
  if (type === "materials_submitted") return "Submitted Company Materials";
  if (type === "materials_added") return "Added Company Files";
  if (type === "intake_updated") return "Added to Intake";
  if (type === "framing_question") return "Question on Narrative";
  if (type === "investor_list_question") return "Question on Investor List";
  if (type === "email_copy_question") return "Question on Email Copy";
  if (type === "feedback_viewed") return "Opened Analysis & Feedback";
  if (type === "narrative_viewed") return "Opened Outreach Narrative";
  if (type === "deck_review_confirmed") return "Confirmed Analysis & Feedback";
  if (type === "framing_confirmed") return "Confirmed Outreach Narrative";
  if (type === "framing_changes_requested") return "Requested Narrative Changes";
  if (type === "investor_list_confirmed") return "Confirmed Investor List";
  if (type === "investor_list_changes_requested") {
    return "Requested List Changes";
  }
  if (type === "email_copy_confirmed") return "Confirmed Email Copy";
  if (type === "inbox_connected") return "Connected the Sending Inbox";
  if (type === "warmup_on") return "Switched Inbox Warm-up On";
  if (type === "warmup_off") return "Switched Inbox Warm-up Off";
  if (type === "monthly_invoice_paid") return "Paid the First Monthly Invoice";
  if (type === "went_live") return "Went Live";
  if (type === "campaign_stopped") return "Stopped the Campaign";
  if (type === "inbox_disconnected") return "Sending Inbox Disconnected";
  if (type === "launch_requested") return "Approved the Launch";
  if (type === "email_copy_changes_requested") return "Requested Email Changes";
  if (type === "client_stalled") return "Stalled: No Response After Reminders";
  if (type === "nudge_ready") return "Nudge Ready to Send";
  if (type === "founder_answered") return "Answered Rupert's Questions";
  if (type === "linkedin_needed") return "Upload the Founder's LinkedIn PDF";
  if (type === "sub_sector_unmatched") return "Sub-sector Not in the Taxonomy";
  if (type === "email_bounced") return "Email to the Client Bounced";
  if (type === "desk_item") return "New on the Desk";
  if (type === "desk_reply") return "Replied on the Desk";
  if (type === "desk_closed") return "Closed a Desk Item";
  return statusLabel(type);
}

export function notificationAction(type: string) {
  if (type === "sow_confirmed" || type === "scope_acknowledged") {
    return "confirmed the Statement of Work";
  }
  if (type === "service_order_agreed") return "signed the Service Order";
  if (type === "nda_signed") return "signed the NDA";
  if (type === "password_set") return "set their portal password";
  if (type === "viewer_password_set") {
    return "has a viewer who set their portal password";
  }
  if (type === "viewer_commented") return "has a viewer who left a comment";
  if (type === "kickoff_ready") return "is ready for kick-off: issue the NDA";
  if (type === "setup_fee_paid") return "paid the Setup Fee";
  if (type === "intake_completed") return "completed the Client Intake";
  if (type === "materials_submitted") return "submitted their company materials";
  if (type === "materials_added") return "added files to their company materials";
  if (type === "intake_updated") return "added to their intake after finishing it";
  if (type === "framing_question") return "asked a question on the outreach narrative";
  if (type === "investor_list_question") return "asked a question on the investor list";
  if (type === "email_copy_question") return "asked a question on the email copy";
  if (type === "feedback_viewed") return "opened your Analysis & Feedback";
  if (type === "narrative_viewed") return "opened your outreach narrative";
  if (type === "deck_review_confirmed") return "confirmed the Analysis & Feedback";
  if (type === "framing_confirmed") return "confirmed the outreach narrative";
  if (type === "framing_changes_requested") {
    return "asked for changes to the outreach narrative";
  }
  if (type === "investor_list_confirmed") return "confirmed the investor list";
  if (type === "investor_list_changes_requested") {
    return "asked for changes to the investor list";
  }
  if (type === "email_copy_confirmed") return "confirmed the email copy";
  if (type === "inbox_connected") return "connected their sending inbox";
  if (type === "warmup_on") return "switched inbox warm-up on";
  if (type === "warmup_off") return "switched inbox warm-up off";
  if (type === "monthly_invoice_paid") return "paid the first monthly invoice";
  if (type === "went_live") return "is live: the investor campaign is sending";
  if (type === "campaign_stopped") return "stopped their campaign: no emails are going out";
  if (type === "inbox_disconnected") return "has a disconnected sending inbox: nothing can be sent until they reconnect it";
  if (type === "launch_requested") return "approved the launch: click Go Live within 24 hours";
  if (type === "email_copy_changes_requested") {
    return "asked for changes to the email copy";
  }
  if (type === "client_stalled") {
    return "has not responded after reminders";
  }
  if (type === "linkedin_needed") {
    return "finished the intake: upload the founder's LinkedIn PDF in the Company Brief";
  }
  if (type === "sub_sector_unmatched") {
    return "found no sub-sector that fits in the intake: decide on one, or add it to the taxonomy";
  }
  if (type === "founder_answered") {
    return "answered Rupert's questions (see the Company Brief)";
  }
  if (type === "nudge_ready") {
    return "has a reminder ready to send under Notify & Nudge";
  }
  if (type === "email_bounced") {
    return "did not get an email: it bounced or was marked as spam";
  }
  if (type === "send_days_changed") return "had send days changed on the War Room's This Week tab";
  if (type === "desk_item") return "sent you something on the Desk";
  if (type === "desk_reply") return "replied on the Desk";
  if (type === "desk_closed") return "closed an item on the Desk";
  return notificationLabel(type).toLowerCase();
}

/** Best available person name for a raw `clients` row. */
export function clientDisplayName(row: Record<string, unknown>) {
  const text = (value: unknown) => (value != null ? String(value).trim() : "");
  const fullName = [text(row.first_name), text(row.last_name)]
    .filter(Boolean)
    .join(" ");

  return (
    fullName ||
    text(row.founder_name) ||
    text(row.company_name) ||
    text(row.email) ||
    "Unknown client"
  );
}

/** "Maya Chen · Lena Health", or just the name when they match. */
export function personWithCompany(name: string, company: string) {
  return company && company !== name ? `${name} · ${company}` : name;
}

export function acknowledgementLabel(type: AcknowledgementType) {
  const labels: Record<AcknowledgementType, string> = {
    scope_of_work: "Statement of Work",
    service_order: "Service Order",
    deck: "Pitch Deck Review",
    abstract: "Business Brief",
    messaging: "Outreach Messaging",
    investor_list: "Target List",
  };

  return labels[type];
}
