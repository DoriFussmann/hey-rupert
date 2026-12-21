"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

/**
 * The Live Campaign views as links that answer the click at once. Each view is this same page with
 * another `?view=`, so the page's loading skeleton doesn't show and the old view stayed up, unchanged,
 * for the second the server takes (measured 2026-12-14: 0.85-1.3 s). The view asked for is marked
 * as chosen right away and pulses until it is there. Still plain links underneath: a new tab, a
 * middle click or no script all work as before. No prefetch (see `live-view-toggle`).
 */
export function LiveViewLinks({ view, views }: { view: string; views: { value: string; label: string; href: string }[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asked, setAsked] = useState<string | null>(null);
  const waitingFor = pending ? asked : null;
  const chosen = waitingFor ?? view;
  return (
    <nav aria-label="View" aria-busy={pending} className="flex flex-wrap gap-xs rounded-card border border-border bg-surface p-xs">
      {views.map((v) => {
        const on = v.value === chosen;
        return (
          <Link
            prefetch={false}
            key={v.value}
            href={v.href}
            aria-current={on ? "page" : undefined}
            onClick={(event) => {
              // Anything but a plain click (new tab, new window, download) is the browser's to handle.
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              if (v.value === view && !pending) return;
              setAsked(v.value);
              startTransition(() => router.push(v.href));
            }}
            className={`inline-flex min-h-[40px] items-center rounded-md px-md text-body-sm transition-colors duration-hover ${on ? "bg-primary text-white" : "text-secondary hover:text-heading"} ${waitingFor === v.value ? "animate-pulse" : ""}`}
          >
            {v.label}
          </Link>
        );
      })}
    </nav>
  );
}
