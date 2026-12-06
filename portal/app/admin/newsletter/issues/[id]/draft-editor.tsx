"use client";

import { useEffect, useState } from "react";
import { saveIssueDraft } from "@/app/admin/newsletter-write-actions";
import { fieldClass, labelClass, primaryButton, smallButton, type Message } from "@/app/admin/newsletter/styles";
import { SitePreview } from "./site-preview";
import { RangeCount, SiteRulesChecklist } from "./site-rules-ui";
import { SITE_RULES, sentenceCount } from "@/lib/newsletter/site-rules";
import { MarkdownBody } from "@/components/markdown-body";
import { splitTables, type MdTable } from "@/lib/newsletter/md-table";
import { previewText } from "@/lib/newsletter/preview-guard";
import { PreviewBoundary } from "./preview-boundary";
import { ARTICLE_URL, LIMITS, wordCount, type IssueArticle, type IssueEmail, type IssueLinkedin, type NewsletterIssue } from "@/lib/newsletter/write";

type ArticleForm = Omit<IssueArticle, "keywords" | "tags"> & { keywords: string; tags: string };
type Form = { article: ArticleForm; email: IssueEmail; linkedin: IssueLinkedin };
type Tab = "article" | "email" | "linkedin";

const EMPTY_ARTICLE: IssueArticle = {
  title: "",
  description: "",
  slug: "",
  short_answer: "",
  body_md: "",
  faqs: [],
  key_takeaways: [],
  where_things_stand: "",
  target_keyword: "",
  keywords: [],
  tags: [],
  internal_links: [],
  external_links: [],
};

function toForm(issue: NewsletterIssue): Form {
  const article = issue.article ?? EMPTY_ARTICLE;
  return {
    article: { ...article, key_takeaways: article.key_takeaways ?? [], where_things_stand: article.where_things_stand ?? "", keywords: article.keywords.join(", "), tags: article.tags.join(", ") },
    email: issue.email ?? { subject: "", preview: "", body_md: "" },
    linkedin: issue.linkedin ?? { profile: "", page: "" },
  };
}

function splitList(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function toPayload(form: Form) {
  const { keywords, tags, ...rest } = form.article;
  return {
    article: {
      ...rest,
      faqs: rest.faqs.filter((f) => f.question.trim() || f.answer.trim()),
      key_takeaways: rest.key_takeaways.filter((t) => t.trim()),
      internal_links: rest.internal_links.filter((l) => l.url.trim() || l.anchor.trim()),
      external_links: rest.external_links.filter((l) => l.url.trim() || l.label.trim()),
      keywords: splitList(keywords),
      tags: splitList(tags),
    },
    email: form.email,
    linkedin: form.linkedin,
  };
}

function Count({ value, max }: { value: string; max: number }) {
  const over = value.length > max;
  return (
    <span className={`ml-xs normal-case tracking-normal ${over ? "text-error" : "text-muted"}`}>
      {value.length}/{max}
    </span>
  );
}

function Words({ value, aim }: { value: string; aim: string }) {
  return (
    <span className="ml-xs normal-case tracking-normal text-muted">
      {wordCount(value).toLocaleString("en-US")} words (aim {aim})
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  return (
    <button
      type="button"
      className={smallButton}
      disabled={!text.trim()}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState("done");
        } catch {
          setState("failed");
        }
        setTimeout(() => setState("idle"), 2000);
      }}
    >
      {state === "done" ? "Copied" : state === "failed" ? "Copy Failed" : "Copy"}
    </button>
  );
}

