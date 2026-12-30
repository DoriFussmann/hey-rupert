"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cutForMonths, ladderRows, type BuildSettings, type BuildSummary } from "@/lib/mx/planner";
import type { PlanSize } from "@/lib/mx/plan";
import { buildAction, previewBuildAction } from "./actions";
import { btn, primary, Note } from "./controls";

// Step 4's planner: the list is sized against the service before it is saved.
// The slider sets the similarity a lookalike needs; Recalculate runs the same
// build with that setting and saves nothing; Build the List saves it.

const th = "px-sm py-xs text-left text-label uppercase text-secondary";
const td = "px-sm py-xs align-top text-body-sm";
const n = (value: number) => value.toLocaleString("en-US");
const day = (iso: string | null) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "");
const cutText = (cut: number) => cut.toFixed(2);

function SizeLine({ label, size, strong }: { label: string; size: PlanSize; strong?: boolean }) {
  return (
    <tr className="border-t border-border">
      <td className={`${td} ${strong ? "font-medium text-heading" : "text-secondary"}`}>{label}</td>
      <td className={`${td} ${strong ? "font-medium text-heading" : ""}`}>{n(size.funds)}</td>
      <td className={td}>{n(size.emails)}</td>
      <td className={td}>{n(size.sendingDays)}</td>
      <td className={td}>{size.weeks}</td>
      <td className={`${td} ${strong ? "font-medium text-heading" : ""}`}>{size.months}</td>
      <td className={td}>{day(size.lastDay)}</td>
    </tr>
  );
}

/** The numbers of one build: how long the client is live, and where the funds came from. */
function Summary({ summary }: { summary: BuildSummary }) {
  const c = summary.counts;
  const ways: [string, number][] = [
    ["In a comparable's round", c.viaDeal ?? 0],
    ["Lookalikes", c.viaLookalike ?? 0],
    ["Co-investors", c.viaCoinvestor ?? 0],
    ["Mandate match", c.viaMandate ?? 0],
    ["Profile matches (Wave 4)", c.viaProfile ?? 0],
    ["Named by the client only", c.viaNamedOnly ?? 0],
  ];
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Plan</th><th className={th}>Funds</th><th className={th}>Emails</th><th className={th}>Sending Days</th><th className={th}>Weeks</th><th className={th}>Months</th><th className={th}>Last Email</th>
            </tr>
          </thead>
          <tbody>
            <SizeLine strong label="Every fund on the list (a contact found for each fund without one)" size={summary.size.all} />
            <SizeLine label="Only funds with a contact today" size={summary.size.contactsOnly} />
          </tbody>
        </table>
      </div>
      <p className="mt-xs text-body-sm text-muted">
        15 emails a day for the first 10 sending days, then 30. Monday to Friday. One follow-up a fund, 7 days after the first email. A month is 4.3 weeks. First email {day(summary.start)}.
      </p>
      <div className="mt-md grid gap-sm sm:grid-cols-3 lg:grid-cols-6">
        {ways.filter(([, count]) => count > 0).map(([label, count]) => (
          <div key={label} className="rounded-md border border-border p-sm">
            <div className="text-h3 text-heading">{n(count)}</div>
            <div className="text-label uppercase text-secondary">{label}</div>
          </div>
        ))}
        <div className="rounded-md border border-border p-sm">
          <div className="text-h3 text-heading">{n(summary.noContact)}</div>
          <div className="text-label uppercase text-secondary">Contact to find</div>
        </div>
      </div>
      <p className="mt-xs text-body-sm text-muted">Each fund is counted once, under the strongest reason it is on the list.</p>
    </div>
  );
}

