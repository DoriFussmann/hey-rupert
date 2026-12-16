import Link from "next/link";
import { HOW_IT_WORKS_HREF } from "@/lib/how-it-works/tour";

/**
 * The card at the top of the Statement of Work, until it is confirmed. On a
 * phone it is one short row (title and button): the Statement of Work shares
 * a screen-high panel with it and must keep its room.
 */
export function HowItWorksCard() {
  return (
    <section
      aria-labelledby="how-it-works-card"
      className="flex flex-wrap items-center justify-between gap-x-md gap-y-sm rounded-card border border-[#E0C48F] bg-[#FBF3E2] px-md py-sm sm:px-lg sm:py-md"
    >
      <div className="min-w-0 max-w-prose">
        <h2 id="how-it-works-card" className="text-h4 text-[#5E3F0E]">
          See How It Works
        </h2>
        <p className="mt-xs hidden text-body-sm text-[#5E3F0E] sm:block">
          The portal you will use, filled with a sample company: how your investors are matched, what you confirm, and the live
          campaign with every email tracked. About 3 minutes.
        </p>
      </div>
      <Link
        prefetch={false}
        href={HOW_IT_WORKS_HREF}
        className="inline-flex min-h-[44px] shrink-0 items-center rounded-md border border-[#E0C48F] bg-surface px-md text-body-sm text-[#5E3F0E] no-underline transition-colors duration-hover hover:bg-[#F6E7C8]"
      >
        See How It Works
      </Link>
    </section>
  );
}
