import Link from "next/link";
import { ClientBadge } from "@/app/admin/client-badge";
import { AdminMaterialUpload } from "@/app/admin/clients/[id]/admin-material-upload";
import { MaterialFileList } from "@/app/admin/clients/[id]/company-materials-card";
import { BuildProfile } from "@/app/admin/clients/[id]/match-only/build-profile";
import { DetailsForm } from "@/app/admin/clients/[id]/match-only/details-form";
import { DedicatedPreview } from "@/app/admin/clients/[id]/match-only/dedicated-preview";
import { MandateBoxes } from "@/app/admin/clients/[id]/match-only/mandate-boxes";
import { RecordActions } from "@/app/admin/clients/[id]/match-only/record-actions";
import { ShareWithPartner, type SharedPerson } from "@/app/admin/clients/[id]/match-only/share-with-partner";
import { ProfileWorkspace } from "@/app/admin/clients/[id]/profile/profile-workspace";
import { ViewAsClientLink } from "@/components/eye-icon";
import { flowButton } from "@/components/flow/flow-layout";
import { PageHeader } from "@/components/page-header";
import { ViewerCommentItem } from "@/components/setup/viewer-comments";
import { isClaudeConfigured } from "@/lib/anthropic";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate, formatDateAtTime } from "@/lib/format";
import RME from "@/lib/match/engine/index.mjs";
import {
  DEDICATED_MIGRATION_MISSING,
  DEDICATED_SHARE_WARNING,
  dedicatedFunds,
  dedicatedOutdated,
  partnerDedicated,
  pushedRoster,
  readBoxes,
} from "@/lib/match/dedicated";
import { loadDedicated } from "@/lib/match/dedicated-server";
import { loadProfileState } from "@/lib/match/profile-server";
import { matchPath, type MatchAnswers } from "@/lib/match/shared";
import { filesSinceBuild, ownSkipText } from "@/lib/match-only";
import { unreadableFiles } from "@/lib/material-readability";
import { materialsView } from "@/lib/materials-server";
import { asInvestorList } from "@/lib/setup";
import { adminFileLinks } from "@/lib/setup-server";
import { createServiceClient } from "@/lib/supabase/admin";
import type { Client } from "@/lib/types";
import { listViewerComments } from "@/lib/viewer-comments-server";
import { listClientViewers, type ClientViewer } from "@/lib/viewers";

const primaryLink =
  "inline-flex min-h-[40px] items-center justify-center rounded-md bg-primary px-md py-sm text-body-sm text-white no-underline transition-colors duration-hover hover:bg-primary-hover";

function answer(answers: MatchAnswers, id: string) {
  const raw = answers[id];
  return (Array.isArray(raw) ? raw.join(", ") : (raw ?? "")).trim();
}

/** What the list shows: never the link itself, which is fetched when asked for. */
function sharedPerson(viewer: ClientViewer): SharedPerson {
  const { access } = viewer;
  const sent = viewer.welcomeSentAt ? `Email sent ${formatDate(viewer.welcomeSentAt)}` : "No email sent from here";
  return {
    id: viewer.id,
    name: `${viewer.firstName} ${viewer.lastName}`.trim(),
    email: viewer.email,
    hasPassword: access.status === "set",
    status:
      access.status === "set"
        ? `Set their password ${formatDate(access.usedAt)}`
        : access.status === "pending"
          ? `${sent} · Link valid until ${formatDate(access.expiresAt)}`
          : `${sent} · Link expired`,
  };
}

function Part({ number, title, children, action }: { number: number; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="border-t border-border first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-sm px-lg pb-sm pt-md">
        <h2 className="text-h4 text-heading">
          <span className="text-muted">{number}.</span> {title}
        </h2>
        {action}
      </div>
      {children}
    </div>
  );
}

/**
 * The admin page of a Matching Only client: upload the files, build the
 * profile, run the matching, see the portal. It replaces the step list of a
 * real client: there are no documents, no intake and no emails here.
 */
