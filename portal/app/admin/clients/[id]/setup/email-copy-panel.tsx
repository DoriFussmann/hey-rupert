"use client";
import { loadPanel } from "@/app/admin/clients/[id]/setup/panel-load";
import { askConfirm } from "@/components/confirm-dialog";

import type { PreviewLeads } from "@/lib/outreach/preview";
import { EmailBodyField } from "@/components/email-body-field";
import { useEffect, useMemo, useRef, useState } from "react";
import { draftClientEmailCopy, draftClientTypedCopy } from "@/app/admin/agent-actions";
import { TypedCopyEditor } from "@/app/admin/clients/[id]/setup/typed-copy-editor";
import type { CompanyInfo } from "@/lib/outreach/company-info";
import { SourceCopyEditor, type CopyNarrative } from "@/app/admin/clients/[id]/setup/source-copy-editor";
import { InstantlySyncPanel } from "@/app/admin/clients/[id]/setup/instantly-sync-panel";
import { copyTextKey, withImportedCopy } from "@/lib/outreach/copy-sync";
import { SOURCE_COPY_VERSION, asSourceCopy, withPlanGroups, type SourceWorkspace } from "@/lib/outreach/source-copy";
import { DocumentStep, sendStatus, type DraftSaveState } from "@/app/admin/clients/[id]/setup/document-step";
import { EmailCopyReview } from "@/app/portal/setup/email-copy/email-copy-review";
import {
  EMAIL_SEQUENCE_LABELS,
  asClientEmail,
  asEmailCopy,
  emailCopyHasContent,
  emailCopyProblems,
  emptyEmailCopy,
  fitTiersFor,
  tierEmails,
  type EmailCopyPayload,
  type FitTier,
  type SetupItem,
  type SetupStepState,
  type TierScheme,
} from "@/lib/setup";
import {
  ClientAnswer,
  ClientQuestions,
  EarlierRounds,
  adminStatus,
  inputClass,
} from "@/app/admin/clients/[id]/setup/shared";
import { FlowLayout, FlowPanel, flowButton } from "@/components/flow/flow-layout";
import { InfoButton } from "@/components/flow/modal-button";

const hasContent = emailCopyHasContent;

function typedDraftMessage(result: { drafted: string[]; failed: { key: string; error: string }[]; knownLeftOut: number }) {
  const parts = [`Drafted ${result.drafted.length} group${result.drafted.length === 1 ? "" : "s"} and saved.`];
  if (result.failed.length) {
    parts.push(`Not written (kept as before): ${result.failed.map((item) => `${item.key} (${item.error})`).join("; ")}.`);
  }
  if (result.knownLeftOut) {
    parts.push(`${result.knownLeftOut} fund${result.knownLeftOut === 1 ? "" : "s"} the client knows ${result.knownLeftOut === 1 ? "is" : "are"} left out.`);
  }
  parts.push("Edit, then push.");
  return parts.join(" ");
}

/** The copy as Rupert edits it: no reply and no questions (those live on the published version). */
function editable(value: unknown): EmailCopyPayload {
  return { ...asEmailCopy(value), admin_note: undefined, questions: undefined };
}

