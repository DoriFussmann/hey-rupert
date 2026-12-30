"use client";

import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import { dedicatedFindFunds, dedicatedResearchFund, stageUpdateFirm } from "@/app/admin/fund-database/db/actions";
import { FirmPicker, Outcome, type PickedFirm } from "@/app/admin/fund-database/db/pickers";
import { FirmLink, buttonClass, card, inputClass, n, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";
import { addFirmHref, filterFunds, summarize, type DedicatedFund, type MandateProposal, type StagedMandate } from "@/lib/fdb/dedicated";
import { MANDATE_LABELS, MANDATE_STRENGTHS } from "@/lib/fdb/mandates";

// Dedicated Funds (CEO, 29 Dec 2026): the funds with a Mandate, counted in
// total and per group, with a way to add a fund to a group, change a fund's
// groups from a list, and research (one fund, or more funds for a group).
// Everything here stages; Publish writes it.

type Outcomes = Parameters<typeof Outcome>[0]["result"];
type Candidate = Extract<Awaited<ReturnType<typeof dedicatedFindFunds>>, { ok: true }>["candidates"][number];
type Values = { mandates: string[]; strength: string; sectors: string };

const label = "flex flex-col gap-xs text-label uppercase tracking-label text-muted";
const pill = "rounded-full bg-primary/10 px-xs text-label text-primary";
const usd = (value: number) => `about $${value < 0.01 ? "0.01" : value.toFixed(2)}`;

/** Groups as ticks, strength and sector limit; stages one change for one firm. */
function MandateEditor({
  firmId,
  firmName,
  current,
  start,
  proposal,
  onClose,
}: {
  firmId: string;
  firmName: string;
  /** What the database holds: set for a fund already on the list (its change is an edit, logged). */
  current?: Values;
  start?: Partial<Values>;
  proposal?: MandateProposal | null;
  onClose?: () => void;
}) {
  const first: Values = { mandates: start?.mandates ?? current?.mandates ?? [], strength: start?.strength ?? current?.strength ?? "", sectors: start?.sectors ?? current?.sectors ?? "" };
  const [values, setValues] = useState<Values>(first);
  const [why, setWhy] = useState(proposal?.source ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Outcomes>(null);

  // What would be sent equals what is stored (an empty strength or sector limit is not sent: they can be changed, not cleared).
  const unchanged = current
    ? values.mandates.length === current.mandates.length &&
      values.mandates.every((item) => current.mandates.includes(item)) &&
      (values.strength === "" || values.strength === current.strength) &&
      (values.sectors.trim() === "" || values.sectors.trim() === current.sectors.trim())
    : false;

  async function stage() {
    setBusy(true);
    const ordered = MANDATE_LABELS.filter((item) => values.mandates.includes(item));
    const fields: Record<string, string> = { Mandate: ordered.join("; ") };
    if (values.strength) fields["Mandate Strength"] = values.strength;
    if (values.sectors.trim()) fields["Mandate Sectors"] = values.sectors.trim();
    // A fund already on the list: a person's edit replaces the value (logged). A fund new to the list: fill, so a different recorded mandate goes to Review.
    setResult(await stageUpdateFirm({ firmId, fields, source: why.trim() || "Dedicated Funds tab", asEdit: !!current, note: why.trim() || "Dedicated Funds tab" }));
    setBusy(false);
  }

  return (
    <div className="rounded-md border border-border bg-primary/5 p-md">
      <p className="mb-sm text-body-sm text-heading">
        {firmName} <span className="font-mono text-muted">{firmId}</span>
      </p>
      {proposal && current ? (
        <p className="mb-xs text-body-sm text-secondary">
          Recorded now: {current.mandates.join("; ")}
          {current.strength ? ` · ${current.strength}` : ""}
          {current.sectors ? ` · ${current.sectors}` : ""}. Staging replaces it with the ticks below, so untick nothing you want to keep.
        </p>
      ) : null}
      {proposal ? (
        <p className="mb-sm max-w-prose text-body-sm text-secondary">
          {proposal.mandates.length ? "Research proposes the values below." : "Research found no stated mandate."} {proposal.evidence}{" "}
          {proposal.source ? (
            <a className="underline" href={proposal.source} target="_blank" rel="noreferrer noopener">
              Source
            </a>
          ) : (
            <span className="text-warning">No source page given: check before staging.</span>
          )}
        </p>
      ) : null}
      <fieldset className="mb-sm">
        <legend className="mb-xs text-body-sm text-secondary">Dedicated To</legend>
        <div className="grid grid-cols-2 gap-x-md gap-y-xs sm:grid-cols-3">
          {MANDATE_LABELS.map((item) => (
            <label key={item} className="flex items-center gap-xs text-body-sm text-secondary">
              <input
                type="checkbox"
                checked={values.mandates.includes(item)}
                onChange={(event) => setValues((now) => ({ ...now, mandates: event.target.checked ? [...now.mandates, item] : now.mandates.filter((entry) => entry !== item) }))}
              />
              {item}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-end gap-md">
        <label className={label}>
          Strength
          <select className={`${inputClass} normal-case tracking-normal`} value={values.strength} onChange={(event) => setValues((now) => ({ ...now, strength: event.target.value }))}>
            <option value="">Not stated</option>
            {MANDATE_STRENGTHS.map((item) => (
              <option key={item} value={item}>
                {item === "Exclusive" ? "Exclusive (invests only in them)" : "Priority (a focus, also backs others)"}
              </option>
            ))}
          </select>
        </label>
        <label className={`${label} min-w-[14rem] flex-1`}>
          Sector limit (empty = any industry)
          <input className={`${inputClass} normal-case tracking-normal`} value={values.sectors} onChange={(event) => setValues((now) => ({ ...now, sectors: event.target.value }))} placeholder="Only when the fund states one" />
        </label>
        <label className={`${label} min-w-[14rem] flex-1`}>
          Source or reason (kept with the change)
          <input className={`${inputClass} normal-case tracking-normal`} value={why} onChange={(event) => setWhy(event.target.value)} placeholder="The page that says so" />
        </label>
      </div>
      <div className="mt-md flex flex-wrap items-center gap-sm">
        <button type="button" className={primaryClass} disabled={busy || !values.mandates.length || unchanged || !!result?.ok} onClick={() => void stage()}>
          {busy ? "Staging…" : "Stage"}
        </button>
        {onClose ? (
          <button type="button" className={buttonClass} onClick={onClose}>
            Close
          </button>
        ) : null}
        <span className="text-label text-muted">
          {!values.mandates.length
            ? "Tick at least one group. A mandate can be replaced but not removed here."
            : current && ((values.strength === "" && current.strength) || (values.sectors.trim() === "" && current.sectors))
              ? "Strength and sector limit can be changed but not cleared here; an emptied one stays as it is."
              : "Staged changes go into the database at the next Publish."}
        </span>
      </div>
      <Outcome result={result} />
    </div>
  );
}

export function DedicatedPanel({ funds, staged, initialGroup }: { funds: DedicatedFund[]; staged: StagedMandate[]; initialGroup: string }) {
  const [group, setGroup] = useState(MANDATE_LABELS.includes(initialGroup) ? initialGroup : "");
  const [strength, setStrength] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<{ id: string; proposal: MandateProposal | null; run: number } | null>(null);
  const [researching, setResearching] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [picked, setPicked] = useState<PickedFirm | null>(null);
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<{ group: string; candidates: Candidate[]; note: string } | null>(null);
  const [findError, setFindError] = useState<string | null>(null);
  const [tagging, setTagging] = useState<string | null>(null);

  const summary = useMemo(() => summarize(funds), [funds]);
  const shown = useMemo(() => filterFunds(funds, { group, strength, query }), [funds, group, strength, query]);
  const onList = new Set(funds.map((fund) => fund.id));

  async function research(fund: DedicatedFund) {
    setResearching(fund.id);
    setNote(null);
    const result = await dedicatedResearchFund(fund.id);
    setResearching(null);
    if (!result.ok) return setNote({ id: fund.id, text: result.error });
    // A new run is a new editor: its ticks and source start from this proposal, not the last one.
    setOpen((now) => ({ id: fund.id, proposal: result.proposal, run: (now?.run ?? 0) + 1 }));
    setNote({ id: fund.id, text: `${result.meta.searched ? "Looked up on the web" : "No web search ran: this is the model's memory only"} · ${usd(result.meta.usd)}` });
  }

  async function findMore() {
    if (!group) return;
    setFinding(true);
    setFindError(null);
    setTagging(null);
    const known = [...funds.filter((fund) => fund.mandates.includes(group)).map((fund) => fund.name), ...staged.filter((entry) => entry.mandates.includes(group)).map((entry) => entry.name)];
    const result = await dedicatedFindFunds({ label: group, known });
    setFinding(false);
    if (!result.ok) return setFindError(result.error);
    setFound({ group, candidates: result.candidates, note: `${result.meta.searched ? "Looked up on the web" : "No web search ran: these are the model's memory only, check each one"} · ${usd(result.meta.usd)}` });
  }

  return (
    <>
      <p className="mb-md max-w-prose text-body-sm text-muted">
        Funds that back a particular kind of founder or business whatever the industry (Firms › Mandate). The new matching engine and the Dedicated Funds group on a client&apos;s match read this list.
        A fund with no mandate recorded is unknown, not &quot;has none&quot;.
      </p>

      <div className="mb-md grid grid-cols-2 gap-sm sm:grid-cols-4">
        {(
          [
            ["Dedicated funds", summary.total],
            ["Exclusive", summary.exclusive],
            ["Priority", summary.priority],
            ["Strength not stated", summary.notStated],
          ] as const
        ).map(([name, value]) => (
          <div key={name} className={`${card} p-md`}>
            <p className="text-h3 text-heading">{n(value)}</p>
            <p className="text-label uppercase tracking-label text-muted">{name}</p>
          </div>
        ))}
      </div>

      <div className={`${card} mb-md p-md`}>
        <p className="mb-sm text-label uppercase tracking-label text-muted">By group (a fund counts in every group it is dedicated to)</p>
        <div className="flex flex-wrap gap-xs">
          <button type="button" className={group === "" ? primaryClass : buttonClass} onClick={() => setGroup("")}>
            All · {n(summary.total)}
          </button>
          {summary.groups.map((entry) => (
            <button
              key={entry.label}
              type="button"
              className={group === entry.label ? primaryClass : buttonClass}
              title={`${entry.exclusive} exclusive · ${entry.priority} priority`}
              onClick={() => {
                setGroup(entry.label);
                setFound(null);
              }}
            >
              {entry.label} · {n(entry.total)}
            </button>
          ))}
        </div>
        {summary.inactive ? <p className="mt-sm text-label text-muted">{n(summary.inactive)} marked inactive are counted here; matching leaves them out.</p> : null}
      </div>

      {staged.length ? (
        <details className={`${card} mb-md p-md`}>
          <summary className="cursor-pointer text-body-sm text-heading">
            {n(staged.length)} mandate {staged.length === 1 ? "change is" : "changes are"} staged and wait for Publish (not counted above)
          </summary>
          <ul className="mt-sm space-y-xs text-body-sm text-secondary">
            {staged.map((entry, index) => (
              <li key={`${entry.firmId ?? entry.name}-${index}`}>
                {entry.firmId ? <FirmLink id={entry.firmId} name={entry.name} /> : entry.name}: {entry.mandates.join("; ")}
                {entry.strength ? ` · ${entry.strength}` : ""}
              </li>
            ))}
          </ul>
          <Link prefetch={false} className="mt-sm inline-block text-body-sm underline" href="/admin/fund-database/db?tab=staged">
            Staged &amp; Publish
          </Link>
        </details>
      ) : null}

      <details className={`${card} mb-md p-md`}>
        <summary className="cursor-pointer text-body-sm text-heading">Add a fund{group ? ` to ${group}` : " to a group"}</summary>
        <div className="mt-md space-y-md">
          <div className="max-w-xl">
            <p className="mb-xs text-body-sm text-secondary">A fund already in the database</p>
            <FirmPicker value={picked} onChange={setPicked} />
          </div>
          {picked ? (
            onList.has(picked.id) ? (
              <p className="text-body-sm text-secondary">{picked.name} is already on the list: use Edit on its row below.</p>
            ) : (
              <MandateEditor key={`${picked.id}-${group}`} firmId={picked.id} firmName={picked.name} start={{ mandates: group ? [group] : [] }} />
            )
          ) : null}
          <p className="text-body-sm text-secondary">
            Not in the database?{" "}
            <Link prefetch={false} className="underline" href={addFirmHref({ mandates: group ? [group] : [] })}>
              Add a Firm
            </Link>{" "}
            (the group is filled in for you).
          </p>
        </div>
      </details>

      <div className={`${card} mb-md p-md`}>
        <div className="flex flex-wrap items-center gap-sm">
          <button type="button" className={buttonClass} disabled={!group || finding} onClick={() => void findMore()}>
            {finding ? "Looking… (up to four minutes)" : group ? `Find More Funds for ${group}` : "Find More Funds"}
          </button>
          <span className="text-label text-muted">
            {group ? "Researches the web for funds dedicated to this group that are not on the list. Nothing is added until you add it." : "Pick a group above first."}
          </span>
        </div>
        {findError ? <p className="mt-sm text-body-sm text-error">{findError}</p> : null}
        {found ? (
          <div className="mt-md">
            <p className="mb-sm text-label text-muted">
              {found.candidates.length} found for {found.group} · {found.note}
            </p>
            <ul className="space-y-sm">
              {found.candidates.map((candidate) => (
                <li key={candidate.name} className="rounded-md border border-border p-sm text-body-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-sm">
                    <span>
                      <span className="text-heading">{candidate.name}</span>{" "}
                      <span className="text-muted">
                        {[candidate.website, candidate.hq, candidate.strength, candidate.mandates.filter((item) => item !== found.group).join("; ")].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {candidate.inDb ? (
                      onList.has(candidate.inDb.id) ? (
                        <span className="text-muted">
                          On the list as <FirmLink id={candidate.inDb.id} name={candidate.inDb.name} />: use Edit on its row
                        </span>
                      ) : (
                        <span className="flex items-center gap-sm">
                          <span className="text-muted">
                            In the database as <FirmLink id={candidate.inDb.id} name={candidate.inDb.name} /> (by {candidate.inDb.matchedBy}
                            {candidate.inDb.staged ? ", staged" : ""})
                          </span>
                          <button type="button" className={buttonClass} onClick={() => setTagging(tagging === candidate.name ? null : candidate.name)}>
                            Add to the Group
                          </button>
                          {candidate.inDb.matchedBy.includes("check by hand") ? (
                            <Link prefetch={false} className={buttonClass} target="_blank" href={addFirmHref({ ...candidate, source: candidate.source })} title="Matched by name only: if it is a different fund, add it as a new firm">
                              Different Fund: Add a Firm
                            </Link>
                          ) : null}
                        </span>
                      )
                    ) : (
                      <span className="flex items-center gap-sm">
                        <span className="text-muted">Not in the database</span>
                        <Link prefetch={false} className={buttonClass} target="_blank" href={addFirmHref({ ...candidate, source: candidate.source })}>
                          Add a Firm
                        </Link>
                      </span>
                    )}
                  </div>
                  <p className="mt-xs text-secondary">
                    {candidate.evidence}{" "}
                    {candidate.source ? (
                      <a className="underline" href={candidate.source} target="_blank" rel="noreferrer noopener">
                        Source
                      </a>
                    ) : (
                      <span className="text-warning">No source page given.</span>
                    )}
                  </p>
                  {tagging === candidate.name && candidate.inDb ? (
                    <div className="mt-sm">
                      <MandateEditor
                        firmId={candidate.inDb.id}
                        firmName={candidate.inDb.name}
                        start={{ mandates: candidate.mandates, strength: candidate.strength ?? "", sectors: candidate.sectors }}
                        proposal={candidate}
                        onClose={() => setTagging(null)}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div className={`${card} mb-md flex flex-wrap items-end gap-md p-md`}>
        <label className={`${label} min-w-[16rem] flex-1`}>
          Firm name, website or FirmID
          <input className={`${inputClass} normal-case tracking-normal`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Firm name" />
        </label>
        <label className={label}>
          Group
          <select
            className={`${inputClass} normal-case tracking-normal`}
            value={group}
            onChange={(event) => {
              setGroup(event.target.value);
              setFound(null);
            }}
          >
            <option value="">All</option>
            {MANDATE_LABELS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Strength
          <select className={`${inputClass} normal-case tracking-normal`} value={strength} onChange={(event) => setStrength(event.target.value)}>
            <option value="">Any</option>
            {[...MANDATE_STRENGTHS, "Not stated"].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={`${card} overflow-x-auto`}>
        <table className="w-full min-w-[820px] text-body-sm">
          <thead>
            <tr className="border-b border-border text-label uppercase tracking-label text-muted">
              <th className={th}>Fund</th>
              <th className={th}>Dedicated To</th>
              <th className={th}>Strength</th>
              <th className={th}>Sector Limit</th>
              <th className={th}>HQ</th>
              <th className={th}>Stage</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>
            {shown.map((fund) => (
              <Fragment key={fund.id}>
                <tr className="border-b border-border last:border-0">
                  <td className={td}>
                    <FirmLink id={fund.id} name={fund.name} />
                    {fund.inactive ? <span className="ml-xs text-label text-muted">inactive</span> : null}
                    <div className="text-label text-muted">{fund.domain ?? fund.id}</div>
                  </td>
                  <td className={td}>
                    <span className="flex flex-wrap gap-xs">
                      {fund.mandates.map((item) => (
                        <span key={item} className={item === group ? pill : "text-secondary"}>
                          {item}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className={td}>{fund.strength ?? <span className="text-muted">Not stated</span>}</td>
                  <td className={td}>{fund.sectors || <span className="text-muted">Any industry</span>}</td>
                  <td className={td}>{fund.hq}</td>
                  <td className={td}>{fund.stage}</td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    <button type="button" className={buttonClass} onClick={() => setOpen(open?.id === fund.id ? null : { id: fund.id, proposal: null, run: 0 })}>
                      Edit
                    </button>{" "}
                    <button type="button" className={buttonClass} disabled={researching !== null} onClick={() => void research(fund)}>
                      {researching === fund.id ? "Researching…" : "Research"}
                    </button>
                  </td>
                </tr>
                {note?.id === fund.id || open?.id === fund.id ? (
                  <tr className="border-b border-border last:border-0">
                    <td className={td} colSpan={7}>
                      {/* On a phone the table scrolls sideways; the editor stays in view at the screen's width. */}
                      <div className="sticky left-0 w-[calc(100vw-6rem)] max-w-full">
                      {note?.id === fund.id ? <p className="mb-sm text-label text-muted">{note.text}</p> : null}
                      {open?.id === fund.id ? (
                        <MandateEditor
                          key={`${fund.id}-${open.run}`}
                          firmId={fund.id}
                          firmName={fund.name}
                          current={{ mandates: fund.mandates, strength: fund.strength ?? "", sectors: fund.sectors }}
                          start={
                            open.proposal?.mandates.length
                              ? { mandates: open.proposal.mandates, strength: open.proposal.strength ?? fund.strength ?? "", sectors: open.proposal.sectors || fund.sectors }
                              : undefined
                          }
                          proposal={open.proposal}
                          onClose={() => setOpen(null)}
                        />
                      ) : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
            {!shown.length ? (
              <tr>
                <td className={`${td} text-muted`} colSpan={7}>
                  {funds.length ? "No dedicated fund matches these filters." : "No fund has a mandate yet. Add one above, or publish the staged ones."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className="mt-md text-body-sm text-muted">
        {n(shown.length)} of {n(funds.length)} shown · Exclusive first, then Priority. Research costs a few cents a click (web search); it proposes, you check and stage.
      </p>
    </>
  );
}
