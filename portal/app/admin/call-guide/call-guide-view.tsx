"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "@/components/chevron";
import { MarkdownBody } from "@/components/markdown-body";
import { setAdminFlash, useAdminFlash } from "@/lib/admin-flash";
import {
  CALL_GUIDE_MAX,
  CALL_GUIDE_NOTE_MAX,
  CALL_MINUTES,
  callGuideProblems,
  confirmNotes,
  formatMinutes,
  parseCallGuide,
  totalMinutes,
} from "@/lib/call-guide/core";
import { saveCallGuide } from "./actions";

type HistoryRow = { version: number; note: string; by: string | null; on: string };

/** The chosen company's block ("This call"). */
export type LeadBlock = { title: string; content: React.ReactNode };
const LEAD_ID = "this-call-company";

const fieldClass =
  "mt-sm w-full rounded-md border border-border bg-background px-sm py-sm font-sans text-body-sm normal-case tracking-normal text-body outline-none focus:border-primary";
const buttonClass =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const primaryButton =
  "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";

/** The spoken lines (quotes) stand out; type is large enough to read at a glance. */
const guideText =
  "sow-markdown max-w-prose !text-body-lg [&_blockquote]:rounded-md [&_blockquote]:border-l-2 [&_blockquote]:border-primary [&_blockquote]:bg-primary-tint [&_blockquote]:py-sm [&_blockquote]:pr-md [&_blockquote]:text-heading [&_li]:leading-relaxed";

function TimeBox({ minutes }: { minutes: number | null }) {
  const label = formatMinutes(minutes);
  if (!label) return null;
  return (
    <span className="shrink-0 whitespace-nowrap rounded-md border border-border bg-background px-sm py-xs text-label uppercase tracking-label text-secondary">
      {label}
    </span>
  );
}

export function CallGuideView({
  content,
  version,
  changedOn,
  changedBy,
  history,
  lead = null,
}: {
  content: string;
  version: number | null;
  changedOn: string | null;
  changedBy: string | null;
  history: HistoryRow[];
  /** "This call": the chosen company's block, shown above section 1 and first in the section list. */
  lead?: LeadBlock | null;
}) {
  const [mode, setMode] = useState<"read" | "edit">("read");
  const guide = useMemo(() => parseCallGuide(content), [content]);
  const notes = useMemo(() => confirmNotes(content), [content]);
  const planned = totalMinutes(guide.sections);

  return (
    <div>
      <div className="mb-lg flex flex-wrap items-center justify-between gap-md">
        <p className="text-body-sm text-muted">
          {version != null ? `Version ${version}` : "Not versioned"}
          {changedOn ? ` · last changed ${changedOn}` : ""}
          {changedBy ? ` by ${changedBy}` : ""}
          {planned > 0 ? ` · ${formatMinutes(planned)} of ${CALL_MINUTES} min planned` : ""}
        </p>
        <div role="group" aria-label="View" className="flex gap-xs">
          {(["read", "edit"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
              className={`rounded-md px-md py-sm text-body-sm transition-colors duration-hover ${
                mode === value ? "bg-primary-tint text-primary" : "border border-border bg-surface text-secondary hover:text-heading"
              }`}
            >
              {value === "read" ? "Read" : "Edit"}
            </button>
          ))}
        </div>
      </div>
      {notes.length > 0 ? (
        <p className="mb-lg max-w-prose rounded-card border border-warning bg-surface p-md text-body-sm text-secondary">
          {notes.length} {notes.length === 1 ? "fact is" : "facts are"} still marked CONFIRM in the text. Settle {notes.length === 1 ? "it" : "them"} in Edit before relying on this guide.
        </p>
      ) : null}
      {mode === "read" ? <ReadView guide={guide} lead={lead} /> : <EditView content={content} history={history} />}
    </div>
  );
}

