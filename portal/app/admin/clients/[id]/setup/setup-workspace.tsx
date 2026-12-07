import { EmailCopyPanel } from "@/app/admin/clients/[id]/setup/email-copy-panel";
import { CoreContactsPanel } from "@/app/admin/clients/[id]/setup/core-contacts-panel";
import { CampaignPanel } from "@/app/admin/clients/[id]/setup/campaign-panel";
import { LivePanel } from "@/app/admin/clients/[id]/setup/live-panel";
import { InvestorListPanel } from "@/app/admin/clients/[id]/setup/investor-list-panel";
import { NarrativeEditor } from "@/app/admin/clients/[id]/setup/narrative-editor";
import { FeedbackInbox } from "@/app/admin/clients/[id]/setup/feedback-inbox";
import {
  asFeedback,
  asInvestorList,
  asInvestorListDraft,
  isSharedWithClient,
  questionsOf,
  withPublishedQuestions,
  getSetupItems,
  tierCounts,
  workingNarrative,
  asNarrative,
  type SetupSource,
  type SetupStepId,
} from "@/lib/setup";
import type { SetupStepState } from "@/lib/setup";
import type { ListAudit } from "@/lib/list-audit";
import type { BriefTopic, CompanyBrief } from "@/lib/brief";
import { pointEvidence } from "@/lib/outreach/point-evidence";
import { companyInfo } from "@/lib/outreach/company-info";
import type { MatchAnswers } from "@/lib/match/shared";
import type { IntakeBrief } from "@/lib/intake";
import type { OutreachSteps } from "@/lib/outreach/progress-server";
import type { StepState, StepTurn } from "@/lib/step-order";
import { collectPoints, handoverBlocked } from "@/lib/feedback-points";
import { narrativeOutOfDate } from "@/lib/brief";
import { withReplies, type ReplyRow } from "@/lib/feedback-points-server";
import type { ViewerComment, ViewerCommentStep } from "@/lib/viewer-comments";

/**
 * A work panel of the client page. `asideFor`: this panel's node belongs in
 * the left column of another panel (its key), which the page hands it to.
 */
export type WorkPanel = StepState & { node: React.ReactNode; asideFor?: string };

/** A setup step's status, as whose move it is. */
function turnOf(status: string): StepTurn {
  return status === "waiting" ? "admin" : status === "your_turn" ? "client" : "none";
}

/**
 * Rupert's side of the Setup Turn Engine: one panel per step, each with its
 * status, so the client page can put the next step on top and fold away the
 * finished ones. Server code; each panel is interactive.
 */
