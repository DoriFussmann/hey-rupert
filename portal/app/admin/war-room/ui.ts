// The War Room's look, in one place: compact type, quiet table headers, rows that light on hover.
// Every table and card on the War Room's tabs uses these, so they read as one screen.

export const CARD = "overflow-hidden rounded-card border border-border bg-surface";
export const CARD_HEAD = "flex flex-wrap items-center justify-between gap-sm border-b border-border px-md py-[10px]";
export const H2 = "text-[13px] font-semibold text-heading";
export const COUNT = "ml-xs font-normal text-secondary";
export const TABLE = "w-full border-collapse text-left text-[13px] leading-snug";
export const THEAD_ROW = "whitespace-nowrap bg-background text-[11px] font-medium uppercase tracking-[0.06em] text-secondary";
export const TH = "px-md py-[7px] font-medium";
export const TH_NUM = "px-md py-[7px] text-right font-medium";
export const ROW = "border-t border-border transition-colors duration-hover hover:bg-background/60";
export const TD = "px-md py-[7px]";
export const TD_NUM = "px-md py-[7px] text-right font-mono text-[12px] tabular-nums text-heading";
export const NOTE = "text-[12px] text-secondary";
export const CHIP = "rounded-full border border-border px-[10px] py-[2px] text-[12px] transition-colors duration-hover";
export const chip = (active: boolean) => `${CHIP} ${active ? "border-primary/30 bg-primary-tint text-primary-hover" : "bg-surface text-secondary hover:text-heading"}`;
export const SMALL_BUTTON = "rounded-md border border-border bg-surface px-sm py-[2px] text-[11px] text-secondary transition-colors duration-hover hover:border-secondary/40 hover:text-heading disabled:opacity-50";
