// Email catalog: every email the portal sends, its default wording, the
// fill-ins it accepts, and the reminder schedule per waiting step. Pure
// module: safe on the server and in the browser. Admin edits are stored in
// `email_settings` and merged over these defaults (lib/email-settings.ts).


// ---------------------------------------------------------------------------
// Fill-ins

export type EmailToken =
  | "greeting"
  | "first_name"
  | "company"
  | "portal_link"
  | "note"
  | "updated_line"
  | "signature"
  | "client"
  | "next_step"
  | "youre_up"
  | "details"
  | "client_link"
  | "task_summary"
  | "task_links"
  | "closing"
  | "setup_link"
  | "link_expires"
  | "login_email"
  | "portal_host"
  | "team_note"
  | "question"
  | "answer"
  | "invoice_link"
  | "launch_call"
  | "setup_fee"
  | "reply_intro"
  | "reply_list"
  | "other_line"
  | "soft_launch_intro"
  | "soft_launch_sent"
  | "soft_launch_tested"
  | "soft_launch_response"
  | "soft_launch_next";

/**
 * The 30-minute pre-launch call, offered under the Email Copy email. The
 * booking link is NEXT_PUBLIC_LAUNCH_CALL_URL (a 30-minute Cal.com event).
 */
export const LAUNCH_CALL_URL = process.env.NEXT_PUBLIC_LAUNCH_CALL_URL || "https://cal.com/team-rupert-2zxrkh/30min";

export function launchCallText(url: string = LAUNCH_CALL_URL) {
  // One paragraph, the call named once, the link once: the portal already has "Book a call" in the left panel.
  return `Once you've confirmed the emails, let's take 30 minutes before anything goes out, to walk through the launch plan: who gets emailed first and when, the pace (the Soft Launch: up to 15 emails a day from your inbox for the first 10 business days, then up to 30 once Rupert has reviewed it), how the follow-ups work, how replies reach you through Rupert, and what we'll need from you once investors start answering. Pick a time here: ${url}`;
}

export const TOKEN_HELP: Record<EmailToken, string> = {
  greeting: '"Hi Maya," (or "Hi," when there is no first name)',
  first_name: "Client's first name",
  company: "Company name",
  portal_link: "Link to the right page in the client's portal",
  note: 'Your note, as "A note from Rupert: …" (blank when there is none)',
  updated_line:
    '" This is an updated version based on your feedback." on revised versions, otherwise blank',
  signature: "Your sign-off (edited once, at the top of this page)",
  client: '"Maya Chen · Acme Robotics"',
  next_step: '"You\'re up: …" when it is your turn, otherwise "Next: …"',
  youre_up: '" — you\'re up" when it is your turn, otherwise blank',
  details: "Extra details about the event (blank when there are none)",
  client_link: "Link to the client in the admin",
  reply_intro: '"One investor replied, and Rupert has reviewed it:" (or the number, when more replied)',
  reply_list: 'One line per reply: "- Chris Saum, Active Capital (Pass)"',
  other_line: '"Also 2 other replies (automatic replies, opt-outs), under Other Replies." (blank when there are none)',
  soft_launch_intro: '"Your Soft Launch is complete. For the first 10 sending days we sent…"',
  soft_launch_sent: "What we sent: emails sent of planned, investors who got a first email, follow-ups (one line each)",
  soft_launch_tested: "What we tested: inbox and domain, delivery with bounces and Swaps, landing in the inbox (shown once an investor replied), sending 15 a day, copy as approved",
  soft_launch_response: "Early response: opens and investors who opened again; replies, interested, questions, meetings (with % of delivered); passes in a sentence; why it is too early to judge the copy",
  soft_launch_next: "What happens next: the Live date at 30 a day, or continuing at 15 for now with your note",
  task_summary:
    '"sign your NDA", or "complete 2 waiting steps" when several are waiting',
  task_links:
    '"Open your portal: …", or one line per step with its link when several are waiting',
  closing:
    "\"Questions? Just reply to this email.\" — on the last reminder: an offer to reply or book a call",
  setup_link: "The client's one-time set-password link",
  link_expires: 'When the set-password link stops working, e.g. "Nov 6, 2026"',
  login_email: "The email address the client logs in with",
  portal_host: 'Where the client logs in later, e.g. "heyrupert.com"',
  team_note:
    "Who else has access, when you added more than one person: the signer is told who can view, each viewer is told who confirms (blank for one person)",
  question: "The client's question, as they wrote it",
  answer: "Your answer, as you wrote it",
  invoice_link: "The Stripe link to the client's first monthly invoice",
  setup_fee: "The Setup Fee stated in the client's Service Order, e.g. $200",
  launch_call: "The offer of a 30-minute pre-launch call, with the booking link",
};

