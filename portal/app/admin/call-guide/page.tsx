import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { createServiceClient } from "@/lib/supabase/admin";
import { CALL_GUIDE_MIGRATION_MISSING } from "@/lib/call-guide/core";
import { listFormatters, pickerOptions } from "@/lib/call-guide/company";
import { prepStatusNow, staleReasons, storedPrep } from "@/lib/call-guide/prep";
import { loadCallPrep, loadCompany, loadPickerProspects } from "@/lib/call-guide/prep-server";
import { loadCallGuide } from "@/lib/call-guide/server";
import { STATUS_LABEL, dayIn, formatWhen } from "@/lib/prospects/core";
import { ADMIN_TIME_ZONE } from "@/lib/prospects/server";
import { CallGuideView } from "./call-guide-view";
import { CompanyPanel } from "./company-panel";
import { CompanyPicker } from "./company-picker";
import type { TalkingPointsView } from "./talking-points";

export const dynamic = "force-dynamic";
// Write Talking Points runs one AI call (up to 2 minutes) in a server action on this page.
export const maxDuration = 300;

const UUID = /^[0-9a-f-]{36}$/i;

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="max-w-prose rounded-card border border-border bg-surface p-lg text-body-sm text-secondary">{children}</p>;
}

/** The picker and, when a company is chosen, its panel. Never fails the page: a problem is shown in place. */
/** `guideVersion` comes from the page's own read of the guide: it is read once per request. */
async function companyParts(supabase: ReturnType<typeof createServiceClient>, chosen: string | null, guideVersion: Promise<number | null>) {
  const [list, company, prep, version] = await Promise.all([
    loadPickerProspects(supabase),
    chosen ? loadCompany(supabase, chosen) : Promise.resolve(null),
    chosen ? loadCallPrep(supabase, chosen) : Promise.resolve(null),
    guideVersion,
  ]);
  const nowMs = Date.now();
  const options = list.ok ? pickerOptions(list.rows, { nowMs, today: dayIn(ADMIN_TIME_ZONE, nowMs), ...listFormatters(ADMIN_TIME_ZONE) }) : [];

  let panel: React.ReactNode = null;
  let selectedLabel: string | null = null;
  if (chosen && company) {
    if (!company.ok) {
      panel = <Notice>{company.error === "Prospect not found." ? "That prospect is not in the database. Pick another company." : company.error}</Notice>;
    } else {
      const c = company.company;
      const p = c.prospect;
      selectedLabel = [p.name || p.email, p.company_name].filter(Boolean).join(" · ");
      let talking: TalkingPointsView;
      if (!prep || !prep.ok) {
        talking = { kind: "missing", message: prep && !prep.ok ? prep.error : "" };
      } else {
        const row = prep.row;
        const points = storedPrep(row?.points);
        talking = {
          kind: "ready",
          status: row ? prepStatusNow(row.status, row.started_at, nowMs) : "none",
          points,
          written: row?.written_at ? [formatWhen(row.written_at, null, ADMIN_TIME_ZONE), row.written_by ? `by ${row.written_by}` : ""].filter(Boolean).join(" ") : null,
          error: row?.status === "running" ? "it did not finish" : row?.error ?? null,
          stale: points && row ? staleReasons(row.inputs, { ...c.inputs, guideVersion: version }) : [],
        };
      }
      panel = (
        <CompanyPanel
          prospectId={p.id}
          title={p.name || p.email}
          subtitle={[p.company_name, STATUS_LABEL[p.status], p.archived_at ? "Archived" : null].filter(Boolean).join(" · ") || null}
          joinUrl={c.joinUrl}
          groups={c.groups}
          notKnown={c.notKnown}
          problems={c.problems}
          talking={talking}
        />
      );
    }
  }

  const picker = (
    <>
      <CompanyPicker options={options} selected={chosen} selectedLabel={selectedLabel} />
      {!list.ok ? <p className="-mt-md mb-lg text-body-sm text-warning">The company list could not be loaded: {list.error}</p> : null}
    </>
  );
  return { picker, panel };
}

export default async function CallGuidePage({ searchParams }: { searchParams?: { prospect?: string | string[] } }) {
  let body: React.ReactNode;

  if (!isServiceRoleConfigured()) {
    body = <Notice>The Call Guide needs the database connection, which is not configured here.</Notice>;
  } else {
    await requireAdmin();
    const supabase = createServiceClient();
    const raw = Array.isArray(searchParams?.prospect) ? searchParams?.prospect[0] : searchParams?.prospect;
    const chosen = raw && UUID.test(raw) ? raw : null;
    const guideRead = loadCallGuide(supabase);
    const [loaded, { picker, panel }] = await Promise.all([
      guideRead,
      companyParts(supabase, chosen, guideRead.then((g) => (g.ok ? g.value.version : null))),
    ]);
    const guideMissing = !loaded.ok ? loaded.error : !loaded.value.content ? CALL_GUIDE_MIGRATION_MISSING : null;
    if (guideMissing || !loaded.ok) {
      body = (
        <>
          {picker}
          <div className="grid gap-lg">
            <Notice>{guideMissing}</Notice>
            {panel ? <div className="max-w-prose">{panel}</div> : null}
          </div>
        </>
      );
    } else {
      const { content, version, updatedAt, versions } = loaded.value;
      const active = versions.find((entry) => entry.version === version) ?? versions[0] ?? null;
      body = (
        <>
          {picker}
          <CallGuideView
            content={content}
            version={version}
            changedOn={updatedAt ? formatDate(updatedAt) : null}
            changedBy={active?.createdBy ?? null}
            history={versions.map((entry) => ({
              version: entry.version,
              note: entry.note,
              by: entry.createdBy,
              on: entry.createdAt ? formatDate(entry.createdAt) : "",
            }))}
            aside={panel}
          />
        </>
      );
    }
  }

  return (
    <>
      <PageHeader
        title="Call Guide"
        description="The script for the 30-minute call: what to say, in what order, the questions to ask and the answers to common questions. Keep it open during the call. Edits apply at once, with no deploy."
      />
      {body}
    </>
  );
}
