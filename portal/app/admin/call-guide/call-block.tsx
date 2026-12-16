import Link from "next/link";
import type { KnownGroup } from "@/lib/call-guide/company";
import { TalkingPoints, type TalkingPointsView } from "./talking-points";
import { WideOpenDetails } from "./wide-open-details";

// "This call": the body of the first block of the script when a company is
// chosen (the heading and the section-list entry are in call-guide-view). The
// talking points first, then what is stored about them (folded), then the
// discovery questions still open. Rendered on the server; the talking points
// and the fold run in the browser.

const label = "text-label uppercase tracking-label text-muted";

export type CallBlockProps = {
  prospectId: string;
  /** The next call, or the last one, in the admin time zone. */
  callWhen: string | null;
  status: string | null;
  joinUrl: string | null;
  groups: KnownGroup[];
  notKnown: string[];
  problems: string[];
  talking: TalkingPointsView;
};

export function CallBlock(props: CallBlockProps) {
  return (
    <div className="grid gap-lg px-lg pb-lg pt-md">
      <div className="flex flex-wrap items-baseline justify-between gap-sm">
        <p className="text-body-sm text-muted">{[props.callWhen, props.status].filter(Boolean).join(" · ") || "No call booked"}</p>
        <div className="flex flex-wrap gap-md text-body-sm">
          {props.joinUrl ? (
            <a href={props.joinUrl} target="_blank" rel="noreferrer" className="text-primary">
              Join link
            </a>
          ) : null}
          <Link prefetch={false} href={`/admin/prospects/${props.prospectId}`} className="text-primary">
            Prospect page →
          </Link>
        </div>
      </div>

      <TalkingPoints prospectId={props.prospectId} view={props.talking} />

      <WideOpenDetails
        className="group rounded-md border border-border bg-background"
        summary={
          <summary className="flex cursor-pointer list-none items-center justify-between gap-sm px-md py-sm">
            <span className="text-body text-heading">What we know</span>
            <span className="text-body-sm text-muted group-open:hidden">Show</span>
            <span className="hidden text-body-sm text-muted group-open:inline">Hide</span>
          </summary>
        }
      >
        <div className="border-t border-border px-md pb-md">
          {props.groups.map((group) => (
            <div key={group.title} className="mt-md">
              <p className={label}>{group.title}</p>
              <dl className="mt-xs grid gap-xs text-body-sm">
                {group.items.map((item) => (
                  <div key={item.key}>
                    <dt className="inline text-muted">{item.label}: </dt>
                    <dd className="inline text-body">{item.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
          {props.problems.map((problem) => (
            <p key={problem} className="mt-sm text-body-sm text-warning">
              {problem}
            </p>
          ))}
        </div>
      </WideOpenDetails>

      {props.notKnown.length ? (
        <p className="text-body-sm text-secondary">
          <span className="text-heading">Not known yet (ask):</span> {props.notKnown.join("; ")}.
        </p>
      ) : (
        <p className="text-body-sm text-muted">Every &quot;Must know before pitching&quot; item has an answer on record.</p>
      )}
    </div>
  );
}