/** Example values for previews and test emails. */
export const SAMPLE_VALUES: Record<EmailToken, string> = {
  greeting: "Hi Maya,",
  first_name: "Maya",
  company: "Acme Robotics",
  portal_link: "",
  note: "A note from Rupert:\nThis is where your note to the client appears.",
  updated_line: "",
  signature: "",
  client: "Maya Chen · Acme Robotics",
  next_step: "You're up: Issue NDA.",
  youre_up: " — you're up",
  details: "Extra details about the event appear here.",
  client_link: "",
  task_summary: "sign your NDA",
  task_links: "",
  closing: "Questions? Just reply to this email.",
  setup_link: "https://heyrupert.com/auth/setup?token=sample",
  link_expires: "Nov 6, 2026",
  login_email: "maya@acme.com",
  portal_host: "heyrupert.com",
  team_note: "",
  question: "Could we leave out funds that backed our main competitor?",
  answer: "Yes. I've marked them, and they won't be contacted.",
  invoice_link: "https://invoice.stripe.com/i/sample",
  setup_fee: "$250",
  launch_call: launchCallText(),
  reply_intro: "Two investors replied, and Rupert has reviewed them:",
  reply_list: "- Chris Saum, Active Capital (Pass)\n- Dana Lee, Northgate Ventures (Interested)",
  other_line: "Also 1 other reply (an automatic reply), under Other Replies.",
  soft_launch_intro: "Your Soft Launch is complete. For the first 10 sending days we sent from your inbox at up to 15 emails a day, to check that everything works before sending more.",
  soft_launch_sent: "- 148 emails sent of the 150 planned\n- 112 investors received a first email\n- 36 follow-ups",
  soft_launch_tested:
    "- Your inbox and domain: connected and sending normally.\n- Delivery: 146 of 148 delivered (98.6%). 2 bounces: 2 Swapped with another partner at the same fund.\n- Landing in the inbox: confirmed: 4 investors replied, so the emails are reaching the inbox they read, not spam.\n- Sending at 15 a day: 10 of 10 sending days reached 15.\n- Your emails: sent as you approved them.",
  soft_launch_response:
    "- 90 emails opened (61.6% of delivered); 12 investors came back and opened again later, a good sign of real interest.\n- 4 replies (2.7% of delivered): 1 interested (0.7% of delivered), 1 question.\n- 2 investors passed or said not now. That is a normal part of outreach, and each one closes the loop with that fund.\n- 148 emails are too few to judge the copy. The picture becomes clearer over the coming weeks.",
  soft_launch_next: "From Mon, Dec 21 we send at the full pace of up to 30 emails a day, follow-ups included. Replies keep reaching your Investor Inbox after Rupert has reviewed them.",
};

const TOKEN_PATTERN = /\{([a-z_]+)\}/g;

/** Fills `{token}` placeholders. Unknown placeholders are left as typed. */
export function fillTokens(
  template: string,
  values: Partial<Record<EmailToken, string>>,
) {
  return template.replace(TOKEN_PATTERN, (match, name: string) => {
    const value = values[name as EmailToken];
    return value !== undefined ? value : match;
  });
}

