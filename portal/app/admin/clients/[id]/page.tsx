import { speedLog } from "@/lib/speed-log";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { getIntakeSettings } from "@/app/admin/actions";
import { ClientForm } from "@/app/admin/clients/[id]/client-form";
import { ClientActions } from "@/app/admin/clients/[id]/client-actions";
import { ResetPasswordSection } from "@/app/admin/clients/[id]/reset-password";
import { ClientPackageSelect } from "@/app/admin/clients/[id]/package-select";
import { LinkedinLookup } from "@/app/admin/clients/[id]/linkedin-lookup";
import { loadLookupSummary } from "@/lib/linkedin/lookup-server";
import { ClientStageSelect } from "@/app/admin/clients/[id]/stage-select";
import { GenerateStatementOfWork } from "@/app/admin/clients/[id]/generate-sow";
import { GenerateServiceOrder } from "@/app/admin/clients/[id]/generate-service-order";
import { GenerateNda } from "@/app/admin/clients/[id]/generate-nda";
import { IntakePanel } from "@/app/admin/clients/[id]/intake-panel";
import { ClientFeedbackPanel } from "@/app/admin/clients/[id]/client-feedback-panel";
import { loadClientFeedback } from "@/lib/client-feedback-server";
import { CompanyProfileCard } from "@/app/admin/clients/[id]/company-profile-card";
import { CompanyMaterialsCard } from "@/app/admin/clients/[id]/company-materials-card";
import { ReanalyzeBanner } from "@/app/admin/clients/[id]/reanalyze-banner";
import { WelcomeEmailButton } from "@/app/admin/clients/[id]/welcome-email";
import { NudgeButton } from "@/app/admin/clients/[id]/nudge-button";
import { loadNudgeDetail } from "@/lib/nudge-server";
import { NextAction, type NextActionTurn } from "@/app/admin/clients/[id]/next-action";
import { EngagementProgress } from "@/app/admin/clients/[id]/engagement-progress";
import { ClientFlow, type FlowStepView } from "@/app/admin/clients/[id]/client-flow";
import { ModalButton } from "@/components/flow/modal-button";
import { flowButton } from "@/components/flow/flow-layout";
import { FLOW_STEPS, daysSince, defaultFlowStep, flowHint, flowState, panelsOf, type FlowStepId } from "@/lib/client-flow";
import { MatchOnlyClient } from "@/app/admin/clients/[id]/match-only/match-only-client";
import { MaterialsPanel } from "@/app/admin/clients/[id]/setup/materials-panel";
import { setupPanels, type WorkPanel } from "@/app/admin/clients/[id]/setup/setup-workspace";
import { BriefPanel } from "@/app/admin/clients/[id]/framing/brief-panel";
import { loadBriefPanel } from "@/lib/brief-server";
import { arrangeSteps } from "@/lib/step-order";
import { outreachSteps } from "@/lib/outreach/progress-server";
import { copyTierOf } from "@/lib/outreach/copy";
import { ClientEmails } from "@/app/admin/clients/[id]/client-emails";
import { portalViews, type StepView } from "@/lib/email-tracking";
import { ClientTimeline } from "@/app/admin/clients/[id]/client-timeline";
import { adminDeskPath } from "@/lib/desk";
import { listDeskItems } from "@/lib/desk-server";
import { ViewAsClientLink } from "@/components/eye-icon";
import { listEmailLog, type EmailLogResult } from "@/lib/email-log";
import { loadEmailSettings } from "@/lib/email-settings";
import { adminFirstName } from "@/lib/investor-list-email";
import { DEFAULT_SIGNATURE } from "@/lib/email-templates";
import { isServiceRoleConfigured } from "@/lib/env";
import { packageOf } from "@/lib/package";
import { isClaudeConfigured } from "@/lib/anthropic";
import { loadProfileState } from "@/lib/match/profile-server";
import { matchPath, type MatchProfileState } from "@/lib/match/shared";
import { DEFAULT_MATERIAL_FIELDS } from "@/lib/material-fields";
import { loadMaterialFields } from "@/lib/material-fields-server";
import {
  asInvestorList,
  asNarrative,
  asMaterials,
  getSetupItems,
  isSetupOpen,
  setupStep,
  type SetupItem,
} from "@/lib/setup";
import { adminFileLinks } from "@/lib/setup-server";
import { createServiceClient } from "@/lib/supabase/admin";
import { reanalyzeState, startOverPlan } from "@/lib/reanalyze";
import { listFactUpdates } from "@/lib/update-facts-server";
import { latestAudit } from "@/lib/list-audit-server";
import type { ListAudit } from "@/lib/list-audit";

