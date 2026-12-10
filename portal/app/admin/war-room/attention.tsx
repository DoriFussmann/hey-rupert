"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { clearAttentionAction, restoreAttentionAction } from "@/app/admin/war-room/actions";
import { CARD, NOTE, SMALL_BUTTON } from "@/app/admin/war-room/ui";
import { splitAttention, type AttentionItem } from "@/lib/outreach/war-room";

// "Needs attention" and the headline share one list of cleared lines, so clearing in either place
// moves both at once. A cleared line is saved (war_room_cleared) and stays off the list until its
// condition changes; the status grid keeps showing every check's real state.

type Attention = {
  open: AttentionItem[];
  cleared: AttentionItem[];
  live: number;
  busy: boolean;
  error: string | null;
  clear: (items: AttentionItem[]) => void;
  restore: (items: AttentionItem[]) => void;
};

const AttentionContext = createContext<Attention | null>(null);

function useAttention() {
  const value = useContext(AttentionContext);
  if (!value) throw new Error("AttentionProvider is missing.");
  return value;
}

export function AttentionProvider({ items, clearedKeys, live, children }: { items: AttentionItem[]; clearedKeys: string[]; live: number; children: React.ReactNode }) {
  const [keys, setKeys] = useState<Set<string>>(() => new Set(clearedKeys));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Shown at once; put back as it was if saving fails.
  const save = useCallback(async (next: Set<string>, before: Set<string>, run: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setKeys(next);
    setBusy(true);
    setError(null);
    try {
      const result = await run();
      if (!result.ok) {
        setKeys(before);
        setError(result.error);
      }
    } catch (err) {
      setKeys(before);
      setError(err instanceof Error ? err.message : "Couldn't save that.");
    }
    setBusy(false);
  }, []);

  const value = useMemo<Attention>(() => {
    const parts = splitAttention(items, keys);
    return {
      ...parts,
      live,
      busy,
      error,
      clear: (list) => {
        if (list.length === 0) return;
        const next = new Set(keys);
        for (const i of list) next.add(i.key);
        void save(next, keys, () => clearAttentionAction(list.map((i) => ({ key: i.key, level: i.level, who: i.who, what: i.what }))));
      },
      restore: (list) => {
        if (list.length === 0) return;
        const next = new Set(keys);
        for (const i of list) next.delete(i.key);
        void save(next, keys, () => restoreAttentionAction(list.map((i) => i.key)));
      },
    };
  }, [items, keys, live, busy, error, save]);

  return <AttentionContext.Provider value={value}>{children}</AttentionContext.Provider>;
}

const BUTTON = SMALL_BUTTON;

// Which lines ask Rupert to do something now, and which are only worth watching. A check that is a
// problem with something Rupert can fix (the inbox, the campaign, today's sending, replies, the copy,
// the next batch) needs him; a trend (bounces, the list running low, a thin schedule) is watched.
const ACTIONABLE = new Set(["running", "inbox", "sending", "replies", "copy", "nextBatch"]);
const cellOf = (item: AttentionItem) => item.key.slice(item.group.length + 1).split(":")[0];
export const needsYou = (item: AttentionItem) =>
  item.level === "now" && (item.group.startsWith("error:") || item.group.startsWith("job:") || ACTIONABLE.has(cellOf(item)));
// "Follow-ups take most of …" is in the next sending days already.
const watched = (item: AttentionItem) => !needsYou(item) && !item.key.includes(":crowded:");

export type Waiting = { label: string; count: number; href: string };

/** The page's headline: what needs Rupert, then what happens on the next sending day. */
export function AttentionHeadline({ waiting, tomorrow }: { waiting: Waiting[]; tomorrow: string }) {
  const { open } = useAttention();
  const n = open.filter(needsYou).length + waiting.filter((w) => w.count > 0).length;
  return (
    <h1 className="mt-[2px] text-[22px] leading-tight text-heading">
      {n === 0 ? "Nothing needs you." : n === 1 ? "1 thing needs you." : `${n} things need you.`} {tomorrow}
    </h1>
  );
}

