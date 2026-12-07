"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { flowSmallButton } from "@/components/flow/flow-layout";

// A button that opens its content in a dialog over the page, for anything
// Rupert reads now and then rather than every time: an explanation, a send
// log, a preview, account settings. The content stays mounted while the
// dialog is closed, so a half-typed form survives closing and reopening
// (`lazy` turns that off: a heavy read-only preview renders only while open).
//
// Drawn in the page (not a native <dialog>): the "Are you sure?" dialog
// (askConfirm) is appended to <body> and has to show above this one.

const WIDTH = { sm: "max-w-md", md: "max-w-2xl", lg: "max-w-4xl", xl: "max-w-6xl" } as const;

let openCount = 0;

export function ModalButton({
  label,
  title,
  size = "md",
  className = flowSmallButton,
  ariaLabel,
  disabled = false,
  lazy = false,
  children,
}: {
  /** What the button shows. */
  label: ReactNode;
  /** The dialog's heading. */
  title: string;
  size?: keyof typeof WIDTH;
  /** The button's classes. Defaults to the small bordered button. */
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** Render the content only while the dialog is open. For read-only previews; never for forms. */
  lazy?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const headingId = useId();

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const opener = button.current;
    const onKey = (event: KeyboardEvent) => {
      // The "Are you sure?" dialog is on top and takes Escape first.
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("[data-confirm-dialog]")) return;
      // A dialog opened from inside this one (archive, reset password) takes Escape itself.
      if (box.current?.querySelector('[aria-modal="true"]')) return;
      // Only the dialog on top closes.
      const all = document.querySelectorAll("[data-flow-modal]:not([hidden])");
      if (all[all.length - 1] !== box.current?.parentElement) return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    openCount += 1;
    document.body.style.overflow = "hidden";
    box.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      openCount -= 1;
      if (openCount === 0) document.body.style.overflow = "";
      opener?.focus();
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className={className} aria-label={ariaLabel} aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </button>
      {mounted
        ? createPortal(
            <div
              data-flow-modal=""
              hidden={!open}
              className={open ? "fixed inset-0 z-[900] flex items-start justify-center overflow-y-auto bg-black/30 px-md py-xl" : undefined}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setOpen(false);
              }}
            >
              <div
                ref={box}
                role="dialog"
                aria-modal="true"
                aria-labelledby={headingId}
                tabIndex={-1}
                className={`w-full ${WIDTH[size]} rounded-card border border-border bg-background shadow-[0_12px_40px_rgba(0,0,0,0.18)] outline-none`}
              >
                <div className="flex items-center justify-between gap-md border-b border-border bg-surface px-lg py-md">
                  <h2 id={headingId} className="text-h4">
                    {title}
                  </h2>
                  <button type="button" className={flowSmallButton} onClick={() => setOpen(false)}>
                    Close
                  </button>
                </div>
                <div className="min-w-0 px-lg py-lg text-left">{lazy && !open ? null : children}</div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** A small round "i" that opens an explanation: for text Rupert knows by now. */
export function InfoButton({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ModalButton
      label={<span aria-hidden="true">i</span>}
      ariaLabel={`About: ${title}`}
      title={title}
      size="sm"
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface font-mono text-label text-muted transition-colors duration-hover hover:text-heading"
    >
      <div className="grid gap-sm text-body-sm text-body">{children}</div>
    </ModalButton>
  );
}
