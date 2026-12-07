"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { clearAttentionAction, restoreAttentionAction } from "@/app/admin/war-room/actions";
import { CARD, CARD_HEAD, COUNT, H2, NOTE, SMALL_BUTTON } from "@/app/admin/war-room/ui";
import { attentionVerdict, splitAttention, type AttentionItem } from "@/lib/outreach/war-room";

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

/** The page's headline, and the button that clears every problem in it. */
export function AttentionHeadline() {
  const { open, cleared, live, busy, clear } = useAttention();
  const problems = open.filter((i) => i.level === "now");
  return (
    <div className="mt-[2px] flex flex-wrap items-center gap-sm">
      <h1 className="text-[22px] leading-tight text-heading">{attentionVerdict({ open, cleared, live })}</h1>
      {problems.length > 0 ? (
        <button type="button" disabled={busy} onClick={() => clear(problems)} className={BUTTON}>
          Clear All Problems
        </button>
      ) : null}
    </div>
  );
}

const LEVEL: Record<AttentionItem["level"], { label: string; className: string }> = {
  now: { label: "Now", className: "bg-error" },
  watch: { label: "Watch", className: "bg-warning" },
  soon: { label: "Coming up", className: "bg-border" },
};

function Line({ item, action, onAction, busy }: { item: AttentionItem; action: string; onAction: () => void; busy: boolean }) {
  return (
    <li className="group flex items-start gap-sm border-t border-border px-md py-[7px] transition-colors duration-hover first:border-t-0 hover:bg-background/60">
      <span className={`mt-[6px] h-[7px] w-[7px] flex-none rounded-full ${LEVEL[item.level].className}`} title={LEVEL[item.level].label}>
        <span className="sr-only">{LEVEL[item.level].label}: </span>
      </span>
      <span className="min-w-0 flex-1 text-[13px] leading-snug">
        {item.href ? (
          <Link href={item.href} className="font-medium text-primary hover:text-primary-hover">
            {item.who}
          </Link>
        ) : (
          <span className="font-medium text-heading">{item.who}</span>
        )}
        <span className="ml-xs text-[11px] uppercase tracking-[0.06em] text-secondary">{LEVEL[item.level].label}</span>
        <span className="block text-[12px] text-body">{item.what}</span>
      </span>
      <button type="button" disabled={busy} onClick={onAction} aria-label={`${action}: ${item.who}, ${item.what}`} className={`flex-none ${BUTTON}`}>
        {action}
      </button>
    </li>
  );
}

export function AttentionList() {
  const { open, cleared, busy, error, clear, restore } = useAttention();
  return (
    <section aria-label="Needs attention" className={`min-w-0 flex-[1_1_360px] ${CARD}`}>
      <div className={CARD_HEAD}>
        <h2 className={H2}>
          Needs Attention{open.length ? <span className={COUNT}>{open.length}</span> : null}
        </h2>
        {open.length > 0 ? (
          <button type="button" disabled={busy} onClick={() => clear(open)} className={BUTTON}>
            Clear All
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mx-md mt-sm rounded-md border border-error/30 px-md py-sm text-[13px] text-error">
          {error}
        </p>
      ) : null}
      {open.length === 0 ? (
        <p className="m-md rounded-md bg-primary-tint px-md py-sm text-[13px] text-[#2F5A3F]">
          {cleared.length === 0 ? "Nothing. Every check is green and nothing is coming up in the next 7 days." : "Nothing new. Everything on the list has been cleared."}
        </p>
      ) : (
        <ul>
          {open.map((item) => (
            <Line key={item.key} item={item} action="Clear" onAction={() => clear([item])} busy={busy} />
          ))}
        </ul>
      )}
      {cleared.length > 0 ? (
        <details className="border-t border-border">
          <summary className="cursor-pointer px-md py-sm text-[12px] text-secondary hover:text-heading">Cleared ({cleared.length}), still open</summary>
          <p className={`px-md pb-xs ${NOTE}`}>A cleared line comes back on its own if it gets worse, or if it goes away and happens again. The table above always shows the real state.</p>
          <ul>
            {cleared.map((item) => (
              <Line key={item.key} item={item} action="Restore" onAction={() => restore([item])} busy={busy} />
            ))}
          </ul>
          {cleared.length > 1 ? (
            <button type="button" disabled={busy} onClick={() => restore(cleared)} className={`mx-md my-sm ${BUTTON}`}>
              Restore All
            </button>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}
