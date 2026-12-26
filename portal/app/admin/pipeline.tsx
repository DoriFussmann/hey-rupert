import Link from "next/link";
import { ChevronDown } from "@/components/chevron";
import { StagePill } from "@/components/stage-pill";
import { NudgeButton } from "@/app/admin/clients/[id]/nudge-button";
import { FollowUpCell, FollowUpEditor, SnoozeButton, type FollowUpView } from "@/app/admin/pipeline-follow-up";
import { ChanceCell, type EstimateView } from "@/app/admin/pipeline-estimate";
import { AddPotentialButton } from "@/app/admin/potential-add";
import { panelTitle } from "@/app/admin/panel-title";
import { ClientRow, ProspectRow } from "@/app/admin/prospect-row-actions";
import {
  PIPELINE_STAGES,
  STAGE_LABEL,
  byUrgency,
  groupByPerson,
  lastInteraction,
  lastNote,
  needsAttention,
  personKey,
  prospectStage,
  type FollowUpState,
  type PipelineItem,
  type PipelineStage,
} from "@/lib/pipeline/core";
import { currentEstimate, estimatesByPerson, type Estimate } from "@/lib/pipeline/estimate";
import { followUpView } from "@/lib/pipeline/view";
import { nextActionText } from "@/lib/progress";
import { STATUS_LABEL, dayIn, formatWhen, sourceTag, type SourceTag } from "@/lib/prospects/core";
import { ADMIN_TIME_ZONE, type ProspectListItem } from "@/lib/prospects/server";
import { isKickoffReady } from "@/lib/service-order";
import type { Client } from "@/lib/types";
import { welcomeText, type WelcomeLine } from "@/lib/pipeline/welcome";

type Row = {
  key: string;
  stage: PipelineStage;
  state: FollowUpState;
  view: FollowUpView;
  name: string;
  email: string;
  company: string | null;
  source: SourceTag | null;
  /** The newest note, shown under the next step. */
  note: string | null;
  /** One line for the table: the newest note, else the next step, else what was noted on the prospect. */
  comment: string | null;
  /** When we were last in touch, formatted; null when nothing is on record. */
  lastOn: string | null;
  /** Out of the pipeline (archived, or not a fit): what to show as the stage. */
  closed: string | null;
  /** Sorts Call Booked by the call's time. */
  callAt: number;
  prospect?: ProspectListItem;
  client?: Client;
  nudge: boolean;
  /** The welcome email, per person it was sent to. Client rows only. */
  welcome: WelcomeLine[];
  /** The admin's conversion estimate and its history. */
  estimate: EstimateView;
};

const clientPerson = (client: Client) => [client.first_name, client.last_name].filter(Boolean).join(" ") || client.founder_name || "";

/** Clients who have the onboarding link and haven't signed and paid. Test pilots are not sales. */
export function pipelineClients(clients: Client[]): Client[] {
  return clients.filter((client) => !client.archived_at && !client.is_test_pilot && !isKickoffReady(client));
}

const historyFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: ADMIN_TIME_ZONE });

function estimateView(person: EstimateView["person"], who: string, mine: Estimate[]): EstimateView {
  return {
    person,
    who,
    current: currentEstimate(mine)?.percent ?? null,
    history: mine.map((e) => ({ id: e.id, percent: e.percent, when: historyFormat.format(new Date(e.createdAt)) })),
  };
}

const dayFormat = (year: boolean) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: ADMIN_TIME_ZONE });
const shortDay = dayFormat(false);
const longDay = dayFormat(true);

/** "Dec 12", with the year when it isn't this one. */
function interactionDay(iso: string | null, today: string) {
  if (!iso) return null;
  const date = new Date(iso);
  return dayIn(ADMIN_TIME_ZONE, date.getTime()).slice(0, 4) === today.slice(0, 4) ? shortDay.format(date) : longDay.format(date);
}

/** Entries a person made: the app's own follow-ups and the backfill say nothing about when we were in touch. */
const madeByAPerson = (items: PipelineItem[]) => items.filter((item) => item.createdBy !== "app" && item.createdBy !== "migration").map((item) => item.createdAt);

/** The stage as the table shows it: short, so what needs attention fits beside it. */
const TABLE_STAGE: Record<PipelineStage, string> = { ...STAGE_LABEL, link_sent: "Link Sent" };

const firstText = (...values: (string | null | undefined)[]) => values.map((value) => value?.trim()).find(Boolean) ?? null;

