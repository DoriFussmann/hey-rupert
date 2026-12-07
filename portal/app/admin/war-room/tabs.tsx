"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type WarRoomTab = { href: string; label: string; count?: number };

/** The War Room's pages, as tabs. The first is the overview and matches only its own address. */
export function WarRoomTabs({ tabs }: { tabs: WarRoomTab[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="War Room" className="mb-md flex flex-wrap gap-x-lg gap-y-xs border-b border-border">
      {tabs.map((tab, i) => {
        const active = i === 0 ? pathname === tab.href : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            prefetch={false}
            aria-current={active ? "page" : undefined}
            className={`-mb-px inline-flex items-center gap-xs border-b-2 pb-[7px] text-[13px] transition-colors duration-hover ${
              active ? "border-primary font-medium text-heading" : "border-transparent text-secondary hover:text-heading"
            }`}
          >
            {tab.label}
            {tab.count ? (
              <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-primary px-[5px] text-[11px] leading-[16px] text-white">
                {tab.count}
                <span className="sr-only"> waiting for you</span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
