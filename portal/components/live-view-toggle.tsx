import { LiveViewLinks } from "@/components/live-view-links";

// No prefetch on these links (nor on the tier filters or the portal and admin
// navs): each is this same page with another view, and the browser fetched
// every one of them the moment the page showed. For a client with a few
// thousand contacts that was eight full loads of the page at once, each
// slowing the others and the page the person actually asked for.

// The toggle beside the "Live Campaign" title: Campaign Analytics, Investor Inbox or Campaign
// Summary (which replaced the Engagement Tracker on 2026-12-21; ?view=tracker opens it). The chosen one shows right under the Live banner. The links are in `live-view-links`
// (a client component, so a click is answered at once); the names and paths stay here for the server.

export const LIVE_VIEWS = [
  { value: "analytics", label: "Campaign Analytics" },
  { value: "inbox", label: "Investor Inbox" },
  { value: "summary", label: "Campaign Summary" },
] as const;

export type LiveView = (typeof LIVE_VIEWS)[number]["value"];

export function liveViewFrom(value: string | string[] | undefined): LiveView {
  const raw = Array.isArray(value) ? value[0] : value;
  const asked = raw === "tracker" ? "summary" : raw;
  return LIVE_VIEWS.find((v) => v.value === asked)?.value ?? "analytics";
}

/** `basePath`: the page the views live on; may already carry a query string (See How It Works). */
export const liveViewPath = (view: LiveView, basePath = "/portal/live-campaign") =>
  `${basePath}${basePath.includes("?") ? "&" : "?"}view=${view}`;

export function LiveViewToggle({ view, basePath }: { view: LiveView; basePath?: string }) {
  return <LiveViewLinks view={view} views={LIVE_VIEWS.map((v) => ({ value: v.value, label: v.label, href: liveViewPath(v.value, basePath) }))} />;
}