// The AI analysis runs in server actions on this page and can take minutes.
export const maxDuration = 300;

async function loadEmailPanel(clientId: string): Promise<{
  signature: string;
  log: EmailLogResult;
  /** Email id → when the client viewed the step that email announced. */
  views: Record<string, string | null>;
}> {
  if (!isServiceRoleConfigured()) {
    return {
      signature: DEFAULT_SIGNATURE,
      log: { ok: false, error: "Service role key is not configured." },
      views: {},
    };
  }
  const supabase = createServiceClient();
  const [settings, log, steps] = await Promise.all([
    loadEmailSettings(supabase),
    listEmailLog(supabase, clientId),
    // Best effort: without it the history just shows no portal views.
    supabase
      .from("setup_steps")
      .select("step, client_viewed_at")
      .eq("client_id", clientId)
      .returns<StepView[]>(),
  ]);
  return {
    signature: settings.signature,
    log,
    views: log.ok ? portalViews(log.entries, steps.data ?? []) : {},
  };
}

/** The match profile, or null when there is none (or the table is missing). */
async function loadMatchProfile(clientId: string): Promise<MatchProfileState | null> {
  if (!isServiceRoleConfigured()) return null;
  const loaded = await loadProfileState(createServiceClient(), clientId);
  return loaded.ok ? loaded.value : null;
}
import {
  getAdminClient,
  getIntakeInterview,
  listServiceOrderSends,
  listSignedDocuments,
  listSowSends,
} from "@/lib/data";
import { formatDate } from "@/lib/format";
import { getOnboardingItems, materialsStatus } from "@/lib/onboarding";
import { nextTurn } from "@/lib/progress";
import { isKickoffReady, kickoffDate } from "@/lib/service-order";
import { relationshipLabel } from "@/lib/relationship";
import { loadLinkedProspects } from "@/lib/pipeline/server";
import { getClientAccess } from "@/lib/password-setup";
import { ViewersSection } from "@/app/admin/clients/[id]/viewers-section";
import { listClientViewers } from "@/lib/viewers";
import { listViewerComments } from "@/lib/viewer-comments-server";
import { listReplyRows } from "@/lib/feedback-points-server";

/**
 * A read started before it is awaited. A failure still surfaces at the await;
 * the empty handler only keeps Node from reporting it as unhandled meanwhile.
 */
function early<T>(started: Promise<T>): Promise<T> {
  started.catch(() => {});
  return started;
}

