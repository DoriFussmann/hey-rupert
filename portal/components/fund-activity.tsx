import { ChevronDown } from "@/components/chevron";
import { OpenHashPanels } from "@/components/open-hash-panels";
import type { Activity, ActivityRow } from "@/lib/outreach/analytics";

// The lists under the Campaign Analytics cards: Who We Sent To, Who Got It,
// Who Opened, Who Replied, Who Booked. One investor per row, newest first,
// one line each (the table scrolls inside its card, sideways on a narrow screen). The client
// sees the fund; Rupert (`people`) also sees the person.

const STEP: Record<number, string> = {
  1: "First email",
  2: "Follow-up",
  3: "Follow-up 2",
};

function when(at: string, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(new Date(at));
  } catch {
    return at.slice(0, 16).replace("T", " ");
  }
}

const cell = "whitespace-nowrap px-sm py-sm";

function Status({ row, people }: { row: ActivityRow; people: boolean }) {
  // Rupert sees a bounce in red; the client sees it calmly, like any other status: it happens, and it's handled.
  const style = row.alert && people
    ? {
        backgroundColor: "#fdecea",
        color: "#a1281b",
        border: "1px solid #f2c1bb",
      }
    : row.status === "Sent" || row.alert
      ? {
          backgroundColor: "#f3f3ee",
          color: "#4a5568",
          border: "1px solid #e4e4de",
        }
      : {
          backgroundColor: "#eaf4ee",
          color: "#0e5e4f",
          border: "1px solid #a8d2c6",
        };
  return (
    <span className="rounded-full px-sm py-[2px] text-[12px]" style={style}>
      {row.status}
    </span>
  );
}

function Rows({
  rows,
  people,
  timeZone,
}: {
  rows: ActivityRow[];
  people: boolean;
  timeZone: string;
}) {
  return (
    <>
      {rows.map((row) => (
        <tr key={row.key} className="border-t border-border align-middle">
          <td className={`${cell} pl-0 text-heading`}>
            {people && row.person ? (
              <>
                {row.person}
                <span className="text-muted">
                  {row.title ? `, ${row.title}` : ""} · {row.fund}
                </span>
              </>
            ) : (
              row.fund || "Unknown fund"
            )}
          </td>
          <td className={`${cell} text-secondary`}>{row.tier}</td>
          <td className={`${cell} text-secondary`}>
            {row.steps.map((s) => STEP[s] ?? `Email ${s}`).join(", ")}
          </td>
          <td className={`${cell} text-secondary`}>{when(row.at, timeZone)}</td>
          <td className={cell}>
            <Status row={row} people={people} />
          </td>
          <td
            className={`${cell} pr-0 ${row.alert && people ? "text-error" : "text-secondary"}`}
          >
            {row.comment || <span className="text-muted">—</span>}
          </td>
        </tr>
      ))}
    </>
  );
}

function ActivityTable({
  id,
  title,
  rows,
  people,
  timeZone,
  empty,
  note,
}: {
  id: string;
  title: string;
  rows: ActivityRow[];
  people: boolean;
  timeZone: string;
  empty: string;
  note?: string;
}) {
  const funds = new Set(rows.map((r) => r.fund)).size;
  const flagged = rows.filter((r) => r.alert).length;
  const meta =
    rows.length === 0
      ? "None yet"
      : [
          `${rows.length} investor${rows.length === 1 ? "" : "s"} at ${funds} fund${funds === 1 ? "" : "s"}`,
          flagged ? (people ? `${flagged} bounced` : `${flagged} bounced and handled`) : "",
          `latest ${when(rows[0].at, timeZone)}`,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <details
      id={id}
      className="group/panel mt-md scroll-mt-lg rounded-card border border-border bg-surface"
    >
      <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-md px-lg py-sm transition-colors duration-hover hover:bg-[#f7f7f2] [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-sm">
          <span className="text-h4 text-heading">{title}</span>
          <span
            className={`truncate text-body-sm ${flagged && people ? "text-error" : "text-muted"}`}
          >
            {meta}
          </span>
        </span>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface">
          <ChevronDown className="h-4 w-4 transition-transform duration-hover group-open/panel:rotate-180" />
        </span>
      </summary>
      <div className="border-t border-border px-lg pb-lg pt-sm">
        <p className="text-body-sm text-muted">Newest first · times Eastern</p>
        {rows.length === 0 ? (
          <p className="mt-sm text-body-sm text-muted">{empty}</p>
        ) : (
          // One line per investor; past about 12 rows the table scrolls inside its card, header pinned.
          <div className="mt-sm max-h-[520px] overflow-auto">
            <table className="w-full border-collapse text-body-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="text-left text-label uppercase tracking-label text-muted">
                  <th className={`${cell} pl-0 font-medium`}>Name</th>
                  <th className={`${cell} font-medium`}>Group</th>
                  <th className={`${cell} font-medium`}>Emails</th>
                  <th className={`${cell} font-medium`}>Date and Time</th>
                  <th className={`${cell} font-medium`}>Status</th>
                  <th className={`${cell} pr-0 font-medium`}>Comments</th>
                </tr>
              </thead>
              <tbody>
                <Rows rows={rows} people={people} timeZone={timeZone} />
              </tbody>
            </table>
          </div>
        )}
        {note ? (
          <p className="mt-sm max-w-prose text-body-sm text-muted">{note}</p>
        ) : null}
      </div>
    </details>
  );
}

export function FundActivity({
  activity,
  people,
  timeZone = "America/Detroit",
}: {
  activity: Activity;
  people: boolean;
  timeZone?: string;
}) {
  return (
    <div className="mt-lg">
      <OpenHashPanels />
      <ActivityTable
        id="who-we-sent-to"
        title="Who We Sent To"
        rows={activity.sent}
        people={people}
        timeZone={timeZone}
        empty="Nothing sent in this period yet."
        note={
          people
            ? "A bounce: Hunter's lookup for a new address first (first in the next batch). Otherwise the next contact at the fund is Swapped in, checked at once, and sent today when the day has room, else first in the next morning's batch."
            : "Every address passes our Web & Hunter Check before it's sent. A few still bounce, which is normal for investor email. When one does, we find a corrected address or Swap in another partner at the same fund, so your campaign stays on plan."
        }
      />
      <ActivityTable
        id="who-got-it"
        title="Who Got It"
        rows={activity.delivered}
        people={people}
        timeZone={timeZone}
        empty="Nothing delivered in this period yet."
      />
      <ActivityTable
        id="who-opened"
        title="Who Opened"
        rows={activity.opened}
        people={people}
        timeZone={timeZone}
        empty="No opens in this period yet."
        note="An open is a signal, not a reply: some email apps block opens, and Apple Mail can open every email on its own. Several opens, or an open of the follow-up, is the stronger sign."
      />
      <ActivityTable
        id="who-replied"
        title="Who Replied"
        rows={activity.replied}
        people={people}
        timeZone={timeZone}
        empty="No replies in this period yet."
      />
      <ActivityTable
        id="who-booked"
        title="Who Booked"
        rows={activity.booked}
        people={people}
        timeZone={timeZone}
        empty="No meetings booked in this period yet."
      />
    </div>
  );
}
