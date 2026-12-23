"use client";
import { askConfirm } from "@/components/confirm-dialog";

import { Fragment, useRef, useState } from "react";
import { RichEmailField } from "@/components/rich-email-field";
import { EmailHtmlView } from "@/components/email-html-view";
import { emailHtmlToText, textLinesHtml } from "@/lib/outreach/email-html";
import { ChevronDown } from "@/components/chevron";
import type { CompanyInfo } from "@/lib/outreach/company-info";
import { inputClass } from "@/app/admin/clients/[id]/setup/shared";
import { FlowPanel } from "@/components/flow/flow-layout";
import { wordCount } from "@/lib/outreach/copy";
import { insertAt } from "@/lib/merge-fields";
import { previewFilled, type Segment } from "@/lib/outreach/preview";
import type { CopyEmail } from "@/lib/setup";
import type { PointEvidence } from "@/lib/outreach/point-evidence";
import {
  BUCKET_LABEL,
  HOOK_FIELD,
  SAMPLE_FIRST_NAMES,
  SOURCE_FIELDS,
  SOURCE_FIELD_HELP,
  SOURCE_FIELD_LABEL,
  SOURCE_MAX_WORDS,
  SOURCE_SEQUENCE_LABELS,
  footerSwitches,
  groupStatus,
  shownOptOutLine,
  sourceEmailIssues,
  sourceGroupKey,
  sourceValues,
  type GroupStatus,
  type SourceBucket,
  type SourceCopy,
  type SourceGroupCopy,
  type SourceWorkspace,
} from "@/lib/outreach/source-copy";

/** The narrative the emails are written from. */
export type CopyNarrative = {
  confirmed: boolean;
  /** Each point, with what the Company Brief holds behind it. */
  points: { title: string; claim: string; evidence?: PointEvidence | null }[];
  /** Narratives from before the three points: their text. */
  text: string;
};

const tabClass = (active: boolean) =>
  `rounded-md px-md py-sm text-body-sm transition-colors duration-hover ${
    active ? "bg-primary text-white" : "border border-border bg-surface text-secondary hover:text-heading"
  }`;

const pillClass =
  "rounded-full bg-primary-tint px-sm py-px text-body-sm text-primary-hover transition-colors duration-hover hover:bg-primary hover:text-white";

const linkClass = "text-body-sm text-primary hover:text-primary-hover";

const STATUS_LABEL: Record<GroupStatus, string> = { empty: "Empty", draft: "Draft", ready: "Ready" };

const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const capFor = (position: number) => (position === 0 ? SOURCE_MAX_WORDS : Math.round(SOURCE_MAX_WORDS * 0.75));
const hasText = (group: SourceGroupCopy) => group.emails.some((email) => email.subject.trim() || email.body.trim());

/** A small panel that opens: the title, and the standard chevron in its small size. */
function Fold({ title, className = "", children }: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <details className={`group/fold rounded-md border border-border bg-surface text-body-sm ${className}`}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-sm px-sm py-xs text-secondary transition-colors duration-hover hover:text-heading [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-surface">
          <ChevronDown className="h-3 w-3 transition-transform duration-hover group-open/fold:rotate-180" />
        </span>
      </summary>
      <div className="border-t border-border px-sm py-sm">{children}</div>
    </details>
  );
}

