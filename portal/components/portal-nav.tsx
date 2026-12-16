"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LIVE_ITEMS,
  checklistProgress,
  isLiveUnlocked,
  isSetupUnlocked,
  type ChecklistStatuses,
} from "@/lib/checklists";
import {
  onboardingProgress,
  type OnboardingSource,
} from "@/lib/onboarding";
import { HOW_IT_WORKS_HREF } from "@/lib/how-it-works/tour";
import {
  PORTAL_PHASE_HOME,
  currentPortalPhase,
  type PortalPhase as PhaseId,
} from "@/lib/portal-phase";

const PHASES: {
  id: PhaseId;
  label: string;
  href: string;
  prefixes: string[];
}[] = [
  {
    id: "onboarding",
    label: "Onboarding",
    href: PORTAL_PHASE_HOME.onboarding,
    prefixes: [
      "/portal/onboarding",
      "/portal/statement-of-work",
      "/portal/service-order",
      "/portal/nda",
      "/portal/intake",
      "/portal/materials",
    ],
  },
  {
    id: "setup",
    label: "Setup",
    href: PORTAL_PHASE_HOME.setup,
    prefixes: ["/portal/setup"],
  },
  {
    id: "live",
    label: "Live Campaign",
    href: PORTAL_PHASE_HOME.live,
    prefixes: [
      "/portal/live-campaign",
      "/portal/campaigns",
      "/portal/inbox",
      "/portal/pipeline",
    ],
  },
];

/** The founder's view of everything Rupert works from. Open once the intake is complete. */
const KNOWS_HREF = "/portal/what-rupert-knows";

/** The Desk: everything the client sent Rupert and every answer. Always open. */
const DESK_HREF = "/portal/desk";

function pathInPhase(pathname: string, prefixes: string[]) {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function PortalNav({
  stage,
  onboarding,
  setup,
  setupYourTurn = false,
  checklists,
  deskWaiting = 0,
  howItWorks = false,
}: {
  stage?: string;
  onboarding?: OnboardingSource | null;
  /** Setup progress, computed on the server from the Turn Engine. */
  setup: { complete: number; total: number };
  /** True when a Setup step is waiting on the client. */
  setupYourTurn?: boolean;
  checklists?: ChecklistStatuses | null;
  /** How many Desk items wait on the client. */
  deskWaiting?: number;
  /** See How It Works: shown until the client confirms the Statement of Work (lib/how-it-works/tour.ts). */
  howItWorks?: boolean;
}) {
  const pathname = usePathname();
  const counts = {
    onboarding: onboardingProgress(onboarding),
    setup,
    live: checklistProgress(LIVE_ITEMS, checklists),
  };
  const locked = {
    onboarding: false,
    setup: !isSetupUnlocked(stage),
    live: !isLiveUnlocked(stage),
  };
  const activeStage = currentPortalPhase(stage, onboarding);

  return (
    <nav className="flex flex-col gap-xs">
      {PHASES.map((phase) => {
        const { complete, total } = counts[phase.id];
        const isLocked = locked[phase.id];
        const isCurrent = activeStage === phase.id;
        const isActive = pathInPhase(pathname, phase.prefixes);
        const done = total > 0 && complete === total;
        // The live phase has no checklist on its page any more, so no count under it.
        const progress = isLocked ? "Not open yet" : phase.id === "live" ? "" : `${complete} of ${total} complete`;

        return (
          <Link prefetch={false}
            key={phase.id}
            href={phase.href}
            className={`rounded-md px-sm py-sm no-underline transition-colors duration-hover ${
              isActive
                ? "bg-primary-tint text-primary"
                : isLocked
                  ? "text-muted"
                  : "text-secondary hover:bg-background hover:text-heading"
            }`}
          >
            <span className="flex items-center justify-between gap-sm">
              <span className="text-body-sm">{phase.label}</span>
              {phase.id === "setup" && setupYourTurn && !isLocked ? (
                <span className="text-label uppercase tracking-label text-primary">
                  Your turn
                </span>
              ) : done ? (
                <span className="flex items-center text-success">
                  <svg viewBox="0 0 16 16" aria-hidden className="h-4 w-4" fill="none">
                    <path
                      d="M3.5 8.5l3 3 6-7"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="sr-only">Complete</span>
                </span>
              ) : isCurrent ? (
                <span className="text-label uppercase tracking-label text-primary">
                  Current
                </span>
              ) : null}
            </span>
            {done || !progress ? null : (
              <span
                className={`mt-xs block text-body-sm ${
                  isActive ? "text-primary" : "text-muted"
                }`}
              >
                {progress}
              </span>
            )}
          </Link>
        );
      })}
      {howItWorks ? (
        <Link prefetch={false}
          href={HOW_IT_WORKS_HREF}
          aria-current={pathInPhase(pathname, [HOW_IT_WORKS_HREF]) ? "page" : undefined}
          className={`rounded-md px-sm py-sm no-underline transition-colors duration-hover ${
            pathInPhase(pathname, [HOW_IT_WORKS_HREF])
              ? "bg-primary-tint text-primary"
              : "text-secondary hover:bg-background hover:text-heading"
          }`}
        >
          <span className="flex items-center justify-between gap-sm">
            <span className="text-body-sm">See How It Works</span>
            <span className="rounded-full border border-[#E0C48F] bg-[#FBF3E2] px-xs text-label uppercase tracking-label text-[#5E3F0E]">
              Sample
            </span>
          </span>
          <span className={`mt-xs block text-body-sm ${pathInPhase(pathname, [HOW_IT_WORKS_HREF]) ? "text-primary" : "text-muted"}`}>
            The portal, with a sample company
          </span>
        </Link>
      ) : null}
      <Link prefetch={false}
        href={DESK_HREF}
        aria-current={pathInPhase(pathname, [DESK_HREF]) ? "page" : undefined}
        className={`mt-sm rounded-md border-t border-border px-sm pb-sm pt-md no-underline transition-colors duration-hover ${
          pathInPhase(pathname, [DESK_HREF])
            ? "bg-primary-tint text-primary"
            : "text-secondary hover:bg-background hover:text-heading"
        }`}
      >
        <span className="flex items-center justify-between gap-sm">
          <span className="text-body-sm">The Desk</span>
          {deskWaiting > 0 ? (
            <span
              className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-primary px-xs py-px text-mono text-white"
              aria-label={`${deskWaiting} waiting on you`}
            >
              {deskWaiting}
            </span>
          ) : null}
        </span>
        <span className={`mt-xs block text-body-sm ${pathInPhase(pathname, [DESK_HREF]) ? "text-primary" : "text-muted"}`}>
          {deskWaiting > 0 ? `${deskWaiting} waiting on you` : "Questions and answers"}
        </span>
      </Link>
      {onboarding?.intake_completed_at ? (
        <Link prefetch={false}
          href={KNOWS_HREF}
          aria-current={pathInPhase(pathname, [KNOWS_HREF]) ? "page" : undefined}
          className={`rounded-md px-sm py-sm no-underline transition-colors duration-hover ${
            pathInPhase(pathname, [KNOWS_HREF])
              ? "bg-primary-tint text-primary"
              : "text-secondary hover:bg-background hover:text-heading"
          }`}
        >
          <span className="block text-body-sm">What Rupert Knows</span>
          <span className={`mt-xs block text-body-sm ${pathInPhase(pathname, [KNOWS_HREF]) ? "text-primary" : "text-muted"}`}>
            Your company and files
          </span>
        </Link>
      ) : null}
    </nav>
  );
}
