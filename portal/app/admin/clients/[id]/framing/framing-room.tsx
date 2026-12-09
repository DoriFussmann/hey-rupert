"use client";
import { askConfirm } from "@/components/confirm-dialog";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  addLinkedinFileAction,
  buildBriefAction,
  createLinkedinUploadAction,
  removeLinkedinFileAction,
  resetBriefAction,
  skipLinkedinAction,
  restoreBriefVersionAction,
  saveBriefSectionsAction,
  saveSellingPointsAction,
  scoreSellingPointsAction,
  saveDeckAction,
  saveFounderQuestionsAction,
  saveNarrativeAction,
  scoreDeckAction,
  writeDeckFeedbackAction,
  createNarrativeAction,
} from "@/app/admin/brief-actions";
import { inputClass, primaryButton, secondaryButton } from "@/app/admin/clients/[id]/setup/shared";
import { createSetupUpload } from "@/app/admin/agent-actions";
import { applyNarrativeChanges, draftSetupEmail, saveSetupDraft, sendSetupDocument } from "@/app/admin/setup-actions";
import { EmailBodyField } from "@/components/email-body-field";
import { FlowLayout, FlowPanel } from "@/components/flow/flow-layout";
import { InfoButton, ModalButton } from "@/components/flow/modal-button";

/** Text written as "- " lines shows as a bullet list; anything else as a paragraph. */
function Bullets({ text, className = "" }: { text: string; className?: string }) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const bulleted = lines.length > 0 && lines.every((line) => /^([-*•]|\d+[.)])\s+/.test(line));
  if (!bulleted) return <p className={`whitespace-pre-wrap ${className}`}>{text}</p>;
  return (
    <ul className={`list-disc space-y-xs pl-lg ${className}`}>
      {lines.map((line, index) => (
        <li key={index}>{line.replace(/^([-*•]|\d+[.)])\s+/, "")}</li>
      ))}
    </ul>
  );
}

const smallButton =
  "rounded-md border border-border bg-surface px-sm py-px text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
import { AutoTextarea } from "@/components/email-body-field";
import { DropSummary as Summary } from "@/components/drop-summary";
import { MarkdownBody } from "@/components/markdown-body";
import {
  ABSTRACT_HINT,
  QUESTIONS_HINT,
  SELLING_POINTS_CHOSEN,
  abstractBullets,
  abstractCard,
  type SellingPoint,
  DECK_TOPICS_PER_CLIENT,
  briefQuestions,
  deckTopic,
  type BriefTopic,
  type CompanyBrief,
  type FounderQuestion,
  type DeckFile,
  type DeckLink,
  type DeckTopic,
  titleCase,
  NARRATIVE_OUT_OF_DATE,
  narrativeOutOfDate,
} from "@/lib/brief";
import type { BriefFiles, BriefNarrative, BriefVersionRow } from "@/lib/brief-server";
import type { NarrativeStatement } from "@/lib/setup";
import { createClient } from "@/lib/supabase/client";
import { MATERIALS_BUCKET } from "@/lib/setup";
import { formatDateAtTime } from "@/lib/format";

type Notice = { kind: "ok" | "error"; text: string } | null;
type ActionResult = { ok: true; brief: CompanyBrief } | { ok: false; error: string };

const card = "rounded-card border border-border bg-surface";
const label = "text-label uppercase tracking-label text-muted";

