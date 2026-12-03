import type { CellState } from "@/lib/outreach/war-room";

export const STATE_LABEL: Record<CellState, string> = {
  ok: "Good",
  watch: "Watch",
  problem: "Problem",
  pending: "Not due yet",
  na: "Nothing to judge yet",
};

/** One check's state as an icon. The five states differ in shape as well as colour. */
export function StateIcon({ state, size = 20 }: { state: CellState; size?: number }) {
  const common = { role: "img" as const, "aria-label": STATE_LABEL[state], width: size, height: size, viewBox: "0 0 20 20" };
  if (state === "ok") {
    return (
      <svg {...common}>
        <circle cx="10" cy="10" r="9" fill="#2F6B4F" />
        <path d="M5.8 10.4l2.8 2.8 5.6-6" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === "watch") {
    return (
      <svg {...common}>
        <path d="M10 1.5l9 16.5H1z" fill="#C07C2A" />
        <path d="M10 7.5v5" stroke="#1A1A2E" strokeWidth="2" strokeLinecap="round" />
        <circle cx="10" cy="15" r="1.1" fill="#1A1A2E" />
      </svg>
    );
  }
  if (state === "problem") {
    return (
      <svg {...common}>
        <rect x="1" y="1" width="18" height="18" rx="4" fill="#C0392B" />
        <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  if (state === "pending") {
    return (
      <svg {...common}>
        <circle cx="10" cy="10" r="8" fill="none" stroke="#6B6B66" strokeWidth="1.6" />
        <path d="M10 5.5V10l3 2" fill="none" stroke="#6B6B66" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M6 10h8" stroke="#8A8A84" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
