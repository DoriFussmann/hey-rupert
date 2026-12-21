import type { AuthorPath, SiteIdentity } from "seo-core";

export const SITE_URL = "https://www.heyrupert.com";
export const SITE_NAME = "Rupert";

/** Short positioning line. Used as the summary in llms.txt, llms-full.txt and RSS. */
export const SITE_TAGLINE = "The right investors. Reached right.";

/** URL segment for articles. Changing it requires redirects for every article. */
export const ARTICLES_BASE = "articles";

/** Portal sign-in. The site Login button goes here, not through an interstitial. */
// The portal's sign-in, served on www.heyrupert.com/login (vercel.json passes it
// through to the portal). Written without "www" because the dist audit takes any
// www link for a page of this site; heyrupert.com forwards to www in one step.
export const PORTAL_LOGIN_URL = "https://heyrupert.com/login";

/** Public LinkedIn profile for Dori. Used on Person schema, not as a company profile. */
export const DORI_LINKEDIN =
  "https://www.linkedin.com/in/dori-fussmann-663ba242";

/** Dori's official profiles: Person sameAs on both the About page and article bylines. */
export const DORI_PROFILES: string[] = [
  DORI_LINKEDIN,
  "https://bluemark.co/team/dori-fussmann/",
  "https://www.crunchbase.com/person/dori-fussmann",
];

/**
 * Organization `sameAs` profiles. Only include verified company URLs.
 * Dori's personal LinkedIn belongs on Person schema, not here.
 */
export const RUPERT_LINKEDIN = "https://www.linkedin.com/company/heyrupert/";
export const RUPERT_CRUNCHBASE = "https://www.crunchbase.com/organization/hey-rupert";

export const SAME_AS: string[] = [RUPERT_LINKEDIN, RUPERT_CRUNCHBASE];

/** Organization logo (512×512 PNG of the Rupert portrait). */
export const LOGO_PATH = "/logo.png";

/**
 * Other names the company goes by. Set on every Organization node (BaseLayout)
 * so AI engines can tell this Rupert apart from other companies named Rupert.
 * Without it, seo-core fills alternateName with the bare domain label ("heyrupert").
 */
export const ORG_ALTERNATE_NAMES: string[] = ["Hey Rupert", "heyrupert.com"];

export const SITE_IDENTITY: SiteIdentity = {
  siteUrl: SITE_URL,
  siteName: SITE_NAME,
  logo: LOGO_PATH,
  sameAs: SAME_AS,
};

/** Authors are profiled on the About page, anchored by slug ("/about/#dori-fussmann"). */
export const AUTHOR_PATH: AuthorPath = (slug) => `/about/#${slug}`;

export const SITE_DESCRIPTION =
  "Rupert runs investor research, targeting, and personalized outreach for founders raising capital. You approve the messages. Investor relationships stay yours.";

/** Default marketing Open Graph image (1200×630). */
export const DEFAULT_OG_IMAGE = "/og-default.png";