/** A markdown table from the draft, as plain-text cells (the shared preview does not read tables). */
function PreviewTable({ table }: { table: MdTable }) {
  const align = (i: number) => (table.align[i] === "right" ? "text-right" : table.align[i] === "center" ? "text-center" : "text-left");
  return (
    <div className="my-sm overflow-x-auto rounded-md border border-border">
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-border">
            {table.header.map((cell, i) => (
              <th key={i} className={`px-sm py-xs font-normal text-muted ${align(i)}`}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r} className="border-b border-border last:border-b-0">
              {row.map((cell, i) => (
                <td key={i} className={`px-sm py-xs text-body ${align(i)}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The newsletter preview: markdown as everywhere else, with its tables drawn as tables. */
function DraftPreview({ content }: { content: string }) {
  if (!content.trim()) return <MarkdownBody content={content} emptyLabel="Nothing to preview yet." />;
  // Capped and checked before the renderer sees it (it can hang or overflow on pathological text), and a render error stays inside the preview.
  const safe = previewText(content);
  if (!safe.ok) return <p className="text-body-sm text-body">{safe.message}</p>;
  return (
    <PreviewBoundary resetKey={content}>
      {splitTables(safe.text).map((segment, i) =>
        segment.kind === "table" ? <PreviewTable key={i} table={segment.table} /> : <MarkdownBody key={i} content={segment.text} emptyLabel="" />,
      )}
      {safe.cut ? <p className="mt-sm text-body-sm text-muted">The preview stops at {safe.text.length.toLocaleString("en-US")} characters, the saved limit.</p> : null}
    </PreviewBoundary>
  );
}

function MarkdownField({
  label,
  value,
  onChange,
  max,
  aim,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  max: number;
  aim: string;
  disabled: boolean;
}) {
  const [preview, setPreview] = useState(false);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <p className={labelClass}>
          {label}
          <Words value={value} aim={aim} />
          <Count value={value} max={max} />
        </p>
        <div role="tablist" aria-label={`${label} view`} className="flex gap-xs">
          {(["Edit", "Preview"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={(mode === "Preview") === preview}
              onClick={() => setPreview(mode === "Preview")}
              className={`rounded-md border px-sm py-xs text-body-sm ${(mode === "Preview") === preview ? "border-primary bg-primary-tint text-primary" : "border-border bg-surface text-secondary hover:text-heading"}`}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>
      {preview ? (
        <div className="mt-sm rounded-md border border-border bg-background p-md">
          <DraftPreview content={value} />
        </div>
      ) : (
        <textarea
          className={`${fieldClass} min-h-[420px] resize-y font-mono text-body-sm`}
          value={value}
          disabled={disabled}
          aria-label={label}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
}

const rowInput = "w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-body outline-none focus:border-primary";

export function DraftEditor({ issue, busy, onIssue, onDirty }: { issue: NewsletterIssue; busy: boolean; onIssue: (issue: NewsletterIssue) => void; onDirty: (dirty: boolean) => void }) {
  const [saved, setSaved] = useState<Form>(() => toForm(issue));
  const [form, setForm] = useState<Form>(saved);
  const [tab, setTab] = useState<Tab>("article");
  const [articleView, setArticleView] = useState<"edit" | "site">("edit");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const locked = busy || pending;

  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, onDirty]);

  const setArticle = (patch: Partial<ArticleForm>) => setForm((f) => ({ ...f, article: { ...f.article, ...patch } }));
  const setEmail = (patch: Partial<IssueEmail>) => setForm((f) => ({ ...f, email: { ...f.email, ...patch } }));
  const setLinkedin = (patch: Partial<IssueLinkedin>) => setForm((f) => ({ ...f, linkedin: { ...f.linkedin, ...patch } }));

  async function save() {
    setPending(true);
    setMessage(null);
    try {
      const result = await saveIssueDraft(issue.id, toPayload(form));
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      const next = toForm(result.issue);
      setSaved(next);
      setForm(next);
      onIssue(result.issue);
      setMessage({ kind: "ok", text: "Saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Try again." });
    } finally {
      setPending(false);
    }
  }

  const a = form.article;
  const tabs: { id: Tab; label: string }[] = [
    { id: "article", label: "Article" },
    { id: "email", label: "Email" },
    { id: "linkedin", label: "LinkedIn" },
  ];

  return (
    <div className="grid gap-md">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div role="tablist" aria-label="Draft part" className="flex flex-wrap gap-xs">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`rounded-md border px-md py-xs text-body-sm transition-colors duration-hover ${tab === item.id ? "border-primary bg-primary-tint text-primary" : "border-border bg-surface text-secondary hover:text-heading"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-sm">
          {dirty ? <span className="text-body-sm text-warning">Unsaved changes.</span> : null}
          <button type="button" className={primaryButton} disabled={locked || !dirty} onClick={save}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-muted"}`}>
          {message.text}
        </p>
      ) : null}

      {tab === "article" ? (
        <div role="tablist" aria-label="Article view" className="flex gap-xs">
          {(
            [
              { id: "edit", label: "Edit" },
              { id: "site", label: "As on the Site" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={articleView === item.id}
              onClick={() => setArticleView(item.id)}
              className={`rounded-md border px-sm py-xs text-body-sm ${articleView === item.id ? "border-primary bg-primary-tint text-primary" : "border-border bg-surface text-secondary hover:text-heading"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      {tab === "article" && articleView === "site" ? <SitePreview article={a} /> : null}

      {tab === "article" && articleView === "edit" ? (
        <div className="grid gap-md">
          <SiteRulesChecklist article={toPayload(form).article} />
          <label className={labelClass}>
            Title
            <RangeCount value={a.title} min={SITE_RULES.title.min} max={SITE_RULES.title.max} />
            <input className={fieldClass} value={a.title} disabled={locked} onChange={(event) => setArticle({ title: event.target.value })} />
          </label>
          <label className={labelClass}>
            Description
            <RangeCount value={a.description} min={SITE_RULES.description.min} max={SITE_RULES.description.max} />
            <textarea className={`${fieldClass} min-h-[60px] resize-y`} value={a.description} disabled={locked} onChange={(event) => setArticle({ description: event.target.value })} />
          </label>
          <label className={labelClass}>
            Slug
            <input className={`${fieldClass} font-mono`} value={a.slug} disabled={locked} onChange={(event) => setArticle({ slug: event.target.value })} />
            <span className="mt-xs block normal-case tracking-normal text-body-sm text-muted">heyrupert.com/articles/{a.slug || "…"}/</span>
          </label>
          <label className={labelClass}>
            The Short Answer
            <Count value={a.short_answer} max={LIMITS.short_answer} />
            <textarea className={`${fieldClass} min-h-[80px] resize-y`} value={a.short_answer} disabled={locked} onChange={(event) => setArticle({ short_answer: event.target.value })} />
          </label>
          <MarkdownField label="Body" value={a.body_md} onChange={(body_md) => setArticle({ body_md })} max={LIMITS.body_md} aim="700 to 1,100" disabled={locked} />
          <label className={labelClass}>
            Where Things Stand
            <span className="ml-xs normal-case tracking-normal text-muted">
              {sentenceCount(a.where_things_stand)} {sentenceCount(a.where_things_stand) === 1 ? "sentence" : "sentences"} (aim {SITE_RULES.where_things_stand.minSentences} to {SITE_RULES.where_things_stand.maxSentences})
            </span>
            <Count value={a.where_things_stand} max={LIMITS.where_things_stand} />
            <textarea
              className={`${fieldClass} min-h-[90px] resize-y`}
              value={a.where_things_stand}
              disabled={locked}
              placeholder="As of December 2026, ..."
              onChange={(event) => setArticle({ where_things_stand: event.target.value })}
            />
            <span className="mt-xs block normal-case tracking-normal text-body-sm text-muted">
              Where the subject stands today, with dates and figures from your points. Starts with &quot;As of &lt;Month Year&gt;&quot;. No opinion, no advice. Shown after the body, before Key Takeaways.
            </span>
          </label>

          <div>
            <p className={labelClass}>FAQs</p>
            <ul className="mt-sm grid gap-sm">
              {a.faqs.map((faq, index) => (
                <li key={index} className="rounded-md border border-border bg-background p-sm">
                  <div className="flex flex-wrap items-center gap-sm">
                    <input
                      className={`${rowInput} min-w-[200px] flex-1`}
                      value={faq.question}
                      placeholder="Question"
                      aria-label={`FAQ ${index + 1} question`}
                      disabled={locked}
                      onChange={(event) => setArticle({ faqs: a.faqs.map((f, i) => (i === index ? { ...f, question: event.target.value } : f)) })}
                    />
                    <button type="button" className={smallButton} disabled={locked} onClick={() => setArticle({ faqs: a.faqs.filter((_, i) => i !== index) })}>
                      Remove
                    </button>
                  </div>
                  <textarea
                    className={`${rowInput} mt-sm min-h-[70px] resize-y`}
                    value={faq.answer}
                    placeholder="Answer"
                    aria-label={`FAQ ${index + 1} answer`}
                    disabled={locked}
                    onChange={(event) => setArticle({ faqs: a.faqs.map((f, i) => (i === index ? { ...f, answer: event.target.value } : f)) })}
                  />
                </li>
              ))}
            </ul>
            <button type="button" className={`${smallButton} mt-sm`} disabled={locked || a.faqs.length >= LIMITS.faqs} onClick={() => setArticle({ faqs: [...a.faqs, { question: "", answer: "" }] })}>
              Add a FAQ
            </button>
          </div>

          <div>
            <p className={labelClass}>
              Key Takeaways
              <span className="ml-xs normal-case tracking-normal text-muted">
                {a.key_takeaways.length} of {LIMITS.key_takeaways} (aim 3 to 5, one sentence each)
              </span>
            </p>
            {a.key_takeaways.length === 0 ? <p className="mt-xs text-body-sm text-muted">None yet. They show in a box near the end of the article.</p> : null}
            <ul className="mt-sm grid gap-sm">
              {a.key_takeaways.map((item, index) => (
                <li key={index} className="flex flex-wrap items-center gap-sm">
                  <input
                    className={`${rowInput} min-w-[240px] flex-1`}
                    value={item}
                    placeholder="One complete sentence"
                    aria-label={`Key Takeaway ${index + 1}`}
                    disabled={locked}
                    onChange={(event) => setArticle({ key_takeaways: a.key_takeaways.map((t, i) => (i === index ? event.target.value : t)) })}
                  />
                  <Count value={item} max={LIMITS.key_takeaway} />
                  <button type="button" className={smallButton} disabled={locked} onClick={() => setArticle({ key_takeaways: a.key_takeaways.filter((_, i) => i !== index) })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className={`${smallButton} mt-sm`}
              disabled={locked || a.key_takeaways.length >= LIMITS.key_takeaways}
              onClick={() => setArticle({ key_takeaways: [...a.key_takeaways, ""] })}
            >
              Add a Takeaway
            </button>
          </div>

          <div className="grid gap-md md:grid-cols-3">
            <label className={labelClass}>
              Target Keyword
              <input className={fieldClass} value={a.target_keyword} disabled={locked} onChange={(event) => setArticle({ target_keyword: event.target.value })} />
            </label>
            <label className={labelClass}>
              Keywords (comma separated)
              <input className={fieldClass} value={a.keywords} disabled={locked} onChange={(event) => setArticle({ keywords: event.target.value })} />
            </label>
            <label className={labelClass}>
              Tags (comma separated)
              <input className={fieldClass} value={a.tags} disabled={locked} onChange={(event) => setArticle({ tags: event.target.value })} />
            </label>
          </div>

          <div>
            <p className={labelClass}>Internal Links (articles on heyrupert.com)</p>
            {a.internal_links.length === 0 ? <p className="mt-xs text-body-sm text-muted">None.</p> : null}
            <ul className="mt-sm grid gap-sm">
              {a.internal_links.map((link, index) => (
                <li key={index} className="flex flex-wrap items-center gap-sm">
                  <input
                    className={`${rowInput} min-w-[160px] flex-1`}
                    value={link.anchor}
                    placeholder="Anchor text"
                    aria-label={`Internal link ${index + 1} anchor`}
                    disabled={locked}
                    onChange={(event) => setArticle({ internal_links: a.internal_links.map((l, i) => (i === index ? { ...l, anchor: event.target.value } : l)) })}
                  />
                  <input
                    className={`${rowInput} min-w-[240px] flex-[2]`}
                    value={link.url}
                    placeholder="https://www.heyrupert.com/articles/…"
                    aria-label={`Internal link ${index + 1} address`}
                    disabled={locked}
                    onChange={(event) => setArticle({ internal_links: a.internal_links.map((l, i) => (i === index ? { ...l, url: event.target.value } : l)) })}
                  />
                  <button type="button" className={smallButton} disabled={locked} onClick={() => setArticle({ internal_links: a.internal_links.filter((_, i) => i !== index) })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className={`${smallButton} mt-sm`}
              disabled={locked || a.internal_links.length >= LIMITS.internal_links}
              onClick={() => setArticle({ internal_links: [...a.internal_links, { url: "", anchor: "" }] })}
            >
              Add an Internal Link
            </button>
          </div>

          <div>
            <p className={labelClass}>External Links (the sources cited)</p>
            {a.external_links.length === 0 ? <p className="mt-xs text-body-sm text-muted">None.</p> : null}
            <ul className="mt-sm grid gap-sm">
              {a.external_links.map((link, index) => (
                <li key={index} className="flex flex-wrap items-center gap-sm">
                  <input
                    className={`${rowInput} min-w-[160px] flex-1`}
                    value={link.label}
                    placeholder="Label"
                    aria-label={`External link ${index + 1} label`}
                    disabled={locked}
                    onChange={(event) => setArticle({ external_links: a.external_links.map((l, i) => (i === index ? { ...l, label: event.target.value } : l)) })}
                  />
                  <input
                    className={`${rowInput} min-w-[240px] flex-[2]`}
                    value={link.url}
                    placeholder="https://"
                    aria-label={`External link ${index + 1} address`}
                    disabled={locked}
                    onChange={(event) => setArticle({ external_links: a.external_links.map((l, i) => (i === index ? { ...l, url: event.target.value } : l)) })}
                  />
                  <button type="button" className={smallButton} disabled={locked} onClick={() => setArticle({ external_links: a.external_links.filter((_, i) => i !== index) })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className={`${smallButton} mt-sm`}
              disabled={locked || a.external_links.length >= LIMITS.external_links}
              onClick={() => setArticle({ external_links: [...a.external_links, { label: "", url: "" }] })}
            >
              Add an External Link
            </button>
          </div>
        </div>
      ) : null}

      {tab === "email" ? (
        <div className="grid gap-md">
          <p className="text-body-sm text-muted">
            {ARTICLE_URL} becomes the article&apos;s address, and the standard ending from Settings is added, when the email is sent.
          </p>
          <label className={labelClass}>
            Subject
            <Count value={form.email.subject} max={LIMITS.subject} />
            <input className={fieldClass} value={form.email.subject} disabled={locked} onChange={(event) => setEmail({ subject: event.target.value })} />
          </label>
          <label className={labelClass}>
            Preview Line
            <Count value={form.email.preview} max={LIMITS.preview} />
            <input className={fieldClass} value={form.email.preview} disabled={locked} onChange={(event) => setEmail({ preview: event.target.value })} />
          </label>
          <MarkdownField label="Email Body" value={form.email.body_md} onChange={(body_md) => setEmail({ body_md })} max={LIMITS.email_body} aim="250 to 400" disabled={locked} />
        </div>
      ) : null}

      {tab === "linkedin" ? (
        <div className="grid gap-md">
          <p className="text-body-sm text-muted">Drafts to paste into LinkedIn. Replace {ARTICLE_URL} with the article&apos;s address once it is live.</p>
          {(
            [
              { key: "profile", label: "Profile (Dori, first person)", max: LIMITS.linkedin_profile, aim: "120 to 220" },
              { key: "page", label: "Page (Rupert)", max: LIMITS.linkedin_page, aim: "80 to 150" },
            ] as const
          ).map((field) => (
            <div key={field.key}>
              <div className="flex flex-wrap items-center justify-between gap-sm">
                <p className={labelClass}>
                  {field.label}
                  <Words value={form.linkedin[field.key]} aim={field.aim} />
                </p>
                <CopyButton text={form.linkedin[field.key]} />
              </div>
              <textarea
                className={`${fieldClass} min-h-[220px] resize-y`}
                value={form.linkedin[field.key]}
                maxLength={field.max}
                aria-label={field.label}
                disabled={locked}
                onChange={(event) => setLinkedin({ [field.key]: event.target.value })}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