function Line({ item, action, onAction, busy, tone }: { item: AttentionItem; action: string; onAction: () => void; busy: boolean; tone: string }) {
  return (
    <li className="flex items-start gap-sm py-[6px]">
      <span className={`mt-[6px] h-[7px] w-[7px] flex-none rounded-full ${tone}`} aria-hidden />
      <span className="min-w-0 flex-1 text-[13px] leading-snug">
        {item.href ? (
          <Link prefetch={false} href={item.href} className="font-medium text-heading hover:text-primary">
            {item.who}
          </Link>
        ) : (
          <span className="font-medium text-heading">{item.who}</span>
        )}
        <span className="text-[#2D2D2D]"> · {item.what}</span>
      </span>
      <button type="button" disabled={busy} onClick={onAction} aria-label={`${action}: ${item.who}, ${item.what}`} className={`flex-none ${BUTTON}`}>
        {action}
      </button>
    </li>
  );
}

const TONE: Record<AttentionItem["level"], string> = { now: "bg-error", watch: "bg-warning", soon: "bg-border" };

/** What Rupert has to do: the counts waiting on him across the admin, and checks he can fix now. */
export function NeedsYou({ waiting }: { waiting: Waiting[] }) {
  const { open, busy, error, clear } = useAttention();
  const items = open.filter(needsYou);
  const counts = waiting.filter((w) => w.count > 0);
  return (
    <section aria-labelledby="needs-you" className={`min-w-0 flex-[1_1_340px] ${CARD} px-md py-sm`}>
      <h2 id="needs-you" className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">Needs You</h2>
      {error ? <p role="alert" className="mt-xs text-[13px] text-error">{error}</p> : null}
      {items.length === 0 && counts.length === 0 ? (
        <>
          <p className="mt-sm flex items-center gap-xs text-[15px] text-heading">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="text-primary"><path d="M20 6 9 17l-5-5" /></svg>
            Nothing right now.
          </p>
          <p className={`mt-[2px] ${NOTE}`}>{waiting.map((w) => `${w.count} ${w.label.toLowerCase()}`).join(" · ")}</p>
        </>
      ) : (
        <ul className="mt-xs">
          {counts.map((w) => (
            <li key={w.label} className="py-[6px] text-[13px]">
              <Link prefetch={false} href={w.href} className="font-medium text-primary hover:text-primary-hover">
                {w.count} {w.label.toLowerCase()}
              </Link>
            </li>
          ))}
          {items.map((item) => (
            <Line key={item.key} item={item} action="Dismiss" onAction={() => clear([item])} busy={busy} tone={TONE[item.level]} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Trends and things coming up: worth knowing, nothing to do yet. */
export function Watching() {
  const { open, cleared, busy, clear, restore } = useAttention();
  const items = open.filter(watched);
  const dismissed = cleared.filter(watched);
  return (
    <section aria-labelledby="watching" className={`min-w-0 flex-[2_1_520px] ${CARD} px-md py-sm`}>
      <h2 id="watching" className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
        Watching{items.length ? ` · ${items.length}` : ""}
      </h2>
      {items.length === 0 ? (
        <p className="mt-sm text-[13px] text-secondary">Nothing to watch: every client is on track.</p>
      ) : (
        <ul className="mt-xs">
          {items.map((item) => (
            <Line key={item.key} item={item} action="Dismiss" onAction={() => clear([item])} busy={busy} tone={TONE[item.level]} />
          ))}
        </ul>
      )}
      {dismissed.length > 0 ? (
        <details className="mt-xs">
          <summary className="cursor-pointer py-[4px] text-[12px] text-secondary hover:text-heading">Dismissed ({dismissed.length})</summary>
          <p className={NOTE}>A dismissed line comes back on its own if it gets worse, or if it goes away and happens again.</p>
          <ul>
            {dismissed.map((item) => (
              <Line key={item.key} item={item} action="Restore" onAction={() => restore([item])} busy={busy} tone={TONE[item.level]} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
