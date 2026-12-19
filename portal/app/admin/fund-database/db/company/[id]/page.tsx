import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { fdbRead } from "@/lib/fdb/read-server";
import { errorText } from "@/lib/fdb/server";
import { TABS as TAB_DEFS, allHeaders, columnName } from "@/lib/fdb/tabs";
import { createServiceClient } from "@/lib/supabase/admin";
import { AiFill } from "@/app/admin/fund-database/db/ai-fill";
import { DbNav, Investors, Section, card, money, n, roundDate, td, th } from "@/app/admin/fund-database/db/ui";

// One company: its fields, every round with every investor, and the clients it
// is a comparable for.
export const dynamic = "force-dynamic";
// Fill with AI runs in server actions on this page (up to two and a half minutes).
export const maxDuration = 300;

const COMPANY_DEF = TAB_DEFS.find((tab) => tab.name === "Companies")!;

export default async function CompanyPage({ params }: { params: { id: string } }) {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return <p className="text-body-sm text-error">Service role key is not configured.</p>;
  let data;
  try {
    data = await fdbRead(createServiceClient()).company(decodeURIComponent(params.id));
  } catch (err) {
    return <p className="text-body-sm text-error">{errorText(err)}</p>;
  }
  if (!data) notFound();
  const company = data.company;
  return (
    <>
      <PageHeader
        title={String(company.company_name)}
        description={`${String(company.company_id)} · ${n(data.rounds.length)} round${data.rounds.length === 1 ? "" : "s"}`}
        actions={
          <Link prefetch={false} href="/admin/fund-database/db?tab=companies" className="rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary hover:text-heading">
            ← Companies
          </Link>
        }
      />
      <DbNav active={null} />
      <div className={`${card} p-md`}>
        <dl className="grid gap-x-lg gap-y-xs text-body-sm md:grid-cols-2">
          {allHeaders(COMPANY_DEF).map((header) => {
            const value = company[columnName(header)];
            const byAi = (["Sector", "Vertical", "Description", "Website Domain"].includes(header) && String(company.ai_filled ?? "").split(";").map((part) => part.trim()).includes(header));
            return (
              <div key={header} className="grid grid-cols-[10rem_1fr] gap-sm">
                <dt className="text-muted">{header}</dt>
                <dd className={value == null ? "text-muted" : "break-words text-secondary"}>
                  {value == null ? (header === "Status" ? "active (blank)" : "–") : String(value)}
                  {byAi ? <span className="ml-xs text-label text-muted">AI · check</span> : null}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
      <div className="mt-md">
        <AiFill kind="company" keys={[String(company.company_id)]} compact />
      </div>
      <Section title="Rounds" note="Every investor recorded in each round: leads first, then firms in the database, then name-only investors.">
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full min-w-[760px] text-body-sm">
            <thead>
              <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                <th className={th}>Round</th>
                <th className={th}>Date</th>
                <th className={`${th} text-right`}>Amount</th>
                <th className={th}>Investors</th>
              </tr>
            </thead>
            <tbody>
              {data.rounds.map((round) => (
                <tr key={round.id} className="border-b border-border last:border-b-0">
                  <td className={td}>
                    <span className="text-heading">{round.type}</span>
                    <span className="block text-label text-muted">{round.id}</span>
                  </td>
                  <td className={`${td} whitespace-nowrap text-secondary`}>{roundDate(round.date, round.precision)}</td>
                  <td className={`${td} whitespace-nowrap text-right font-mono`}>{money(round.amount, round.currency)}</td>
                  <td className={td}>
                    <Investors list={round.investors} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      {data.comparables.length ? (
        <Section title="Comparable For">
          <ul className="space-y-xs text-body-sm text-secondary">
            {data.comparables.map((entry) => (
              <li key={String(entry.client_id)}>
                <span className="text-heading">{String(entry.client)}</span> · {String(entry.tier)}
                {entry.exited ? ` · exited: ${String(entry.exited)}` : ""}
                {entry.why ? <span className="block text-muted">{String(entry.why)}</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