export function EmailCopyPanel({
  clientId,
  item,
  row,
  to,
  tierCounts,
  listScheme,
  sourceMode = false,
  narrative,
  company,
  claudeReady,
  pushWarning = null,
  aside,
}: {
  /** Shown at the very top of the left column: the step's feedback inbox. */
  aside?: React.ReactNode;
  clientId: string;
  item: SetupItem;
  row: SetupStepState | null;
  /** The client's email address. */
  to: string;
  /** Funds per tier of the confirmed investor list, in its own scheme. */
  tierCounts: { tier: FitTier; count: number }[];
  /** How the confirmed investor list groups its funds. New copy follows it. */
  listScheme: TierScheme;
  /** The confirmed list comes from the matching Plan: the copy is written by source. */
  sourceMode?: boolean;
  /** The narrative the emails are written from. */
  narrative: CopyNarrative;
  /** The company at a glance, shown above the narrative. */
  company: CompanyInfo;
  claudeReady: boolean;
  /** Core contacts not written and approved yet: the copy can't be pushed. */
  pushWarning?: string | null;
}) {
  const initial = useMemo(() => {
    const draft = editable(row?.draft);
    const published = editable(row?.published);
    const found = hasContent(draft) ? draft : hasContent(published) ? published : null;
    // Lists from the matching Plan only ever have copy by source: anything
    // else (an empty or older copy) starts as empty copy by source.
    if (sourceMode) {
      return found?.copy_version === SOURCE_COPY_VERSION
        ? found
        : ({ ...emptyEmailCopy(listScheme), copy_version: 3, by_source: { groups: [], opt_out_line: "" } } satisfies EmailCopyPayload);
    }
    return found ?? emptyEmailCopy(listScheme);
  }, [row, listScheme, sourceMode]);
  const initialEmail = asClientEmail(
    row?.draft && typeof row.draft === "object"
      ? (row.draft as Record<string, unknown>).client_email
      : null,
  );

  const [copy, setCopy] = useState<EmailCopyPayload>(initial);
  const [savedKey, setSavedKey] = useState(JSON.stringify(initial));
  const [tier, setTier] = useState<FitTier>(1);
  const [drafting, setDrafting] = useState(false);
  // The draft's save state, shown on the editor itself; and "save now" for its button.
  const [saveState, setSaveState] = useState<DraftSaveState>("saved");
  const saveRef = useRef<(() => void) | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const problems = emailCopyProblems(copy);
  const changesRequested = row?.status === "changes_requested";
  const copyScheme: TierScheme = copy.tier_scheme ?? "three";
  const tiers = fitTiersFor(copyScheme);
  const schemeMismatch = copyScheme !== listScheme;
  const activeTier: FitTier = tiers.some((entry) => entry.tier === tier) ? tier : 1;
  // Lists from the matching Plan are written by source (copy v3); four-tier
  // lists by fund type (copy v2). Older copy stays as it was.
  const bySource = sourceMode;
  const byType = !bySource && listScheme === "four";
  const sourceView = bySource || copy.copy_version === SOURCE_COPY_VERSION;
  const typedMode = !sourceView && (copy.copy_version === 2 || (byType && !hasContent(copy)));
  const clientNotes = row?.response?.item_notes ?? {};
  // Real leads to preview each email with; reloaded when the groups change.
  const [previewLeads, setPreviewLeads] = useState<PreviewLeads>({});
  const groupsKey = copy.typed ? [...copy.typed.core, ...copy.typed.others].map((g) => g.type).join(",") + copy.typed.core.length : "";
  useEffect(() => {
    if (!groupsKey) return;
    let live = true;
    void loadPanel("leads", clientId).then((result) => {
      if (live && result.ok) setPreviewLeads(result.leads);
    });
    return () => {
      live = false;
    };
  }, [clientId, groupsKey]);

  // Copy by source is written by hand: the confirmed Plan gives the groups to
  // write and the funds to preview with.
  const [workspace, setWorkspace] = useState<SourceWorkspace | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  useEffect(() => {
    if (!bySource) return;
    let live = true;
    void loadPanel("source", clientId)
      .then((result) => {
        if (!live) return;
        if (!result.ok) return setWorkspaceError(result.error);
        setWorkspace(result.workspace);
        // A group with nothing written yet is not an unsaved change.
        const fill = (value: EmailCopyPayload): EmailCopyPayload => {
          const current = value.by_source ?? asSourceCopy(null);
          const next = withPlanGroups(current, result.workspace);
          return next === current ? value : { ...value, by_source: next };
        };
        setCopy(fill);
        setSavedKey((key) => JSON.stringify(fill(JSON.parse(key) as EmailCopyPayload)));
      })
      .catch((err) => live && setWorkspaceError(err instanceof Error ? err.message : "Unable to load the plan's funds."));
    return () => {
      live = false;
    };
  }, [clientId, bySource]);

  function tierName(value: FitTier) {
    return tiers.find((entry) => entry.tier === value)?.label ?? `Tier ${value}`;
  }

  async function startListScheme() {
    const count = listScheme === "four" ? "four" : "three";
    if (
      !(await askConfirm(
        `Start a new ${count}-tier copy to match the investor list? It replaces this draft (the copy already sent to the client is not changed).`,
      ))
    ) {
      return;
    }
    setCopy(emptyEmailCopy(listScheme));
    setTier(1);
  }

  function update(index: number, field: "subject" | "body", value: string) {
    setCopy((current) => {
      const key = `${activeTier}` as const;
      const emails = tierEmails(current, activeTier).map((email, position) =>
        position === index ? { ...email, [field]: value } : email,
      );
      return { ...current, tiers: { ...current.tiers, [key]: emails } };
    });
  }

  async function onDraft() {
    if (
      hasContent(copy) &&
      !(await askConfirm(
        changesRequested
          ? "Rebuild the emails with the client's requested changes? It replaces the current draft."
          : "Draft the emails with AI? It replaces the current draft.",
      ))
    ) {
      return;
    }
    setDrafting(true);
    setMessage(null);
    try {
      if (byType) {
        const result = await draftClientTypedCopy(clientId, null);
        if (!result.ok) {
          setMessage({ kind: "error", text: result.error });
          return;
        }
        setCopy(result.copy);
        setSavedKey(JSON.stringify(result.copy));
        setMessage({ kind: result.failed.length ? "error" : "ok", text: typedDraftMessage(result) });
        return;
      }
      const result = await draftClientEmailCopy(clientId);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      setCopy(result.copy);
      setSavedKey(JSON.stringify(result.copy));
      setMessage({ kind: "ok", text: "Draft ready and saved. Edit it, then push." });
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : "Unable to draft the emails.",
      });
    } finally {
      setDrafting(false);
    }
  }

  /** Redrafts one group. Local edits to the other groups are kept. */
  async function onRedraft(key: string) {
    const current = copy.typed;
    if (!current) return;
    if (!(await askConfirm("Redraft this group with AI? Its emails are replaced; every other group stays as it is."))) return;
    setDrafting(true);
    setMessage(null);
    try {
      const result = await draftClientTypedCopy(clientId, [key]);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      const [section, type] = key.split(":") as ["core" | "others", string];
      const written = result.copy.typed?.[section].find((group) => group.type === type);
      // The server saved its merge; the editor keeps unsaved edits elsewhere.
      setSavedKey(JSON.stringify(result.copy));
      if (written) {
        setCopy((existing) => {
          const typed = existing.typed ?? current;
          return {
            ...existing,
            typed: { ...typed, [section]: typed[section].map((group) => (group.type === type ? written : group)) },
          };
        });
      }
      setMessage({ kind: result.failed.length ? "error" : "ok", text: typedDraftMessage(result) });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to redraft." });
    } finally {
      setDrafting(false);
    }
  }

  async function copyFromTier(source: FitTier) {
    if (
      !(await askConfirm(
        `Replace the ${tierName(activeTier)} emails with a copy of ${tierName(source)}?`,
      ))
    ) {
      return;
    }
    setCopy((current) => ({
      ...current,
      tiers: {
        ...current.tiers,
        [`${activeTier}`]: tierEmails(current, source).map((email) => ({ ...email })),
      },
    }));
  }

  const status = adminStatus(item);
  const intro = bySource
    ? undefined
    : byType
      ? "Written by fund type, in the styles set under Emails → Investor email styles. Core: an approach and a template per fund type; each Core contact later gets a personal version from {{quick_fact}}. Sphere, Tier 3 and Tier 4: one sequence per fund type, with a line per tier as {{tier_line}}. Funds the client marked as known are left out."
      : "A first email and two follow-ups for each fit tier. Leave a follow-up subject blank to send it in the same thread. Use placeholders like {{first_name}} and {{fund_name}} for personal details.";

  const tabClass = (active: boolean) =>
    `w-full rounded-md px-md py-sm text-left text-body-sm transition-colors duration-hover ${
      active
        ? "bg-primary text-white"
        : "border border-border bg-surface text-secondary hover:text-heading"
    }`;

  const legacyTiers = !typedMode && !sourceView;
  const left = (
    <>
      {aside}
      <FlowPanel
        tone={item.status === "waiting" ? "mine" : "plain"}
        title={item.title}
        meta={status.label}
        actions={
          intro ? (
            <InfoButton title="About Email Copy">
              <p>{intro}</p>
            </InfoButton>
          ) : undefined
        }
      >
        <p className="text-body-sm text-muted">{sendStatus(row)}</p>
        <ClientAnswer row={row} hideWaiting />
        <ClientQuestions clientId={clientId} step="email_copy" row={row} />
        <EarlierRounds row={row} />
      </FlowPanel>
      {bySource ? null : (
        <FlowPanel>
          <button
            type="button"
            className={`${flowButton} w-full`}
            disabled={drafting || !claudeReady}
            onClick={onDraft}
          >
            {drafting
              ? "Drafting…"
              : changesRequested
                ? "Rebuild with Client's Changes"
                : byType
                  ? "Draft by Fund Type"
                  : "Draft with AI"}
          </button>
          <p className="text-body-sm text-muted" aria-live="polite">
            {drafting
              ? byType
                ? "Writing the copy for each fund type. Usually under a minute."
                : `Writing the ${tiers.length * 3} emails. Usually under a minute.`
              : !claudeReady
                ? "Claude is not configured (ANTHROPIC_API_KEY)."
                : byType
                  ? "Uses the AI Agents → Email copy by fund type instructions."
                  : "Uses the AI Agents → Email copy instructions."}
          </p>
          {message ? (
            <p
              className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-success"}`}
              role={message.kind === "error" ? "alert" : "status"}
            >
              {message.text}
            </p>
          ) : null}
        </FlowPanel>
      )}
      {byType && !typedMode ? (
        <p role="alert" className="rounded-md border border-warning/40 px-md py-sm text-body-sm text-warning">
          This copy has one sequence per tier. Click Draft by fund type to rewrite it by fund type (it replaces this draft;
          the copy already sent to the client is not changed).
        </p>
      ) : null}
      {schemeMismatch && !typedMode && !bySource ? (
        <div role="alert" className="rounded-md border border-warning/40 px-md py-sm text-body-sm text-warning">
          This copy has {copyScheme === "four" ? "four" : "three"} tiers; the confirmed investor list has{" "}
          {listScheme === "four" ? "four" : "three"}.{" "}
          <button type="button" className="text-primary underline hover:text-primary-hover" onClick={startListScheme}>
            Start a {listScheme === "four" ? "four" : "three"}-tier copy
          </button>
        </div>
      ) : null}
      {legacyTiers ? (
        <FlowPanel title="Tier">
          <div className="grid gap-xs" role="tablist" aria-label="Tier">
            {tiers.map((entry) => {
              const count = schemeMismatch ? 0 : tierCounts.find((item) => item.tier === entry.tier)?.count ?? 0;
              return (
                <button
                  key={entry.tier}
                  type="button"
                  role="tab"
                  aria-selected={activeTier === entry.tier}
                  className={tabClass(activeTier === entry.tier)}
                  onClick={() => setTier(entry.tier)}
                >
                  {entry.label} · {entry.detail}
                  {count ? ` · ${count}` : ""}
                </button>
              );
            })}
          </div>
          <span className="flex flex-wrap gap-xs text-body-sm text-muted">
            Copy from:
            {tiers.filter((entry) => entry.tier !== activeTier).map((entry) => (
              <button
                key={entry.tier}
                type="button"
                className="text-primary hover:text-primary-hover"
                onClick={() => copyFromTier(entry.tier)}
              >
                {entry.label}
              </button>
            ))}
          </span>
        </FlowPanel>
      ) : null}
      {pushWarning && typedMode ? (
        <p className="text-body-sm text-warning">
          Before pushing: {pushWarning}{" "}
          <a href="#setup-core-contacts" className="text-primary underline hover:text-primary-hover">
            Go to Core contacts
          </a>
        </p>
      ) : null}
      {problems.length > 0 ? (
        <p className="text-body-sm text-muted">
          Before pushing: {problems.join(" ")}
        </p>
      ) : null}
      <DocumentStep
        clientId={clientId}
        step="email_copy"
        item={item}
        row={row}
        to={to}
        draft={copy}
        initialEmail={initialEmail}
        dirty={JSON.stringify(copy) !== savedKey}
        onSaved={() => setSavedKey(JSON.stringify(copy))}
        problem={[...problems, ...(pushWarning && typedMode ? [pushWarning] : [])].join(" ") || null}
        busy={drafting}
        autoSave
        confirmChoice
        onSaveState={setSaveState}
        saveRef={saveRef}
        pushSummary={bySource ? "" : "Pushes the emails above to the client's portal as a new version, and sends them this email. They confirm there, ask a question, or ask for changes."}
        clientPreview={
          <EmailCopyReview
            copy={copy}
            counts={schemeMismatch ? [] : tierCounts}
            version={(row?.version ?? 0) + 1}
            open={false}
            sentNotes={{}}
            readOnly
          />
        }
      />
    </>
  );

  const right = (
    <>
      {sourceView ? (
        copy.by_source && copy.by_source.groups.length ? (
          <SourceCopyEditor
            copy={copy.by_source}
            onChange={(by_source) => setCopy((current) => ({ ...current, by_source }))}
            clientNotes={clientNotes}
            narrative={narrative}
            company={company}
            workspace={workspace}
            saveState={saveState}
            onSaveNow={() => saveRef.current?.()}
            // Under the emails, in the wide column.
            between={
        <InstantlySyncPanel
                clientId={clientId}
                version={row?.version ?? 0}
                status={row?.status ?? null}
                dirty={copyTextKey(asSourceCopy(copy.by_source)) !== copyTextKey(asEmailCopy(row?.published).by_source)}
                copy={asSourceCopy(copy.by_source)}
                onImport={(imported) => setCopy((current) => (current.by_source ? { ...current, by_source: withImportedCopy(current.by_source, imported) } : current))}
              />
            }
          />
        ) : (
          <FlowPanel title="Email Copy">
            <p className={`text-body-sm ${workspaceError ? "text-error" : "text-muted"}`} role={workspaceError ? "alert" : undefined}>
              {workspaceError ?? (bySource ? "Loading the plan's funds…" : "No copy yet.")}
            </p>
          </FlowPanel>
        )
      ) : null}
      {typedMode ? (
        copy.typed ? (
          <TypedCopyEditor
            typed={copy.typed}
            onChange={(typed) => setCopy((current) => ({ ...current, typed }))}
            onRedraft={onRedraft}
            busy={drafting}
            canDraft={claudeReady}
            clientNotes={clientNotes}
            previewLeads={previewLeads}
          />
        ) : (
          <FlowPanel title="Email Copy">
            <p className="text-body-sm text-muted">
              No copy yet. Click Draft by fund type: it groups the confirmed list&apos;s funds by type and writes each group
              in its style.
            </p>
          </FlowPanel>
        )
      ) : null}
      {legacyTiers ? (
        <FlowPanel title="Email Copy">
          <ol className="space-y-lg">
            {tierEmails(copy, activeTier).map((email, index) => (
              <li key={`${activeTier}-${index}`}>
                <p className="text-label uppercase tracking-label text-muted">
                  {EMAIL_SEQUENCE_LABELS[index]}
                </p>
                <input
                  className={`${inputClass} mt-sm`}
                  value={email.subject}
                  maxLength={300}
                  onChange={(event) => update(index, "subject", event.target.value)}
                  placeholder={index === 0 ? "Subject" : "Subject (blank = same thread)"}
                  aria-label={`${tierName(activeTier)} ${EMAIL_SEQUENCE_LABELS[index]} subject`}
                />
                <EmailBodyField
                  className={inputClass}
                  value={email.body}
                  onChange={(value) => update(index, "body", value)}
                  placeholder="Body"
                  label={`${tierName(activeTier)} ${EMAIL_SEQUENCE_LABELS[index]} body`}
                />
              </li>
            ))}
          </ol>
        </FlowPanel>
      ) : null}
    </>
  );

  return (
    <section id={`setup-${item.id}`} className={`mt-lg ${item.status === "open" ? "opacity-60" : ""}`}>
      <FlowLayout left={left} right={right} />
    </section>
  );
}