export function FramingRoom({
  clientId,
  initialBrief,
  initialVersions,
  founderQuestions,
  topics,
  initialLinkedin,
  linkedinError,
  linkedinUrls,
  sellingPoints,
  deckTopics,
  narrative,
  canBuild,
  buildNote,
  claudeReady,
  founderName,
  clientEmail,
  aside,
}: {
  clientId: string;
  founderName: string;
  clientEmail: string;
  /** Shown at the top of the left column: the client's comments. */
  aside?: ReactNode;
  initialBrief: CompanyBrief | null;
  initialVersions: BriefVersionRow[];
  founderQuestions: FounderQuestion[];
  topics: BriefTopic[];
  initialLinkedin: BriefFiles;
  linkedinError: string | null;
  /** LinkedIn profile links the founder gave, to open and save as PDF. */
  linkedinUrls: string[];
  sellingPoints: SellingPoint[];
  deckTopics: DeckTopic[];
  narrative: BriefNarrative;
  canBuild: boolean;
  buildNote: string | null;
  claudeReady: boolean;
}) {
  const [brief, setBrief] = useState<CompanyBrief | null>(initialBrief);
  const [versions, setVersions] = useState<BriefVersionRow[]>(initialVersions);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  // Errors show under the header; bring them into view, since the button
  // clicked may be far down the page.
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice?.kind === "error") noticeRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [notice]);
  const [linkedin, setLinkedin] = useState<BriefFiles>(initialLinkedin);
  const linkedinReady = linkedin.linkedin.length > 0 || linkedin.skipped;

  function adopt(next: CompanyBrief) {
    setBrief(next);
    setVersions((current) => [
      { version: next.version, note: next.note, createdBy: next.createdBy, createdAt: next.createdAt },
      ...current.filter((row) => row.version !== next.version),
    ]);
  }

  async function run(key: string, work: () => Promise<ActionResult>, ok?: string) {
    setBusy(key);
    setNotice(null);
    try {
      const result = await work();
      if (!result.ok) {
        setNotice({ kind: "error", text: result.error });
        return false;
      }
      adopt(result.brief);
      if (ok) setNotice({ kind: "ok", text: ok });
      return true;
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
      return false;
    } finally {
      setBusy(null);
    }
  }

  // The first time the room opens after the intake, Rupert builds the brief on his own.

  const building = busy === "build";
  const sent = narrative.version > 0;
  // The selling points were confirmed after the narrative was finalized: the narrative still has the old wording.
  const narrativeStale = Boolean(brief) && narrativeOutOfDate(brief?.points.confirmed_at, narrative.finalized_at);
  // The same checks as Send to Client, as links to each part.
  const parts = brief
    ? [
        { href: "#brief-abstract", label: "Company Brief", state: `Version ${brief.version}`, done: true },
        { href: "#brief-selling-points", label: "3 Strongest Selling Points", state: brief.points.confirmed_at ? "Confirmed" : "Not confirmed", done: Boolean(brief.points.confirmed_at) },
        {
          href: "#brief-outreach-narrative",
          label: "Outreach Narrative",
          state: narrativeStale ? "Out of date" : narrative.finalized_at ? "Finalized" : "Not finalized",
          done: Boolean(narrative.finalized_at) && !narrativeStale,
        },
        { href: "#brief-materials-feedback", label: "Company Materials Feedback", state: brief.deck.confirmed_at ? "Confirmed" : "Not confirmed", done: Boolean(brief.deck.confirmed_at) },
        { href: "#brief-founder-questions", label: "Questions for the Founder", state: narrative.questions_confirmed_at ? "Confirmed" : "Not confirmed", done: Boolean(narrative.questions_confirmed_at) },
        {
          href: "#brief-send",
          label: "Send to Client",
          state:
            narrative.status === "confirmed"
              ? "Client confirmed"
              : narrative.status === "changes_requested"
                ? "Client asked for changes"
                : sent
                  ? `Sent (v${narrative.version})`
                  : "Not sent",
          done: narrative.status === "confirmed",
        },
      ]
    : [];

  return (
    <FlowLayout
      left={
        <>
          {aside}
          {notice ? (
            <p ref={noticeRef} role={notice.kind === "error" ? "alert" : "status"} className={`scroll-mt-lg text-body-sm ${notice.kind === "ok" ? "text-success" : "text-error"}`}>
              {notice.text}
            </p>
          ) : null}
          {!claudeReady ? <p className="text-body-sm text-warning">Claude is not configured (ANTHROPIC_API_KEY).</p> : null}

          {brief ? (
            <FlowPanel title="Parts">
              <ol className="grid gap-xs text-body-sm">
                {parts.map((part) => (
                  <li key={part.href}>
                    <a href={part.href} className="flex items-baseline justify-between gap-sm no-underline hover:text-heading">
                      <span className="min-w-0 text-heading">
                        <span className={part.done ? "text-success" : "text-muted"} aria-hidden="true">
                          {part.done ? "✓" : "○"}
                        </span>{" "}
                        {part.label}
                      </span>
                      <span className={`shrink-0 ${part.done ? "text-success" : "text-muted"}`}>{part.state}</span>
                    </a>
                  </li>
                ))}
              </ol>
            </FlowPanel>
          ) : null}

          <FlowPanel
            title="Company Brief"
            actions={
              versions.length > 1 ? (
                <ModalButton label={`History (${versions.length})`} title={`History (${versions.length} Versions)`}>
                  {/* Restore is in this dialog: its result shows here too. */}
                  {notice ? (
                    <p role={notice.kind === "error" ? "alert" : "status"} className={`mb-md text-body-sm ${notice.kind === "ok" ? "text-success" : "text-error"}`}>
                      {notice.text}
                    </p>
                  ) : null}
                  <ul className="grid gap-xs text-body-sm">
                    {versions.map((row) => (
                      <li key={row.version} className="flex flex-wrap items-baseline gap-sm">
                        <span className="text-heading">v{row.version}</span>
                        <span className="text-muted">{formatDateAtTime(row.createdAt)}</span>
                        <span className="text-secondary">{row.note}</span>
                        {brief && row.version !== brief.version ? (
                          <button
                            type="button"
                            className="text-primary disabled:opacity-40"
                            disabled={busy !== null}
                            onClick={async () => {
                              if (!(await askConfirm(`Put version ${row.version} back? It becomes a new version; nothing is lost.`))) return;
                              void run(`restore-${row.version}`, () => restoreBriefVersionAction(clientId, row.version), `Version ${row.version} restored.`);
                            }}
                          >
                            Restore
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </ModalButton>
              ) : null
            }
          >
            <p className="text-body-sm text-muted">
              {brief
                ? `Version ${brief.version} · ${formatDateAtTime(brief.createdAt)}${brief.note ? ` · ${brief.note}` : ""}`
                : building
                  ? "Rupert is reading everything and researching the founder and company. This takes 1–4 minutes; keep this page open."
                  : canBuild && !linkedinReady
                    ? "Upload the founder's LinkedIn PDFs below (or skip), then click Build Brief."
                    : canBuild
                    ? "Not built yet."
                    : (buildNote ?? "Not available yet.")}
            </p>
            {!brief && buildNote && canBuild ? <p className="text-body-sm text-warning">{buildNote}</p> : null}
            <div className="grid gap-sm">
              <button
                type="button"
                className={`${brief ? secondaryButton : primaryButton} w-full`}
                disabled={busy !== null || !canBuild || !claudeReady || (!brief && !linkedinReady)}
                title={!brief && !linkedinReady ? "Upload the founder's LinkedIn PDF, or click Skip, first." : undefined}
                onClick={async () => {
                  if (brief && !(await askConfirm("Rebuild the brief from scratch? The current version stays in the history."))) return;
                  void run("build", () => buildBriefAction(clientId), "Brief rebuilt.");
                }}
              >
                {building ? "Building…" : brief ? "Rebuild Brief" : "Build Brief"}
              </button>
              {brief || linkedin.linkedin.length > 0 || linkedin.skipped ? (
                <button
                  type="button"
                  className={`${secondaryButton} w-full`}
                  disabled={busy !== null}
                  onClick={async () => {
                    if (
                      !(await askConfirm(
                        "Start over? This deletes the brief and its history, the selling points, the deck feedback, the questions, and a narrative draft that was never sent. The intake, company materials (including the LinkedIn PDFs) and links stay.",
                      ))
                    )
                      return;
                    setBusy("reset");
                    void resetBriefAction(clientId)
                      .then((result) => {
                        if (!result.ok) setNotice({ kind: "error", text: result.error });
                        else window.location.reload();
                      })
                      .finally(() => setBusy(null));
                  }}
                >
                  {busy === "reset" ? "Clearing…" : "Start Over"}
                </button>
              ) : null}
              <a
                href={`/admin/clients/${clientId}/brief-pack`}
                className={`${secondaryButton} w-full text-center no-underline`}
                title="Everything an AI needs, with instructions, as one Markdown file. Attach the deck and LinkedIn PDFs alongside it."
              >
                Download for AI
              </a>
            </div>
          </FlowPanel>

          <LinkedinCard
            clientId={clientId}
            files={linkedin}
            error={linkedinError}
            urls={linkedinUrls}
            founderName={founderName}
            hasBrief={Boolean(brief)}
            disabled={busy !== null}
            onChange={setLinkedin}
          />

          {brief ? <SendStage clientId={clientId} brief={brief} narrative={narrative} clientEmail={clientEmail} claudeReady={claudeReady} /> : null}
        </>
      }
      right={
        brief ? (
          <>
            <AbstractCard
              value={brief.sections.abstract ?? ""}
              disabled={busy !== null}
              onSave={(value) => run("abstract", () => saveBriefSectionsAction(clientId, { ...brief.sections, abstract: value }, "Edited the abstract."), "Abstract saved.")}
            />
            <FlowPanel>
              <details className="group/drop">
                <Summary>Full Brief: {topics.filter((topic) => topic.enabled).length} Topics and the Questions</Summary>
                <div className="mt-md grid gap-md">
                  <div className="grid gap-md">
                    {topics
                      .filter((topic) => topic.enabled)
                      .map((topic) => (
                        <SectionCard
                          key={topic.id}
                          sectionKey={topic.id}
                          title={topic.title}
                          hint={topic.guidance}
                          value={brief.sections[topic.id] ?? ""}
                          disabled={busy !== null}
                          onSave={(value) =>
                            run(topic.id, () => saveBriefSectionsAction(clientId, { ...brief.sections, [topic.id]: value }, `Edited ${topic.title}.`), `${topic.title} saved.`)
                          }
                        />
                      ))}
                  </div>
                  <SectionCard
                    sectionKey="questions"
                    title="Questions for the Founder"
                    hint={QUESTIONS_HINT}
                    value={brief.sections.questions ?? ""}
                    disabled={busy !== null}
                    onSave={(value) => run("questions", () => saveBriefSectionsAction(clientId, { ...brief.sections, questions: value }, "Edited the questions."), "Questions saved.")}
                  />
                </div>
              </details>
            </FlowPanel>
            <PointsPanel clientId={clientId} brief={brief} list={sellingPoints} busy={busy} run={run} claudeReady={claudeReady} />
            <NarrativeStage
              clientId={clientId}
              narrative={narrative}
              pointsConfirmed={Boolean(brief.points.confirmed_at)}
              outOfDate={narrativeStale}
              busy={busy}
              setBusy={setBusy}
            />
            <FeedbackStage
              clientId={clientId}
              brief={brief}
              topics={deckTopics}
              narrativeFinalized={Boolean(narrative.finalized_at)}
              busy={busy}
              run={run}
              claudeReady={claudeReady}
            />
            <QuestionsStage
              clientId={clientId}
              brief={brief}
              narrative={narrative}
              feedbackConfirmed={Boolean(brief.deck.confirmed_at)}
              busy={busy}
              setBusy={setBusy}
            />
            <ClientReply narrative={narrative} founderQuestions={founderQuestions} />
          </>
        ) : (
          <FlowPanel title="Company Brief">
            <p className="text-body-sm text-muted">No brief yet.</p>
          </FlowPanel>
        )
      }
    />
  );
}

function SectionCard({
  sectionKey,
  title,
  hint,
  value,
  disabled,
  onSave,
}: {
  sectionKey: string;
  title: string;
  hint: string;
  value: string;
  disabled: boolean;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!editing) setText(value);
  }, [value, editing]);

  return (
    <section id={`brief-${sectionKey}`} className={`${card} px-lg py-md`}>
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="flex min-w-0 items-center gap-sm">
          <h3 className="text-h4">{titleCase(title)}</h3>
          <InfoButton title={titleCase(title)}>
            <p>{hint}</p>
          </InfoButton>
        </div>
        {editing ? (
          <div className="flex gap-sm">
            <button type="button" className={secondaryButton} onClick={() => { setText(value); setEditing(false); }}>
              Cancel
            </button>
            <button
              type="button"
              className={primaryButton}
              disabled={disabled || text === value}
              onClick={() => void onSave(text).then((saved) => saved && setEditing(false))}
            >
              Save
            </button>
          </div>
        ) : (
          <button type="button" className={secondaryButton} disabled={disabled} onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      <div className="mt-md">
        {editing ? (
          <AutoTextarea className={`${inputClass} font-mono`} value={text} aria-label={title} onChange={(event) => setText(event.target.value)} />
        ) : (
          <MarkdownBody content={value} emptyLabel="Empty." className="sow-markdown text-body-sm" />
        )}
      </div>
    </section>
  );
}

/** A stage's number and title, for a FlowPanel's title. */
function StageTitle({ n, title }: { n: number; title: string }) {
  return (
    <span className="inline-flex items-center gap-sm">
      <span className="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-background text-body-sm text-heading">{n}</span>
      {title}
    </span>
  );
}

/** Where a stage stands. */
function StageChip({ status, tone }: { status: string; tone: "done" | "open" | "locked" }) {
  const chip =
    tone === "done"
      ? "bg-success/10 text-success border-success/30"
      : tone === "open"
        ? "bg-primary-tint text-primary border-primary/30"
        : "bg-background text-muted border-border";
  return <span className={`rounded-full border px-sm py-px text-body-sm ${chip}`}>{status}</span>;
}

/**
 * Stage 2: the Outreach Narrative. A short statement to the founder: we
 * don't pitch ten points, these are the three strongest, in this order; do
 * you confirm? Made from the confirmed selling points, edited, finalized.
 */
function NarrativeStage({
  clientId,
  narrative,
  pointsConfirmed,
  outOfDate,
  busy,
  setBusy,
}: {
  clientId: string;
  narrative: BriefNarrative;
  pointsConfirmed: boolean;
  /** The selling points were confirmed after this was finalized. */
  outOfDate: boolean;
  busy: string | null;
  setBusy: (value: string | null) => void;
}) {
  const router = useRouter();
  const empty: NarrativeStatement = { intro: "", points: [], closing: "" };
  const [text, setText] = useState<NarrativeStatement>(narrative.statement ?? empty);
  const [notice, setNotice] = useState<Notice>(null);
  useEffect(() => setText(narrative.statement ?? empty), [narrative.statement]); // eslint-disable-line react-hooks/exhaustive-deps
  const finalized = Boolean(narrative.finalized_at);
  const has = Boolean(narrative.statement);
  const changed = JSON.stringify(text) !== JSON.stringify(narrative.statement ?? empty);
  const changesRequested = narrative.status === "changes_requested";

  async function act(key: string, work: () => Promise<{ ok: true } | { ok: false; error: string }>, ok: string) {
    setBusy(key);
    setNotice(null);
    try {
      const result = await work();
      if (!result.ok) setNotice({ kind: "error", text: result.error });
      else {
        setNotice({ kind: "ok", text: ok });
        router.refresh();
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
    } finally {
      setBusy(null);
    }
  }

  async function create() {
    if (has && !(await askConfirm("Make the narrative again from the confirmed selling points? The three points are replaced; your opening and closing stay."))) return;
    void act("narrative-create", () => createNarrativeAction(clientId), "Narrative made from the selling points. Edit it, then Finalize.");
  }

  const setPoint = (index: number, patch: Partial<{ title: string; claim: string }>) =>
    setText((current) => ({ ...current, points: current.points.map((point, at) => (at === index ? { ...point, ...patch } : point)) }));

  return (
    <FlowPanel
      id="brief-outreach-narrative"
      title={<StageTitle n={2} title="Outreach Narrative" />}
      meta={
        <StageChip
          status={finalized && outOfDate ? "Out of date" : finalized ? "Finalized" : has ? "Draft" : pointsConfirmed ? "Ready" : "After the selling points"}
          tone={finalized && !outOfDate ? "done" : pointsConfirmed ? "open" : "locked"}
        />
      }
      actions={
        <>
          <InfoButton title="Outreach Narrative">
            <p>
              What the founder confirms: we don&apos;t pitch ten points, these are the three strongest, in this order. It&apos;s the positioning, not the pitch or the emails. Nothing goes to the client until stage 4.
            </p>
          </InfoButton>
          {!finalized ? (
            <button
              type="button"
              className={has ? secondaryButton : primaryButton}
              disabled={busy !== null || !pointsConfirmed}
              title={pointsConfirmed ? undefined : "Confirm & Finalize the selling points first."}
              onClick={create}
            >
              {busy === "narrative-create" ? "Making…" : has ? "Refresh From Selling Points" : "Create Narrative"}
            </button>
          ) : null}
        </>
      }
    >
      {finalized && outOfDate ? (
        <p role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-md py-sm text-body-sm text-heading">
          {NARRATIVE_OUT_OF_DATE}
        </p>
      ) : null}
      {changesRequested && narrative.client_note ? (
        <div className="rounded-md border border-warning/30 bg-surface px-md py-sm">
          <p className="text-label uppercase tracking-label text-warning">The Client Asked for Changes</p>
          <p className="mt-xs whitespace-pre-wrap text-body-sm text-body">{narrative.client_note}</p>
        </div>
      ) : null}

      {has ? (
        finalized ? (
          <div className="grid gap-sm">
            <p className="max-w-prose whitespace-pre-wrap text-body-sm text-body">{text.intro}</p>
            <ol className="flex flex-col gap-sm">
              {text.points.map((point, index) => (
                <li key={index} className="flex flex-col gap-xs rounded-md border border-primary/30 bg-primary-tint px-md py-sm">
                  <p className="text-label uppercase tracking-label text-primary">#{index + 1}</p>
                  <p className="text-body text-heading">{titleCase(point.title)}</p>
                  <Bullets text={point.claim} className="text-body-sm text-body" />
                </li>
              ))}
            </ol>
            <p className="max-w-prose whitespace-pre-wrap text-body-sm text-body">{text.closing}</p>
            <div className="mt-xs flex flex-wrap items-center justify-between gap-sm rounded-md border border-success/30 bg-success/10 px-md py-sm">
              <p className="text-body-sm text-heading">Finalized {formatDateAtTime(narrative.finalized_at ?? "")}. This is what the client will confirm.</p>
              <button
                type="button"
                className={secondaryButton}
                disabled={busy !== null}
                onClick={() => void act("narrative-save", () => saveNarrativeAction(clientId, text, false), "Unlocked. Edit, then Finalize again.")}
              >
                Unlock to Edit
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-sm">
            <label className="text-body-sm text-muted">
              Opening
              <AutoTextarea className={`${inputClass} bg-surface`} value={text.intro} disabled={busy !== null} onChange={(event) => setText((current) => ({ ...current, intro: event.target.value }))} />
            </label>
            <ol className="flex flex-col gap-sm">
              {text.points.map((point, index) => (
                <li key={index} className="flex flex-col gap-xs rounded-md border border-primary/30 bg-primary-tint px-md py-sm">
                  <p className="text-label uppercase tracking-label text-primary">#{index + 1}</p>
                  <label className="text-body-sm text-muted">
                    Headline
                    <input
                      className={`${inputClass} bg-surface text-heading`}
                      value={point.title}
                      maxLength={200}
                      disabled={busy !== null}
                      onChange={(event) => setPoint(index, { title: event.target.value })}
                    />
                  </label>
                  <label className="text-body-sm text-muted">
                    What We Say
                    <AutoTextarea className={`${inputClass} bg-surface`} value={point.claim} disabled={busy !== null} onChange={(event) => setPoint(index, { claim: event.target.value })} />
                  </label>
                </li>
              ))}
            </ol>
            <label className="text-body-sm text-muted">
              Closing and the Ask
              <AutoTextarea className={`${inputClass} bg-surface`} value={text.closing} disabled={busy !== null} onChange={(event) => setText((current) => ({ ...current, closing: event.target.value }))} />
            </label>
            <div className="mt-xs flex flex-wrap items-center gap-sm">
              <button
                type="button"
                className={primaryButton}
                disabled={busy !== null}
                onClick={() => void act("narrative-final", () => saveNarrativeAction(clientId, text, true), "Narrative finalized. Next: the Company Materials Feedback.")}
              >
                {busy === "narrative-final" ? "Finalizing…" : "Finalize Narrative"}
              </button>
              {changed ? (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy !== null}
                  onClick={() => void act("narrative-save", () => saveNarrativeAction(clientId, text, false), "Draft saved.")}
                >
                  {busy === "narrative-save" ? "Saving…" : "Save Draft"}
                </button>
              ) : null}
              <span className="text-body-sm text-muted">Not finalized yet</span>
            </div>
          </div>
        )
      ) : null}
      {notice ? (
        <p role={notice.kind === "error" ? "alert" : "status"} className={`text-body-sm ${notice.kind === "ok" ? "text-success" : "text-error"}`}>
          {notice.text}
        </p>
      ) : null}
    </FlowPanel>
  );
}

/** One point of feedback's links and documents. */
function PointAttachments({
  clientId,
  library,
  links,
  files,
  disabled,
  onLinks,
  onFiles,
}: {
  clientId: string;
  /** The topic as set in Agents → Feedback topics, with its preset links and documents. */
  library: DeckTopic | null;
  links: DeckLink[];
  files: DeckFile[];
  disabled: boolean;
  onLinks: (links: DeckLink[]) => void;
  onFiles: (files: DeckFile[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(list: FileList | null) {
    const file = list?.[0];
    if (input.current) input.current.value = "";
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const ticket = await createSetupUpload(clientId, { name: file.name, size: file.size });
      if (!ticket.ok) throw new Error(ticket.error);
      const { error: uploadError } = await createClient()
        .storage.from(MATERIALS_BUCKET)
        .uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: file.type || undefined });
      if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);
      onFiles([...files, { path: ticket.path, name: file.name.slice(0, 255), size: file.size, type: file.type.slice(0, 120), uploaded_at: new Date().toISOString() }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  function addLink() {
    const url = linkUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      setError("Links start with http:// or https://");
      return;
    }
    onLinks([...links, { id: `l${Date.now().toString(36)}`, label: linkLabel.trim(), url }]);
    setLinkLabel("");
    setLinkUrl("");
    setAdding(false);
    setError(null);
  }

  return (
    <div className="text-body-sm">
      {links.length > 0 || files.length > 0 ? (
        <ul className="mb-xs grid gap-xs">
          {links.map((link) => (
            <li key={link.id} className="flex items-center gap-sm">
              <span className="text-muted">Link</span>
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate text-primary">
                {link.label || link.url}
              </a>
              <button type="button" className="text-muted hover:text-error disabled:opacity-40" disabled={disabled} onClick={() => onLinks(links.filter((item) => item.id !== link.id))} aria-label={`Remove ${link.label || link.url}`}>
                ×
              </button>
            </li>
          ))}
          {files.map((file) => (
            <li key={file.path} className="flex items-center gap-sm">
              <span className="text-muted">Document</span>
              <span className="min-w-0 truncate text-heading">{file.name}</span>
              <button type="button" className="text-muted hover:text-error disabled:opacity-40" disabled={disabled} onClick={() => onFiles(files.filter((item) => item.path !== file.path))} aria-label={`Remove ${file.name}`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {(() => {
        const presetLinks = (library?.links ?? []).filter((link) => !links.some((item) => item.url === link.url));
        const presetFiles = (library?.files ?? []).filter((file) => !files.some((item) => item.path === file.path));
        if (disabled || (presetLinks.length === 0 && presetFiles.length === 0)) return null;
        return (
          <div className="mb-xs flex flex-wrap items-center gap-xs">
            <span className="text-muted">From the library:</span>
            {presetLinks.map((link) => (
              <button key={link.id} type="button" className={smallButton} onClick={() => onLinks([...links, { ...link, id: `l${Date.now().toString(36)}` }])}>
                + {link.label || link.url}
              </button>
            ))}
            {presetFiles.map((file) => (
              <button key={file.path} type="button" className={smallButton} onClick={() => onFiles([...files, file])}>
                + {file.name}
              </button>
            ))}
          </div>
        );
      })()}
      {adding ? (
        <div className="flex flex-wrap items-center gap-xs">
          <input className={`${inputClass} mt-0 w-40 bg-surface`} placeholder="Label" value={linkLabel} onChange={(event) => setLinkLabel(event.target.value)} />
          <input className={`${inputClass} mt-0 min-w-0 flex-1 bg-surface`} placeholder="https://" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} />
          <button type="button" className={smallButton} onClick={addLink}>
            Add
          </button>
          <button type="button" className={smallButton} onClick={() => setAdding(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-xs">
          <button type="button" className={smallButton} disabled={disabled} onClick={() => setAdding(true)}>
            + Add Link
          </button>
          <button type="button" className={smallButton} disabled={disabled || uploading} onClick={() => input.current?.click()}>
            {uploading ? "Uploading…" : "+ Add Document"}
          </button>
          <input ref={input} type="file" className="hidden" onChange={(event) => void upload(event.target.files)} />
        </div>
      )}
      {error ? <p className="mt-xs text-error">{error}</p> : null}
    </div>
  );
}

/** Stage 3: the Company Materials Feedback: all topics scored, the top 3 written, re-ranked, edited and confirmed. */
function FeedbackStage({
  clientId,
  brief,
  topics,
  narrativeFinalized,
  busy,
  run,
  claudeReady,
}: {
  clientId: string;
  brief: CompanyBrief;
  topics: DeckTopic[];
  narrativeFinalized: boolean;
  busy: string | null;
  run: (key: string, work: () => Promise<ActionResult>, ok?: string) => Promise<boolean>;
  claudeReady: boolean;
}) {
  const deck = brief.deck;
  const [chosen, setChosen] = useState<string[]>(deck.chosen);
  const [writeups, setWriteups] = useState<Record<string, string>>(deck.writeups);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [links, setLinks] = useState<Record<string, DeckLink[]>>(deck.links);
  const [files, setFiles] = useState<Record<string, DeckFile[]>>(deck.files);
  useEffect(() => {
    setChosen(deck.chosen);
    setWriteups(deck.writeups);
    setScores({});
    setLinks(deck.links);
    setFiles(deck.files);
  }, [deck]);

  const confirmed = Boolean(deck.confirmed_at);
  const locked = confirmed || busy !== null;
  const aiScore = (id: string) => deck.scores.find((item) => item.topic === id);
  const scoreValue = (id: string): number | undefined => scores[id] ?? aiScore(id)?.score;
  const ordered = [...topics].sort((a, b) => (scoreValue(b.id) ?? -1) - (scoreValue(a.id) ?? -1));
  const changed =
    chosen.join() !== deck.chosen.join() ||
    Object.entries(scores).some(([id, value]) => value !== aiScore(id)?.score) ||
    JSON.stringify(writeups) !== JSON.stringify(deck.writeups) ||
    JSON.stringify(links) !== JSON.stringify(deck.links) ||
    JSON.stringify(files) !== JSON.stringify(deck.files);
  const missing = chosen.filter((id) => !(writeups[id] ?? "").trim());
  const change = (confirm: boolean) => ({ chosen, writeups, scores, links, files, confirm });

  function toggle(id: string) {
    setChosen((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : current.length >= DECK_TOPICS_PER_CLIENT ? current : [...current, id],
    );
  }

  function move(index: number, to: number) {
    setChosen((current) => {
      if (to < 0 || to >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(to, 0, item);
      return next;
    });
  }

  async function score() {
    const scored = await run("score", () => scoreDeckAction(clientId), "Scored. Writing the top 3…");
    if (scored) await run("write", () => writeDeckFeedbackAction(clientId), "Feedback scored and the top 3 written. Edit, re-rank, then Confirm & Finalize.");
  }

  async function writeMissing() {
    const saved = await run("deck-save", () => saveDeckAction(clientId, change(false)));
    if (saved) await run("write", () => writeDeckFeedbackAction(clientId, true), "Written. Edit it, then Confirm & Finalize.");
  }

  return (
    <FlowPanel
      id="brief-materials-feedback"
      title={<StageTitle n={3} title="Company Materials Feedback" />}
      meta={
        <StageChip
          status={confirmed ? "Confirmed" : deck.scores.length > 0 ? "Draft" : narrativeFinalized ? "Ready to score" : "After the narrative"}
          tone={confirmed ? "done" : narrativeFinalized ? "open" : "locked"}
        />
      }
      actions={
        <>
          <InfoButton title="Company Materials Feedback">
            <p>
              Rupert scores all {topics.length} topics by how much fixing each would help this raise, and writes the top {DECK_TOPICS_PER_CLIENT}. Edit the text, change scores, re-rank, and add a link or document to any point. The client reads these; there is nothing for them to confirm.
            </p>
          </InfoButton>
          <button
            type="button"
            className={deck.scores.length > 0 ? secondaryButton : primaryButton}
            disabled={busy !== null || !claudeReady || confirmed || !narrativeFinalized}
            title={!narrativeFinalized ? "Finalize the narrative first." : confirmed ? "Unlock to edit first." : undefined}
            onClick={() => void score()}
          >
            {busy === "score" ? "Scoring…" : busy === "write" ? "Writing…" : deck.scores.length > 0 ? "Score Again" : "Score Feedback"}
          </button>
          {deck.scores.length === 0 && !confirmed ? (
            <button
              type="button"
              className={secondaryButton}
              disabled={busy !== null || !narrativeFinalized}
              title="Only when the client shared no deck and no file. The narrative goes to the client without materials feedback."
              onClick={() =>
                void run(
                  "deck-confirm",
                  () => saveDeckAction(clientId, { chosen: [], writeups: {}, scores: {}, links: {}, files: {}, confirm: true }),
                  "Skipped: no deck to review. Next: the questions for the founder.",
                )
              }
            >
              {busy === "deck-confirm" ? "Skipping…" : "No Deck: Skip"}
            </button>
          ) : null}
          <Link prefetch={false} href="/admin/forms/feedback-topics" className={`${secondaryButton} no-underline`}>
            Edit the List
          </Link>
        </>
      }
    >
      {confirmed && deck.chosen.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-success/30 bg-success/10 px-md py-sm">
          <p className="text-body-sm text-heading">Skipped {formatDateAtTime(deck.confirmed_at ?? "")}: no deck or file to review. The narrative goes without materials feedback.</p>
          <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void run("deck-save", () => saveDeckAction(clientId, change(false)), "Unlocked.")}>
            Undo
          </button>
        </div>
      ) : null}

      {deck.scores.length > 0 ? (
        <>
          <ol className="flex flex-col gap-sm">
            {chosen.map((id, index) => (
              <li key={id} className="flex flex-col gap-xs rounded-md border border-primary/30 bg-primary-tint px-md py-sm">
                <div className="flex flex-wrap items-center justify-between gap-sm">
                  <p className="text-label uppercase tracking-label text-primary">
                    #{index + 1} · Score {scoreValue(id) ?? "–"}
                  </p>
                  <div className={`flex gap-xs ${confirmed ? "hidden" : ""}`}>
                    {index > 0 ? (
                      <button type="button" className={smallButton} disabled={busy !== null} onClick={() => move(index, 0)}>
                        Make #1
                      </button>
                    ) : null}
                    <button type="button" className={smallButton} disabled={busy !== null || index === 0} aria-label="Move up" onClick={() => move(index, index - 1)}>
                      ↑
                    </button>
                    <button type="button" className={smallButton} disabled={busy !== null || index === chosen.length - 1} aria-label="Move down" onClick={() => move(index, index + 1)}>
                      ↓
                    </button>
                  </div>
                </div>
                <p className="text-body text-heading">{titleCase(deckTopic(id, topics)?.title ?? id.replace(/_/g, " "))}</p>
                {confirmed ? (
                  <MarkdownBody content={writeups[id] ?? ""} emptyLabel="" className="sow-markdown text-body-sm" />
                ) : (writeups[id] ?? "").trim() || deck.writeups[id] !== undefined ? (
                  <AutoTextarea
                    className={`${inputClass} bg-surface`}
                    value={writeups[id] ?? ""}
                    aria-label={`Feedback: ${deckTopic(id, topics)?.title ?? id}`}
                    disabled={busy !== null}
                    onChange={(event) => setWriteups((current) => ({ ...current, [id]: event.target.value }))}
                  />
                ) : (
                  <p className="text-body-sm text-muted">Not written yet. Use Write Missing below.</p>
                )}
                <PointAttachments
                  clientId={clientId}
                  library={deckTopic(id, topics)}
                  links={links[id] ?? []}
                  files={files[id] ?? []}
                  disabled={locked}
                  onLinks={(next) => setLinks((current) => ({ ...current, [id]: next }))}
                  onFiles={(next) => setFiles((current) => ({ ...current, [id]: next }))}
                />
              </li>
            ))}
          </ol>
          <details className={`group/drop text-body-sm ${confirmed ? "hidden" : ""}`} open={chosen.length < DECK_TOPICS_PER_CLIENT}>
            <Summary>All {topics.length} Topics, by Score</Summary>
            <p className="mt-xs text-muted">Disagree with a score? Change it. Tick up to {DECK_TOPICS_PER_CLIENT} to give back.</p>
            <ul className="mt-sm grid gap-xs">
              {ordered.map((topic) => {
                const ai = aiScore(topic.id);
                const value = scoreValue(topic.id);
                const overridden = scores[topic.id] !== undefined && scores[topic.id] !== ai?.score;
                const on = chosen.includes(topic.id);
                return (
                  <li key={topic.id} className="flex items-start gap-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={on}
                      disabled={locked || (!on && chosen.length >= DECK_TOPICS_PER_CLIENT)}
                      onChange={() => toggle(topic.id)}
                      aria-label={topic.title}
                    />
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={value ?? ""}
                      disabled={locked || !ai}
                      aria-label={`Score for ${topic.title}`}
                      onChange={(event) => {
                        const number = Math.max(0, Math.min(10, Math.round(Number(event.target.value))));
                        if (event.target.value !== "" && Number.isFinite(number)) setScores((current) => ({ ...current, [topic.id]: number }));
                      }}
                      className={`w-12 shrink-0 rounded-md border bg-background px-xs py-px text-right ${overridden ? "border-primary" : "border-border"} ${
                        value !== undefined && value >= 7 ? "text-error" : value !== undefined && value >= 4 ? "text-warning" : "text-muted"
                      }`}
                    />
                    <span>
                      <span className="text-heading">{titleCase(topic.title)}</span>
                      {overridden ? <span className="text-primary"> · AI said {ai?.score}</span> : null}
                      {ai?.reason ? <span className="text-muted"> · {ai.reason}</span> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </details>
          {confirmed ? (
            <div className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-success/30 bg-success/10 px-md py-sm">
              <p className="text-body-sm text-heading">Confirmed {formatDateAtTime(deck.confirmed_at ?? "")}. It goes to the client with the narrative.</p>
              <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void run("deck-save", () => saveDeckAction(clientId, change(false)), "Unlocked. Edit, then Confirm & Finalize again.")}>
                Unlock to Edit
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-sm">
              <button
                type="button"
                className={primaryButton}
                disabled={busy !== null || chosen.length === 0 || missing.length > 0}
                title={missing.length > 0 ? "Write the missing points first." : undefined}
                onClick={() => void run("deck-confirm", () => saveDeckAction(clientId, change(true)), "Feedback confirmed. Next: send to the client.")}
              >
                {busy === "deck-confirm" ? "Confirming…" : "Confirm & Finalize"}
              </button>
              {missing.length > 0 ? (
                <button type="button" className={secondaryButton} disabled={busy !== null || !claudeReady} onClick={() => void writeMissing()}>
                  {busy === "write" ? "Writing…" : `Write Missing (${missing.length})`}
                </button>
              ) : null}
              {changed ? (
                <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void run("deck-save", () => saveDeckAction(clientId, change(false)), "Draft saved.")}>
                  {busy === "deck-save" ? "Saving…" : "Save Draft"}
                </button>
              ) : null}
              <span className="text-body-sm text-muted">
                {chosen.length} of {DECK_TOPICS_PER_CLIENT} chosen · not confirmed yet
              </span>
            </div>
          )}
        </>
      ) : null}
    </FlowPanel>
  );
}

/** Stage 4: the questions for the founder: the brief's, edited, reordered, added to, then confirmed. */
function QuestionsStage({
  clientId,
  brief,
  narrative,
  feedbackConfirmed,
  busy,
  setBusy,
}: {
  clientId: string;
  brief: CompanyBrief;
  narrative: BriefNarrative;
  feedbackConfirmed: boolean;
  busy: string | null;
  setBusy: (value: string | null) => void;
}) {
  const router = useRouter();
  const fromBrief = briefQuestions(brief.sections.questions ?? "");
  // Saved questions win; before any save, start from the brief's.
  const saved = narrative.questions_confirmed_at || narrative.asked.length > 0 ? narrative.asked : fromBrief;
  const [list, setList] = useState<string[]>(saved);
  const [notice, setNotice] = useState<Notice>(null);
  useEffect(() => setList(saved), [narrative.asked, narrative.questions_confirmed_at, brief.sections.questions]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirmed = Boolean(narrative.questions_confirmed_at);
  const clean = list.map((item) => item.trim()).filter(Boolean);
  const changed = clean.join("\n") !== narrative.asked.join("\n");

  async function save(confirm: boolean, ok: string) {
    setBusy(confirm ? "questions-confirm" : "questions-save");
    setNotice(null);
    try {
      const result = await saveFounderQuestionsAction(clientId, clean, confirm);
      if (!result.ok) setNotice({ kind: "error", text: result.error });
      else {
        setNotice({ kind: "ok", text: ok });
        router.refresh();
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong." });
    } finally {
      setBusy(null);
    }
  }

  function move(index: number, to: number) {
    setList((current) => {
      if (to < 0 || to >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(to, 0, item);
      return next;
    });
  }

  return (
    <FlowPanel
      id="brief-founder-questions"
      title={<StageTitle n={4} title="Questions for the Founder" />}
      meta={
        <StageChip
          status={confirmed ? "Confirmed" : feedbackConfirmed ? "Draft" : "After the feedback"}
          tone={confirmed ? "done" : feedbackConfirmed ? "open" : "locked"}
        />
      }
      actions={
        <InfoButton title="Questions for the Founder">
          <p>
            Only questions whose answers would change the pitch. They start from the brief; edit, reorder, remove or add, then Confirm &amp; Finalize. The founder answers them on their page. No questions is fine too.
          </p>
        </InfoButton>
      }
    >
      {confirmed ? (
        <div className="grid gap-sm">
          {narrative.asked.length > 0 ? (
            <ol className="flex flex-col gap-sm">
              {narrative.asked.map((question, index) => (
                <li key={question} className="flex gap-sm rounded-md border border-primary/30 bg-primary-tint px-md py-sm text-body-sm text-heading">
                  <span className="text-primary">#{index + 1}</span>
                  <span>{question}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-body-sm text-muted">No questions this time.</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-success/30 bg-success/10 px-md py-sm">
            <p className="text-body-sm text-heading">Confirmed {formatDateAtTime(narrative.questions_confirmed_at ?? "")}. They go with the narrative.</p>
            <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void save(false, "Unlocked. Edit, then Confirm & Finalize again.")}>
              Unlock to Edit
            </button>
          </div>
        </div>
      ) : (
        <div className="grid gap-sm">
          <ol className="flex flex-col gap-sm">
            {list.map((question, index) => (
              <li key={index} className="flex flex-col gap-xs rounded-md border border-primary/30 bg-primary-tint px-md py-sm">
                <div className="flex flex-wrap items-center justify-between gap-sm">
                  <p className="text-label uppercase tracking-label text-primary">#{index + 1}</p>
                  <div className="flex gap-xs">
                    <button type="button" className={smallButton} disabled={busy !== null || index === 0} aria-label="Move up" onClick={() => move(index, index - 1)}>
                      ↑
                    </button>
                    <button type="button" className={smallButton} disabled={busy !== null || index === list.length - 1} aria-label="Move down" onClick={() => move(index, index + 1)}>
                      ↓
                    </button>
                    <button type="button" className={smallButton} disabled={busy !== null} aria-label="Remove question" onClick={() => setList((current) => current.filter((_, at) => at !== index))}>
                      Remove
                    </button>
                  </div>
                </div>
                <AutoTextarea
                  className={`${inputClass} bg-surface`}
                  value={question}
                  aria-label={`Question ${index + 1}`}
                  disabled={busy !== null || !feedbackConfirmed}
                  onChange={(event) => setList((current) => current.map((item, at) => (at === index ? event.target.value : item)))}
                />
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-xs">
            <button type="button" className={smallButton} disabled={busy !== null || list.length >= 10 || !feedbackConfirmed} onClick={() => setList((current) => [...current, ""])}>
              + Add Question
            </button>
            {fromBrief.length > 0 && fromBrief.join("\n") !== clean.join("\n") ? (
              <button type="button" className={smallButton} disabled={busy !== null || !feedbackConfirmed} onClick={() => setList(fromBrief)}>
                Reset to the Brief&apos;s Questions
              </button>
            ) : null}
          </div>
          <div className="mt-xs flex flex-wrap items-center gap-sm">
            <button
              type="button"
              className={primaryButton}
              disabled={busy !== null || !feedbackConfirmed}
              title={feedbackConfirmed ? undefined : "Confirm the Company Materials Feedback first."}
              onClick={() => void save(true, clean.length > 0 ? "Questions confirmed. Next: send to the client." : "No questions this time. Next: send to the client.")}
            >
              {busy === "questions-confirm" ? "Confirming…" : "Confirm & Finalize"}
            </button>
            {changed && feedbackConfirmed ? (
              <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void save(false, "Draft saved.")}>
                {busy === "questions-save" ? "Saving…" : "Save Draft"}
              </button>
            ) : null}
            <span className="text-body-sm text-muted">
              {clean.length} question{clean.length === 1 ? "" : "s"} · not confirmed yet
            </span>
          </div>
        </div>
      )}
      {notice ? (
        <p role={notice.kind === "error" ? "alert" : "status"} className={`text-body-sm ${notice.kind === "ok" ? "text-success" : "text-error"}`}>
          {notice.text}
        </p>
      ) : null}
    </FlowPanel>
  );
}

/** Stage 5: once stages 1 to 4 are confirmed, draft the email, then push it all to the client's portal and send it. */
function SendStage({
  clientId,
  brief,
  narrative,
  clientEmail,
  claudeReady,
}: {
  clientId: string;
  brief: CompanyBrief;
  narrative: BriefNarrative;
  clientEmail: string;
  claudeReady: boolean;
}) {
  const router = useRouter();
  const checks = [
    { label: "3 strongest selling points confirmed", done: Boolean(brief.points.confirmed_at) },
    { label: "Outreach Narrative finalized", done: Boolean(narrative.finalized_at) },
    { label: "Company Materials Feedback confirmed", done: Boolean(brief.deck.confirmed_at) },
    { label: "Questions for the founder confirmed", done: Boolean(narrative.questions_confirmed_at) },
    // Only when it fails: the points changed after the narrative was finalized.
    ...(narrativeOutOfDate(brief.points.confirmed_at, narrative.finalized_at)
      ? [{ label: "Outreach Narrative refreshed from the selling points", done: false }]
      : []),
  ];
  // Stages 1 to 4 unlock Draft Email; the drafted email is the 5th check, then Push & Send.
  const ready = checks.every((check) => check.done);
  const sent = narrative.version > 0;
  const stored = (narrative.draft?.client_email ?? null) as { subject?: string; body?: string } | null;
  const [subject, setSubject] = useState(stored?.subject ?? "");
  const [body, setBody] = useState(stored?.body ?? "");
  const drafted = Boolean(subject.trim() && body.trim());
  const allChecks = [...checks, { label: "Email drafted", done: ready && drafted }];
  const [pending, setPending] = useState<"draft" | "send" | "apply" | null>(null);
  const [message, setMessage] = useState<Notice>(null);
  useEffect(() => {
    setSubject(stored?.subject ?? "");
    setBody(stored?.body ?? "");
  }, [stored?.subject, stored?.body]);

  const fullDraft = () => ({ ...(narrative.draft ?? {}), client_email: { subject, body } });

  async function onDraft() {
    setPending("draft");
    setMessage(null);
    try {
      const result = await draftSetupEmail(clientId, "framing", fullDraft());
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      setSubject(result.email.subject);
      setBody(result.email.body);
      // Keep it if the page is left before sending.
      await saveSetupDraft(clientId, "framing", { ...(narrative.draft ?? {}), client_email: result.email });
      setMessage({ kind: "ok", text: result.pausedNote ?? "Drafted. Edit it, then Push to Client Portal & Send." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to draft the email." });
    } finally {
      setPending(null);
    }
  }

  async function onSend() {
    const to = clientEmail || "the client";
    const question = sent
      ? `Push a new version to the client's portal and email it to ${to}? It replaces what they have now.`
      : `Push the narrative, the materials feedback and the questions to the client's portal, and email ${to}?`;
    if (!(await askConfirm(question))) return;
    setPending("send");
    setMessage(null);
    try {
      const result = await sendSetupDocument(clientId, "framing", fullDraft());
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      const emailed = result.clientEmail.ok;
      setMessage({
        kind: emailed ? "ok" : "error",
        text: emailed
          ? `Version ${result.version} is in the client's portal and the email went to ${to}.`
          : `Version ${result.version} is in the client's portal, but the email failed: ${result.clientEmail.ok ? "" : result.clientEmail.reason}`,
      });
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to send." });
    } finally {
      setPending(null);
    }
  }

  const changesAsked = narrative.status === "changes_requested";

  async function onApply() {
    const withEmail = drafted;
    const question = withEmail
      ? `Save this as the new version, mark it confirmed (no second confirmation), email ${clientEmail || "the client"} and open matching?`
      : "Save this as the new version and mark it confirmed (no second confirmation), without an email, and open matching?";
    if (!(await askConfirm(question))) return;
    setPending("apply");
    setMessage(null);
    try {
      const result = await applyNarrativeChanges(clientId, fullDraft());
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      const mail = result.clientEmail;
      setMessage({
        kind: mail && !mail.ok ? "error" : "ok",
        text:
          `Version ${result.version} is confirmed and matching is open.` +
          (mail ? (mail.ok ? " The client was emailed." : ` The email failed: ${mail.reason}`) : " No email was sent."),
      });
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to apply the changes." });
    } finally {
      setPending(null);
    }
  }

  const locked = !ready || pending !== null;

  return (
    <FlowPanel
      id="brief-send"
      tone="mine"
      title={<StageTitle n={5} title="Send to Client" />}
      meta={
        <StageChip
          status={
            narrative.status === "confirmed"
              ? "Client confirmed"
              : narrative.status === "changes_requested"
                ? "Client asked for changes"
                : sent
                  ? `Sent (v${narrative.version})`
                  : ready && drafted
                    ? "Ready to send"
                    : ready
                      ? "Draft the email"
                      : "After stages 1 to 4"
          }
          tone={narrative.status === "confirmed" ? "done" : ready ? "open" : "locked"}
        />
      }
      actions={
        <InfoButton title="Send to Client">
          <p>
            Once stages 1 to 4 are done, draft the email, then push to the client&apos;s portal and send it: they confirm or comment on the narrative, read the feedback and answer the questions. Then matching.
          </p>
        </InfoButton>
      }
    >
      <ul className="grid gap-xs text-body-sm">
        {allChecks.map((check) => (
          <li key={check.label} className={check.done ? "text-success" : "text-muted"}>
            {check.done ? "✓" : "○"} {check.label}
          </li>
        ))}
      </ul>

      {ready ? (
        <div className="grid gap-md border-t border-border pt-md">
          <div className="grid gap-sm">
            <p className={label}>Email to the client{clientEmail ? ` (${clientEmail})` : ""}</p>
            <button type="button" className={`${body.trim() ? secondaryButton : primaryButton} w-full`} disabled={locked || !claudeReady} onClick={() => void onDraft()}>
              {pending === "draft" ? "Drafting…" : body.trim() ? "Redraft Email" : "Draft Email"}
            </button>
          </div>
          <label className={`${label} block`}>
            Subject
            <input
              className={`${inputClass} mt-sm normal-case tracking-normal`}
              value={subject}
              maxLength={300}
              disabled={pending !== null}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>
          <div>
            <p className={label}>Email</p>
            <EmailBodyField
              className={`${inputClass} min-h-[160px] normal-case tracking-normal`}
              value={body}
              maxLength={10000}
              label="Email"
              placeholder="Click Draft Email to write it from the narrative, the feedback and the questions."
              disabled={pending !== null}
              onChange={setBody}
            />
          </div>
        </div>
      ) : null}

      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "ok" ? "text-success" : "text-error"}`}>
          {message.text}
        </p>
      ) : null}

      <div className="grid gap-sm">
        <button
          type="button"
          className={`${primaryButton} w-full`}
          disabled={locked || !drafted}
          title={!ready ? "Finish stages 1 to 4 first." : !drafted ? "Draft the email first." : undefined}
          onClick={() => void onSend()}
        >
          {pending === "send" ? "Sending…" : sent ? "Push New Version & Send" : "Push to Client Portal & Send"}
        </button>
        {changesAsked ? (
          <button
            type="button"
            className={`${secondaryButton} w-full`}
            disabled={!ready || pending !== null}
            title="For fine-tuning: saves your edits as the confirmed version and opens matching, without asking the client to confirm again."
            onClick={() => void onApply()}
          >
            {pending === "apply" ? "Applying…" : "Apply Changes & Move to Matching"}
          </button>
        ) : null}
      </div>
    </FlowPanel>
  );
}

/** What the client sent back: the changes they asked for and the founder's answers. */
function ClientReply({ narrative, founderQuestions }: { narrative: BriefNarrative; founderQuestions: FounderQuestion[] }) {
  const answered = founderQuestions.filter((item) => item.answer);
  const asked = narrative.status === "changes_requested" && narrative.client_note;
  if (!asked && answered.length === 0) return null;
  return (
    <FlowPanel title="From the Client" tone="client">
      {asked ? (
        <div>
          <p className={label}>The Client Asked</p>
          <p className="mt-xs whitespace-pre-wrap text-body-sm text-secondary">{narrative.client_note}</p>
        </div>
      ) : null}

      {answered.length > 0 ? (
        <div>
          <p className={label}>The Founder Answered</p>
          <ul className="mt-xs grid gap-sm text-body-sm">
            {answered.map((item) => (
              <li key={item.id}>
                <p className="text-heading">{item.question}</p>
                <p className="whitespace-pre-wrap text-secondary">{item.answer}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </FlowPanel>
  );
}

/** The abstract: one card per bullet, so it reads at a glance. */
function AbstractCard({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (value: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!editing) setText(value);
  }, [value, editing]);
  const bullets = abstractBullets(value);

  return (
    <FlowPanel
      id="brief-abstract"
      title="Abstract"
      actions={
        <>
          <InfoButton title="Abstract">
            <p>{ABSTRACT_HINT}</p>
          </InfoButton>
          {editing ? (
            <>
              <button type="button" className={secondaryButton} onClick={() => { setText(value); setEditing(false); }}>
                Cancel
              </button>
              <button type="button" className={primaryButton} disabled={disabled || text === value} onClick={() => void onSave(text).then((saved) => saved && setEditing(false))}>
                Save
              </button>
            </>
          ) : (
            <button type="button" className={secondaryButton} disabled={disabled} onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
        </>
      }
    >
      {editing ? (
        <AutoTextarea className={inputClass} value={text} aria-label="Abstract" onChange={(event) => setText(event.target.value)} />
      ) : bullets.length > 0 ? (
        <ul className="grid gap-sm">
          {bullets.map((bullet, index) => {
            const item = abstractCard(bullet);
            return (
              <li key={index} className="rounded-md border border-border bg-background px-md py-sm">
                {item.title ? <p className="text-label uppercase tracking-label text-primary">{titleCase(item.title)}</p> : null}
                <MarkdownBody content={item.text} emptyLabel="" className="sow-markdown mt-xs text-body-sm text-heading" />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-body-sm text-muted">Empty. Rebuild the brief to write it.</p>
      )}
    </FlowPanel>
  );
}

/** The ten selling points: all scored, the top three chosen (swappable), with what to say. */
function PointsPanel({
  clientId,
  brief,
  list,
  busy,
  run,
  claudeReady,
}: {
  clientId: string;
  brief: CompanyBrief;
  list: SellingPoint[];
  busy: string | null;
  run: (key: string, work: () => Promise<ActionResult>, ok?: string) => Promise<boolean>;
  claudeReady: boolean;
}) {
  const points = brief.points;
  // The current list, plus any point a saved score still names.
  const shown: SellingPoint[] = [
    ...list,
    ...points.scores.filter((item) => !list.some((point) => point.id === item.point)).map((item) => ({ id: item.point, title: item.title || item.point, guidance: "" })),
  ];
  const [chosen, setChosen] = useState<string[]>(points.chosen);
  const [pitches, setPitches] = useState<Record<string, string>>({});
  // Scores Rupert overrides, by point id.
  const [scores, setScores] = useState<Record<string, number>>({});
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [watchOuts, setWatchOuts] = useState<Record<string, string>>({});
  useEffect(() => {
    setChosen(points.chosen);
    setPitches(Object.fromEntries(points.scores.map((item) => [item.point, item.pitch])));
    setTitles(Object.fromEntries(points.scores.map((item) => [item.point, item.title])));
    setWatchOuts(Object.fromEntries(points.scores.map((item) => [item.point, item.watch_out])));
    setScores({});
  }, [points]);
  const confirmed = Boolean(points.confirmed_at);
  const locked = confirmed || busy !== null;

  const aiScore = (id: string) => points.scores.find((item) => item.point === id);
  const scoreValue = (id: string): number | undefined => scores[id] ?? aiScore(id)?.score;
  const ordered = [...shown].sort((a, b) => (scoreValue(b.id) ?? -1) - (scoreValue(a.id) ?? -1));
  const scoresChanged = Object.entries(scores).some(([id, value]) => value !== aiScore(id)?.score);
  const changed =
    chosen.join() !== points.chosen.join() ||
    scoresChanged ||
    points.scores.some((item) => (pitches[item.point] ?? item.pitch) !== item.pitch || (titles[item.point] ?? item.title) !== item.title || (watchOuts[item.point] ?? item.watch_out) !== item.watch_out);
  const save = (confirm: boolean, ok: string) =>
    run(confirm ? "points-confirm" : "points-save", () => saveSellingPointsAction(clientId, chosen, pitches, scores, titles, confirm, watchOuts), ok);

  function move(index: number, to: number) {
    setChosen((current) => {
      if (to < 0 || to >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(to, 0, item);
      return next;
    });
  }

  function setScore(id: string, raw: string) {
    const number = Math.max(0, Math.min(10, Math.round(Number(raw))));
    if (raw === "" || !Number.isFinite(number)) return;
    setScores((current) => ({ ...current, [id]: number }));
  }

  function toggle(id: string) {
    setChosen((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : current.length >= SELLING_POINTS_CHOSEN ? current : [...current, id],
    );
  }

  return (
    <FlowPanel
      id="brief-selling-points"
      title={<StageTitle n={1} title="The 3 Strongest Selling Points" />}
      meta={<StageChip status={confirmed ? "Confirmed" : points.scores.length > 0 ? "Draft" : "Ready to score"} tone={confirmed ? "done" : "open"} />}
      actions={
        <>
          <InfoButton title="The 3 Strongest Selling Points">
            <p>
              Rupert scores all {list.length} for this raise and picks the top {SELLING_POINTS_CHOSEN}. Change any score, swap points, set the order (#1 leads) and edit what to say. The narrative leads with these.
            </p>
          </InfoButton>
          <Link prefetch={false} href="/admin/forms/selling-points" className={`${secondaryButton} no-underline`}>
            Edit the List
          </Link>
          <button
            type="button"
            className={points.scores.length > 0 ? secondaryButton : primaryButton}
            disabled={busy !== null || !claudeReady || confirmed}
            title={confirmed ? "Unlock to edit first." : undefined}
            onClick={() => void run("points", () => scoreSellingPointsAction(clientId), "Selling points scored. The top three are chosen.")}
          >
            {busy === "points" ? "Scoring…" : points.scores.length > 0 ? "Score Again" : "Score Selling Points"}
          </button>
        </>
      }
    >
      {points.scores.length > 0 ? (
        <>
          <ol className="flex flex-col gap-sm">
            {chosen.map((id, index) => {
              const point = shown.find((item) => item.id === id);
              return point ? (
                <li key={id} className="flex flex-col gap-xs rounded-md border border-primary/30 bg-primary-tint px-md py-sm">
                  <div className="flex flex-wrap items-center justify-between gap-sm">
                    <p className="text-label uppercase tracking-label text-primary">
                      #{index + 1} · Score {scoreValue(id) ?? "–"}
                    </p>
                    <div className={`flex gap-xs ${confirmed ? "hidden" : ""}`}>
                      {index > 0 ? (
                        <button type="button" className={smallButton} disabled={busy !== null} onClick={() => move(index, 0)}>
                          Make #1
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={smallButton}
                        disabled={busy !== null || index === 0}
                        aria-label={`Move ${point.title} up`}
                        onClick={() => move(index, index - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={smallButton}
                        disabled={busy !== null || index === chosen.length - 1}
                        aria-label={`Move ${point.title} down`}
                        onClick={() => move(index, index + 1)}
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                  {confirmed ? (
                    <>
                      <p className="text-body text-heading">{titleCase(titles[id] || point.title)}</p>
                      <Bullets text={pitches[id] ?? ""} className="text-body-sm text-body" />
                      {watchOuts[id] ? (
                        <div className="mt-xs rounded-md border border-warning/30 bg-surface px-sm py-xs text-body-sm text-secondary">
                          <span className="text-label uppercase tracking-label text-warning">Watch Out · Internal</span>
                          <Bullets text={watchOuts[id]} className="mt-xs" />
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <label className="text-body-sm text-muted">
                        Headline
                        <input
                          className={`${inputClass} bg-surface text-heading`}
                          value={titles[id] ?? point.title}
                          maxLength={100}
                          disabled={busy !== null}
                          onChange={(event) => setTitles((current) => ({ ...current, [id]: event.target.value }))}
                        />
                      </label>
                      <label className="text-body-sm text-muted">
                        What to Say
                        <AutoTextarea
                          className={`${inputClass} bg-surface`}
                          value={pitches[id] ?? ""}
                          placeholder="How this point is said to investors."
                          disabled={busy !== null}
                          onChange={(event) => setPitches((current) => ({ ...current, [id]: event.target.value }))}
                        />
                      </label>
                      <label className="text-body-sm text-warning">
                        Watch Out: How an Investor Could Push Back (Internal, Never Said)
                        <AutoTextarea
                          className={`${inputClass} border-warning/30 bg-surface text-secondary`}
                          value={watchOuts[id] ?? ""}
                          placeholder="What is unverified, how it could be attacked, what not to say."
                          disabled={busy !== null}
                          onChange={(event) => setWatchOuts((current) => ({ ...current, [id]: event.target.value }))}
                        />
                      </label>
                    </>
                  )}
                </li>
              ) : null;
            })}
          </ol>
          <details className={`group/drop text-body-sm ${confirmed ? "hidden" : ""}`} open={chosen.length < SELLING_POINTS_CHOSEN}>
            <Summary>All {shown.length} Points, by Score</Summary>
            <p className="mt-xs text-muted">Disagree with a score? Change it. Tick up to {SELLING_POINTS_CHOSEN} to use.</p>
            <ul className="mt-sm grid gap-xs">
              {ordered.map((point) => {
                const score = aiScore(point.id);
                const value = scoreValue(point.id);
                const overridden = scores[point.id] !== undefined && scores[point.id] !== score?.score;
                const on = chosen.includes(point.id);
                return (
                  <li key={point.id} className="flex items-start gap-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={on}
                      disabled={locked || (!on && chosen.length >= SELLING_POINTS_CHOSEN)}
                      onChange={() => toggle(point.id)}
                      aria-label={point.title}
                    />
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={value ?? ""}
                      disabled={locked || !score}
                      aria-label={`Score for ${point.title}`}
                      title={overridden ? `Rupert's score. AI said ${score?.score}.` : "Score out of 10"}
                      onChange={(event) => setScore(point.id, event.target.value)}
                      className={`w-12 shrink-0 rounded-md border bg-background px-xs py-px text-right ${overridden ? "border-primary" : "border-border"} ${
                        value !== undefined && value >= 7 ? "text-success" : value !== undefined && value >= 4 ? "text-warning" : "text-muted"
                      }`}
                    />
                    <span>
                      <span className="text-heading">{titleCase(point.title)}</span>
                      {overridden ? <span className="text-primary"> · AI said {score?.score}</span> : null}
                      {score?.reason ? <span className="text-muted"> · {score.reason}</span> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </details>
          {confirmed ? (
            <div className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-success/30 bg-success/10 px-md py-sm">
              <p className="text-body-sm text-heading">
                Confirmed {points.confirmed_at ? formatDateAtTime(points.confirmed_at) : ""}. These lead the narrative, the copy and everything after.
              </p>
              <button
                type="button"
                className={secondaryButton}
                disabled={busy !== null}
                onClick={() => void save(false, "Unlocked. Edit, then Confirm & Finalize again.")}
              >
                Unlock to Edit
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-sm">
              <button
                type="button"
                className={primaryButton}
                disabled={busy !== null || chosen.length < SELLING_POINTS_CHOSEN}
                title={chosen.length < SELLING_POINTS_CHOSEN ? `Choose ${SELLING_POINTS_CHOSEN} points first.` : undefined}
                onClick={() => void save(true, "Selling points confirmed. The narrative and everything after lead with them.")}
              >
                {busy === "points-confirm" ? "Confirming…" : "Confirm & Finalize"}
              </button>
              {changed ? (
                <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void save(false, "Draft saved.")}>
                  {busy === "points-save" ? "Saving…" : "Save Draft"}
                </button>
              ) : null}
              <span className="text-body-sm text-muted">
                {chosen.length} of {SELLING_POINTS_CHOSEN} chosen · not confirmed yet
              </span>
            </div>
          )}
        </>
      ) : null}
    </FlowPanel>
  );
}

/** The founder's name with a copy icon, to paste into LinkedIn search. */
function CopyName({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(name);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <p className="mt-xs flex items-center gap-xs text-body">
      <span className="text-heading">{name}</span>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? "Copied" : `Copy ${name}`}
        title={copied ? "Copied" : "Copy name"}
        className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted hover:bg-background hover:text-heading"
      >
        {copied ? (
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
            <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
            <path d="M3 10.5V3.5A1 1 0 0 1 4 2.5h6.5" strokeLinecap="round" />
          </svg>
        )}
      </button>
      {copied ? <span className="text-body-sm text-muted">Copied</span> : null}
    </p>
  );
}

/** The founder's LinkedIn, as a PDF Dori uploads: AI can't open LinkedIn. The first brief waits for it. */
function LinkedinCard({
  clientId,
  files,
  error,
  urls,
  founderName,
  hasBrief,
  disabled,
  onChange,
}: {
  clientId: string;
  files: BriefFiles;
  error: string | null;
  urls: string[];
  founderName: string;
  hasBrief: boolean;
  disabled: boolean;
  onChange: (files: BriefFiles) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(error);
  const done = files.linkedin.length > 0;

  async function upload(list: FileList | null) {
    const picked = Array.from(list ?? []);
    if (input.current) input.current.value = "";
    if (picked.length === 0) return;
    setBusy(true);
    setNotice(null);
    let latest: BriefFiles | null = null;
    try {
      for (const file of picked.slice(0, 6)) {
        const ticket = await createLinkedinUploadAction(clientId, { name: file.name, size: file.size });
        if (!ticket.ok) throw new Error(ticket.error);
        const { error: uploadError } = await createClient()
          .storage.from(MATERIALS_BUCKET)
          .uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: "application/pdf" });
        if (uploadError) throw new Error(`${file.name}: upload failed (${uploadError.message}).`);
        const saved = await addLinkedinFileAction(clientId, { path: ticket.path, name: file.name, size: file.size, type: file.type || "application/pdf" });
        if (!saved.ok) throw new Error(saved.error);
        latest = saved.files;
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      // Build brief turns on only once every file picked is in.
      if (latest) onChange(latest);
      setBusy(false);
    }
  }

  async function act(work: () => Promise<{ ok: true; files: BriefFiles } | { ok: false; error: string }>) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await work();
      if (!result.ok) setNotice(result.error);
      else onChange(result.files);
    } finally {
      setBusy(false);
    }
  }

  if (hasBrief && (done || files.skipped)) {
    return (
      <FlowPanel>
        <p className="text-body-sm text-muted">
          Founder&apos;s LinkedIn: {done ? files.linkedin.map((file) => file.name).join(", ") : "skipped"} ·{" "}
          <button type="button" className="text-primary disabled:opacity-40" disabled={disabled || busy} onClick={() => input.current?.click()}>
            {busy ? "Uploading…" : "Add a PDF"}
          </button>
          {done ? " (then Rebuild Brief)" : ""}
          <input ref={input} type="file" accept=".pdf" multiple className="hidden" onChange={(event) => void upload(event.target.files)} />
          {notice ? <span className="block text-error">{notice}</span> : null}
        </p>
      </FlowPanel>
    );
  }

  return (
    <FlowPanel
      tone="mine"
      title="Founder's LinkedIn"
      actions={
        <InfoButton title="Founder's LinkedIn">
          <p>
            AI can&apos;t open LinkedIn. Open each founder&apos;s profile, choose More → Save to PDF, and upload them here (you can pick several at once). When they&apos;re all in, click Build brief.
          </p>
        </InfoButton>
      }
    >
      {founderName ? <CopyName name={founderName} /> : null}
      {urls.length > 0 ? (
        <p className="break-words text-body-sm">
          From the intake:{" "}
          {urls.map((url, index) => (
            <span key={url}>
              {index > 0 ? " · " : ""}
              <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">
                {url.replace(/^https?:\/\/(www\.)?/, "")}
              </a>
            </span>
          ))}
        </p>
      ) : (
        <p className="text-body-sm text-muted">No LinkedIn link in the intake.</p>
      )}
      {done ? (
        <ul className="grid gap-xs text-body-sm">
          {files.linkedin.map((file) => (
            <li key={file.path} className="flex items-center gap-sm">
              <span className="min-w-0 break-all text-heading">{file.name}</span>
              <button
                type="button"
                className="text-primary disabled:opacity-40"
                disabled={disabled || busy}
                onClick={() => void act(() => removeLinkedinFileAction(clientId, file.path))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid gap-sm">
        <button type="button" className={`${primaryButton} w-full`} disabled={disabled || busy} onClick={() => input.current?.click()}>
          {busy ? "Uploading…" : done ? "Add More PDFs" : "Upload LinkedIn PDFs"}
        </button>
        {!done && !files.skipped ? (
          <button type="button" className={`${secondaryButton} w-full`} disabled={disabled || busy} onClick={() => void act(() => skipLinkedinAction(clientId))}>
            Skip, Build Without It
          </button>
        ) : null}
        <input ref={input} type="file" accept=".pdf" multiple className="hidden" onChange={(event) => void upload(event.target.files)} />
      </div>
      {notice ? <p role="alert" className="text-body-sm text-error">{notice}</p> : null}
    </FlowPanel>
  );
}
