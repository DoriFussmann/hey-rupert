import Link from "next/link";

// No prefetch on these links (nor on the tier filters or the portal and admin
// navs): each is this same page with another view, and the browser fetched
// every one of them the moment the page showed. For a client with a few
// thousand contacts that was eight full loads of the page at once, each
// slowing the others and the page the person actually asked for.

// The toggle beside the "Live Campaign" title: Campaign Analytics, Investor Inbox or Engagement
// Tracker. The chosen one shows right under the Live banner. Plain links; no client script.

export const LIVE_VIEWS = [
  { value: "analytics", label: "Campaign Analytics" },
  { value: "inbox", label: "Investor Inbox" },
  { value: "tracker", label: "Engagement Tracker" },
] as const;

export type LiveView = (typeof LIVE_VIEWS)[number]["value"];

export function liveViewFrom(value: string | string[] | undefined): LiveView {
  const asked = Array.isArray(value) ? value[0] : value;
  return LIVE_VIEWS.find((v) => v.value === asked)?.value ?? "analytics";
}

export const liveViewPath = (view: LiveView) => `/portal/live-campaign?view=${view}`;

export function LiveViewToggle({ view }: { view: LiveView }) {
  return (
    <nav aria-label="View" className="flex flex-wrap gap-xs rounded-card border border-border bg-surface p-xs">
      {LIVE_VIEWS.map((v) => {
        const on = v.value === view;
        return (
          <Link prefetch={false}
            key={v.value}
            href={liveViewPath(v.value)}
            aria-current={on ? "page" : undefined}
            className={`inline-flex min-h-[40px] items-center rounded-md px-md text-body-sm transition-colors duration-hover ${on ? "bg-heading text-white" : "text-secondary hover:text-heading"}`}
          >
            {v.label}
          </Link>
        );
      })}
    </nav>
  );
}
