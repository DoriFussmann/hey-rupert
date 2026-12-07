"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { isFlowStepId, type FlowState, type FlowStepId } from "@/lib/client-flow";

// The client page, one step at a time: the nine steps in a row across the
// page, and the open step below it. Every step stays mounted while another is
// open, so a half-typed field survives a look at a different step. The open
// step is kept in the address (?step=), so a reload returns to it; a link to
// an element inside another step (#setup-core-contacts) opens that step.

export type FlowStepView = {
  id: FlowStepId;
  label: string;
  state: FlowState;
  /** The words behind the icon: "With the client · 3 days". */
  hint: string;
  /** Days waiting, shown next to the icon while it is someone's move. */
  days: number | null;
  /** The step's panels. Null: nothing to show yet. */
  node: ReactNode | null;
};

const TONE: Record<FlowState, string> = {
  done: "border-border bg-surface text-heading",
  admin: "border-primary bg-primary-tint text-heading",
  client: "border-warning/60 bg-warning/10 text-heading",
  closed: "border-border bg-background text-muted",
};

function StateIcon({ state }: { state: FlowState }) {
  const common = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (state === "done") {
    return (
      <svg {...common} className="shrink-0 text-success">
        <path d="M3 8.5l3.2 3.2L13 4.8" />
      </svg>
    );
  }
  if (state === "admin") {
    // A person: Rupert's move.
    return (
      <svg {...common} className="shrink-0 text-primary">
        <circle cx="8" cy="5.2" r="2.6" fill="currentColor" />
        <path d="M2.8 14c.5-2.9 2.6-4.4 5.2-4.4s4.7 1.5 5.2 4.4z" fill="currentColor" />
      </svg>
    );
  }
  if (state === "client") {
    // A clock: waiting on the client.
    return (
      <svg {...common} className="shrink-0 text-warning">
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.6V8l2.3 1.6" />
      </svg>
    );
  }
  return (
    <svg {...common} className="shrink-0">
      <circle cx="8" cy="8" r="2" />
    </svg>
  );
}

/** The id a #hash names; null when it is empty or malformed. */
function hashTarget(hash: string): string | null {
  if (hash.length < 2) return null;
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return null;
  }
}

/** The step a page element sits in, if any. */
function stepOfElement(element: Element | null): FlowStepId | null {
  const value = element?.closest("[data-flow-step]")?.getAttribute("data-flow-step");
  return isFlowStepId(value) ? value : null;
}

export function ClientFlow({ steps, initial, children }: { steps: FlowStepView[]; initial: FlowStepId; children?: ReactNode }) {
  const [active, setActive] = useState<FlowStepId>(initial);

  /** Opens the step holding the element with this id, then scrolls to it. False when there is no such element. */
  const openTarget = useCallback((id: string, smooth: boolean) => {
    const element = document.getElementById(id);
    if (!element) return false;
    const step = stepOfElement(element);
    if (step) setActive(step);
    // After the step has been shown.
    window.setTimeout(() => {
      if (element instanceof HTMLDetailsElement) element.open = true;
      element.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    }, 60);
    return true;
  }, []);

  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("step");
    if (isFlowStepId(wanted)) setActive(wanted);
    const first = hashTarget(window.location.hash);
    if (first) openTarget(first, false);

    const onHash = () => {
      const target = hashTarget(window.location.hash);
      if (target) openTarget(target, true);
    };
    // Links on this page to an element in a step that is not open (the router does not fire hashchange).
    const onClick = (event: MouseEvent) => {
      // Not skipped when the router has already taken the click: it scrolls, but cannot open a step.
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      const href = link?.getAttribute("href");
      if (!href || !href.includes("#")) return;
      let url: URL;
      try {
        url = new URL(href, window.location.href);
      } catch {
        return;
      }
      const target = url.pathname === window.location.pathname ? hashTarget(url.hash) : null;
      if (target) openTarget(target, true);
    };
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("click", onClick);
    };
  }, [openTarget]);

  function open(step: FlowStepId) {
    setActive(step);
    const url = new URL(window.location.href);
    url.searchParams.set("step", step);
    url.hash = "";
    window.history.replaceState(window.history.state, "", url);
  }

  return (
    <>
      <nav aria-label="Client steps" className="mb-lg">
        <ol className="grid grid-cols-3 gap-xs sm:grid-cols-5 lg:grid-cols-9">
          {steps.map((step, index) => {
            const current = step.id === active;
            return (
              <li key={step.id} className="min-w-0">
                <button
                  type="button"
                  aria-current={current ? "step" : undefined}
                  disabled={!step.node}
                  title={step.hint}
                  onClick={() => open(step.id)}
                  className={`flex min-h-[44px] w-full items-center gap-xs rounded-md border px-sm py-xs text-left text-body-sm leading-tight transition-colors duration-hover disabled:cursor-default ${TONE[step.state]} ${
                    current ? "ring-2 ring-heading ring-offset-1 ring-offset-background" : step.node ? "hover:border-primary" : ""
                  }`}
                >
                  <span aria-hidden="true" className="font-mono text-label text-muted">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{step.label}</span>
                  {step.days !== null && (step.state === "admin" || step.state === "client") ? (
                    <span aria-hidden="true" className="font-mono text-label text-secondary">
                      {step.days}d
                    </span>
                  ) : null}
                  <StateIcon state={step.state} />
                  <span className="sr-only">({step.hint})</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      {children}
      {steps.map((step) =>
        step.node ? (
          <div key={step.id} data-flow-step={step.id} id={step.id === initial ? "current-step" : undefined} hidden={step.id !== active} className="scroll-mt-lg">
            {step.node}
          </div>
        ) : null,
      )}
    </>
  );
}