export function Planner({ runId, built, saved, defaults, range }: { runId: string; built: boolean; saved: BuildSummary | null; defaults: BuildSettings; range: { min: number; max: number } }) {
  const router = useRouter();
  const start = saved?.settings ?? defaults;
  const [cut, setCut] = useState(start.lookalikeCut);
  const [profile, setProfile] = useState(start.profile);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<BuildSummary | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState<"recalculate" | "build" | null>(null);
  const [, startTransition] = useTransition();

  const shown = preview ?? saved;
  const sameAsShown = !!shown && shown.settings.lookalikeCut === cut && shown.settings.profile === profile;
  const rows = useMemo(() => (shown ? ladderRows(shown) : []), [shown]);
  const months = Number(target);
  const suggestion = shown && months > 0 ? cutForMonths(rows, months) : null;
  const settings = { lookalikeCut: cut, profile };

  const stopped = "The request stopped before it answered. Reload the page to see what was saved, then press again if needed.";
  const recalculate = async () => {
    setWorking("recalculate");
    setMsg(null);
    try {
      const r = await previewBuildAction(runId, settings);
      if (r.ok) setPreview(r.summary);
      else setMsg({ ok: false, text: r.error });
    } catch {
      setMsg({ ok: false, text: stopped });
    }
    setWorking(null);
  };
  const build = async () => {
    setWorking("build");
    setMsg(null);
    try {
      const r = await buildAction(runId, settings);
      setMsg(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
      if (r.ok) {
        setPreview(null);
        startTransition(() => router.refresh());
      }
    } catch {
      setMsg({ ok: false, text: stopped });
    }
    setWorking(null);
  };

  return (
    <div>
      <div className="rounded-card border border-border p-md">
        <h3 className="text-body font-medium text-heading">Size the List</h3>
        <p className="mt-xs max-w-prose text-body-sm text-secondary">
          A fund that invested in a comparable is always on the list. Its lookalikes come in when their similarity is at or above the setting below, however many there are. Lower it for a longer campaign, raise it for a tighter list.
        </p>
        <div className="mt-md flex flex-wrap items-end gap-lg">
          <label className="block w-full sm:w-80">
            <span className="text-label uppercase text-secondary">Lookalike similarity, at or above</span>
            <span className="ml-sm text-body font-medium text-heading">{cutText(cut)}</span>
            <input
              type="range"
              className="mt-xs block w-full"
              min={range.min}
              max={range.max}
              step={0.05}
              value={cut}
              onChange={(e) => setCut(Number(e.target.value))}
              aria-valuetext={`Similarity ${cutText(cut)} or more`}
            />
            <span className="flex justify-between text-body-sm text-muted"><span>{cutText(range.min)} · more funds</span><span>fewer, closer · {cutText(range.max)}</span></span>
          </label>
          <label className="flex items-center gap-xs text-body-sm text-heading">
            <input type="checkbox" checked={profile} onChange={(e) => setProfile(e.target.checked)} />
            Add profile matches as Wave 4
          </label>
        </div>
        <p className="mt-xs max-w-prose text-body-sm text-muted">
          A profile match is a fund whose stated stage, sector and geography fit the client, with no link to a comparable. Always sent last, after Waves 1 to 3.
        </p>
        <div className="mt-md flex flex-wrap items-center gap-sm">
          <button className={btn} disabled={working !== null} onClick={recalculate}>{working === "recalculate" ? "Calculating… up to a minute" : "Recalculate"}</button>
          <button className={primary} disabled={working !== null} onClick={build}>{working === "build" ? "Building… up to a minute" : built ? "Rebuild the List" : "Build the List"}</button>
          <span className="text-body-sm text-muted">Recalculate saves nothing. {built ? "Rebuild" : "Build"} saves the list and the plan with this setting{built ? "; removals and bring-backs are kept" : ""}.</span>
        </div>
        <Note msg={msg} />
      </div>

      {shown && (
        <div className="mt-lg">
          <h3 className="text-body font-medium text-heading">{preview ? "What This Setting Would Give" : "The Plan"}</h3>
          <p className="mt-xs text-body-sm text-secondary">
            Lookalikes at similarity {cutText(shown.settings.lookalikeCut)} or more{shown.settings.profile ? ", with profile matches" : ", without profile matches"}.
          </p>
          {preview && <p className="mt-xs text-body-sm text-warning" role="status">Not saved. Press {built ? "Rebuild" : "Build"} the List to keep it{sameAsShown ? "" : " (the slider has moved since: Recalculate again to see the new setting)"}.</p>}
          {!preview && !sameAsShown && <p className="mt-xs text-body-sm text-warning" role="status">The setting above differs from the saved list. Press Recalculate to see what it would give.</p>}
          <div className="mt-sm"><Summary summary={shown} /></div>

          <h3 className="mt-lg text-body font-medium text-heading">Other Settings</h3>
          <div className="overflow-x-auto">
            <table className="mt-sm w-full">
              <thead>
                <tr><th className={th}>Similarity</th><th className={th}>Lookalikes Before Filters</th><th className={th}>Funds on the List</th><th className={th}>Sending Days</th><th className={th}>Weeks</th><th className={th}>Months</th><th className={th} /></tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.cut} className={`border-t border-border ${suggestion?.cut === row.cut ? "bg-primary-tint" : ""}`}>
                    <td className={td}>{cutText(row.cut)} or more</td>
                    <td className={td}>{n(row.lookalikes)}</td>
                    <td className={td}>{row.built ? n(row.funds) : `about ${n(row.funds)}`}</td>
                    <td className={td}>{row.built ? n(row.size.sendingDays) : `about ${n(row.size.sendingDays)}`}</td>
                    <td className={td}>{row.size.weeks}</td>
                    <td className={td}>{row.size.months}</td>
                    <td className={td}>{row.built ? <span className="text-muted">shown above</span> : <button className="text-body-sm text-secondary underline" onClick={() => setCut(row.cut)}>set the slider here</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-xs max-w-prose text-body-sm text-muted">
            The row shown above is exact. The others are estimates from this list: a lower setting adds the lookalikes not on the list already, at the share that passed the stage and geography filters here; a higher one drops the funds that are on the list only as lookalikes below it. Co-investors that come or go with them are not counted. Recalculate gives the exact figure.
          </p>
          <label className="mt-md flex flex-wrap items-center gap-sm text-body-sm text-heading">
            How many months should the client be live?
            <input type="number" min={0.5} step={0.5} inputMode="decimal" className="w-24 rounded-md border border-border bg-surface px-sm py-xs" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Months the client should be live" />
            {months > 0 && suggestion && (
              <span className="text-secondary">
                Similarity {cutText(suggestion.cut)} or more reaches it ({suggestion.built ? "" : "about "}{suggestion.size.months} months).{" "}
                {suggestion.cut !== cut && <button className="underline" onClick={() => setCut(suggestion.cut)}>Set the slider there</button>}
              </span>
            )}
            {months > 0 && !suggestion && <span className="text-secondary">No setting sized here reaches {months} months{shown.settings.profile ? "" : "; adding profile matches would lengthen it"}. Try a lower similarity and Recalculate.</span>}
          </label>
        </div>
      )}
    </div>
  );
}
