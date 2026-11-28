"use client";

import { useEffect } from "react";

// In-page links to a collapsed panel (<details id=…>), such as the Campaign
// Analytics cards: open the panel, then glide to it. Also on load with a #hash.
function openAndGo(id: string, smooth: boolean) {
  const el = document.getElementById(id);
  if (!el) return false;
  if (el instanceof HTMLDetailsElement) el.open = true;
  el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
  return true;
}

export function OpenHashPanels() {
  useEffect(() => {
    if (location.hash.length > 1) openAndGo(decodeURIComponent(location.hash.slice(1)), false);
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href^="#"]');
      const href = link?.getAttribute("href");
      if (!href || href.length < 2) return;
      if (!openAndGo(decodeURIComponent(href.slice(1)), true)) return;
      event.preventDefault();
      history.replaceState(null, "", href);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  return null;
}
