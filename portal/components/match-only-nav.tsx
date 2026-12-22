"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MATCH_ONLY_PAGES } from "@/lib/match-only";

/** The whole portal menu of a Matching Only company. */
export function MatchOnlyNav() {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-xs">
      {MATCH_ONLY_PAGES.map((page) => {
        const active = pathname === page.href;
        return (
          <Link
            prefetch={false}
            key={page.href}
            href={page.href}
            aria-current={active ? "page" : undefined}
            className={`rounded-md px-sm py-sm no-underline transition-colors duration-hover ${
              active ? "bg-primary-tint text-primary" : "text-secondary hover:bg-background hover:text-heading"
            }`}
          >
            <span className="block text-body-sm">{page.label}</span>
            <span className={`mt-xs block text-body-sm ${active ? "text-primary" : "text-muted"}`}>{page.hint}</span>
          </Link>
        );
      })}
    </nav>
  );
}
