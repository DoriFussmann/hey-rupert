// What a LinkedIn lookup can come to. On its own so the browser can read the labels without the page reader.

export const LOOKUP_STATUSES = ["found", "needs_review", "on_site_no_link", "not_on_team_page", "site_unreadable", "no_website", "pending_account_search", "rejected", "error"] as const;
export type LookupStatus = (typeof LOOKUP_STATUSES)[number];
/** Where the URL came from. "account_search" (the client's own LinkedIn account) comes with a later package. */
export type LookupSource = "held" | "fund_website" | "account_search";

export const STATUS_LABELS: Record<LookupStatus, string> = {
  found: "Found",
  needs_review: "Needs review",
  on_site_no_link: "On the site, no link",
  not_on_team_page: "Not on the team page",
  site_unreadable: "Site can't be read",
  no_website: "No website",
  pending_account_search: "Waiting for account search",
  rejected: "Not them",
  error: "Error",
};

/** Outcomes "Look again" starts over. Found, "Needs review", handed-over and "Not them" contacts are left as they are. */
export const MISSES: LookupStatus[] = ["on_site_no_link", "not_on_team_page", "site_unreadable", "no_website", "error"];
