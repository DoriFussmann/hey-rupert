import Link from "next/link";
import type { KnownGroup } from "@/lib/call-guide/company";
import { TalkingPoints, type TalkingPointsView } from "./talking-points";

// The chosen company, beside the script: the talking points for this call and
// what is stored about them. Rendered on the server; only the talking-points
// buttons run in the browser.

const label = "text-label uppercase tracking-label text-muted";

export type CompanyPanelProps = {
  prospectId: string;
  title: string;
  subtitle: string | null;
  joinUrl: string | null;
  groups: KnownGroup[];
  notKnown: string[];
  problems: string[];
  talking: TalkingPointsView;
};

export function CompanyPanel(props: CompanyPanelProps) {
  return (
    <section aria-label="This company" className="rounded-card border border-border bg-surface">
      <details open className="group">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-sm px-md py-md">
          <span className="min-w-0">
            <span className="block text-h4 text-heading">{props.title}</span>
            {props.subtitle ? <span className="block text-body-sm text-muted">{props.subtitle}</span> : null}
          </span>
          <span className="shrink-0 text-body-sm text-muted group-open:hidden">Show</span>
          <span className="hidden shrink-0 text-body-sm text-muted group-open:inline">Hide</span>
        </summary>
        <div className="grid gap-lg border-t border-border px-md pb-md pt-md">
          <div className="flex flex-wrap gap-md text-body-sm">
            {props.joinUrl ? (
              <a href={props.joinUrl} target="_blank" rel="noreferrer" className="text-primary">
                Join link
              </a>
            ) : null}
            <Link prefetch={false} href={`/admin/prospects/${props.prospectId}`} className="text-primary">
              Full prospect page →
            </Link>
          </div>

          <div>
            <h2 className="text-h4">For This Call</h2>
            <TalkingPoints prospectId={props.prospectId} view={props.talking} />
          </div>

          <div>
            <h2 className="text-h4">What We Know</h2>
            {props.notKnown.length ? (
              <p className="mt-sm rounded-md border border-border bg-background p-sm text-body-sm text-secondary">
                <span className="text-heading">Not known yet:</span> {props.notKnown.join("; ")}.
              </p>
            ) : (
              <p className="mt-sm text-body-sm text-muted">Every item of &quot;Must know before pitching&quot; has an answer on record.</p>
            )}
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
        </div>
      </details>
    </section>
  );
}
