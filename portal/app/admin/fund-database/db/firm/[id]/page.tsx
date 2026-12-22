import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { fdbRead } from "@/lib/fdb/read-server";
import { errorText } from "@/lib/fdb/server";
import { TABS as TAB_DEFS, columnName } from "@/lib/fdb/tabs";
import { createServiceClient } from "@/lib/supabase/admin";
import { AiFill } from "@/app/admin/fund-database/db/ai-fill";
import { EditFirmFields, LinkInvestor, MergeFirm } from "@/app/admin/fund-database/db/firm-actions-ui";
import { CompanyLink, DbNav, FirmLink, Investors, Section, card, money, n, roundDate, td, th } from "@/app/admin/fund-database/db/ui";

// One firm on one page: every field, contacts, deals with every co-investor,
// siblings (similar firms), pending changes and history.
export const dynamic = "force-dynamic";
// Fill with AI runs in server actions on this page (up to two and a half minutes).
export const maxDuration = 300;

const FIRM_DEF = TAB_DEFS.find((tab) => tab.name === "Firms")!;
const CONTACT_COLUMNS: [string, string][] = [
  ["Title", "title"],
  ["Work Email", "work_email"],
  ["Work Phone", "work_phone"],
  ["Office", "city"],
  ["LinkedIn", "contact_linkedin"],
  ["Email Check", "email_check"],
  ["Status", "contact_status"],
];