export async function MatchOnlyClient({ client }: { client: Client }) {
  const service = isServiceRoleConfigured() ? createServiceClient() : null;
  const rows = client.setup_steps ?? [];
  const { files } = materialsView(rows.find((row) => row.step === "materials"));
  const list = rows.find((row) => row.step === "investor_list");
  // The boxes are read here, not with the client: they say who the founders are, so they stay off every other page.
  const savedBoxes = async () => {
    if (!service) return null;
    const { data, error } = await service.from("clients").select("*").eq("id", client.id).maybeSingle();
    if (error || !data) return { boxes: [], missing: false, result: { ok: false as const, error: error?.message ?? "Client not found." } };
    const boxes = readBoxes(data);
    return { boxes, missing: !("mandate_boxes" in data), result: await loadDedicated(service, client.id, boxes) };
  };
  const [links, loaded, comments, viewers, mandates] = await Promise.all([
    service && files.length > 0 ? adminFileLinks(service, client.id, files) : ({} as Record<string, string>),
    service
      ? loadProfileState(service, client.id)
      : Promise.resolve({ ok: false as const, error: "Service role key is not configured." }),
    listViewerComments(client.id, "investor_list"),
    listClientViewers(client.id),
    savedBoxes(),
  ]);
  const profile = loaded.ok ? loaded.value : null;
  const website = client.company_website ?? "";
  const onPortal = (list?.version ?? 0) > 0;
  const facts = profile
    ? [
        { label: "Stage", value: answer(profile.answers, "stage") },
        { label: "Raising", value: answer(profile.answers, "raise_amount") },
        { label: "Sector", value: answer(profile.answers, "core_vertical") || answer(profile.answers, "core_industry") },
        { label: "Country", value: answer(profile.answers, "hq_country") },
      ]
    : [];
  const shown = asInvestorList(list?.published);
  const groupPublished = onPortal && Boolean(shown.dedicated);
  const boxes = mandates?.boxes ?? [];
  const mandateFirms = mandates?.result.ok ? mandates.result.value.firms : null;
  const dedicatedStale = dedicatedOutdated({
    published: onPortal && Boolean(shown.summaries),
    boxes,
    draft: list?.draft,
    shown: shown.dedicated,
    current: mandateFirms ? { group: partnerDedicated(dedicatedFunds(mandateFirms, boxes, pushedRoster(list?.draft, shown.summaries))) } : null,
  });
  const unreadable = unreadableFiles(files).map(ownSkipText);

  return (
    <>
      <p className="mb-md">
        <Link prefetch={false} href="/admin" className="text-body-sm text-primary no-underline hover:text-primary-hover">
          Clients
        </Link>
      </p>
      <PageHeader
        title={client.company_name}
        description={`${client.archived_at ? "Archived. " : ""}Added ${formatDate(client.created_at)}. Upload their files, build the profile, run the matching. Nothing is sent to them unless you share it.`}
        actions={<ClientBadge client={client} />}
      />

      <section aria-label="Matching Only" className="rounded-card border border-border bg-surface">
        <Part number={1} title="Files" action={<AdminMaterialUpload clientId={client.id} useThem="Build the profile to use" />}>
          <MaterialFileList clientId={client.id} files={files} links={links} empty="Upload their deck, data pack or anything else that describes the company." />
          {unreadable.length > 0 ? (
            <div className="border-t border-border px-lg py-sm text-body-sm text-warning">
              <p>Build Profile can&apos;t read {unreadable.length === 1 ? "this file" : "these files"}:</p>
              <ul className="mt-xs list-disc pl-lg">
                {unreadable.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </Part>

        <Part number={2} title="Company Profile">
          <div className="px-lg pb-md">
            {loaded.ok ? null : (
              <p role="alert" className="mb-sm text-body-sm text-error">
                {loaded.error}
              </p>
            )}
            <BuildProfile
              clientId={client.id}
              website={website}
              files={files.length}
              claudeReady={isClaudeConfigured()}
              built={Boolean(profile)}
              edited={Boolean(profile?.editedAt)}
              newFiles={filesSinceBuild(files, profile?.builtAt)}
            />
            {profile ? (
              <>
                <dl className="mt-md grid gap-md sm:grid-cols-2 lg:grid-cols-4">
                  {facts.map((fact) => (
                    <div key={fact.label} className="min-w-0">
                      <dt className="text-label uppercase tracking-label text-muted">{fact.label}</dt>
                      <dd className={`mt-xs text-body-sm ${fact.value ? "text-heading" : "text-muted"}`}>{fact.value || "Not set"}</dd>
                    </div>
                  ))}
                </dl>
                {profile.gaps.length > 0 ? (
                  <p className="mt-md text-body-sm text-warning">
                    Matching needs: {profile.gaps.map((gap) => gap.label).join(", ")}. Add it below.
                  </p>
                ) : null}
                <details className="mt-md" open={profile.gaps.length > 0}>
                  <summary className="cursor-pointer text-body-sm text-primary hover:text-primary-hover">See and edit the full profile</summary>
                  <div className="mt-md">
                    <ProfileWorkspace
                      key={profile.builtAt ?? "new"}
                      clientId={client.id}
                      initialState={profile}
                      canBuildFromIntake={false}
                      matchOnly
                      taxonomy={{
                        stages: [...RME.VC_LADDER, ...RME.PE_STAGES],
                        verticals: RME.VERTICALS,
                        industries: RME.INDUSTRIES,
                        countries: RME.COUNTRIES,
                      }}
                    />
                  </div>
                </details>
              </>
            ) : null}
          </div>
        </Part>

        <Part number={3} title="Dedicated Funds">
          <div className="px-lg pb-lg">
            <p className="mb-md text-body-sm text-muted">
              Funds that back a particular kind of founder or business, whatever the industry. They show as their own group in the published match.
            </p>
            {!mandates ? (
              <p className="text-body-sm text-error">Service role key is not configured.</p>
            ) : mandates.missing ? (
              <p role="alert" className="text-body-sm text-warning">{DEDICATED_MIGRATION_MISSING}</p>
            ) : (
              <>
                <MandateBoxes key={mandates.boxes.join("|")} clientId={client.id} saved={mandates.boxes} groupPublished={groupPublished} />
                <DedicatedPreview clientId={client.id} boxes={mandates.boxes} result={mandates.result} outdated={dedicatedStale} groupPublished={groupPublished} />
              </>
            )}
          </div>
        </Part>

        <Part number={4} title="Matching">
          <div className="px-lg pb-lg">
            <p className="text-body-sm text-muted">
              {!profile
                ? "Opens once the profile is built."
                : onPortal
                  ? `The matching is on this company's portal${list?.published_at ? ` (${formatDateAtTime(list.published_at)})` : ""}. Push to Client in Matching replaces it.`
                  : "Run the steps, finalize, then Push to Client: the matching then shows on this company's portal. No email is sent."}
            </p>
            <div className="mt-md flex flex-wrap gap-sm">
              {profile ? (
                <Link prefetch={false} href={matchPath(client.id)} className={primaryLink}>
                  Open Matching
                </Link>
              ) : (
                <button type="button" disabled className={`${primaryLink} opacity-40`}>
                  Open Matching
                </button>
              )}
              <ViewAsClientLink clientId={client.id} label={client.company_name} variant="button" />
              {profile ? (
                <Link prefetch={false} href={`/admin/clients/${client.id}/profile`} className={flowButton}>
                  Company Profile Page
                </Link>
              ) : null}
            </div>
          </div>
        </Part>

        <Part number={5} title="Share With Partner">
          <ShareWithPartner
            clientId={client.id}
            company={client.company_name}
            onPortal={onPortal}
            warning={boxes.length > 0 || groupPublished ? DEDICATED_SHARE_WARNING : null}
            people={viewers.ok ? viewers.viewers.map(sharedPerson) : []}
            loadError={viewers.ok ? null : viewers.error}
          />
        </Part>
      </section>

      {comments.length > 0 ? (
        <section className="mt-lg rounded-card border border-border bg-surface px-lg py-md">
          <h2 className="text-h4 text-heading">Comments on the Matching</h2>
          <ol className="mt-md space-y-md">
            {comments.map((comment) => (
              <ViewerCommentItem key={comment.id} comment={comment} />
            ))}
          </ol>
        </section>
      ) : null}

      <DetailsForm clientId={client.id} companyName={client.company_name} notes={client.admin_notes ?? ""} />

      <RecordActions clientId={client.id} archived={Boolean(client.archived_at)} />
    </>
  );
}