/** Under a narrative point: what the Company Brief says about it, and the facts and sources behind it. */
function Evidence({ evidence }: { evidence: PointEvidence }) {
  const info = [
    { label: "Why it's strong", text: evidence.why },
    { label: "What to say", text: evidence.say },
    { label: "Don't overstate", text: evidence.watchOut },
  ].filter((item) => item.text);
  return (
    <Fold title="Evidence" className="mt-sm">
      <div className="space-y-md">
        {info.length ? (
          <div>
            <p className="text-label uppercase tracking-label text-muted">More information</p>
            <dl className="mt-xs space-y-sm">
              {info.map((item) => (
                <div key={item.label}>
                  <dt className="text-heading">{item.label}</dt>
                  <dd className="whitespace-pre-wrap text-secondary">{item.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
        {evidence.sections.length ? (
          <div>
            <p className="text-label uppercase tracking-label text-muted">Source · Company Brief</p>
            <div className="mt-xs space-y-sm">
              {evidence.sections.map((section) => (
                <div key={section.title}>
                  <p className="text-heading">{section.title}</p>
                  <p className="whitespace-pre-wrap break-words text-secondary">{section.text}</p>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Fold>
  );
}

/** The company at a glance: the one-liner, then the Company Profile's sections, each opening to its fields. */
function Company({ company }: { company: CompanyInfo }) {
  if (!company.oneLiner && company.sections.length === 0) return null;
  return (
    <div>
      {company.oneLiner ? <p className="mb-sm text-body text-heading">{company.oneLiner}</p> : null}
      <div className="space-y-xs">
        {company.sections.map((section) => (
          <Fold key={section.title} title={section.title}>
            {section.summary ? <p className="mb-sm whitespace-pre-wrap text-secondary">{section.summary}</p> : null}
            <dl className="space-y-xs">
              {section.rows.map((row) => (
                <div key={row.label}>
                  <dt className="text-muted">{row.label}</dt>
                  <dd className="whitespace-pre-wrap break-words text-heading">{row.value}</dd>
                </div>
              ))}
            </dl>
          </Fold>
        ))}
      </div>
    </div>
  );
}

function Narrative({ narrative }: { narrative: CopyNarrative }) {
  return (
    <FlowPanel title="Narrative">
      <p className="text-label uppercase tracking-label text-muted">
        {narrative.confirmed ? "Approved narrative" : "Narrative · not approved yet"}
      </p>
      {narrative.points.length ? (
        <ol className="space-y-md">
          {narrative.points.map((point, index) => (
            <li key={index} className="text-body-sm">
              <p className="text-heading">
                {index + 1}. {point.title}
              </p>
              {point.claim ? <p className="mt-xs whitespace-pre-wrap text-secondary">{point.claim}</p> : null}
              {point.evidence ? <Evidence evidence={point.evidence} /> : null}
            </li>
          ))}
        </ol>
      ) : narrative.text ? (
        <p className="whitespace-pre-wrap text-body-sm text-secondary">{narrative.text}</p>
      ) : (
        <p className="text-body-sm text-muted">No narrative yet.</p>
      )}
    </FlowPanel>
  );
}

function Segments({ segments }: { segments: Segment[] }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.field ? (
          <mark
            key={index}
            className={`rounded-sm ${segment.missing ? "bg-transparent text-warning" : "bg-primary-tint text-heading"}`}
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

/** Both emails of a group as one fund's investor gets them. */
function GroupPreview({
  group,
  optOutLine,
  samples,
}: {
  group: SourceGroupCopy;
  optOutLine: string;
  samples: { fund: string; hook: string }[];
}) {
  const [at, setAt] = useState(0);
  const list = samples.length ? samples : [{ fund: "Example Capital", hook: group.examples?.[0] ?? "" }];
  const sample = list[at % list.length];
  const firstName = SAMPLE_FIRST_NAMES[at % SAMPLE_FIRST_NAMES.length];
  const values = sourceValues({ name: sample.fund, bucket: group.bucket, hook: sample.hook }, firstName);

  return (
    <div className="mt-md">
      <div className="flex flex-wrap items-center gap-sm text-body-sm text-muted">
        <span>
          To <span className="text-heading">{firstName}</span> at <span className="text-heading">{sample.fund}</span>
        </span>
        {list.length > 1 ? (
          <button type="button" className={`ml-auto ${linkClass}`} onClick={() => setAt((value) => value + 1)}>
            Next Fund ›
          </button>
        ) : null}
      </div>
      <ol className="mt-sm space-y-md">
        {group.emails.map((email, position) => {
          const out = previewFilled(email, values, email.html ? "" : position === 0 ? optOutLine : "");
          const subject = out.subject.map((segment) => segment.text).join("").trim();
          return (
            <li key={position} className="rounded-md border border-border bg-surface px-md py-md">
              <p className="text-label uppercase tracking-label text-muted">{SOURCE_SEQUENCE_LABELS[position]}</p>
              <p className="mt-sm text-body-sm text-heading">
                <span className="text-muted">Subject: </span>
                {subject ? <Segments segments={out.subject} /> : position > 0 ? "(same thread)" : "—"}
              </p>
              {email.html ? (
                // Formatted copy: exactly the HTML the push writes to Instantly, the fields filled in.
                <EmailHtmlView html={email.html} values={values} missing={(field) => `[no ${field.replace(/_/g, " ")} on file]`} footer={optOutLine} className="mt-sm" />
              ) : (
                <div className="mt-sm whitespace-pre-wrap text-body-sm text-body">
                  {email.body.trim() ? <Segments segments={out.body} /> : <span className="text-muted">Not written yet.</span>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** One email: field pills, subject, body. A pill puts its field at the cursor, in the subject or the body, whichever was used last. */
function EmailEditor({
  email,
  position,
  bucket,
  onChange,
}: {
  email: CopyEmail;
  position: number;
  bucket: SourceBucket;
  onChange: (field: "subject" | "html", value: string) => void;
}) {
  const subjectRef = useRef<HTMLInputElement>(null);
  const insertBody = useRef<((piece: string) => void) | null>(null);
  const target = useRef<"subject" | "body">("body");
  const fields = SOURCE_FIELDS[bucket];
  // A follow-up goes in the same thread: no subject, unless an older one is there to clear.
  const showSubject = position === 0 || Boolean(email.subject.trim());
  const label = `${BUCKET_LABEL[bucket]} ${SOURCE_SEQUENCE_LABELS[position]}`;
  const words = wordCount(email.body);
  const cap = capFor(position);
  // The word count has its own place; an email not started yet has nothing to fix.
  const started = Boolean(email.subject.trim() || email.body.trim());
  const issues = started ? sourceEmailIssues(email, position, bucket).filter((issue) => !/^is \d+ words/.test(issue.text)) : [];

  function insert(field: string) {
    const piece = `{{${field}}}`;
    const input = subjectRef.current;
    if (target.current === "subject" && showSubject && input) {
      const next = insertAt(email.subject, input.selectionStart ?? email.subject.length, input.selectionEnd ?? email.subject.length, piece);
      onChange("subject", next.text.slice(0, 300));
      requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(next.cursor, next.cursor);
      });
      return;
    }
    insertBody.current?.(piece);
  }

  return (
    <li>
      <div className="flex flex-wrap items-center gap-sm">
        <p className="text-label uppercase tracking-label text-muted">{SOURCE_SEQUENCE_LABELS[position]}</p>
        <span className={`ml-auto text-body-sm ${words > cap ? "text-warning" : "text-muted"}`}>
          {words} / {cap} words
        </span>
      </div>
      <div className="mt-sm flex flex-wrap items-center gap-xs">
        {fields.map((field) => (
          <button
            key={field}
            type="button"
            className={pillClass}
            title={SOURCE_FIELD_HELP[field]}
            // Keeps the cursor where it is in the email.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => insert(field)}
          >
            {SOURCE_FIELD_LABEL[field] ?? field}
          </button>
        ))}
      </div>
      {showSubject ? (
        <input
          ref={subjectRef}
          className={`${inputClass} mt-sm`}
          value={email.subject}
          maxLength={300}
          onChange={(event) => onChange("subject", event.target.value)}
          onFocus={() => (target.current = "subject")}
          placeholder="Subject"
          aria-label={`${label} subject`}
        />
      ) : null}
      <RichEmailField
        className={inputClass}
        // Copy written before the formatted editor opens as its lines; it is stored as HTML from the first edit.
        value={email.html ?? textLinesHtml(email.body)}
        onChange={(value) => onChange("html", value)}
        placeholder="Body"
        label={`${label} body`}
        fields={fields}
        insertRef={insertBody}
        onFocus={() => (target.current = "body")}
      />
      {issues.length ? (
        <ul className="mt-xs text-body-sm">
          {issues.map((issue, i) => (
            <li key={i} className={issue.level === "error" ? "text-error" : "text-muted"}>
              {sentence(issue.text)}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Rupert writes the copy by source here, by hand: the narrative beside it,
 * one tab per group, two emails each, with a preview on real funds.
 */
export function SourceCopyEditor({
  copy,
  onChange,
  clientNotes,
  narrative,
  company,
  workspace,
  between,
  saveState,
  onSaveNow,
}: {
  copy: SourceCopy;
  onChange: (next: SourceCopy) => void;
  /** The client's notes on the last version, by group key. */
  clientNotes: Record<string, string>;
  narrative: CopyNarrative;
  company: CompanyInfo;
  /** The confirmed Plan's funds, once loaded. */
  workspace: SourceWorkspace | null;
  /** Shown between the emails and the Narrative (the Instantly panel). */
  between?: React.ReactNode;
  /** Whether the emails as shown are saved (the draft; the client sees nothing until a push). */
  saveState?: "saved" | "unsaved" | "saving" | "failed";
  onSaveNow?: () => void;
}) {
  const [active, setActive] = useState(0);
  const [preview, setPreview] = useState(false);
  const index = Math.min(active, Math.max(copy.groups.length - 1, 0));
  const group = copy.groups[index];
  const key = group ? sourceGroupKey(group.bucket) : "";

  function updateEmail(position: number, field: "subject" | "html", value: string) {
    // The body's text always follows from its HTML (the checks, the word count and each contact's emails read the text).
    const edit = (email: CopyEmail): CopyEmail =>
      field === "subject" ? { ...email, subject: value } : value ? { subject: email.subject, body: emailHtmlToText(value), html: value } : { subject: email.subject, body: "" };
    onChange({
      ...copy,
      groups: copy.groups.map((item, i) => (i === index ? { ...item, emails: item.emails.map((email, p) => (p === position ? edit(email) : email)) } : item)),
    });
  }

  const footer = footerSwitches(copy);
  function setFooter(next: { optOut: boolean; address: boolean }) {
    const { footer: _old, ...rest } = copy;
    void _old;
    onChange(next.optOut && next.address ? rest : { ...rest, footer: { opt_out: next.optOut, address: next.address } });
  }

  async function copyFrom(source: SourceGroupCopy) {
    if (!group) return;
    if (hasText(group) && !(await askConfirm(`Replace the ${BUCKET_LABEL[group.bucket]} emails with a copy of ${BUCKET_LABEL[source.bucket]}?`))) return;
    onChange({
      ...copy,
      groups: copy.groups.map((item, i) => (i === index ? { ...item, emails: source.emails.map((email) => ({ ...email })) } : item)),
    });
  }

  const others = group ? copy.groups.filter((item) => item.bucket !== group.bucket && hasText(item)) : [];
  const missing = group ? workspace?.missing[group.bucket] ?? [] : [];
  const missingCount = group ? (workspace ? missing.length : group.missingHook ?? 0) : 0;

  return (
    <>
      <FlowPanel title="Email Copy">
        {saveState ? (
          <div className="mb-md flex flex-wrap items-center gap-sm rounded-md border border-border bg-background px-md py-sm text-body-sm" role="status" aria-live="polite">
            <span className={saveState === "saved" ? "text-success" : saveState === "failed" ? "text-error" : "text-warning"}>
              {saveState === "saved" ? "✓ All changes saved" : saveState === "saving" ? "Saving…" : saveState === "failed" ? "Not saved: the last save failed" : "Unsaved changes: saving in a moment"}
            </span>
            {saveState !== "saved" && onSaveNow ? (
              <button type="button" className="rounded-md border border-border bg-surface px-sm py-px text-secondary hover:text-heading disabled:opacity-40" disabled={saveState === "saving"} onClick={onSaveNow}>
                Save Now
              </button>
            ) : null}
            <span className="text-muted">Saved here only. The client and Instantly see nothing until you push.</span>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-sm" role="tablist" aria-label="Group">
          {copy.groups.map((entry, i) => {
            const status = groupStatus(entry);
            const noted = Boolean(clientNotes[sourceGroupKey(entry.bucket)]?.trim());
            return (
              <button
                key={entry.bucket}
                type="button"
                role="tab"
                aria-selected={i === index}
                className={tabClass(i === index)}
                onClick={() => setActive(i)}
              >
                {BUCKET_LABEL[entry.bucket]} · {entry.funds} · {STATUS_LABEL[status]}
                {noted ? " · client note" : ""}
              </button>
            );
          })}
        </div>

        {group ? (
          <div className="mt-md">
            <div className="flex flex-wrap items-center gap-md">
              <div className="flex gap-xs" role="tablist" aria-label="View">
                {[false, true].map((value) => (
                  <button
                    key={String(value)}
                    type="button"
                    role="tab"
                    aria-selected={preview === value}
                    className={`rounded-md px-sm py-xs text-body-sm transition-colors duration-hover ${
                      preview === value ? "bg-primary-tint text-heading" : "text-secondary hover:text-heading"
                    }`}
                    onClick={() => setPreview(value)}
                  >
                    {value ? "Preview" : "Write"}
                  </button>
                ))}
              </div>
              {!preview && others.length ? (
                <span className="ml-auto flex flex-wrap gap-sm text-body-sm text-muted">
                  Copy from:
                  {others.map((item) => (
                    <button key={item.bucket} type="button" className={linkClass} onClick={() => copyFrom(item)}>
                      {BUCKET_LABEL[item.bucket]}
                    </button>
                  ))}
                </span>
              ) : null}
            </div>

            {missingCount ? (
              <p className="mt-sm text-body-sm text-warning">
                {missingCount} fund{missingCount === 1 ? " has" : "s have"} no {SOURCE_FIELD_LABEL[HOOK_FIELD[group.bucket]].toLowerCase()}
                {missing.length ? `: ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? ", …" : ""}` : ""}
              </p>
            ) : null}

            {clientNotes[key]?.trim() ? (
              <p className="mt-sm whitespace-pre-wrap rounded-md border border-warning/40 px-md py-sm text-body-sm text-secondary">
                <span className="text-heading">Client&apos;s feedback:</span>
                {"\n"}
                {clientNotes[key]}
              </p>
            ) : null}

            {preview ? (
              <GroupPreview
                key={group.bucket}
                group={group}
                optOutLine={shownOptOutLine(copy)}
                samples={workspace?.samples[group.bucket] ?? []}
              />
            ) : (
              <ol className="mt-md space-y-lg">
                {group.emails.map((email, position) => (
                  <EmailEditor
                    key={`${key}-${position}`}
                    email={email}
                    position={position}
                    bucket={group.bucket}
                    onChange={(field, value) => updateEmail(position, field, value)}
                  />
                ))}
              </ol>
            )}
          </div>
        ) : null}

        <div className="mt-xl border-t border-border pt-lg text-body-sm text-secondary">
          <p className="text-heading">Added under every email</p>
          <p className="mt-xs text-muted">With both off, an email goes out exactly as written above: nothing is added.</p>
          <label className="mt-sm flex items-start gap-sm">
            <input type="checkbox" className="mt-[3px]" checked={footer.optOut} onChange={(event) => setFooter({ ...footer, optOut: event.target.checked })} />
            <span>The opt-out line</span>
          </label>
          <input
            className={`${inputClass} mt-sm`}
            maxLength={300}
            value={copy.opt_out_line}
            disabled={!footer.optOut}
            aria-label="Opt-out line"
            onChange={(event) => onChange({ ...copy, opt_out_line: event.target.value })}
          />
          <label className="mt-sm flex items-start gap-sm">
            <input type="checkbox" className="mt-[3px]" checked={footer.address} onChange={(event) => setFooter({ ...footer, address: event.target.checked })} />
            <span>The client&apos;s postal address (from the client&apos;s record)</span>
          </label>
        </div>
      </FlowPanel>
      {between}
      <Narrative narrative={narrative} />
      {company.oneLiner || company.sections.length > 0 ? (
        <FlowPanel title="Company at a Glance">
          <Company company={company} />
        </FlowPanel>
      ) : null}
    </>
  );
}