/** Everyone we were in touch with who isn't a client: the open pipeline, and those archived or not a fit. */
function buildRows(
  prospects: ProspectListItem[],
  clients: Client[],
  items: PipelineItem[],
  nudgeable: string[],
  today: string,
  welcome: Record<string, WelcomeLine[]>,
  estimates: Map<string, Estimate[]>,
): { open: Row[]; closed: Row[] } {
  const byPerson = groupByPerson(items);
  const now = Date.now();
  const open: Row[] = [];
  const closed: Row[] = [];
  for (const p of prospects) {
    const last = p.lastCall;
    const hadCall = Boolean(last && last.status === "ACCEPTED" && last.end_time && Date.parse(last.end_time) <= now);
    const inPipeline = p.archived_at ? null : prospectStage({ status: p.status, hasUpcomingCall: Boolean(p.nextCall), hadCall });
    // A closed prospect keeps its notes: they are read as a lead's.
    const stage = inPipeline ?? "lead";
    const person = { prospectId: p.id };
    const mine = byPerson.get(personKey(person)) ?? [];
    const view = followUpView({ person, who: p.name || p.email, stage, items: mine, today, timeZone: ADMIN_TIME_ZONE });
    const note = lastNote(mine);
    const row: Row = {
      key: personKey(person),
      stage,
      state: view.state,
      view,
      name: p.name || p.email,
      email: p.email,
      company: p.company_name || p.brief?.company.website || (p.website ?? "").replace(/^https?:\/\//i, "").replace(/\/$/, "") || null,
      source: sourceTag(p.utm, p.heard_from),
      note,
      comment: firstText(note, view.nextStep, p.outcome_notes, p.potential_note),
      lastOn: interactionDay(
        lastInteraction([p.created_at, p.nextCall?.booked_at, last?.booked_at, hadCall ? last?.start_time : null, p.follow_up_sent_at, p.outcome_at, ...madeByAPerson(mine)], now),
        today,
      ),
      closed: inPipeline ? null : p.archived_at ? `Archived · ${STATUS_LABEL[p.status] ?? p.status}` : STATUS_LABEL[p.status] ?? p.status,
      callAt: Date.parse(p.nextCall?.start_time ?? "") || 0,
      prospect: p,
      nudge: false,
      welcome: [],
      estimate: estimateView(person, p.name || p.email, estimates.get(personKey(person)) ?? []),
    };
    (inPipeline ? open : closed).push(row);
  }
  for (const client of pipelineClients(clients)) {
    const person = { clientId: client.id };
    const mine = byPerson.get(personKey(person)) ?? [];
    const who = clientPerson(client) || client.company_name || "Client";
    const view = followUpView({ person, who, stage: "link_sent", items: mine, today, timeZone: ADMIN_TIME_ZONE });
    const note = lastNote(mine);
    const sent = welcome[client.id] ?? [];
    open.push({
      key: personKey(person),
      stage: "link_sent",
      state: view.state,
      view,
      name: who,
      email: client.email || client.founder_email || "",
      company: client.company_name || null,
      source: null,
      note,
      comment: firstText(note, view.nextStep, nextActionText(client)),
      lastOn: interactionDay(lastInteraction([client.created_at, client.last_activity_at, ...sent.map((line) => line.at), ...madeByAPerson(mine)], now), today),
      closed: null,
      callAt: 0,
      client,
      nudge: nudgeable.includes(client.id),
      welcome: sent,
      estimate: estimateView(person, who, estimates.get(personKey(person)) ?? []),
    });
  }
  return { open, closed };
}

const th = "whitespace-nowrap px-lg py-sm font-medium";
const td = "truncate px-lg py-sm";
/** Name, Company, Stage, Last Interaction, Comment (what is left), Actions. The same in every table of the panel, so the columns line up. */
const COLUMN_WIDTHS = ["16%", "16%", "21%", "12%", undefined, "208px"];
const openLink = "rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary no-underline transition-colors duration-hover hover:text-heading";

function Columns() {
  return (
    <colgroup>
      {COLUMN_WIDTHS.map((width, index) => (
        <col key={index} style={width ? { width } : undefined} />
      ))}
    </colgroup>
  );
}

/** A green check when the step happened, a faint ring while it hasn't. */
function Mark({ done, label }: { done: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-[3px] whitespace-nowrap ${done ? "text-success" : "text-muted"}`}>
      <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {done ? <path d="M2.5 6.5l2.5 2.5 4.5-5.5" /> : <circle cx="6" cy="6" r="3.5" strokeWidth="1.2" />}
      </svg>
      <span>{label}</span>
      <span className="sr-only">{done ? ": yes" : ": not yet"}</span>
    </span>
  );
}

/** The welcome email per person: Delivered, Opened, Clicked, each with a check once it happened. Opens are approximate; clicks are exact. */
function WelcomeStatus({ lines }: { lines: WelcomeLine[] }) {
  if (lines.length === 0) return <p className="mt-xs text-body-sm text-muted">Welcome email: not sent from the portal</p>;
  return (
    <ul className="mt-xs list-none space-y-xs p-0 text-body-sm" aria-label="Welcome email">
      {lines.map((line) => (
        <li key={line.email} title={`${line.email}: ${welcomeText(line)}, ${formatWhen(line.at, null, ADMIN_TIME_ZONE)}`}>
          <span className="block break-words text-secondary">{lines.length > 1 ? line.email.split("@")[0] : "Welcome email"}</span>
          {line.state === "bounced" ? (
            <span className="text-error">Bounced</span>
          ) : (
            <span className="flex flex-wrap gap-x-sm">
              <Mark done={line.delivered} label="Delivered" />
              <Mark done={line.opened} label={line.opens > 1 ? `Opened ${line.opens}×` : "Opened"} />
              <Mark done={line.clicked} label="Clicked" />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Where things stand: a client's onboarding and welcome email, or a prospect's call. */
function Stands({ row }: { row: Row }) {
  if (row.client) {
    return (
      <>
        <StagePill stage={row.client.stage} />
        <p className="mt-xs text-body-sm text-muted">{nextActionText(row.client)}</p>
        <WelcomeStatus lines={row.welcome} />
      </>
    );
  }
  const p = row.prospect!;
  const call = p.nextCall ?? p.lastCall;
  return (
    <>
      {call ? formatWhen(call.start_time, null, ADMIN_TIME_ZONE) : <span className="text-muted">No call</span>}
      {p.nextCall ? <span className="text-primary"> · Upcoming</span> : null}
      {!p.nextCall && (p.status === "no_show" || p.status === "cancelled") ? <span className="text-warning"> · {STATUS_LABEL[p.status]}</span> : null}
    </>
  );
}

function NextStepCell({ row }: { row: Row }) {
  return (
    <td className="px-lg py-md text-body-sm">
      {row.view.nextStep ? <p className="text-body">{row.view.nextStep}</p> : null}
      {row.note ? (
        <p className="line-clamp-2 whitespace-pre-line text-muted" title={row.note}>
          {row.note}
        </p>
      ) : null}
      {!row.view.nextStep && !row.note ? <span className="text-muted">–</span> : null}
    </td>
  );
}

function rowProspect(p: ProspectListItem, stage?: PipelineStage) {
  // A lead's call didn't happen: it is history, and its time isn't edited.
  const call = stage === "lead" ? null : p.nextCall ?? p.lastCall;
  return {
    id: p.id,
    name: p.name,
    email: p.email,
    companyName: p.company_name,
    website: p.website,
    status: p.status,
    callId: call?.id ?? null,
    callStart: call?.start_time ?? null,
    archived: Boolean(p.archived_at),
  };
}

const fact = "text-label uppercase tracking-label text-muted";

/** What the window of a row shows: the facts, the chance, then notes and the next step with their history. */
function Details({ row }: { row: Row }) {
  const website = row.prospect?.website?.trim();
  return (
    <>
      <dl className="mt-md grid gap-x-lg gap-y-md text-body-sm sm:grid-cols-2">
        <div>
          <dt className={fact}>Company</dt>
          <dd className="text-heading">{row.company || <span className="text-muted">–</span>}</dd>
        </div>
        <div>
          <dt className={fact}>Email</dt>
          <dd className="break-words text-heading">
            {row.email ? (
              <a href={`mailto:${row.email}`} className="text-primary no-underline hover:text-primary-hover">
                {row.email}
              </a>
            ) : (
              <span className="text-muted">–</span>
            )}
          </dd>
        </div>
        <div>
          <dt className={fact}>Stage</dt>
          <dd className="text-heading">{row.closed ?? STAGE_LABEL[row.stage]}</dd>
        </div>
        <div>
          <dt className={fact}>Last Interaction</dt>
          <dd className="text-heading">{row.lastOn ?? <span className="text-muted">–</span>}</dd>
        </div>
        <div>
          <dt className={fact}>{row.client ? "Onboarding" : "Call"}</dt>
          <dd className="text-heading">
            <Stands row={row} />
          </dd>
        </div>
        <div>
          <dt className={fact}>Source</dt>
          <dd className="text-heading">{row.source ? [row.source.label, row.source.detail].filter(Boolean).join(" · ") : <span className="text-muted">–</span>}</dd>
        </div>
        {website ? (
          <div>
            <dt className={fact}>Website</dt>
            <dd className="break-words text-heading">{website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}</dd>
          </div>
        ) : null}
        <div>
          <dt className={fact}>Chance of Becoming a Client</dt>
          <dd>
            <ChanceCell view={row.estimate} />
          </dd>
        </div>
      </dl>
      <div className="mt-lg border-t border-border pt-md">
        <FollowUpEditor view={row.view} />
      </div>
    </>
  );
}

/** One person on one line. Clicking the row opens the details. */
function PersonRow({ row }: { row: Row }) {
  const stage = row.closed ?? TABLE_STAGE[row.stage];
  const bounced = row.welcome.some((line) => line.state === "bounced");
  // What needs attention, most serious first; otherwise the day of a call still ahead.
  const flag = row.closed ? null : bounced ? "Welcome email bounced" : row.state.kind === "due" ? "Due" : row.state.kind === "missing" ? "No next step" : null;
  const extra = !row.closed && row.callAt ? shortDay.format(new Date(row.callAt)) : null;
  const cells = (
    <>
      <td className={`${td} text-primary`} title={row.name}>
        {row.name}
      </td>
      <td className={`${td} text-secondary`} title={row.company ?? undefined}>
        {row.company || <span className="text-muted">–</span>}
      </td>
      <td className={`${td} ${row.closed ? "text-muted" : "text-secondary"}`} title={[stage, flag ?? extra].filter(Boolean).join(" · ")}>
        {stage}
        {flag ? <span className={`ml-xs ${bounced ? "text-error" : "text-warning"}`}>· {flag}</span> : extra ? <span className="ml-xs text-muted">· {extra}</span> : null}
      </td>
      <td className={`${td} text-secondary`}>{row.lastOn ?? <span className="text-muted">–</span>}</td>
      <td className={`${td} text-muted`} title={row.comment ?? undefined}>
        {row.comment ?? "–"}
      </td>
    </>
  );
  if (row.prospect) {
    return (
      <ProspectRow prospect={rowProspect(row.prospect, row.closed ? undefined : row.stage)} details={<Details row={row} />}>
        {cells}
      </ProspectRow>
    );
  }
  return (
    <ClientRow
      who={row.name}
      details={<Details row={row} />}
      actions={
        <>
          {row.nudge ? <NudgeButton clientId={row.client!.id} /> : null}
          <Link prefetch={false} href={`/admin/clients/${row.client!.id}`} className={openLink}>
            Open
          </Link>
        </>
      }
    >
      {cells}
    </ClientRow>
  );
}

/** Due today or earlier, and anyone left without a next step: the list to work through. */
function FollowUpToday({ rows, error }: { rows: Row[]; error?: string }) {
  const due = byUrgency(rows.filter((row) => needsAttention(row.state)));
  const late = due.filter((row) => row.state.kind === "due").length;
  return (
    <section className="rounded-card border border-border bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-sm border-b border-border px-lg py-sm">
        <h2 className={panelTitle}>
          Follow Up Today <span className="text-muted">({due.length})</span>
          {late ? <span className="ml-sm text-body-sm text-warning">{late} Due</span> : null}
        </h2>
        <p className="text-body-sm text-muted">Due today or earlier, and anyone with no next step.</p>
      </div>
      {error ? <p className="border-b border-border px-lg py-md text-body-sm text-error">{error}</p> : null}
      {due.length === 0 ? (
        <p className="px-lg py-lg text-body-sm text-muted">Nothing to follow up today.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-body-sm">
            <tbody>
              {due.map((row) => (
                <tr key={row.key} className="border-b border-border last:border-b-0">
                  <td className="px-lg py-md">
                    <Link
                      prefetch={false}
                      href={row.client ? `/admin/clients/${row.client.id}` : `/admin/prospects/${row.prospect!.id}`}
                      className="text-primary no-underline transition-colors duration-hover hover:text-primary-hover"
                    >
                      {row.name}
                    </Link>
                    {row.company ? <p className="text-body-sm text-muted">{row.company}</p> : null}
                  </td>
                  <td className="whitespace-nowrap px-lg py-md text-secondary">{STAGE_LABEL[row.stage]}</td>
                  <NextStepCell row={row} />
                  <td className="whitespace-nowrap px-lg py-md text-warning">{row.state.kind === "due" ? `Due · ${row.state.text}` : row.state.text}</td>
                  <td className="px-lg py-md text-right">
                    <span className="inline-flex flex-nowrap items-center gap-xs">
                      {row.nudge ? <NudgeButton clientId={row.client!.id} /> : null}
                      {row.state.kind === "due" ? <SnoozeButton person={row.view.person} /> : null}
                      <FollowUpCell view={row.view} variant="button" />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ordered(stage: PipelineStage, rows: Row[]) {
  return stage === "call_booked" ? [...rows].sort((a, b) => a.callAt - b.callAt) : byUrgency(rows);
}

/** Prospects out of the pipeline: archived, or not a fit. Edit brings one back. */
function Closed({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <details className="group/closed border-t border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-sm px-lg py-sm transition-colors duration-hover hover:bg-background">
        <h3 className="text-label uppercase tracking-label text-secondary">
          Archived &amp; Not a Fit <span className="text-muted">({rows.length})</span>
        </h3>
        <ChevronDown className="h-4 w-4 transition-transform duration-hover group-open/closed:rotate-180" />
      </summary>
      <div className="overflow-x-auto border-t border-border">
        <table className="w-full min-w-[1040px] table-fixed text-left text-body-sm">
          <Columns />
          <tbody>
            {rows.map((row) => (
              <PersonRow key={row.key} row={row} />
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/**
 * The admin home's sales side: Follow Up Today, then Prospects, one table of
 * everyone we were in touch with who isn't a client yet, a line each, ordered
 * by stage. A row opens the person's details: notes, the next step, the
 * chance, and Edit, Archive, Delete or Nudge.
 */
export function Pipeline({
  prospects,
  clients,
  items,
  nudgeable,
  welcome = {},
  estimates = [],
  estimateProspects = [],
  prospectError,
  itemsError,
  estimatesError,
}: {
  prospects: ProspectListItem[];
  clients: Client[];
  items: PipelineItem[];
  nudgeable: string[];
  /** Client id → the welcome email's status per person. */
  welcome?: Record<string, WelcomeLine[]>;
  /** Conversion estimates, and the prospects they were made on (to follow a prospect who became a client). */
  estimates?: Estimate[];
  estimateProspects?: { id: string; clientId: string | null }[];
  prospectError?: string;
  itemsError?: string;
  estimatesError?: string;
}) {
  const today = dayIn(ADMIN_TIME_ZONE);
  const { open: rows, closed } = buildRows(prospects, clients, items, nudgeable, today, welcome, estimatesByPerson(estimates, estimateProspects));
  const sorted = PIPELINE_STAGES.flatMap((stage) => ordered(stage, rows.filter((row) => row.stage === stage)));

  return (
    <>
      <FollowUpToday rows={rows} error={itemsError} />
      <section className="rounded-card border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-lg py-sm">
          <div className="flex flex-wrap items-baseline gap-x-md">
            <h2 className={panelTitle}>
              Prospects <span className="text-muted">({rows.length})</span>
            </h2>
            <p className="text-body-sm text-muted">Everyone you were in touch with who isn&apos;t a client yet. Click a line for the details.</p>
          </div>
          <AddPotentialButton />
        </div>
        {prospectError ? <p className="border-b border-border px-lg py-md text-body-sm text-error">{prospectError}</p> : null}
        {estimatesError ? <p className="border-b border-border px-lg py-md text-body-sm text-error">{estimatesError}</p> : null}
        {rows.length === 0 ? (
          <p className="px-lg py-lg text-body-sm text-muted">No prospects right now.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] table-fixed text-left text-body-sm">
              <Columns />
              <thead>
                <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                  <th className={th}>Name</th>
                  <th className={th}>Company</th>
                  <th className={th}>Stage</th>
                  <th className={th}>Last Interaction</th>
                  <th className={th}>Comment</th>
                  <th className={`${th} text-right`}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((row) => (
                  <PersonRow key={row.key} row={row} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Closed rows={closed} />
      </section>
    </>
  );
}
