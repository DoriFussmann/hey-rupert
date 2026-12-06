"use client";

// "As on the Site": a read-only preview of the letter with the look of an
// article on heyrupert.com (the table style, The Short Answer card, Where
// Things Stand, the Key Takeaways box, the FAQs). A close copy, not the real thing: the styles are
// copied by hand into site-preview.module.css, and its header lists the site
// and seo-core files and versions they came from, to re-sync when the site's
// design changes. Everything is scoped under that module's classes, so nothing
// reaches the admin. Markdown is drawn with the portal's react-markdown with
// raw HTML skipped and only http(s) links, opened in a new tab; tables come
// from lib/newsletter/md-table.ts because the portal has no table plugin.
import { useEffect, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import { siteDate } from "@/lib/newsletter/article-address";
import { splitTables, type MdTable } from "@/lib/newsletter/md-table";
import { previewText } from "@/lib/newsletter/preview-guard";
import { PreviewBoundary } from "./preview-boundary";
import type { IssueArticle } from "@/lib/newsletter/write";
import styles from "./site-preview.module.css";

export type SitePreviewArticle = Pick<IssueArticle, "title" | "short_answer" | "body_md" | "key_takeaways" | "faqs"> & { where_things_stand?: string };

/** The width of the article column on the site at desktop size (the 1160px page minus its padding, the contents column and the gap). */
export const DESKTOP_WIDTH = 832;
export const PHONE_WIDTH = 390;

const SAFE_URL = /^https?:\/\//i;
const safeUrl = (url: string) => (SAFE_URL.test(url.trim()) ? url : "");

const LINK_COMPONENTS = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: () => null,
};

/** Block markdown: raw HTML is skipped, images are dropped, only http(s) links are kept. */
function Markdown({ content }: { content: string }) {
  return (
    <ReactMarkdown skipHtml urlTransform={safeUrl} components={LINK_COMPONENTS}>
      {content}
    </ReactMarkdown>
  );
}

/** Inline markdown for a table cell or a bullet: bold, italic, code and links only. */
function Inline({ content }: { content: string }) {
  return (
    <ReactMarkdown
      skipHtml
      urlTransform={safeUrl}
      allowedElements={["p", "strong", "em", "code", "a"]}
      unwrapDisallowed
      components={{ ...LINK_COMPONENTS, p: ({ children }) => <>{children}</> }}
    >
      {content}
    </ReactMarkdown>
  );
}

function Table({ table }: { table: MdTable }) {
  return (
    <div className={styles.tableScroll} role="region" aria-label="Table" tabIndex={0}>
      <table className={styles.table}>
        <thead>
          <tr>
            {table.header.map((cell, i) => (
              <th key={i} scope="col">
                <Inline content={cell} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i}>
                  <Inline content={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A note in place of text the preview will not draw (see preview-guard.ts). */
function Refused({ message }: { message: string }) {
  return <p className="rounded-md border border-warning/40 bg-white p-sm text-body-sm text-body">{message}</p>;
}

function Body({ markdown }: { markdown: string }) {
  const safe = previewText(markdown);
  if (!safe.ok) return <Refused message={safe.message} />;
  return (
    <div className={styles.body}>
      {splitTables(safe.text).map((segment, i) => (segment.kind === "table" ? <Table key={i} table={segment.table} /> : <Markdown key={i} content={segment.text} />))}
    </div>
  );
}

export function SitePreview({ article }: { article: SitePreviewArticle }) {
  return (
    <PreviewBoundary resetKey={article}>
      <SitePreviewInner article={article} />
    </PreviewBoundary>
  );
}

function SitePreviewInner({ article }: { article: SitePreviewArticle }) {
  const [wide, setWide] = useState(true);
  const [today, setToday] = useState("");
  useEffect(() => setToday(siteDate(new Date())), []);

  // Short fields are capped when saved, but an unsaved edit is not: the same guard as the body.
  const guarded = (text: string) => {
    const safe = previewText(text.trim());
    return safe.ok ? safe.text : "";
  };
  const shortAnswer = guarded(article.short_answer);
  const whereThingsStand = guarded(article.where_things_stand ?? "");
  const takeaways = (article.key_takeaways ?? []).map(guarded).filter(Boolean);
  const faqs = article.faqs.filter((f) => f.question.trim() && f.answer.trim());

  return (
    <div className="grid gap-sm">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <p className="text-body-sm text-muted">A close copy of the site&apos;s design. The hero image is added in Night Ventures when the letter is published.</p>
        <div role="group" aria-label="Preview width" className="flex gap-xs">
          {(
            [
              { label: "Phone", value: false },
              { label: "Desktop", value: true },
            ] as const
          ).map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={wide === option.value}
              onClick={() => setWide(option.value)}
              className={`rounded-md border px-sm py-xs text-body-sm ${wide === option.value ? "border-primary bg-primary-tint text-primary" : "border-border bg-surface text-secondary hover:text-heading"}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.frame} style={{ maxWidth: wide ? DESKTOP_WIDTH : PHONE_WIDTH }}>
        <article className={styles.page}>
          <nav aria-label="Breadcrumb">
            <ol className={styles.crumbs}>
              <li>Home</li>
              <li>
                <span className={styles.crumbSep} aria-hidden="true">
                  /
                </span>
                Letters
              </li>
            </ol>
          </nav>
          <header className={styles.header}>
            <p className={styles.label}>Letters</p>
            <h1 className={styles.h1}>{article.title.trim() || <span className={styles.noTitle}>No Title Yet</span>}</h1>
            <p className={styles.byline}>By Dori Fussmann{today ? ` · ${today}` : ""}</p>
          </header>

          {shortAnswer ? (
            <aside className={`${styles.card} ${styles.shortAnswer}`} aria-label="The Short Answer">
              <h2 className={styles.cardTitle}>The Short Answer</h2>
              {shortAnswer.split(/\n{2,}/).map((paragraph, i) => (
                <p key={i}>
                  <Inline content={paragraph} />
                </p>
              ))}
            </aside>
          ) : null}

          <Body markdown={article.body_md} />

          {whereThingsStand ? (
            // On the site this is a "## Where Things Stand" section of the article body, between Night Ventures' markers.
            <section className={styles.body} aria-label="Where Things Stand">
              <h2>Where Things Stand</h2>
              {whereThingsStand.split(/\n{2,}/).map((paragraph, i) => (
                <p key={i}>
                  <Inline content={paragraph} />
                </p>
              ))}
            </section>
          ) : null}

          {takeaways.length > 0 ? (
            <aside className={styles.card} aria-label="Key Takeaways">
              <h2 className={styles.cardTitle}>Key Takeaways</h2>
              <ul className={styles.takeaways}>
                {takeaways.map((item, i) => (
                  <li key={i}>
                    <Inline content={item} />
                  </li>
                ))}
              </ul>
            </aside>
          ) : null}

          {faqs.length > 0 ? (
            <section className={styles.faqs}>
              <h2 className={styles.faqTitle}>Frequently Asked Questions</h2>
              <div className={styles.faqList}>
                {faqs.map((faq, i) => (
                  <details key={i} className={styles.faq}>
                    <summary>{faq.question}</summary>
                    <p>{faq.answer}</p>
                  </details>
                ))}
              </div>
            </section>
          ) : null}
        </article>
      </div>
    </div>
  );
}