export function setupPanels({
  clientId,
  source,
  fileLinks,
  clientEmail,
  clientFirstName,
  companyName,
  adminName,
  claudeReady,
  listAudit,
  outreach,
  viewerComments,
  replyRows,
  brief = null,
  briefTopics = [],
  profileAnswers = null,
  intakeBrief = null,
}: {
  clientId: string;
  source: SetupSource;
  /** Signed links for files saved on the narrative draft. */
  fileLinks: Record<string, string>;
  /** The client's email address. */
  clientEmail: string;
  clientFirstName: string;
  companyName: string;
  adminName: string;
  claudeReady: boolean;
  /** The newest investor list audit, or why it could not be read. */
  listAudit: { value: ListAudit | null; error: string | null };
  /** Where Core contacts, the campaign and Go Live stand. */
  outreach: OutreachSteps;
  /** What the client's viewers wrote on the review steps. */
  viewerComments: ViewerComment[];
  /** Rupert's saved replies to the feedback points. */
  replyRows: ReplyRow[];
  /** The Company Brief: what stands behind each narrative point, shown where the emails are written. */
  brief?: CompanyBrief | null;
  briefTopics?: BriefTopic[];
  /** The Company Profile's fields and the intake brief: the company at a glance, beside the emails. */
  profileAnswers?: MatchAnswers | null;
  intakeBrief?: IntakeBrief | null;
}): WorkPanel[] {
  const items = getSetupItems(source);
  const rows = source.setup_steps ?? [];
  const item = (id: SetupStepId) => items.find((entry) => entry.id === id)!;
  const row = (id: SetupStepId) => rows.find((entry) => entry.step === id) ?? null;
  const materialsSubmitted = row("materials")?.status === "submitted";
  // Feedback a client received as its own step, before it moved into the narrative.
  const legacyRow = row("deck_review");
  const legacyFeedback =
    isSharedWithClient(legacyRow) || Boolean(asFeedback(legacyRow?.draft).analysis);
  const investors = asInvestorList(row("investor_list")?.published);
  const listScheme = investors.tier_scheme ?? "three";
  const counts = tierCounts(investors.rows, listScheme);
  // What the emails are written from: the three points the founder approved.
  const story = workingNarrative(row("framing"));
  // Built in the Company Brief (a statement narrative): drafted and sent from its Send to Client part.
  const narrativeDraft = asNarrative(row("framing")?.draft ?? row("framing")?.published);
  const briefNarrative = Boolean(narrativeDraft.statement);
  // What the feedback card's "Respond & Client's Turn" still waits for (the same four checks as Send to Client).
  const narrativeBlocked = handoverBlocked({
    pointsConfirmed: Boolean(brief?.points.confirmed_at),
    narrativeFinalized: Boolean(narrativeDraft.finalized_at),
    feedbackConfirmed: Boolean(brief?.deck.confirmed_at),
    questionsConfirmed: Boolean(narrativeDraft.questions_confirmed_at),
    narrativeCurrent: !narrativeOutOfDate(brief?.points.confirmed_at, narrativeDraft.finalized_at),
  });
  const framingSent = (row("framing")?.version ?? 0) > 0;
  const copyNarrative = {
    confirmed: row("framing")?.status === "confirmed",
    points: (() => {
      const points = story.statement?.points ?? [];
      const evidence = pointEvidence(points.map((point) => point.title), brief, briefTopics);
      return points.map((point, index) => ({ ...point, evidence: evidence[index] }));
    })(),
    text: story.statement ? "" : [story.core, story.key_messages].map((part) => part.trim()).filter(Boolean).join("\n\n"),
  };
  const step = (id: SetupStepId) => ({ done: item(id).status === "done", turn: turnOf(item(id).status) });
  // Every point of feedback on a step (the client's and the viewers'), with Rupert's reply.
  const inbox = (id: ViewerCommentStep) =>
    withReplies(
      collectPoints({
        history: row(id)?.history ?? [],
        response: row(id)?.response ?? null,
        comments: viewerComments.filter((comment) => comment.step === id),
        clientName: clientFirstName,
      }),
      replyRows,
      id,
    );

  const panels: WorkPanel[] = [
    {
      key: "framing",
      ...step("framing"),
      // A narrative built in the Company Brief is drafted and sent from its Send to Client part;
      // only the client's comments show here, and the page puts them in the brief's left column.
      ...(briefNarrative ? { asideFor: "brief" } : {}),
      node: briefNarrative ? (
        <FeedbackInbox
          clientId={clientId}
          step="framing"
          items={inbox("framing")}
          handover={row("framing")?.status === "changes_requested" ? { blocked: narrativeBlocked, clientName: clientFirstName } : null}
        />
      ) : (
        <NarrativeEditor
          clientId={clientId}
          item={item("framing")}
          row={row("framing")}
          to={clientEmail}
          materialsSubmitted={materialsSubmitted}
          legacyFeedback={legacyFeedback}
          claudeReady={claudeReady}
          fileLinks={fileLinks}
          aside={<FeedbackInbox clientId={clientId} step="framing" items={inbox("framing")} />}
        />
      ),
    },
    {
      key: "investor_list",
      ...step("investor_list"),
      node: (
          <InvestorListPanel
            aside={<FeedbackInbox clientId={clientId} step="investor_list" items={inbox("investor_list")} />}
            clientId={clientId}
            item={item("investor_list")}
            row={panelListRow(row("investor_list"))}
            to={clientEmail}
            companyName={companyName}
            clientFirstName={clientFirstName}
            adminName={adminName}
            audit={listAudit}
            claudeReady={claudeReady}
          />
      ),
    },
    {
      key: "email_copy",
      ...step("email_copy"),
      node: (
          <EmailCopyPanel
            aside={<FeedbackInbox clientId={clientId} step="email_copy" items={inbox("email_copy")} />}
            clientId={clientId}
            item={item("email_copy")}
            row={row("email_copy")}
            to={clientEmail}
            tierCounts={counts}
            listScheme={listScheme}
            sourceMode={Boolean(investors.summaries)}
            narrative={copyNarrative}
            company={companyInfo(profileAnswers, intakeBrief)}
            claudeReady={claudeReady}
            pushWarning={investors.summaries ? null : outreach.coreWarning}
          />
      ),
    },
  ];
  if (investors.summaries && row("investor_list")?.status === "confirmed") {
    // Copy by source: no Core contacts; the campaign is built from the confirmed Plan.
    panels.push(
      { key: "campaign", ...outreach.campaign, node: <CampaignPanel clientId={clientId} claudeReady={claudeReady} bySource /> },
      { key: "go_live", ...outreach.live, node: <LivePanel clientId={clientId} /> },
    );
  } else if (listScheme === "four" && row("investor_list")?.status === "confirmed") {
    panels.push(
      { key: "core_contacts", ...outreach.core, node: <CoreContactsPanel clientId={clientId} claudeReady={claudeReady} /> },
      { key: "campaign", ...outreach.campaign, node: <CampaignPanel clientId={clientId} claudeReady={claudeReady} /> },
      { key: "go_live", ...outreach.live, node: <LivePanel clientId={clientId} /> },
    );
  }
  // Before it is sent, there is nothing here that the brief's Send to Client part does not already show.
  return briefNarrative && !framingSent ? panels.filter((panel) => panel.key !== "framing") : panels;
}

/**
 * The investor list row as the panel needs it. The panel runs in the browser
 * and shows the draft when it has a list, otherwise the published version, so
 * only that half is sent (each half is about a megabyte). The published
 * version's questions are kept either way.
 */
function panelListRow(row: SetupStepState | null): SetupStepState | null {
  if (!row) return null;
  const draft = asInvestorListDraft(row.draft);
  if (draft.rows.length > 0 || draft.summaries) {
    return { ...row, published: withPublishedQuestions(null, questionsOf(row)) };
  }
  const raw = (row.draft && typeof row.draft === "object" ? row.draft : {}) as Record<string, unknown>;
  return { ...row, draft: { admin_note: raw.admin_note, client_email: raw.client_email } };
}