/** Collapses the blank lines left by empty fill-ins. */
export function tidyBody(text: string) {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function tidySubject(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

export function renderEmail(
  template: { subject: string; body: string },
  values: Partial<Record<EmailToken, string>>,
) {
  return {
    subject: tidySubject(fillTokens(template.subject, values)),
    body: tidyBody(fillTokens(template.body, values)),
  };
}

/** Placeholders in the text that this email does not support. */
export function unknownTokens(text: string, allowed: readonly EmailToken[]) {
  const found = new Set<string>();
  text.replace(TOKEN_PATTERN, (match, name: string) => {
    if (!allowed.includes(name as EmailToken)) found.add(match);
    return match;
  });
  return Array.from(found);
}

// ---------------------------------------------------------------------------
// Catalog

export type ClientTurn =
  | "statement_of_work_ready"
  | "service_order_ready"
  | "nda_ready"
  | "materials_reopened"
  | "framing_ready"
  | "investor_list_ready"
  | "email_copy_ready"
  | "go_live_ready"
  | "campaign_live"
  | "inbox_disconnected";

export type AdminEmailType =
  | "framing_question"
  | "investor_list_question"
  | "email_copy_question"
  | "sow_confirmed"
  | "service_order_agreed"
  | "setup_fee_paid"
  | "password_set"
  | "viewer_password_set"
  | "viewer_commented"
  | "nda_signed"
  | "intake_completed"
  | "materials_submitted"
  | "materials_added"
  | "intake_updated"
  | "narrative_viewed"
  | "framing_confirmed"
  | "framing_changes_requested"
  | "investor_list_confirmed"
  | "investor_list_changes_requested"
  | "email_copy_confirmed"
  | "email_copy_changes_requested"
  | "inbox_connected"
  | "monthly_invoice_paid"
  | "launch_requested"
  | "went_live"
  | "inbox_disconnected"
  | "campaign_stopped"
  | "client_stalled";

export type EmailTemplateKey =
  | `client:${ClientTurn}`
  | `admin:${AdminEmailType}`
  | "reminder"
  | typeof WELCOME_EMAIL_KEY
  | typeof VIEWER_WELCOME_KEY
  | typeof QUESTION_ANSWERED_KEY
  | typeof INVESTOR_REPLIES_KEY
  | typeof SOFT_LAUNCH_SUMMARY_KEY;

export type EmailTemplateGroup = "client" | "admin" | "reminder";

export type EmailTemplateDefinition = {
  key: EmailTemplateKey;
  group: EmailTemplateGroup;
  title: string;
  /** When it is sent. */
  trigger: string;
  subject: string;
  body: string;
  tokens: readonly EmailToken[];
  /** Portal page the email links to (client emails). */
  path?: string;
  /** False when the email cannot be switched off here (reminders have
   * per-step switches instead). */
  switchable: boolean;
  /** Whether the email is on before the admin changes it (default: on). */
  defaultEnabled?: boolean;
};

export const CLIENT_TOKENS_LIST: readonly EmailToken[] = [
  "greeting",
  "first_name",
  "company",
  "portal_link",
  "note",
  "updated_line",
  "signature",
  "setup_fee",
];

export const ADMIN_TOKENS_LIST: readonly EmailToken[] = [
  "client",
  "company",
  "next_step",
  "youre_up",
  "details",
  "client_link",
];

export const REMINDER_TOKENS_LIST: readonly EmailToken[] = [
  "greeting",
  "first_name",
  "company",
  "task_summary",
  "task_links",
  "closing",
  "signature",
];

export const DEFAULT_SIGNATURE = "Dori\nHey Rupert";

export const WELCOME_EMAIL_KEY = "welcome";

/** The viewer's welcome email: one person, so no {team_note}. */
export const VIEWER_WELCOME_TOKENS_LIST: readonly EmailToken[] = [
  "greeting",
  "first_name",
  "company",
  "setup_link",
  "link_expires",
  "login_email",
  "portal_host",
  "signature",
];

export const WELCOME_TOKENS_LIST: readonly EmailToken[] = [...VIEWER_WELCOME_TOKENS_LIST, "team_note"];

/**
 * The welcome email for a new client, with the set-password details filled
 * in. Rupert sends it from the admin (Send to client) or copies it.
 */
export const QUESTION_ANSWERED_KEY = "client:question_answered";

export const INVESTOR_REPLIES_KEY = "client:investor_replies";

/** The client's email about replies Rupert passed to their Investor Inbox (lib/outreach/reply-notify-server.ts). */
const INVESTOR_REPLIES_TEMPLATE: EmailTemplateDefinition = {
  key: INVESTOR_REPLIES_KEY,
  group: "client",
  title: "New in Your Investor Inbox",
  trigger:
    "Once a day at 5pm Pacific, to each client with replies you passed to their Investor Inbox since the last one, with a note on their Desk. Replies still waiting for you don't hold it; they go in the next day's. Nothing is sent for a day with only Other Replies. Off until you switch it on.",
  subject: "Investor replies in your portal",
  body: [
    "{greeting}",
    "{reply_intro}",
    "{reply_list}",
    "Each one has Rupert's recommendation, a suggested answer, and a short brief on the fund and the person. The replies are in your email too: answer there, in the same thread. From here on the conversation is yours.",
    "{other_line}",
    "Open your Investor Inbox: {portal_link}",
    "{signature}",
  ].join("\n\n"),
  tokens: ["greeting", "first_name", "company", "reply_intro", "reply_list", "other_line", "portal_link", "signature"],
  path: "/portal/live-campaign?view=inbox",
  switchable: true,
  defaultEnabled: false,
};

export const SOFT_LAUNCH_SUMMARY_KEY = "client:soft_launch_summary";

/**
 * The client's email at the end of the Soft Launch (lib/outreach/soft-launch-server.ts). Two variants,
 * chosen at send time by whether Go Live is approved: Live at 30 a day, or continuing at 15 with
 * Rupert's note. Both are in {soft_launch_next}.
 */
const SOFT_LAUNCH_SUMMARY_TEMPLATE: EmailTemplateDefinition = {
  key: SOFT_LAUNCH_SUMMARY_KEY,
  group: "client",
  title: "Soft Launch Summary",
  trigger:
    "Once per client, after the sending of their 10th Send Day is done, only if you approved the client summary by then (War Room → Soft Launch); if you approve it later, at approval. Never without your approval. Respects the client's paused emails. Off until you switch it on.",
  subject: "Your Soft Launch is complete",
  body: [
    "{greeting}",
    "{soft_launch_intro}",
    "What we sent\n{soft_launch_sent}",
    "What we tested\n{soft_launch_tested}",
    "Early response\n{soft_launch_response}",
    "What happens next\n{soft_launch_next}",
    "[See your Soft Launch Summary] → {portal_link}",
    "{signature}",
  ].join("\n\n"),
  tokens: ["greeting", "first_name", "company", "soft_launch_intro", "soft_launch_sent", "soft_launch_tested", "soft_launch_response", "soft_launch_next", "portal_link", "signature"],
  path: "/portal/live-campaign/soft-launch",
  switchable: true,
  defaultEnabled: false,
};

/** Sent when Rupert answers a question the client asked on a review step. */
const QUESTION_ANSWERED_TEMPLATE: EmailTemplateDefinition = {
  key: QUESTION_ANSWERED_KEY,
  group: "client",
  title: "Answer to Your Question",
  trigger:
    "When you answer a client's question on the Outreach Narrative, Investor List or Email Copy. It goes even when automatic emails are paused, because you send it yourself.",
  subject: "Rupert answered your question",
  body: [
    "{greeting}",
    "You asked:\n{question}",
    "Rupert's answer:\n{answer}",
    "You can confirm whenever you're ready, or ask another question: {portal_link}",
    "{signature}",
  ].join("\n\n"),
  tokens: ["greeting", "first_name", "company", "question", "answer", "portal_link", "signature"],
  switchable: false,
};

const WELCOME_TEMPLATE: EmailTemplateDefinition = {
  key: WELCOME_EMAIL_KEY,
  group: "client",
  title: "Welcome Email (New Client)",
  trigger:
    "Drafted when you add a client, and again from Welcome Email on the client page. Edit it there, then Send (from the portal's address; delivery, opens and clicks show in the client's email history and in the person's details under Prospects) or copy it and send it yourself. When you add more than one person, each gets it with their own name, link and login, and {team_note} says who can confirm.",
  subject: "Your Rupert Portal & Statement of Work",
  body: [
    "{greeting}",
    "Thank you for the call today.",
    "I want to share two things with you:",
    "The Statement of Work: a summary of what we discussed about how Rupert works, including the stages and the commercial terms.",
    "Your Portal login: the Statement of Work is there for you to review. There is also a section called See How It Works, where you can go through the matching, the competitive landscape analysis, the analytics and the other main parts of the portal, shown with sample data. They fill with your own data once we go live.",
    "If everything looks good in the Statement of Work, click to confirm. This is not a commitment of any sort: it makes sure we are aligned on terms, for if and when we proceed. If you have any questions, or would like to discuss anything in it, just let me know.",
    "{team_note}",
    "Once the Statement of Work is confirmed, I'll issue the Service Order and send the next step.",
    "You can also see the overall onboarding process in the portal, so you'll know what comes next. The other sections of the portal become active as we move through setup and launch the campaign.",
    "Your portal link is below.",
    "///\nYour Rupert Portal",
    "Set your password here (link valid until {link_expires}):\n{setup_link}",
    "You'll be taken straight into your portal. After that, log in any time at {portal_host} (Login, top-right corner) with {login_email} and the password you chose.",
    "Once logged in, you'll see your Statement of Work and onboarding steps.\n///",
    "Thanks again, {first_name}.",
    "I'm looking forward to working together. Please reach out with any questions as you review everything.",
    "Dori",
  ].join("\n\n"),
  tokens: WELCOME_TOKENS_LIST,
  switchable: false,
};

export const VIEWER_WELCOME_KEY = "viewer_welcome";

/**
 * Sent from the client page (Viewers → Send Welcome Email) to someone the
 * client asked to be given view-only access to their portal.
 */
const VIEWER_WELCOME_TEMPLATE: EmailTemplateDefinition = {
  key: VIEWER_WELCOME_KEY,
  group: "client",
  title: "Welcome Email (Viewer)",
  trigger:
    "When you click Send Welcome Email for a viewer on the client page (Client details & account → Viewers). {first_name} and {login_email} are the viewer's; {company} is the client. It goes even when automatic emails are paused, because you send it yourself.",
  subject: "You've been added to {company}'s Rupert portal",
  body: [
    "{greeting}",
    "{company} asked me to give you access to their Rupert Client Portal, so you can follow their fundraising outreach alongside them.",
    "Your access is view-only: you'll see everything {company} sees and can leave comments, but you won't be able to edit or confirm anything.",
    "Set your password here (link valid until {link_expires}):\n{setup_link}",
    "You'll be taken straight into the portal. After that, log in any time at {portal_host} (Login, top-right corner) with {login_email} and the password you chose.",
    "If anything doesn't work, just reply to this email.",
    "{signature}",
  ].join("\n\n"),
  tokens: VIEWER_WELCOME_TOKENS_LIST,
  switchable: false,
};

function clientBody(prepared: string, task: string) {
  return [
    "{greeting}",
    `${prepared}{updated_line}`,
    "{note}",
    task,
    "Open your portal: {portal_link}",
    "{signature}",
  ].join("\n\n");
}

function clientTemplate(
  turn: ClientTurn,
  title: string,
  trigger: string,
  path: string,
  subject: string,
  prepared: string,
  task: string,
): EmailTemplateDefinition {
  return {
    key: `client:${turn}`,
    group: "client",
    title,
    trigger,
    subject,
    body: clientBody(prepared, task),
    tokens: CLIENT_TOKENS_LIST,
    path,
    switchable: true,
  };
}

const CLIENT_TEMPLATES: EmailTemplateDefinition[] = [
  clientTemplate(
    "statement_of_work_ready",
    "Statement of Work ready",
    "When you push a revised Statement of Work. The first one goes out with your welcome email.",
    "/portal/statement-of-work",
    "Your Statement of Work is ready — you're up",
    "Rupert has prepared your Statement of Work.",
    "You're up: review it and confirm in your portal.",
  ),
  clientTemplate(
    "service_order_ready",
    "Service Order & Setup Fee ready",
    "When you push a Service Order and Setup Fee invoice.",
    "/portal/service-order",
    "Your Service Order and Setup Fee invoice are ready — you're up",
    "Rupert has prepared your Service Order and the {setup_fee} Setup Fee invoice.",
    "You're up: sign the Service Order and pay the Setup Fee in your portal, in either order. Once both are done, we kick off.",
  ),
  clientTemplate(
    "nda_ready",
    "NDA ready",
    "When you push an NDA.",
    "/portal/nda",
    "Your NDA is ready — you're up",
    "Rupert has prepared your Non-Disclosure Agreement.",
    "You're up: review and sign it in your portal. It protects everything you share with us from here on.",
  ),
  clientTemplate(
    "materials_reopened",
    "More materials needed",
    "When you send the company materials back to the client.",
    "/portal/materials",
    "Rupert needs a little more from you — you're up",
    "Rupert has reviewed your company materials and needs a few more things.",
    "You're up: add what's missing and submit again in your portal.",
  ),
  clientTemplate(
    "framing_ready",
    "Outreach narrative ready",
    "Fills Draft Email under Outreach Narrative when Claude is not set up. You review and edit it, then it goes with Push to Client Portal & Send.",
    "/portal/setup/framing",
    "Your outreach narrative is ready — you're up",
    "Rupert has written the outreach narrative for your investor campaign: the story, the key messages and how we'll approach investors. His feedback on your materials is there too, for you to read; there's nothing to confirm on it.",
    "You're up: review the narrative in your portal, then confirm or tell us what to change.",
  ),
  clientTemplate(
    "investor_list_ready",
    "Investor list ready",
    "Fills Draft Email under Investor Matching when Claude is not set up. You review and edit it, then it goes with Push to Client Portal & Send.",
    "/portal/setup/investor-list",
    "Your matched investor list is ready — you're up",
    "Rupert has matched investors for your raise, grouped by fit tier.",
    "You're up: review the list in your portal. Add a note on any fund, ask questions, or confirm.",
  ),
  {
    key: "client:email_copy_ready",
    group: "client",
    title: "Outreach Emails Ready",
    trigger:
      "Fills Draft Email under Email Copy when Claude is not set up. You review and edit it, then it goes with Push to Client Portal & Send. When Claude drafts it, the 30-minute call offer is added the same way.",
    subject: "Your outreach emails are ready — you're up",
    body: [
      "{greeting}",
      "Rupert has written the outreach emails for each investor tier.{updated_line}",
      "{note}",
      "You're up: review them in your portal, then confirm or tell us what to change.",
      "Open your portal: {portal_link}",
      "{launch_call}",
      "{signature}",
    ].join("\n\n"),
    tokens: [...CLIENT_TOKENS_LIST, "launch_call"],
    path: "/portal/setup/email-copy",
    switchable: true,
  },
  {
    key: "client:go_live_ready",
    group: "client",
    title: "Ready to Go Live",
    trigger:
      "Fills the email under Go Live when you send the launch package with the invoice link. You review and edit it, then it goes with Send launch package.",
    subject: "Your investor campaign is ready — you're up",
    body: [
      "{greeting}",
      "Your investor campaign is built and ready to go.{updated_line}",
      "{note}",
      "Three last steps in your portal:\n1. Connect the inbox you use with investors (you sign in with Google or Microsoft).\n2. Pay the first monthly invoice: {invoice_link}\n3. Send yourself a test if you like, then approve the launch. Rupert starts sending within 24 hours and tells you when you're live.",
      "Open your portal: {portal_link}",
      "{signature}",
    ].join("\n\n"),
    tokens: [...CLIENT_TOKENS_LIST, "invoice_link"],
    path: "/portal/setup/go-live",
    switchable: true,
  },
  clientTemplate(
    "campaign_live",
    "Campaign is live",
    "When you click Go Live after the client approved the launch.",
    "/portal/live-campaign",
    "Your investor campaign is live",
    "Your investor campaign is live. The first emails go out from your inbox in the next weekday window, 9am to 5pm Eastern.",
    "Nothing to do now. Replies that need you appear in your Investor Inbox, and you can follow progress in Campaign Analytics.",
  ),
  clientTemplate(
    "inbox_disconnected",
    "Inbox disconnected: reconnect",
    "When a check finds the client's sending inbox disconnected (the daily check, Check Again, Add leads or Activate). Sent once per outage.",
    "/portal/setup/go-live",
    "Your sending inbox needs reconnecting",
    "The inbox your investor emails are sent from is no longer connected, so no emails can go out from it until you reconnect it.",
    "This usually happens after a password change, when your Google or Microsoft admin changes which apps are allowed, or when the sign-in simply expires. Nothing is wrong with your campaign. Reconnecting takes about a minute: open your Go Live page and sign in to the inbox again.",
  ),
];

function adminTemplate(
  type: AdminEmailType,
  title: string,
  action: string,
): EmailTemplateDefinition {
  return {
    key: `admin:${type}`,
    group: "admin",
    title,
    trigger: `When a client ${action}.`,
    subject: `{client} ${action}{youre_up}`,
    body: [
      `{client} ${action}.`,
      "{next_step}",
      "{details}",
      "Open the client: {client_link}",
    ].join("\n\n"),
    tokens: ADMIN_TOKENS_LIST,
    switchable: true,
  };
}

const ADMIN_TEMPLATES: EmailTemplateDefinition[] = [
  adminTemplate("framing_question", "Question on the narrative", "asked a question on the outreach narrative"),
  adminTemplate("investor_list_question", "Question on the investor list", "asked a question on the investor list"),
  adminTemplate("email_copy_question", "Question on the email copy", "asked a question on the email copy"),
  adminTemplate("sow_confirmed", "Statement of Work confirmed", "confirmed the Statement of Work"),
  adminTemplate("service_order_agreed", "Service Order signed", "signed the Service Order"),
  adminTemplate("setup_fee_paid", "Setup Fee paid", "paid the Setup Fee"),
  adminTemplate("password_set", "Portal password set", "set their portal password"),
  adminTemplate("viewer_password_set", "Viewer's portal password set", "has a viewer who set their portal password"),
  adminTemplate("viewer_commented", "Viewer's comment", "has a viewer who left a comment"),
  adminTemplate("nda_signed", "NDA signed", "signed the NDA"),
  adminTemplate("intake_completed", "Intake completed", "completed the Client Intake"),
  adminTemplate("materials_submitted", "Materials submitted", "submitted their company materials"),
  {
    ...adminTemplate("materials_added", "Files added after the intake", "added files to their company materials"),
    trigger:
      "When a client adds files after their materials are submitted (in the intake chat or on Company Files). One email until you read the in-app alert; {details} lists the files.",
  },
  {
    ...adminTemplate("intake_updated", "Intake chat after completion", "added to their intake after finishing it"),
    trigger:
      "When a client chats in the intake after completing it. One email until you read the in-app alert; {details} quotes the message.",
  },
  {
    ...adminTemplate(
      "narrative_viewed",
      "Client opened the narrative",
      "opened your outreach narrative",
    ),
    trigger:
      "The first time a client opens the outreach narrative you sent (each version). You always get an in-app notification; this email is optional.",
    defaultEnabled: false,
  },
  adminTemplate(
    "framing_confirmed",
    "Outreach narrative confirmed",
    "confirmed the outreach narrative",
  ),
  adminTemplate(
    "framing_changes_requested",
    "Outreach narrative changes requested",
    "asked for changes to the outreach narrative",
  ),
  adminTemplate("investor_list_confirmed", "Investor list confirmed", "confirmed the investor list"),
  adminTemplate(
    "investor_list_changes_requested",
    "Investor list changes requested",
    "asked for changes to the investor list",
  ),
  adminTemplate("email_copy_confirmed", "Email copy confirmed", "confirmed the email copy"),
  adminTemplate(
    "email_copy_changes_requested",
    "Email copy changes requested",
    "asked for changes to the email copy",
  ),
  {
    ...adminTemplate("inbox_connected", "Go Live: sending inbox connected", "connected their sending inbox"),
    trigger: "When a client connects their sending inbox on their Go Live page. The email says which Go Live steps are still open.",
  },
  {
    ...adminTemplate("monthly_invoice_paid", "Go Live: first monthly invoice paid", "paid the first monthly invoice"),
    trigger: "When Stripe reports the client's first monthly invoice as paid. The email says which Go Live steps are still open.",
  },
  {
    ...adminTemplate("launch_requested", "Launch approved: Go Live within 24 hours", "approved the launch"),
    trigger: "When a client approves the launch on their Go Live page. They were told it goes live within 24 hours; you click Go Live.",
  },
  {
    ...adminTemplate("inbox_disconnected", "Client's sending inbox disconnected", "has a disconnected sending inbox"),
    trigger: "When a check finds a client's sending inbox disconnected in Instantly. Once per outage; the client is emailed at the same time.",
  },
  {
    ...adminTemplate("campaign_stopped", "Client stopped the campaign", "stopped their campaign"),
    trigger: "When a client presses Stop Campaign on their Live Campaign page. The email carries their reason. Only you can restart it.",
  },
  {
    ...adminTemplate("went_live", "Campaign is live", "is live"),
    trigger: "When you click Activate. The email says when the first emails go out.",
  },
  {
    ...adminTemplate(
      "client_stalled",
      "Client stalled",
      "has not responded after reminders",
    ),
    trigger:
      "When a client's reminders for a step run out (only for steps with \"Alert me\" on, under Reminders).",
  },
];

const REMINDER_TEMPLATE: EmailTemplateDefinition = {
  key: "reminder",
  group: "reminder",
  title: "Reminder Email",
  trigger:
    "Sent on the schedule below while a step waits on the client. Several waiting steps are combined into one email.",
  subject: "Reminder: {task_summary} — you're up",
  body: [
    "{greeting}",
    "A quick nudge. Rupert is waiting on you to {task_summary}.",
    "Each step takes a few minutes, and your campaign moves forward as soon as it is done.",
    "{task_links}",
    "{closing}",
    "{signature}",
  ].join("\n\n"),
  tokens: REMINDER_TOKENS_LIST,
  switchable: false,
};

export const EMAIL_TEMPLATES: EmailTemplateDefinition[] = [
  WELCOME_TEMPLATE,
  VIEWER_WELCOME_TEMPLATE,
  ...CLIENT_TEMPLATES,
  QUESTION_ANSWERED_TEMPLATE,
  INVESTOR_REPLIES_TEMPLATE,
  SOFT_LAUNCH_SUMMARY_TEMPLATE,
  ...ADMIN_TEMPLATES,
  REMINDER_TEMPLATE,
];

export function emailTemplate(key: string) {
  return EMAIL_TEMPLATES.find((template) => template.key === key) ?? null;
}

export function isEmailTemplateKey(value: unknown): value is EmailTemplateKey {
  return EMAIL_TEMPLATES.some((template) => template.key === value);
}

export function isAdminEmailType(value: string): value is AdminEmailType {
  return EMAIL_TEMPLATES.some((template) => template.key === `admin:${value}`);
}

/** Sample values for one template, with its own portal link. */
export function sampleValues(
  template: EmailTemplateDefinition,
  { portalUrl, signature }: { portalUrl: string; signature: string },
): Record<EmailToken, string> {
  const portalLink = `${portalUrl}${template.path ?? "/portal"}`;
  return {
    ...SAMPLE_VALUES,
    portal_link: portalLink,
    signature,
    client_link: `${portalUrl}/admin/clients/sample`,
    task_links: `Open your portal: ${portalUrl}/portal/nda`,
  };
}

/** Revised versions say "has been updated" instead of "is ready". */
export function updatedSubject(subject: string) {
  return subject
    .replace(" is ready", " has been updated")
    .replace(" are ready", " have been updated");
}

// ---------------------------------------------------------------------------
// Reminder schedule

export type ReminderTurnKey =
  | "sow"
  | "service_order"
  | "nda"
  | "intake"
  | "setup:materials"
  | "setup:framing"
  | "setup:investor_list"
  | "setup:email_copy"
  | "setup:go_live";

export type ReminderTiming = {
  enabled: boolean;
  /** Days after the step starts waiting before the first reminder. */
  first_after_days: number;
  /** Days between reminders after the first. */
  every_days: number;
  max_reminders: number;
  /** Email Rupert once the reminders run out. */
  stall_alert: boolean;
};

export const REMINDER_STEPS: {
  key: ReminderTurnKey;
  label: string;
  defaults: ReminderTiming;
}[] = [
  { key: "sow", label: "Statement of Work", defaults: timing(false) },
  { key: "service_order", label: "Service Order & Setup Fee", defaults: timing(false) },
  { key: "nda", label: "NDA", defaults: timing(true) },
  { key: "intake", label: "Client Intake", defaults: timing(true) },
  { key: "setup:materials", label: "Company Materials (onboarding)", defaults: timing(true) },
  { key: "setup:framing", label: "Outreach Narrative", defaults: timing(true) },
  { key: "setup:investor_list", label: "Investor List", defaults: timing(true) },
  { key: "setup:email_copy", label: "Email Copy", defaults: timing(true) },
  { key: "setup:go_live", label: "Go Live", defaults: timing(true) },
];

function timing(enabled: boolean): ReminderTiming {
  return {
    enabled,
    first_after_days: 1,
    every_days: 1,
    max_reminders: 3,
    stall_alert: true,
  };
}

export const REMINDER_LIMITS = {
  first_after_days: { min: 1, max: 60 },
  every_days: { min: 1, max: 60 },
  max_reminders: { min: 1, max: 10 },
} as const;

export function isReminderTurnKey(value: unknown): value is ReminderTurnKey {
  return REMINDER_STEPS.some((step) => step.key === value);
}

function wholeNumber(value: unknown, fallback: number, min: number, max: number) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/** Reads a stored or submitted timing, clamped to the allowed ranges. */
export function asReminderTiming(
  value: unknown,
  fallback: ReminderTiming,
): ReminderTiming {
  const raw = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    first_after_days: wholeNumber(
      raw.first_after_days,
      fallback.first_after_days,
      REMINDER_LIMITS.first_after_days.min,
      REMINDER_LIMITS.first_after_days.max,
    ),
    every_days: wholeNumber(
      raw.every_days,
      fallback.every_days,
      REMINDER_LIMITS.every_days.min,
      REMINDER_LIMITS.every_days.max,
    ),
    max_reminders: wholeNumber(
      raw.max_reminders,
      fallback.max_reminders,
      REMINDER_LIMITS.max_reminders.min,
      REMINDER_LIMITS.max_reminders.max,
    ),
    stall_alert:
      typeof raw.stall_alert === "boolean" ? raw.stall_alert : fallback.stall_alert,
  };
}

// ---------------------------------------------------------------------------
// Resolved settings (defaults merged with admin edits)

export type EmailTemplateSetting = {
  enabled: boolean;
  subject: string;
  body: string;
  /** True when the admin has edited this email. */
  customized: boolean;
};

export type EmailSettings = {
  templates: Record<EmailTemplateKey, EmailTemplateSetting>;
  signature: string;
  timings: Record<ReminderTurnKey, ReminderTiming>;
};

export function defaultEmailSettings(): EmailSettings {
  const templates = {} as Record<EmailTemplateKey, EmailTemplateSetting>;
  for (const template of EMAIL_TEMPLATES) {
    templates[template.key] = {
      enabled: template.defaultEnabled ?? true,
      subject: template.subject,
      body: template.body,
      customized: false,
    };
  }
  const timings = {} as Record<ReminderTurnKey, ReminderTiming>;
  for (const step of REMINDER_STEPS) timings[step.key] = { ...step.defaults };
  return { templates, signature: DEFAULT_SIGNATURE, timings };
}

export const SUBJECT_MAX = 300;
export const BODY_MAX = 10000;
export const SIGNATURE_MAX = 500;
