"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "@/components/chevron";
import { SignOutButton } from "@/components/sign-out-button";
import {
  CLIENTS_NAV_HREF,
  DESK_NAV_HREF,
  NOTIFY_NAV_HREF,
  WAR_ROOM_NAV_HREF,
  activeNavGroup,
  adminNavGroups,
  adminNavLinks,
  isAdminMenuPath,
  isClientsPath,
  isDeskPath,
  isNotifyPath,
  isWarRoomPath,
  navItemActive,
  navPathMatches,
  navSections,
  type AdminNavGroup,
} from "@/lib/nav";

function useHash() {
  const [hash, setHash] = useState("");
  useEffect(() => {
    const read = () => setHash(window.location.hash.replace(/^#/, ""));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return [hash, setHash] as const;
}

function Badge({ count }: { count: number }) {
  return (
    <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-primary px-xs py-px text-mono normal-case text-white">
      {count}
    </span>
  );
}

const linkTone = (active: boolean) => (active ? "bg-primary-tint text-primary" : "text-secondary hover:bg-background hover:text-heading");
const barItem = "flex items-center gap-xs rounded-md px-sm py-xs text-body-sm no-underline transition-colors duration-hover";
const menuItem = "flex w-full items-center justify-between gap-sm rounded-md px-sm py-xs text-left text-body-sm no-underline transition-colors duration-hover";
/** How long the menu stays after the pointer leaves it, so a diagonal move to a sub-menu doesn't close it. */
const CLOSE_DELAY_MS = 200;

/** One button of the top bar that is a page, not a menu. */
function BarLink({ href, active, count = 0, children }: { href: string; active: boolean; count?: number; children: ReactNode }) {
  return (
    <Link prefetch={false} href={href} aria-current={active ? "page" : undefined} className={`${barItem} ${linkTone(active)}`}>
      {children}
      {count > 0 ? <Badge count={count} /> : null}
    </Link>
  );
}

/** A sub-menu's pages. Agents is long: columns by area, and a search box. */
function SubMenu({ group, pathname, hash, onPick }: { group: AdminNavGroup; pathname: string; hash: string; onPick: (hash: string) => void }) {
  const wide = group.id === "agents";
  const [query, setQuery] = useState("");
  const sections = navSections(group, query);

  return (
    <div
      id={`admin-nav-${group.id}`}
      className={`min-w-0 border-t border-border p-sm lg:border-l lg:border-t-0 ${
        wide ? "max-h-[70vh] overflow-y-auto lg:w-[min(56rem,calc(var(--room)_-_13rem))]" : "lg:w-60"
      }`}
    >
      {wide ? (
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search prompts"
          aria-label="Search prompts"
          className="mb-sm w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none focus:border-primary"
        />
      ) : null}
      {sections.length === 0 ? <p className="px-sm py-sm text-body-sm text-muted">Nothing found.</p> : null}
      <div className={wide ? "gap-lg sm:columns-2 xl:columns-3" : undefined}>
        {sections.map((section) => (
          <div key={section.label ?? "all"} className={wide ? "mb-md break-inside-avoid" : undefined}>
            {section.label ? <p className="px-sm pb-xs text-label uppercase tracking-label text-muted">{section.label}</p> : null}
            <ul className="flex flex-col">
              {section.items.map((item) => {
                const active = navItemActive(pathname, hash, item, group);
                const href = item.hash ? `${item.href}#${item.hash}` : item.href;
                return (
                  <li key={href}>
                    <Link prefetch={false} href={href} aria-current={active ? "page" : undefined} onClick={() => onPick(item.hash ?? "")} className={`${menuItem} ${linkTone(active)}`}>
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The Admin menu: its sub-menus (Legal, Newsletter, Agents, Emails, Matching)
 * and its own pages on the left; the sub-menu under the pointer opens beside
 * them. It opens on hover; a click or a tap works too.
 */
function AdminMenu({ pathname, hash, onPick }: { pathname: string; hash: string; onPick: (hash: string) => void }) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<string | null>(null);
  const [room, setRoom] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const here = isAdminMenuPath(pathname);
  const current = activeNavGroup(pathname);
  const shown = adminNavGroups.find((group) => group.id === sub) ?? null;

  const hold = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const show = () => {
    hold();
    // The room to the right of the button: the Agents sub-menu takes what there is.
    if (box.current) setRoom(window.innerWidth - box.current.getBoundingClientRect().left - 24);
    setOpen(true);
  };
  const hide = () => {
    hold();
    setOpen(false);
    setSub(null);
  };

  // The menu closes on a click outside it, on Escape, and when the page changes.
  useEffect(() => hold, []);
  useEffect(() => {
    hide();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) hide();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = (next: string) => {
    onPick(next);
    hide();
  };

  return (
    <div
      ref={box}
      className="lg:relative"
      style={{ "--room": `${room}px` } as CSSProperties}
      // A mouse opens it by hovering. A finger doesn't hover: it taps the button.
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        hovering.current = true;
        show();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        hovering.current = false;
        hold();
        timer.current = setTimeout(() => {
          // Someone typing in the Agents search keeps the menu, wherever the pointer drifts.
          const focused = document.activeElement;
          if (focused instanceof HTMLInputElement && box.current?.contains(focused)) return;
          hide();
        }, CLOSE_DELAY_MS);
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls="admin-nav-menu"
        // Under a mouse the menu is already open: a click keeps it. Otherwise the button opens and closes it.
        onClick={() => (hovering.current || !open ? show() : hide())}
        className={`${barItem} ${here ? "bg-primary-tint text-primary" : open ? "bg-background text-heading" : "text-secondary hover:bg-background hover:text-heading"}`}
      >
        Admin
        <ChevronDown className={`h-3 w-3 transition-transform duration-hover ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        // The padding keeps the pointer inside on its way from the button to the menu.
        <div id="admin-nav-menu" className="absolute left-md right-md top-full z-40 pt-xs lg:left-0 lg:right-auto">
          <div className="flex max-h-[calc(100dvh-8rem)] flex-col overflow-y-auto rounded-card border border-border bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.08)] lg:max-h-none lg:flex-row lg:overflow-visible">
            <ul className="flex shrink-0 flex-col p-sm lg:w-52">
              {adminNavGroups.map((group) => {
                const expanded = sub === group.id;
                return (
                  <li key={group.id}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={`admin-nav-${group.id}`}
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") setSub(group.id);
                      }}
                      onClick={() => setSub(group.id)}
                      className={`${menuItem} ${current === group.id ? "text-primary" : expanded ? "text-heading" : "text-secondary hover:text-heading"} ${expanded ? "bg-background" : "hover:bg-background"}`}
                    >
                      {group.label}
                      <ChevronDown className="h-3 w-3 -rotate-90" />
                    </button>
                  </li>
                );
              })}
              <li aria-hidden className="my-xs border-t border-border" />
              {adminNavLinks.map((item) => {
                const active = navPathMatches(pathname, item.href);
                return (
                  <li key={item.href}>
                    <Link
                      prefetch={false}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={() => pick("")}
                      className={`${menuItem} ${linkTone(active)}`}
                    >
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
            {shown ? <SubMenu key={shown.id} group={shown} pathname={pathname} hash={hash} onPick={pick} /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The admin's top bar: the brand, then Clients, War Room, Desk, Notify & Nudge
 * and the Admin menu (every other page), and Log out. The page below gets the
 * full width of the screen.
 */
export function AdminTopBar({ unreadCount = 0, deskCount = 0 }: { unreadCount?: number; deskCount?: number }) {
  const pathname = usePathname();
  const [hash, setHash] = useHash();

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface">
      <div className="relative flex flex-wrap items-center gap-x-lg gap-y-xs px-md py-sm lg:px-xl">
        <Link prefetch={false} href="/admin" className="flex items-baseline gap-sm no-underline">
          <span className="font-light text-h4 tracking-headline text-heading">Rupert</span>
          <span className="text-label uppercase tracking-label text-muted">Admin</span>
        </Link>
        <nav aria-label="Admin" className="flex flex-wrap items-center gap-xs">
          <BarLink href={CLIENTS_NAV_HREF} active={isClientsPath(pathname)}>
            Clients
          </BarLink>
          <BarLink href={WAR_ROOM_NAV_HREF} active={isWarRoomPath(pathname)}>
            War Room
          </BarLink>
          {/* The Desk is checked daily: what is waiting on us shows on the button. */}
          <BarLink href={DESK_NAV_HREF} active={isDeskPath(pathname)} count={deskCount}>
            Desk
          </BarLink>
          <BarLink href={NOTIFY_NAV_HREF} active={isNotifyPath(pathname)} count={unreadCount}>
            Notify &amp; Nudge
          </BarLink>
          <AdminMenu pathname={pathname} hash={hash} onPick={setHash} />
        </nav>
        <div className="ml-auto">
          <SignOutButton />
        </div>
      </div>
    </header>
  );
}

/** The admin's frame: the top bar, then the page across the full width. */
export function AdminShell({
  unreadCount,
  deskCount = 0,
  children,
}: {
  unreadCount: number;
  /** Desk items waiting on us, across clients. */
  deskCount?: number;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen">
      <AdminTopBar unreadCount={unreadCount} deskCount={deskCount} />
      <main className="min-w-0 px-md py-lg lg:px-xl lg:py-xl">{children}</main>
    </div>
  );
}
