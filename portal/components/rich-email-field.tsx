"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { canonicalEmailHtml, pastedEmailHtml } from "@/lib/outreach/email-html";
import { paintFieldsDeep } from "@/lib/line-editor-dom";

/**
 * An email body edited the way Instantly's own editor does it: bold, italic, underline, bullet and
 * numbered lists, links, and lines exactly where they are typed (Enter = a new line, an empty line
 * = a blank line in the email). What is shown is what is sent: the value is the canonical HTML of
 * lib/outreach/email-html.ts, the same HTML the push writes to Instantly.
 * With `fields`, every {{field}} is shown in colour; `insertRef` lets a button outside put text at
 * the cursor.
 */
export function RichEmailField({
  value,
  onChange,
  className,
  label,
  placeholder,
  disabled,
  fields,
  insertRef,
  onFocus,
}: {
  /** Canonical HTML ("" when empty). */
  value: string;
  onChange: (html: string) => void;
  className: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  fields?: readonly string[];
  insertRef?: React.MutableRefObject<((piece: string) => void) | null>;
  onFocus?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The HTML the editor last gave or was given: a new value from outside re-renders it.
  const shown = useRef<string | null>(null);

  const fieldsKey = fields ? fields.join(",") : null;
  const paint = useCallback(() => {
    if (ref.current && fieldsKey !== null) paintFieldsDeep(ref.current, fieldsKey.split(",").filter(Boolean));
  }, [fieldsKey]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || value === shown.current) return;
    // Only ever the canonical form: a fixed set of tags, text escaped.
    el.innerHTML = canonicalEmailHtml(value);
    shown.current = value;
    paint();
  }, [value, paint]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    paintFieldsDeep(el, fieldsKey === null ? null : fieldsKey.split(",").filter(Boolean));
    return () => paintFieldsDeep(el, null);
  }, [fieldsKey]);

  useEffect(() => {
    // A new line is a <div>, formatting is tags (not styles): what Instantly's editor writes.
    try {
      document.execCommand("defaultParagraphSeparator", false, "div");
      document.execCommand("styleWithCSS", false, "false");
    } catch {
      // An old browser: the canonical form evens it out.
    }
  }, []);

  function emit() {
    const el = ref.current;
    if (!el) return;
    const html = canonicalEmailHtml(el.innerHTML);
    shown.current = html;
    paint();
    onChange(html);
  }

  /** The cursor inside the editor: where it is, or at the end before the first click. */
  function focusInside() {
    const el = ref.current;
    if (!el) return false;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
    } else el.focus();
    return true;
  }

  function exec(command: string, argument?: string) {
    if (disabled || !focusInside()) return;
    document.execCommand(command, false, argument);
    emit();
  }

  useEffect(() => {
    if (!insertRef) return;
    insertRef.current = (piece: string) => exec("insertText", piece);
    return () => {
      insertRef.current = null;
    };
  });

  function link() {
    if (disabled || !focusInside()) return;
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const typed = window.prompt("Link address (https://…). Leave empty to remove the link.", "https://");
    if (typed === null) return;
    // The prompt took the focus: put the selection back.
    if (range && sel) {
      ref.current?.focus();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const url = typed.trim();
    if (!url || url === "https://") return exec("unlink");
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
    if (range && range.collapsed) {
      const safe = url.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      return exec("insertHTML", `<a href="${safe}">${safe}</a>`);
    }
    exec("createLink", url);
  }

  function onPaste(event: React.ClipboardEvent<HTMLDivElement>) {
    event.preventDefault();
    const html = event.clipboardData.getData("text/html");
    const text = event.clipboardData.getData("text/plain");
    // A formatted paste keeps its lists, bold and links, in the canonical form; anything else is left out.
    const clean = html ? pastedEmailHtml(html) : "";
    if (clean) exec("insertHTML", clean);
    else if (text) exec("insertText", text.replace(/\r\n?/g, "\n"));
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    // Tab would nest a list; Instantly's lists have one level.
    if (event.key === "Tab") event.preventDefault();
  }

  const tool =
    "min-w-[2rem] rounded-md border border-border bg-surface px-sm py-px text-body-sm normal-case tracking-normal text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
  const tools: { key: string; label: React.ReactNode; title: string; run: () => void }[] = [
    { key: "bold", label: <strong>B</strong>, title: "Bold (Ctrl/⌘ B)", run: () => exec("bold") },
    { key: "italic", label: <em>I</em>, title: "Italic (Ctrl/⌘ I)", run: () => exec("italic") },
    { key: "underline", label: <u>U</u>, title: "Underline (Ctrl/⌘ U)", run: () => exec("underline") },
    { key: "ul", label: "• List", title: "Bullet list: on the selected lines, or the cursor's line", run: () => exec("insertUnorderedList") },
    { key: "ol", label: "1. List", title: "Numbered list", run: () => exec("insertOrderedList") },
    { key: "link", label: "Link", title: "Link the selected text (empty address removes it)", run: link },
    { key: "clear", label: "Clear", title: "Remove bold, italic, underline and links from the selection", run: () => { exec("removeFormat"); exec("unlink"); } },
  ];

  return (
    <div className="mt-sm">
      <div className="mb-xs flex flex-wrap justify-end gap-xs">
        {tools.map((t) => (
          // onMouseDown keeps the selection in the editor when a button is clicked.
          <button key={t.key} type="button" onMouseDown={(event) => event.preventDefault()} onClick={t.run} disabled={disabled} className={tool} title={t.title} data-tool={t.key}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="relative">
        <div
          ref={ref}
          role="textbox"
          aria-multiline="true"
          aria-label={label}
          aria-disabled={disabled || undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          spellCheck
          className={`${className} email-html min-h-[6em] outline-none ${disabled ? "opacity-60" : ""}`}
          onInput={emit}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          // A drop would put HTML in the editor that the stored form doesn't keep: paste instead.
          onDrop={(event) => event.preventDefault()}
        />
        {!value && placeholder ? (
          <p className={`${className} pointer-events-none absolute inset-0 border-transparent bg-transparent text-muted`} aria-hidden>
            {placeholder}
          </p>
        ) : null}
      </div>
    </div>
  );
}
