import type { ClientPackage } from "@/lib/package";
import type { SetupStepState } from "@/lib/setup";

export type ClientStatus =
  | "onboarding"
  | "preparation"
  | "live"
  | "paused"
  | "completed";

export type RaiseStage = "Pre-seed" | "Seed" | "Series A";

export type EngagementStage =
  | "sow"
  | "service_order"
  | "nda"
  | "intake"
  | "setup"
  | "live";

export const ENGAGEMENT_STAGES: { value: EngagementStage; label: string }[] = [
  { value: "sow", label: "Statement of Work" },
  { value: "service_order", label: "Service Order & Setup Fee" },
  { value: "nda", label: "NDA" },
  { value: "intake", label: "Client Intake" },
  { value: "setup", label: "Setup" },
  { value: "live", label: "Live" },
];

export function isEngagementStage(
  value: string | null | undefined,
): value is EngagementStage {
  return ENGAGEMENT_STAGES.some((stage) => stage.value === value);
}

export type Client = {
  id: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  company_name: string;
  founder_name: string;
  founder_email: string;
  raise_stage: string;
  raise_amount: string | null;
  vertical?: string | null;
  sector: string | null;
  geography?: string | null;
  admin_notes?: string | null;
  notes: string | null;
  stage?: string;
  statement_of_work_content?: string | null;
  sow_confirmed_at?: string | null;
  nda_sent_at?: string | null;
  nda_signed_at?: string | null;
  intake_completed_at?: string | null;
  payment_received_at?: string | null;
  pitch_deck_status?: string | null;
  business_brief_status?: string | null;
  outreach_messaging_status?: string | null;
  investor_match_status?: string | null;
  target_list_status?: string | null;
  campaign_analytics_status?: string | null;
  investor_inbox_status?: string | null;
  engagement_tracker_status?: string | null;
  service_order_content?: string | null;
  service_order_agreed_at?: string | null;
  setup_invoice_url?: string | null;
  linkedin_url?: string | null;
  booking_link?: string | null;
  company_website?: string | null;
  company_description?: string | null;
  status: ClientStatus;
  /** Setup Turn Engine rows (loaded separately from `setup_steps`). */
  setup_steps?: SetupStepState[];
  archived_at?: string | null;
  /** Automatic emails and reminders to this client are switched off. */
  emails_paused?: boolean;
  /** Internal test client: client steps can be completed from the admin page. */
  is_test_pilot?: boolean;
  /** A prospect or partner Rupert only matches (lib/match-only.ts). Also a test pilot. */
  is_match_only?: boolean;
  /** The demo client shown on sales calls: seeded, fake, never acted on (lib/demo.ts). Also a test pilot. */
  is_demo?: boolean;
  /** Signal (email) or Signal+ (email and LinkedIn); sets the monthly fee (lib/package.ts). */
  package?: ClientPackage;
  /** The hidden Match Sandbox company (Fund Database → Match Sandbox). */
  is_match_sandbox?: boolean;
  /** When the client first moved to Live (null for clients live before it was recorded). */
  live_at?: string | null;
  last_activity_at: string;
  created_at: string;
};

export type ReviewStatus = "pending" | "acknowledged" | "changes_requested";

export type AcknowledgementType =
  | "scope_of_work"
  | "service_order"
  | "deck"
  | "abstract"
  | "messaging"
  | "investor_list";

export type Acknowledgement = {
  id: string;
  client_id: string;
  company_name: string;
  type: AcknowledgementType;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
};

export type InvestorStatus =
  | "identified"
  | "queued"
  | "contacted"
  | "replied"
  | "meeting"
  | "passed";

export type Investor = {
  id: string;
  fund: string;
  partner: string;
  thesis: string;
  check_size: string;
  geography: string;
  status: InvestorStatus;
};

export type InvestorReply = {
  id: string;
  investor: string;
  fund: string;
  subject: string;
  preview: string;
  body: string;
  received_at: string;
  unread: boolean;
};

export type CampaignStats = {
  sent: number;
  opened: number;
  clicked: number;
  replied: number;
  bounced: number;
  meetings: number;
};

export type Campaign = {
  id: string;
  name: string;
  status: "draft" | "active" | "paused" | "completed";
  stats: CampaignStats;
};

export type NotificationType =
  | "sow_confirmed"
  | "service_order_agreed"
  | "nda_signed"
  | "password_set"
  | "viewer_password_set"
  | "viewer_commented"
  | "kickoff_ready"
  | "setup_fee_paid"
  | "intake_completed"
  | "materials_submitted"
  | "materials_added"
  | "intake_updated"
  | "feedback_viewed"
  | "narrative_viewed"
  | "framing_confirmed"
  | "framing_changes_requested"
  | "investor_list_confirmed"
  | "investor_list_changes_requested"
  | "email_copy_confirmed"
  | "email_copy_changes_requested"
  | "client_stalled"
  | string;

export type AdminNotification = {
  id: string;
  client_id: string;
  type: NotificationType;
  read: boolean;
  created_at: string;
  client_name: string;
  company_name: string;
};

export type FormTemplate = {
  slug: string;
  title: string;
  content: string;
  updated_at: string | null;
};

export type SowSend = {
  id: string;
  client_id: string;
  sent_at: string;
  archived_at: string | null;
};

export type ServiceOrderSignature = {
  company_name: string;
  signer_name: string;
  signer_email: string;
  signer_title: string;
  signed_at: string;
};

export type SignedDocumentType = "nda";

/** A signable document (other than the Service Order) pushed to a client. */
export type SignedDocumentSend = {
  id: string;
  client_id: string;
  doc_type: SignedDocumentType;
  content: string;
  sent_at: string;
  archived_at: string | null;
  signature: ServiceOrderSignature | null;
  signed_content: string | null;
  signed_ip: string | null;
};

export type ServiceOrderSend = {
  id: string;
  client_id: string;
  content: string;
  payment_link: string;
  sent_at: string;
  archived_at: string | null;
  signature: ServiceOrderSignature | null;
  signed_content: string | null;
  signed_ip: string | null;
};

// A client's portal login state, as shown to admins.
export type ClientAccess =
  | { status: "pending"; url: string; expiresAt: string }
  | { status: "expired"; expiresAt: string }
  | { status: "set"; usedAt: string }
  | { status: "legacy" }
  | { status: "unavailable"; error: string };