export default async function ClientDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const started = Date.now();
  const client = await getAdminClient(params.id);

  if (!client) {
    notFound();
  }
  // A Matching Only company has none of the steps below: files, profile, matching.
  if (client.is_match_only) return <MatchOnlyClient client={client} />;
  const clientRead = Date.now() - started;

  const setupSource = {
    stage: client.stage ?? null,
    intake_completed_at: client.intake_completed_at ?? null,
    setup_steps: client.setup_steps ?? [],
  };
  const materialsRow = setupSource.setup_steps.find(
    (row) => row.step === "materials",
  );
  const narrativeRow = setupSource.setup_steps.find((row) => row.step === "framing");
  // Files Rupert attached to the narrative draft.
  const setupFiles = narrativeRow ? asNarrative(narrativeRow.draft).attachments : [];
  const service = isServiceRoleConfigured() ? createServiceClient() : null;
  // Every read on this page depends only on the client, so they all start now
  // and are picked up below where they are used. One after another, each group
  // waited for the one before: three round trips to the database instead of one.
  const clientId = client.id;
  const secondReads = early(Promise.all([
    // Links to the admin file route, which signs a download when it is clicked: signing every
    // file here cost a call to Storage each, and the page waited for the slowest (up to 1.8 s).
    materialsRow && service
      ? adminFileLinks(
          service,
          clientId,
          asMaterials(
            materialsRow.status === "submitted"
              ? materialsRow.published
              : materialsRow.draft,
          ).files,
        )
      : {},
    setupFiles.length > 0 && service ? adminFileLinks(service, clientId, setupFiles) : {},
    service
      ? loadMaterialFields(service)
      : Promise.resolve(DEFAULT_MATERIAL_FIELDS),
    // Best effort: without it the header just has no Nudge button.
    service && !client.archived_at ? loadNudgeDetail(service, client.id) : null,
    service && isSetupOpen(client.stage) ? latestAudit(service, client.id) : null,
    service ? listFactUpdates(service, client.id) : { ok: true as const, value: [] },
    service ? listDeskItems(service, client.id) : null,
  ]));
  const startSetupReads = () => {
    const listRow = setupSource.setup_steps.find((row) => row.step === "investor_list");
    const copyRow = setupSource.setup_steps.find((row) => row.step === "email_copy");
    const list = asInvestorList(listRow?.published);
    // The step statuses, the brief, the viewers' comments and the replies don't depend on each other.
    const outreachRead = service
      ? outreachSteps(service, clientId, {
          listConfirmed: listRow?.status === "confirmed",
          fourTier: list.tier_scheme === "four",
          bySource: Boolean(list.summaries),
          copyConfirmed: copyRow?.status === "confirmed",
          copyVersion: copyRow?.version ?? 0,
          runId: list.run_id ?? null,
          coreFunds: list.rows.filter((row) => copyTierOf(row) === 1).length,
          goLivePushed: (setupSource.setup_steps.find((row) => row.step === "go_live")?.version ?? 0) > 0,
        })
      : Promise.resolve({ core: { done: false, turn: "none" as const }, campaign: { done: false, turn: "none" as const }, live: { done: false, turn: "none" as const }, coreWarning: null });
    return Promise.all([
      outreachRead,
      service ? loadBriefPanel(service, clientId) : null,
      listViewerComments(clientId),
      listReplyRows(clientId),
    ]);
  };
  // Signal+ only: nothing is read for any other client.
  const lookupRead = service && packageOf(client) === "signal_plus" ? early(loadLookupSummary(service, clientId)) : null;
  const setupReads = isSetupOpen(client.stage) ? early(startSetupReads()) : null;

  const [sends, serviceOrderSends, ndaSends, access, interview, intake, emailPanel, matchProfile, feedback, viewerList, linked] =
    await Promise.all([
      listSowSends(client.id),
      listServiceOrderSends(client.id),
      listSignedDocuments(client.id, "nda"),
      getClientAccess(client.id),
      getIntakeInterview(client.id),
      getIntakeSettings(),
      loadEmailPanel(client.id),
      loadMatchProfile(client.id),
      isServiceRoleConfigured() ? loadClientFeedback(createServiceClient(), client.id) : Promise.resolve({ ok: true as const, value: [] }),
      listClientViewers(client.id),
      // The prospect this row was made from, for the "Prospect page" link. Best effort.
      service ? loadLinkedProspects(service, [client.id]) : Promise.resolve({} as Record<string, string>),
    ]);
  const prospectId = linked[client.id] ?? null;
  // Prospect or client (lib/relationship.ts): a client only once signed and paid. Null for a test pilot.
  const relationship = relationshipLabel(client);

  const kickedOffAt = kickoffDate(client);
  const turn = nextTurn(client);

  const [materialLinks, setupFileLinks, materialFields, nudgeLoaded, auditLoaded, factUpdates, deskItems] = await secondReads;
  const lookup = lookupRead ? await lookupRead : null;
  const nudgeDetail = nudgeLoaded?.ok ? nudgeLoaded.detail : null;
  speedLog("admin/client", started, { client: clientRead });
  const claudeReady = isClaudeConfigured();
  const listAudit: { value: ListAudit | null; error: string | null } = auditLoaded
    ? auditLoaded.ok
      ? { value: auditLoaded.value, error: null }
      : { value: null, error: auditLoaded.error }
    : { value: null, error: null };

  // Each work panel, in process order, with whose move it is. The next step
  // goes on top; finished ones fold into Completed steps right under it.
  const panels: WorkPanel[] = [
    {
      key: "sow",
      turn: "none",
      done: Boolean(client.sow_confirmed_at),
      node: (
        <GenerateStatementOfWork
          clientId={client.id}
          sentContent={client.statement_of_work_content ?? ""}
          sends={sends}
        />
      ),
    },
    {
      key: "service_order",
      turn: "none",
      done: isKickoffReady(client),
      node: (
        <GenerateServiceOrder
          clientId={client.id}
          sends={serviceOrderSends}
          paymentReceivedAt={client.payment_received_at ?? null}
          testPilot={Boolean(client.is_test_pilot)}
        />
      ),
    },
    {
      key: "nda",
      turn: "none",
      done: Boolean(client.nda_signed_at),
      node: (
        <GenerateNda
          clientId={client.id}
          sends={ndaSends}
          available={isKickoffReady(client)}
        />
      ),
    },
    {
      key: "intake",
      turn: "none",
      done: Boolean(client.intake_completed_at),
      node: (
        <IntakePanel
          interview={interview}
          topics={intake.topics}
          completedAt={client.intake_completed_at ?? null}
        />
      ),
    },
  ];

  const materialsOnboarding = materialsStatus(client);
  const materialsItem: SetupItem = {
    ...setupStep("materials"),
    status: materialsOnboarding.status,
    detail: materialsOnboarding.detail,
    since: materialsRow?.turn_since ?? null,
    completedAt: materialsOnboarding.completedAt,
    visible: materialsOnboarding.status !== "open",
  };
  panels.push({
    key: "materials",
    turn: materialsOnboarding.status === "your_turn" ? "client" : "none",
    done: materialsRow?.status === "submitted",
    node: (
      <MaterialsPanel
        clientId={client.id}
        item={materialsItem}
        row={materialsRow ?? null}
        fields={materialFields}
        links={materialLinks}
        canReopen={!narrativeRow || narrativeRow.version === 0}
      />
    ),
  });

  // The onboarding step in progress is Rupert's or the client's move (the
  // Setup Fee lives on the Service Order panel).
  const onboardingNext = getOnboardingItems(client).find((item) => item.status !== "done");
  const onboardingKey = onboardingNext ? (onboardingNext.id === "payment" ? "service_order" : onboardingNext.id) : null;
  for (const panel of panels) {
    if (panel.key === onboardingKey && !panel.done && turn.owner !== "none") panel.turn = turn.owner;
  }

  if (isSetupOpen(client.stage)) {
    const [outreach, briefData, viewerComments, replyRows] = await setupReads!;
    let briefPanel: { done: boolean; turn: "admin" | "client" | "none" } | null = null;
    if (briefData) {
      const framingRow = setupSource.setup_steps.find((row) => row.step === "framing");
      // The brief (with the narrative's Send to Client stage) stays open until
      // the client confirms the narrative: when they ask for changes it is
      // Rupert's move again, so it comes back to the top.
      const framingSent = (framingRow?.version ?? 0) > 0;
      const briefDone = framingRow?.status === "confirmed";
      const briefTurn = briefDone
        ? "none"
        : framingSent
          ? framingRow?.status === "changes_requested"
            ? "admin"
            : "client"
          : briefData.canBuild
            ? "admin"
            : "none";
      briefPanel = { done: briefDone, turn: briefTurn };
    }
    const setup = setupPanels({
      clientId: client.id,
      source: setupSource,
      fileLinks: setupFileLinks,
      clientEmail: client.email ?? client.founder_email,
      clientFirstName: client.first_name?.trim() || client.founder_name?.trim().split(/\s+/)[0] || "",
      companyName: client.company_name?.trim() || "your company",
      adminName: adminFirstName(emailPanel.signature),
      claudeReady,
      listAudit,
      outreach,
      viewerComments,
      replyRows,
      brief: briefData?.brief ?? null,
      briefTopics: briefData?.topics ?? [],
      profileAnswers: matchProfile?.answers ?? null,
      intakeBrief: interview?.admin_brief ?? null,
    });
    if (briefData && briefPanel) {
      // The client's comments on the narrative sit in the brief's left column.
      const comments = setup.find((panel) => panel.asideFor === "brief") ?? null;
      panels.push({
        key: "brief",
        ...briefPanel,
        node: (
          <BriefPanel
            clientId={client.id}
            data={briefData}
            claudeReady={claudeReady}
            clientEmail={client.email ?? client.founder_email ?? ""}
            founderName={[client.first_name, client.last_name].map((part) => part?.trim()).filter(Boolean).join(" ") || client.founder_name?.trim() || ""}
            aside={comments?.node ?? null}
          />
        ),
      });
      if (comments) comments.node = null;
    }
    panels.push(...setup);
  }

  // The page opens on Go Live while the client is live (the daily controls);
  // before that, on the step holding the next move: Rupert's first, then the
  // first that waits on the client.
  const arranged = arrangeSteps(panels, { pin: client.stage === "live" ? "go_live" : null });
  const onboardingItems = getOnboardingItems(client);
  const setupItems = isSetupOpen(client.stage) ? getSetupItems(setupSource) : [];
  const setupFact = (id: string) => {
    const item = setupItems.find((entry) => entry.id === id);
    return { since: item?.since ?? null, doneAt: item?.completedAt ?? null };
  };
  const stepFacts: Record<FlowStepId, { since: string | null; doneAt: string | null }> = {
    sow: { since: null, doneAt: client.sow_confirmed_at ?? null },
    service_order: { since: null, doneAt: kickedOffAt },
    nda: { since: null, doneAt: client.nda_signed_at ?? null },
    intake: { since: null, doneAt: onboardingItems.find((item) => item.id === "intake")?.completedAt ?? null },
    narrative: setupFact("framing"),
    investor_list: setupFact("investor_list"),
    email_copy: setupFact("email_copy"),
    campaign: { since: null, doneAt: null },
    go_live: setupFact("go_live"),
  };
  const now = Date.now();
  const flowSteps: FlowStepView[] = FLOW_STEPS.map((definition) => {
    const own = panelsOf(definition, panels);
    const shown = own.filter((panel) => panel.node);
    const state = flowState(own);
    const facts = stepFacts[definition.id];
    const days = state === "admin" || state === "client" ? daysSince(facts.since, now) : null;
    return {
      id: definition.id,
      label: definition.label,
      state,
      hint: flowHint(state, { days, doneOn: facts.doneAt ? formatDate(facts.doneAt) : null }),
      days,
      node:
        shown.length > 0 ? (
          <>
            {shown.map((panel) => (
              <Fragment key={panel.key}>{panel.node}</Fragment>
            ))}
          </>
        ) : null,
    };
  });
  const initialStep = defaultFlowStep(
    flowSteps.map((step) => ({ id: step.id, hasPanels: Boolean(step.node) })),
    arranged.current?.key ?? null,
    arranged.pinned[0]?.key ?? null,
  );

  // A test pilot has no Setup Fee invoice: paying is the "client's" step.
  const testFeeStep =
    client.is_test_pilot && onboardingNext?.id === "payment" && onboardingNext.status === "waiting";
  const nextActionTurn: NextActionTurn = testFeeStep
    ? { owner: "client", step: "Setup Fee (test pilot: no invoice, mark it as paid)" }
    : turn.owner === "admin"
      ? {
          owner: "admin",
          action: turn.action,
          detail:
            kickedOffAt && !client.nda_sent_at && !client.nda_signed_at
              ? `Kick-off ready since ${formatDate(kickedOffAt)}: the Service Order is signed and the Setup Fee is received.`
              : undefined,
        }
      : turn;
  const materials = materialsRow
    ? asMaterials(materialsRow.status === "submitted" ? materialsRow.published : materialsRow.draft)
    : null;
  const materialsFiles = materials?.files ?? [];
  const materialsIn = materialsRow?.status === "submitted" || Boolean(materials?.no_deck.trim());
  const analyzeBlocked = !client.intake_completed_at
    ? "Analyze opens once the client completes the intake."
    : !materialsIn
      ? "Analyze opens once the client's materials are in."
      : null;
  const narrative = narrativeRow ? asNarrative(narrativeRow.draft ?? narrativeRow.published) : null;
  const brief = interview?.admin_brief ?? null;
  const lastFactUpdate = factUpdates.ok ? (factUpdates.value[0] ?? null) : null;
  const reanalysis = reanalyzeState({
    intakeCompleted: Boolean(client.intake_completed_at),
    materialsIn,
    interview: interview
      ? { updatedAt: interview.updated_at, messages: interview.messages.map(({ role, at }) => ({ role, at })) }
      : null,
    brief: brief ? { basedOn: brief.based_on, editedAt: brief.edited_at } : null,
    feedback: narrative?.feedback ? { generatedAt: narrative.feedback.generated_at } : null,
    profile: matchProfile
      ? { builtAt: matchProfile.builtAt, sourceInterviewAt: matchProfile.sourceInterviewAt, editedAt: matchProfile.editedAt }
      : null,
    files: materialsFiles.map((file) => ({ uploadedAt: file.uploaded_at })),
    factsUpdatedAt: lastFactUpdate?.createdAt ?? null,
    notes: (feedback.ok ? feedback.value : []).map((item) => ({ createdAt: item.createdAt })),
    narrative: {
      hasText: Boolean(
        narrative && [narrative.summary, narrative.core, narrative.key_messages, narrative.approach].some((part) => part.trim()),
      ),
      sent: (narrativeRow?.version ?? 0) > 0,
      changesRequested: narrativeRow?.status === "changes_requested",
    },
  });
  // Best effort: before desk.sql is run the link just shows no count.
  const deskWaiting = deskItems?.ok ? deskItems.value.filter((item) => item.status === "waiting_us").length : 0;
  const showWelcome =
    !client.is_test_pilot && (access.status === "pending" || access.status === "expired");

  const toolLink = `${flowButton} no-underline`;
  const feedbackItems = feedback.ok ? feedback.value : [];

  return (
    <>
      <p className="mb-md flex flex-wrap items-baseline gap-x-md">
        <Link prefetch={false}
          href="/admin"
          className="text-body-sm text-primary no-underline hover:text-primary-hover"
        >
          Clients &amp; Prospects
        </Link>
        {relationship ? (
          <span className={`text-label uppercase tracking-label ${relationship === "Client" ? "text-secondary" : "text-warning"}`}>{relationship}</span>
        ) : null}
        {prospectId ? (
          <Link prefetch={false} href={`/admin/prospects/${prospectId}`} className="text-body-sm text-primary no-underline hover:text-primary-hover">
            Prospect page →
          </Link>
        ) : null}
      </p>
      <PageHeader
        title={client.company_name}
        description={`${client.is_demo ? "Demo client. " : client.is_test_pilot ? "Test pilot. " : ""}${client.archived_at ? "Archived. " : ""}Opened ${formatDate(client.created_at)}. Last activity ${formatDate(client.last_activity_at)}.`}
        actions={
          <div className="flex flex-wrap items-end gap-sm">
            {showWelcome ? <WelcomeEmailButton clientId={client.id} /> : null}
            {nudgeDetail ? <NudgeButton detail={nudgeDetail} /> : null}
            <ViewAsClientLink
              clientId={client.id}
              label={client.company_name}
              variant="button"
            />
            <Link prefetch={false} href={matchPath(client.id)} className={toolLink}>
              Matching
            </Link>
            <Link prefetch={false} href={adminDeskPath(client.id)} className={toolLink}>
              Desk{deskWaiting > 0 ? ` · ${deskWaiting} waiting on us` : ""}
            </Link>
            {client.stage === "live" ? (
              <Link prefetch={false} href={`/admin/clients/${client.id}/analytics`} className={toolLink}>
                Analytics
              </Link>
            ) : null}
            <ModalButton label="Company" title="Company" size="xl" className={flowButton}>
              <p className="mb-lg">
                <Link prefetch={false} href={`/admin/clients/${client.id}/profile`} className="text-body-sm text-primary no-underline hover:text-primary-hover">
                  Open the Company Profile page
                </Link>
              </p>
              {materials || client.intake_completed_at ? (
                <CompanyMaterialsCard
                  clientId={client.id}
                  files={materialsFiles}
                  links={materialLinks}
                  noDeck={materials?.no_deck ?? ""}
                />
              ) : null}
              {client.intake_completed_at || matchProfile ? (
                <CompanyProfileCard
                  clientId={client.id}
                  initialState={matchProfile}
                  interviewUpdatedAt={interview?.updated_at ?? null}
                  blockedReason={analyzeBlocked}
                  claudeReady={claudeReady}
                />
              ) : null}
              {!materials && !client.intake_completed_at && !matchProfile ? (
                <p className="text-body-sm text-muted">The materials and the profile show here once the client completes the intake.</p>
              ) : null}
            </ModalButton>
            {client.nda_signed_at ? (
              <ModalButton label={`Feedback${feedbackItems.length > 0 ? ` · ${feedbackItems.length}` : ""}`} title="Client Feedback" size="lg" className={flowButton}>
                <ClientFeedbackPanel clientId={client.id} items={feedbackItems} />
              </ModalButton>
            ) : null}
            <ModalButton label={client.emails_paused ? "Emails · Paused" : "Emails"} title="Emails" size="xl" className={flowButton}>
              <ClientEmails
                clientId={client.id}
                address={client.email || client.founder_email || ""}
                paused={Boolean(client.emails_paused)}
                signature={emailPanel.signature}
                history={emailPanel.log.ok ? emailPanel.log.entries : []}
                historyError={emailPanel.log.ok ? null : emailPanel.log.error}
                portalViews={emailPanel.views}
              />
            </ModalButton>
            <ModalButton label="Timeline" title="Timeline" size="lg" className={flowButton}>
              <ClientTimeline source={client} />
            </ModalButton>
            <ModalButton label="More" title="Details, Account & Overrides" size="xl" className={flowButton}>
              {/* The form runs in the browser and reads only the client's own fields: leave the Setup rows (megabytes of investor lists) out. */}
              <ClientForm client={{ ...client, setup_steps: [] }} />
              <ClientActions
                clientId={client.id}
                companyName={client.company_name}
                archived={Boolean(client.archived_at)}
              />
              <ResetPasswordSection
                clientId={client.id}
                companyName={client.company_name}
                firstName={client.first_name ?? ""}
                email={client.email ?? ""}
                access={access}
              />
              <ViewersSection
                clientId={client.id}
                viewers={viewerList.ok ? viewerList.viewers : []}
                loadError={viewerList.ok ? null : viewerList.error}
              />
              <EngagementProgress
                clientId={client.id}
                timestamps={{
                  nda_signed_at: client.nda_signed_at,
                  intake_completed_at: client.intake_completed_at,
                  payment_received_at: client.payment_received_at,
                }}
                statuses={{
                  campaign_analytics_status: client.campaign_analytics_status,
                  investor_inbox_status: client.investor_inbox_status,
                  engagement_tracker_status: client.engagement_tracker_status,
                }}
              />
            </ModalButton>
            {/* Keyed: a package the client chose since shows after a refresh. */}
            <ClientPackageSelect key={packageOf(client)} clientId={client.id} current={packageOf(client)} />
            <ClientStageSelect clientId={client.id} stage={client.stage} />
          </div>
        }
      />
      {lookup ? <LinkedinLookup clientId={client.id} summary={lookup.ok ? lookup.value : null} loadError={lookup.ok ? null : lookup.error} /> : null}
      <ClientFlow steps={flowSteps} initial={initialStep}>
        {/* A test pilot: Rupert takes the client's steps from here. */}
        {client.is_test_pilot ? (
          <div className="mt-lg">
            <NextAction
              clientId={client.id}
              turn={nextActionTurn}
              targetId={null}
              testPilot={{
                website: client.company_website ?? "",
                deckNames: materialsFiles.map((file) => file.name),
                materialsSubmitted: materialsRow?.status === "submitted",
              }}
            />
          </div>
        ) : null}
        {/* First run goes step by step (Build Brief first); the banner only flags later founder updates. */}
        {reanalysis.firstRun ? null : (
          <ReanalyzeBanner
            clientId={client.id}
            state={reanalysis}
            startOver={startOverPlan({
              hasInterview: Boolean(interview && interview.messages.length > 0),
              narrativeSent: (narrativeRow?.version ?? 0) > 0,
            })}
            lastFactUpdate={lastFactUpdate}
            claudeReady={claudeReady}
          />
        )}
      </ClientFlow>
    </>
  );
}
