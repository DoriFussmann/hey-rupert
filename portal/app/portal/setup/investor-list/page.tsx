import { DeskNote } from "@/components/desk/desk-note";
import Link from "next/link";
import { ResponseHistory } from "@/components/setup/response-history";
import { FeedbackReplies } from "@/components/setup/feedback-replies";
import { DedicatedFunds } from "@/components/setup/dedicated-funds";
import { ViewerComments } from "@/components/setup/viewer-comments";
import { InvestorListReview } from "@/app/portal/setup/investor-list/investor-list-review";
import { SummariesReview } from "@/app/portal/setup/investor-list/summaries-review";
import { DEFAULT_SIGNATURE } from "@/lib/email-templates";
import { loadEmailSettings } from "@/lib/email-settings";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { adminFirstName } from "@/lib/investor-list-email";
import { loadDealsDeck } from "@/lib/match/deals/server";
import { loadProfileState } from "@/lib/match/profile-server";
import { isMatchOnly } from "@/lib/match-only";
import { getPortalSetup } from "@/lib/portal-setup";
import { asInvestorList, fitTiersFor, investorListIntro, questionsOf } from "@/lib/setup";
import { createServiceClient } from "@/lib/supabase/admin";

function answer(value: string | string[] | undefined) {
  return Array.isArray(value) ? value.join(", ") : (value ?? "").trim();
}

export default async function InvestorListPage() {
  const { client, row, viewAs } = await getPortalSetup("investor_list");
  const visible = Boolean(row && row.version > 0);
  const list = asInvestorList(row?.published);
  const service = visible && isServiceRoleConfigured() ? createServiceClient() : null;
  const [settings, profile, deck] = service && client
    ? await Promise.all([
        loadEmailSettings(service),
        loadProfileState(service, client.id),
        // Shown under the summaries only: the older list view has no place for it.
        list.summaries ? loadDealsDeck(service, client.id) : null,
      ])
    : [null, null, null];
  const adminName = adminFirstName(settings?.signature || DEFAULT_SIGNATURE);
  const company = client?.company_name?.trim() || "Your company";
  const open = row?.status === "with_client";
  const answers = profile?.ok && profile.value ? profile.value.answers : {};
  const shownRows = list.rows.filter((entry) => !entry.hidden_duplicate);
  const knownCount = shownRows.filter((entry) => list.client_flags?.[entry.id]?.known && !list.client_flags?.[entry.id]?.excluded).length;
  const intro = visible
    ? investorListIntro({
        raise: answer(answers.raise_amount) || client?.raise_amount || "",
        stage: answer(answers.stage) || client?.raise_stage || "",
        sector: answer(answers.core_vertical) || answer(answers.core_industry),
        place:
          answers.hq_country === "United States"
            ? answer(answers.hq_state) || "the United States"
            : answer(answers.hq_country),
        funds: shownRows.length,
        tiers: fitTiersFor(list.tier_scheme).filter(({ tier }) =>
          shownRows.some((entry) => entry.tier === tier && !entry.broad),
        ).length,
      })
    : "";

  // Theirs to read: nothing to confirm, no emails to come.
  const matchOnly = isMatchOnly(client);

  return (
    <>
      <p className="mb-md">
        <Link prefetch={false}
          href={matchOnly ? "/portal" : "/portal/setup"}
          className="inline-flex min-h-[44px] items-center text-body text-primary underline"
        >
          {matchOnly ? "Portal Home" : "Setup"}
        </Link>
      </p>
      {row?.status === "confirmed" ? (
        <p className="mb-lg text-body text-heading" role="status">
          You confirmed {list.summaries ? "your investor matching" : "this list"}
          {row.response?.at ? ` on ${formatDate(row.response.at)}` : ""}.
        </p>
      ) : null}
      {row?.status === "confirmed" && knownCount > 0 ? (
        <p className="mb-lg text-body text-secondary">
          You marked {knownCount} fund{knownCount === 1 ? "" : "s"} as ones you know. They&apos;re left out of the emails:{" "}
          <Link prefetch={false} href="/portal/setup/warm-intros" className="text-primary underline">
            see Your warm intros
          </Link>
          .
        </p>
      ) : null}
      {row?.status === "changes_requested" ? (
        <p className="mb-lg text-body text-heading" role="status">
          Rupert has your note. He&apos;ll reply and send {list.summaries ? "it" : "this list"} back for you to confirm.
        </p>
      ) : null}
      {visible && row && list.summaries ? (
        <SummariesReview
          summaries={list.summaries}
          deck={deck}
          version={row.version}
          open={open}
          company={company}
          adminName={adminName}
          publishedAt={row.published_at}
          adminNote={list.admin_note}
          questions={questionsOf(row)}
          readOnly={viewAs}
          matchOnly={matchOnly}
        />
      ) : visible && row && !matchOnly ? (
        <InvestorListReview
          rows={list.rows}
          summary={list.summary}
          scheme={list.tier_scheme}
          perFirm={list.contacts_per_firm ?? 2}
          verification={list.verification}
          flags={list.client_flags}
          version={row.version}
          open={open}
          company={company}
          adminName={adminName}
          publishedAt={row.published_at}
          adminNote={list.admin_note}
          questions={questionsOf(row)}
          intro={intro}
          readOnly={viewAs}
        />
      ) : matchOnly ? (
        <header>
          <h1 className="text-h1 text-heading">Investor Matching</h1>
          <p className="mt-sm text-body text-secondary">
            The matching for {company} isn&apos;t ready yet. It will show here once it is.
          </p>
        </header>
      ) : (
        <header>
          <h1 className="text-h1 text-heading">Your Investor List</h1>
          <p className="mt-sm text-body text-secondary">
            Rupert is preparing your investor list. You&apos;ll get an email when it is ready to
            review.
          </p>
        </header>
      )}
      {visible && matchOnly && list.summaries && list.dedicated ? <DedicatedFunds funds={list.dedicated} /> : null}
      {visible && row && matchOnly && list.summaries ? <ViewerComments step="investor_list" /> : null}
      {visible && row && !matchOnly ? (
        <>
          <FeedbackReplies step="investor_list" />
          <ViewerComments step="investor_list" />
          <ResponseHistory history={row.history} currentVersion={row.version} />
        </>
      ) : null}
      {matchOnly ? null : <DeskNote step="investor_list" />}
    </>
  );
}
