"use client";

import { useEffect, useRef } from "react";

/** A fold that starts closed on a narrow window or phone and open on a wide screen (lg and up). */
export function WideOpenDetails({ summary, children, className }: { summary: React.ReactNode; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current && window.matchMedia("(min-width: 1024px)").matches) ref.current.open = true;
  }, []);
  return (
    <details ref={ref} className={className}>
      {summary}
      {children}
    </details>
  );
}
