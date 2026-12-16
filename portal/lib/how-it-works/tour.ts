// See How It Works: who sees it, and its pages. Pure module (server, client and tests).

export const HOW_IT_WORKS_HREF = "/portal/how-it-works";

/**
 * Shown only to a portal (client, viewer, or Rupert viewing as the client)
 * whose client is still at the Statement of Work and has not confirmed it.
 * Once confirmed, the menu item, the card and the page are gone. A client
 * past that stage never sees it, even with no confirmation date on file
 * (a test pilot, or a client from before confirmations were recorded).
 * No client: not shown.
 */
export function showHowItWorks(client: { sow_confirmed_at?: string | null; stage?: string | null } | null | undefined): boolean {
  if (!client || client.sow_confirmed_at) return false;
  return !client.stage || client.stage === "sow";
}

export const TOUR_PAGES = [
  {
    id: "narrative",
    phase: "Setup · step 1 of 4",
    title: "Outreach Narrative",
    line: "Rupert reads your deck and materials and writes the three points he will lead with. You confirm them, ask a question or ask for changes; his notes on your materials come with it.",
  },
  {
    id: "matching",
    phase: "Setup · step 2 of 4",
    title: "Investor Matching",
    line: "How your investors are chosen, step by step: from every fund in the database to the funds that fit, the investors behind your competitors, and the plan of who is emailed first. Click any step, row or fund for the detail.",
  },
  {
    id: "copy",
    phase: "Setup · step 3 of 4",
    title: "Email Copy",
    line: "The emails that go out in your name, grouped by why each fund is on your list. The highlighted parts are filled in for each investor. Nothing is sent until you confirm.",
  },
  {
    id: "go-live",
    phase: "Setup · step 4 of 4",
    title: "Go Live",
    line: "The last step before sending: your inbox is connected, the first monthly invoice is paid, and you confirm the launch. The plan shows how many investors are emailed each week.",
  },
  {
    id: "live",
    phase: "Live Campaign",
    title: "Live Campaign",
    line: "Every email tracked once the campaign runs: what was sent, delivered and opened, the replies with Rupert's recommendation in your Investor Inbox, and where each fund stands. Use the three views at the top right.",
  },
] as const;

export type TourPageId = (typeof TOUR_PAGES)[number]["id"];
export type TourPage = (typeof TOUR_PAGES)[number];

/** The page asked for in `?page=`, or the first. */
export function tourPageFrom(value: string | string[] | undefined): TourPage {
  const asked = Array.isArray(value) ? value[0] : value;
  return TOUR_PAGES.find((page) => page.id === asked) ?? TOUR_PAGES[0];
}

export function tourHref(id: TourPageId) {
  return `${HOW_IT_WORKS_HREF}?page=${id}`;
}

/** The pages before and after `id`, for Back and Next. */
export function tourNeighbours(id: TourPageId): { previous: TourPage | null; next: TourPage | null } {
  const index = TOUR_PAGES.findIndex((page) => page.id === id);
  return { previous: index > 0 ? TOUR_PAGES[index - 1] : null, next: index < TOUR_PAGES.length - 1 ? TOUR_PAGES[index + 1] : null };
}