function ReadView({ guide, lead }: { guide: ReturnType<typeof parseCallGuide>; lead: LeadBlock | null }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(guide.sections.map((section) => section.id)));
  const [current, setCurrent] = useState<string | null>(lead ? LEAD_ID : guide.sections[0]?.id ?? null);
  const [menu, setMenu] = useState(false);
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const hasLead = Boolean(lead);

  // The section list follows where you are on the page.
  useEffect(() => {
    const seen = new Map<string, boolean>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) seen.set(entry.target.id, entry.isIntersecting);
        const first = [...(hasLead ? [LEAD_ID] : []), ...guide.sections.map((section) => section.id)].find((id) => seen.get(id));
        if (first) setCurrent(first);
      },
      { rootMargin: "-80px 0px -60% 0px" },
    );
    sectionRefs.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [guide, hasLead]);

  function toggle(id: string) {
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function jump(id: string) {
    setOpen((previous) => new Set(previous).add(id));
    setCurrent(id);
    setMenu(false);
    // After the section has opened.
    window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  const allOpen = open.size === guide.sections.length;

  const list = (
    <ol className="space-y-xs">
      {lead ? (
        <li>
          <button
            type="button"
            onClick={() => jump(LEAD_ID)}
            aria-current={current === LEAD_ID ? "location" : undefined}
            className={`flex w-full items-baseline justify-between gap-sm rounded-md px-sm py-xs text-left text-body-sm transition-colors duration-hover ${
              current === LEAD_ID ? "bg-primary-tint text-primary" : "text-secondary hover:bg-background hover:text-heading"
            }`}
          >
            This Call
          </button>
        </li>
      ) : null}
      {guide.sections.map((section) => (
        <li key={section.id}>
          <button
            type="button"
            onClick={() => jump(section.id)}
            aria-current={current === section.id ? "location" : undefined}
            className={`flex w-full items-baseline justify-between gap-sm rounded-md px-sm py-xs text-left text-body-sm transition-colors duration-hover ${
              current === section.id ? "bg-primary-tint text-primary" : "text-secondary hover:bg-background hover:text-heading"
            }`}
          >
            <span>
              <span className="text-muted">{section.number}.</span> {section.title}
            </span>
            {section.minutes ? <span className="shrink-0 text-label text-muted">{formatMinutes(section.minutes)}</span> : null}
          </button>
        </li>
      ))}
    </ol>
  );

  return (
    <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-xl">
      <aside className="hidden lg:block">
        <nav aria-label="Call sections" className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto rounded-card border border-border bg-surface p-sm">
          {list}
          <button
            type="button"
            onClick={() => setOpen(allOpen ? new Set() : new Set(guide.sections.map((section) => section.id)))}
            className="mt-sm w-full rounded-md px-sm py-xs text-left text-body-sm text-muted hover:text-heading"
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
        </nav>
      </aside>

      <div className="min-w-0 space-y-md">
        {lead ? (
          <section
            id={LEAD_ID}
            ref={(element) => {
              if (element) sectionRefs.current.set(LEAD_ID, element);
              else sectionRefs.current.delete(LEAD_ID);
            }}
            className="scroll-mt-20 rounded-card border border-primary bg-surface"
          >
            <h2 className="m-0 px-lg pt-md text-h3 font-light text-heading">
              <span className="text-muted">This Call:</span> {lead.title}
            </h2>
            {lead.content}
          </section>
        ) : null}
        {guide.intro ? <MarkdownBody content={guide.intro} emptyLabel="" className="sow-markdown max-w-prose text-body-sm text-muted" /> : null}
        {guide.sections.map((section) => {
          const expanded = open.has(section.id);
          return (
            <section
              key={section.id}
              id={section.id}
              ref={(element) => {
                if (element) sectionRefs.current.set(section.id, element);
                else sectionRefs.current.delete(section.id);
              }}
              className="scroll-mt-20 rounded-card border border-border bg-surface"
            >
              <h2 className="m-0">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={`${section.id}-body`}
                  onClick={() => toggle(section.id)}
                  className="flex w-full items-center justify-between gap-md px-lg py-md text-left"
                >
                  <span className="text-h3 font-light text-heading">
                    <span className="text-muted">{section.number}.</span> {section.title}
                  </span>
                  <span className="flex items-center gap-sm">
                    <TimeBox minutes={section.minutes} />
                    <ChevronDown className={`h-4 w-4 text-muted transition-transform duration-hover ${expanded ? "rotate-180" : ""}`} />
                  </span>
                </button>
              </h2>
              {expanded ? (
                <div id={`${section.id}-body`} className="border-t border-border px-lg pb-lg pt-md">
                  <MarkdownBody content={section.body} emptyLabel="Nothing here yet." className={guideText} />
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      {/* Narrow window (a laptop beside the video call) and phone: the section list is one tap away. */}
      <div className="lg:hidden">
        {menu ? (
          <div className="fixed bottom-20 right-md z-20 max-h-[60vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-card border border-border bg-surface p-sm shadow-lg">
            {list}
          </div>
        ) : null}
        <button
          type="button"
          aria-expanded={menu}
          onClick={() => setMenu((value) => !value)}
          className="fixed bottom-md right-md z-20 rounded-md bg-primary px-md py-sm text-body-sm text-white shadow-lg transition-colors duration-hover hover:bg-primary-hover"
        >
          {menu ? "Close" : "Sections"}
        </button>
      </div>
    </div>
  );
}

function EditView({ content, history }: { content: string; history: HistoryRow[] }) {
  const router = useRouter();
  const [value, setValue] = useState(content);
  const [change, setChange] = useState("");
  const [pending, setPending] = useState(false);
  const flashKey = "call-guide";
  const flash = useAdminFlash(flashKey);

  const parsed = useMemo(() => parseCallGuide(value), [value]);
  const problems = useMemo(() => callGuideProblems(value), [value]);
  const notes = useMemo(() => confirmNotes(value), [value]);
  const dirty = value.trim() !== content.trim();

  async function onSave() {
    setPending(true);
    setAdminFlash(flashKey, null);
    try {
      const result = await saveCallGuide(value, change);
      if (!result.ok) {
        setAdminFlash(flashKey, { kind: "error", text: result.error });
        return;
      }
      setAdminFlash(flashKey, {
        kind: "ok",
        text: result.unchanged ? `No changes. Version ${result.version} is still in use.` : `Saved as version ${result.version}.`,
      });
      if (!result.unchanged) setChange("");
      router.refresh();
    } catch (err) {
      setAdminFlash(flashKey, { kind: "error", text: err instanceof Error ? err.message : "Unable to save." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-xl lg:grid-cols-[minmax(0,1fr)_280px]">
      <section className="min-w-0 rounded-card border border-border bg-surface p-lg">
        <p className="text-body-sm text-muted">
          Plain markdown. A line starting with &quot;## &quot; begins a section, in call order. Add a time box at the end of the heading, like &quot;(10 min)&quot; or &quot;(30 sec)&quot;. Start a line with &quot;&gt; &quot; for words to say out loud. Write [CONFIRM: what] where a fact still has to be checked.
        </p>
        <label className="mt-lg block text-label uppercase tracking-label text-muted">
          Call Guide
          <textarea
            className={`${fieldClass} min-h-[70vh] resize-y font-mono text-mono`}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            spellCheck
          />
        </label>
        <p className="mt-xs text-body-sm text-muted">
          {value.trim().length.toLocaleString("en-US")} of {CALL_GUIDE_MAX.toLocaleString("en-US")} characters
        </p>
        <label className="mt-md block text-label uppercase tracking-label text-muted">
          What changed (kept with the version)
          <input className={fieldClass} value={change} maxLength={CALL_GUIDE_NOTE_MAX} onChange={(event) => setChange(event.target.value)} />
        </label>
        {problems.length > 0 ? <p className="mt-md text-body-sm text-error">{problems.join(" ")}</p> : null}
        <div className="mt-md flex flex-wrap items-center gap-sm">
          <button type="button" onClick={onSave} disabled={pending || problems.length > 0 || !dirty} className={primaryButton}>
            {pending ? "Saving…" : "Save as New Version"}
          </button>
          <button
            type="button"
            onClick={() => setValue(content)}
            disabled={pending || !dirty}
            className={buttonClass}
          >
            Discard Changes
          </button>
          {flash?.kind === "ok" ? <p className="text-body-sm text-success">{flash.text}</p> : null}
          {flash?.kind === "error" ? <p className="text-body-sm text-error">{flash.text}</p> : null}
        </div>
      </section>

      <aside className="space-y-lg">
        <div className="rounded-card border border-border bg-surface p-md">
          <p className="text-label uppercase tracking-label text-muted">Sections found</p>
          {parsed.sections.length === 0 ? (
            <p className="mt-sm text-body-sm text-muted">None yet.</p>
          ) : (
            <ol className="mt-sm space-y-xs text-body-sm text-secondary">
              {parsed.sections.map((section) => (
                <li key={section.id} className="flex items-baseline justify-between gap-sm">
                  <span>
                    {section.number}. {section.title}
                  </span>
                  <span className="shrink-0 text-label text-muted">{formatMinutes(section.minutes)}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="mt-sm text-body-sm text-muted">
            {formatMinutes(totalMinutes(parsed.sections)) || "No time boxes"} of {CALL_MINUTES} min
          </p>
          {notes.length > 0 ? (
            <p className="mt-sm text-body-sm text-warning">
              {notes.length} still marked CONFIRM
            </p>
          ) : null}
        </div>
        <div className="rounded-card border border-border bg-surface p-md">
          <p className="text-label uppercase tracking-label text-muted">Versions</p>
          <ul className="mt-sm space-y-sm text-body-sm text-secondary">
            {history.map((row) => (
              <li key={row.version}>
                Version {row.version}
                <span className="text-muted">
                  {row.on ? ` · ${row.on}` : ""}
                  {row.by ? ` · ${row.by}` : ""}
                </span>
                {row.note ? <span className="block text-muted">{row.note}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
