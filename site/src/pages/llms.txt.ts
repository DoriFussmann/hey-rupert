import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { generateLlmsTxt } from "seo-core";
import { ARTICLES_BASE, AUTHOR_PATH, SITE_NAME, SITE_TAGLINE, SITE_URL } from "../config/site";
import { TOPICS } from "../lib/topics";

export const GET: APIRoute = async () => {
  const articles = (await getCollection("articles", ({ data }) => data.draft !== true)).sort(
    (a, b) => (b.data.updatedDate || b.data.date).localeCompare(a.data.updatedDate || a.data.date),
  );
  const team = await getCollection("team");

  // Services are not listed: Rupert has no /services/ pages.
  const body = generateLlmsTxt({
    siteUrl: SITE_URL,
    siteName: SITE_NAME,
    siteTagline: SITE_TAGLINE,
    articlesBase: ARTICLES_BASE,
    articles,
    team,
    authorPath: AUTHOR_PATH,
    extraPages: [
      {
        title: "About",
        path: "/about/",
        description:
          "Dori Fussmann is an entrepreneur, finance executive and former investment banker who founded Rupert to bring disciplined investor outreach to startup fundraising.",
      },
      {
        title: "The Process",
        path: "/how-it-works/",
        description:
          "See how Rupert works in three stages: discovery and strategy, campaign launch, and meetings and momentum — with the founder in control of every conversation.",
      },
      {
        title: "Track Record and Case Studies",
        path: "/case-studies/",
        description:
          "The track record behind Rupert, a fixed-fee startup fundraising advisory and investor outreach service. Its founder, Dori Fussmann, has helped companies raise over $250m as a fractional CFO and advisor; Rupert, launched in 2026, is the name that work now runs under. Five raises closed in 2025 and 2026 are published case by case: a $500K Pre-Seed round for a new accessibility product at an established Israeli software company (150 investors targeted, six months), a $2M Seed round for a first-time healthcare founder (three months), a $1.5M round for a Swedish veterinary care company to buy its clinic (four months), a $10M Series A for a US sustainable-finance company that was reorganized before it raised (four months) and over $110M for Snout, a $100M financing facility and a $10M Series A, with Dori as Fractional CFO (three months, announced January 2026). Four clients are anonymous; references are available on request.",
      },
      {
        title: "Pricing",
        path: "/pricing/",
        description:
          "Rupert charges a setup fee (two to four weeks of intake, narrative, expert feedback on company materials, messaging and investor matching), then a flat monthly fee from go-live. No success fee, no percentage of the raise, no equity. Month to month; cancel at any time.",
      },
      {
        title: "Fixed-Fee Fundraising Advisory",
        path: "/fixed-fee-fundraising-advisory/",
        description:
          "Rupert's fixed-fee fundraising advisory and investor outreach service for Pre-Seed and Seed founders (also Series A), including first-time founders without an investor network. A setup fee, then a flat monthly fee; no success fee and no equity. Covers what is included, closed rounds with figures, the process, and how investors are found.",
      },
      {
        title: "Our Database",
        path: "/database/",
        description:
          "Rupert uses investor research to judge fit by thesis, stage, sector, geography, check size and mandate. The database is never sold as a contact list.",
      },
      {
        title: "Founders Outside the US",
        path: "/founders-outside-the-us/",
        description:
          "Rupert runs investor outreach for founders based outside the United States who want to reach US and European funds. It works with founders in any country who can work in English; its founder has run outreach for founders in the UK, Germany, Spain, Portugal and Poland.",
      },
      // Topic hubs: one page per core subject, listing its articles.
      ...TOPICS.map((topic) => ({
        title: topic.h1,
        path: `/topics/${topic.slug}/`,
        description: topic.description,
      })),
      {
        title: "Book a Free Consultation",
        path: "/book-call/",
        description:
          "A free 30-minute consultation with Dori to understand what you're raising, where you are in the process, and whether Rupert is the right fit.",
      },
    ],
  });

  return new Response(body, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