export default async function FirmPage({ params }: { params: { id: string } }) {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return <p className="text-body-sm text-error">Service role key is not configured.</p>;
  const id = decodeURIComponent(params.id);
  let data;
  try {
    data = await fdbRead(createServiceClient()).firm(id);
  } catch (err) {
    return <p className="text-body-sm text-error">{errorText(err)}</p>;
  }
  if (!data) notFound();
  const firm = data.firm;
  const text = (column: string) => (firm[column] == null ? null : String(firm[column]));
  const groups: [string, string[]][] = [
    ["Profile", ["Firm Name", "Website", "Website Domain", "Type of Firm", "Region", "Year Founded", "HQ City", "HQ Country", "LinkedIn", "X / Twitter", "Headcount", "Business Model"]],
    ["Investing", ["Stage", "Financing", "Industry (self-declared)", "Vertical (self-declared)", "Geography", "Cheque Min (GBP)", "Cheque Max (GBP)", "Leads Rounds", "Avg Deals per Year", "Last Fund Size", "Last Fund Announced", "Portfolio Sectors", "Notable Co-investors", "Similar Firms", "Fund Description"]],
    ["Mandate Match (founders or businesses it backs whatever the industry)", ["Mandate", "Mandate Strength", "Mandate Sectors"]],
    ["Derived From Deals and Contacts (recomputed at publish)", FIRM_DEF.derived as string[]],
    ["Checks and Status", ["Activity Status", "Website Check", "Website Checked On", "Status Note", "Notes", "FundFinder Profile", "FundFinder Validated"]],
    ["Lineage", ["FirmID", "Source", "Changed In", "Firm Match", "Deals (v11.1 text)"]],
  ];

  return (
    <>
      <PageHeader
        title={String(firm.firm_name)}
        description={[text("firm_id"), text("type_of_firm"), [text("hq_city"), text("hq_country")].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}
        actions={
          <Link prefetch={false} href="/admin/fund-database/db?tab=firms" className="rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary hover:text-heading">
            ← Firms
          </Link>
        }
      />
      <DbNav active={null} />
      {text("status_note") ? <p className="mb-md text-body-sm text-warning">{text("status_note")}</p> : null}
      {data.staged.length ? (
        <p className="mb-md text-body-sm text-secondary">
          {n(data.staged.length)} staged change{data.staged.length === 1 ? "" : "s"} for this firm, applied at the next{" "}
          <Link className="underline" href="/admin/fund-database/db?tab=staged">
            Publish
          </Link>
          : {data.staged.map((entry) => entry.batch).join(" · ")}
        </p>
      ) : null}
      {data.conflicts.length ? (
        <p className="mb-md text-body-sm text-warning">
          {n(data.conflicts.length)} value{data.conflicts.length === 1 ? "" : "s"} waiting in{" "}
          <Link className="underline" href="/admin/fund-database/db?tab=review">
            Review
          </Link>
          .
        </p>
      ) : null}

      <div className="grid gap-lg lg:grid-cols-2">
        {groups.map(([title, headers]) => (
          <div key={title} className={`${card} p-md`}>
            <h2 className="mb-sm text-body-sm font-medium text-heading">{title}</h2>
            <dl className="space-y-xs text-body-sm">
              {headers.map((header) => {
                const value = text(columnName(header));
                return (
                  <div key={header} className="grid grid-cols-[11rem_1fr] gap-sm">
                    <dt className="text-muted">{header}</dt>
                    <dd className={`break-words ${value ? "text-secondary" : "text-muted"}`}>
                      {value && /^https?:\/\//.test(value) ? (
                        <a className="underline" href={value} target="_blank" rel="noreferrer noopener">
                          {value}
                        </a>
                      ) : (
                        (value ?? "–")
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
        <div className={`${card} p-md`}>
          <h2 className="mb-sm text-body-sm font-medium text-heading">Edit</h2>
          <EditFirmFields firmId={String(firm.firm_id)} firm={Object.fromEntries(Object.entries(firm).map(([key, value]) => [key, value == null ? null : String(value)]))} />
          <h2 className="mb-sm mt-lg text-body-sm font-medium text-heading">Fill Empty Fields With AI</h2>
          <AiFill kind="firm" keys={[String(firm.firm_id)]} compact />
          <h2 className="mb-sm mt-lg text-body-sm font-medium text-heading">Merge</h2>
          <MergeFirm firmId={String(firm.firm_id)} firmName={String(firm.firm_name)} />
        </div>
      </div>

      <Section title={`Contacts (${n(data.contacts.length)})`} note="Contacts with a status are not emailed.">
        {data.contacts.length ? (
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[820px] text-body-sm">
              <thead>
                <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                  <th className={th}>Person</th>
                  {CONTACT_COLUMNS.map(([label]) => (
                    <th key={label} className={th}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.contacts.map((contact) => (
                  <tr key={String(contact.contact_id)} className="border-b border-border last:border-b-0">
                    <td className={td}>
                      <span className="text-heading">{[contact.first_name, contact.last_name].filter(Boolean).join(" ") || "(no name)"}</span>
                      <span className="block text-label text-muted">
                        {String(contact.contact_id)}
                        {contact.principal_contact === "Yes" ? " · principal" : ""}
                        {contact.is_partner === "Yes" ? " · partner" : ""}
                      </span>
                    </td>
                    {CONTACT_COLUMNS.map(([label, column]) => (
                      <td key={label} className={`${td} ${column === "contact_status" && contact[column] ? "text-warning" : "text-secondary"}`}>
                        {contact[column] == null ? "" : String(contact[column])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-body-sm text-muted">No contacts. This firm can&apos;t be emailed until one is added.</p>
        )}
      </Section>

      <Section title={`Deals (${n(data.rounds.length)})`} note="Every round this firm is in, with every other investor recorded in the same round.">
        {data.rounds.length ? (
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[820px] text-body-sm">
              <thead>
                <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                  <th className={th}>Company</th>
                  <th className={th}>Round</th>
                  <th className={th}>Date</th>
                  <th className={`${th} text-right`}>Amount</th>
                  <th className={th}>Role</th>
                  <th className={th}>Co-Investors</th>
                </tr>
              </thead>
              <tbody>
                {data.rounds.map((round) => (
                  <tr key={round.id} className="border-b border-border last:border-b-0">
                    <td className={td}>
                      <CompanyLink id={round.companyId} name={round.company} />
                    </td>
                    <td className={`${td} text-secondary`}>{round.type}</td>
                    <td className={`${td} whitespace-nowrap text-secondary`}>{roundDate(round.date, round.precision)}</td>
                    <td className={`${td} whitespace-nowrap text-right font-mono`}>{money(round.amount, round.currency)}</td>
                    <td className={`${td} text-secondary`}>{round.lead ? "Lead" : round.followOn ? "Follow-on" : "Participant"}</td>
                    <td className={td}>
                      <Investors list={round.investors} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-body-sm text-muted">No deals recorded.</p>
        )}
      </Section>

      <Section title={`Siblings (${n(data.lookalikes.length)})`} note="Similar firms (Firm Similarity): score = 0.5 × thematic + 0.3 × network + 0.2 × profile. Directional: these are this firm's top 20.">
        {data.lookalikes.length ? (
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[640px] text-body-sm">
              <thead>
                <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                  <th className={th}>Firm</th>
                  <th className={`${th} text-right`}>Score</th>
                  <th className={`${th} text-right`}>Thematic</th>
                  <th className={`${th} text-right`}>Network</th>
                  <th className={`${th} text-right`}>Profile</th>
                </tr>
              </thead>
              <tbody>
                {data.lookalikes.map((like) => (
                  <tr key={like.firmId} className="border-b border-border last:border-b-0">
                    <td className={td}>
                      <FirmLink id={like.firmId} name={like.name} />
                    </td>
                    <td className={`${td} text-right font-mono`}>{like.score}</td>
                    <td className={`${td} text-right font-mono text-secondary`}>{like.thematic}</td>
                    <td className={`${td} text-right font-mono text-secondary`}>{like.network}</td>
                    <td className={`${td} text-right font-mono text-secondary`}>{like.profile}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-body-sm text-muted">No siblings computed.</p>
        )}
        {data.lookalikeOf.length ? (
          <p className="mt-sm text-body-sm text-muted">
            Also a sibling of:{" "}
            {data.lookalikeOf.map((like, index) => (
              <span key={like.firmId}>
                {index ? ", " : ""}
                <FirmLink id={like.firmId} name={like.name} /> ({like.score})
              </span>
            ))}
          </p>
        ) : null}
      </Section>

      <Section title="Name-Only Investors to Link" note="Rounds of the same companies where an investor is recorded by name only. Link one to this firm if it is the same fund.">
        <LinkInvestor firmId={String(firm.firm_id)} firmName={String(firm.firm_name)} />
      </Section>

      {data.history.length ? (
        <Section title="History">
          <ul className="space-y-xs text-body-sm text-secondary">
            {data.history.map((entry) => (
              <li key={String(entry.id)}>
                <span className="text-muted">{String(entry.at).slice(0, 10)} · v{String(entry.version ?? "–")} · </span>
                {String(entry.action)}
                {entry.column_name ? ` ${String(entry.column_name)}: “${entry.old_value ?? ""}” → “${entry.new_value ?? ""}”` : ""}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
