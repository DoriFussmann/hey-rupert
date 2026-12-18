"use client";

import Link from "next/link";
import { useState } from "react";
import { searchNameOnly, stageAddContact, stageAddDeal, stageAddFirm } from "@/app/admin/fund-database/db/actions";
import { AiFill } from "@/app/admin/fund-database/db/ai-fill";
import { Field, FirmPicker, Outcome, type PickedFirm } from "@/app/admin/fund-database/db/pickers";
import { buttonClass, card, inputClass, primaryClass } from "@/app/admin/fund-database/db/ui";

// Add a firm, a contact or a deal (Guide section 8). Each is found before it
// is created and goes to staging; Publish writes it.

type Outcomes = Parameters<typeof Outcome>[0]["result"];

const KINDS = [
  ["firm", "Add a Firm"],
  ["contact", "Add a Contact"],
  ["deal", "Add a Deal"],
  ["ai", "Fill With AI"],
] as const;

const FIRM_TYPES = ["Venture Capital Investment Firm", "Private Equity Investment Firm", "Individual Angel", "Family Investment Office", "Angel Investor Group", "Corporate Venture Capital"];
const REGIONS = ["North America", "Europe", "Asia", "Middle East/Africa", "Latin America"];

export function AddPanel({ kind }: { kind: string }) {
  const active = KINDS.some(([key]) => key === kind) ? kind : "firm";
  return (
    <>
      <div className="mb-md flex flex-wrap gap-sm">
        {KINDS.map(([key, label]) => (
          <Link key={key} prefetch={false} href={`/admin/fund-database/db?tab=add&kind=${key}`} className={key === active ? primaryClass : buttonClass}>
            {label}
          </Link>
        ))}
      </div>
      <p className="mb-md max-w-prose text-body-sm text-muted">
        Each add looks for the record first (Guide section 8). What is found is updated, filling empty fields only; a different value goes to Review. Nothing is
        written to the database until Publish.
      </p>
      {active === "firm" ? <AddFirm /> : active === "contact" ? <AddContact /> : active === "deal" ? <AddDeal /> : <AiFill />}
    </>
  );
}

function TextField({ label, value, onChange, required, hint, area }: { label: string; value: string; onChange: (value: string) => void; required?: boolean; hint?: string; area?: boolean }) {
  return (
    <Field label={label} required={required} hint={hint}>
      {area ? (
        <textarea className={`${inputClass} min-h-[5rem]`} value={value} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input className={inputClass} value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </Field>
  );
}

function AddFirm() {
  const [fields, setFields] = useState<Record<string, string>>({});
  const [source, setSource] = useState("");
  const [nameOnly, setNameOnly] = useState<{ id: number; name: string; company: string; type: string; date: string | null }[]>([]);
  const [link, setLink] = useState<number[]>([]);
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: string) => (value: string) => setFields((current) => ({ ...current, [key]: value }));
  const get = (key: string) => fields[key] ?? "";

  async function lookForNameOnly(name: string) {
    if (name.trim().length < 3) return setNameOnly([]);
    const found = await searchNameOnly(name.trim());
    if (found.ok) setNameOnly(found.rows.slice(0, 30));
  }

  async function submit(confirmNew: boolean) {
    setBusy(true);
    const outcome = await stageAddFirm({ fields, source, confirmNew, link });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) {
      setFields({});
      setLink([]);
      setNameOnly([]);
    }
  }

  const nameMatchOnly = !!result && !result.ok && !!result.found?.length && result.found.every((entry) => entry.matchedBy.startsWith("Firm Name (check"));
  return (
    <div className={`${card} p-lg`}>
      <div className="grid gap-md md:grid-cols-2">
        <Field label="Firm Name" required>
          <input className={inputClass} value={get("Firm Name")} onChange={(event) => set("Firm Name")(event.target.value)} onBlur={(event) => void lookForNameOnly(event.target.value)} />
        </Field>
        <TextField label="Website" value={get("Website")} onChange={set("Website")} required hint="Website Domain is taken from it. Not needed for an individual angel." />
        <Field label="Type of Firm" required>
          <select className={inputClass} value={get("Type of Firm")} onChange={(event) => set("Type of Firm")(event.target.value)}>
            <option value="">Choose</option>
            {FIRM_TYPES.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </Field>
        <TextField label="Stage" value={get("Stage")} onChange={set("Stage")} required hint="Separated by “; ”, e.g. Seed; Series A" />
        <TextField label="HQ Country" value={get("HQ Country")} onChange={set("HQ Country")} required />
        <TextField label="HQ City" value={get("HQ City")} onChange={set("HQ City")} />
        <Field label="Region">
          <select className={inputClass} value={get("Region")} onChange={(event) => set("Region")(event.target.value)}>
            <option value="">Choose</option>
            {REGIONS.map((region) => (
              <option key={region}>{region}</option>
            ))}
          </select>
        </Field>
        <TextField label="Geography" value={get("Geography")} onChange={set("Geography")} hint="Where it invests, “; ”-separated" />
        <TextField label="Industry (self-declared)" value={get("Industry (self-declared)")} onChange={set("Industry (self-declared)")} />
        <TextField label="Vertical (self-declared)" value={get("Vertical (self-declared)")} onChange={set("Vertical (self-declared)")} />
        <TextField label="Financing" value={get("Financing")} onChange={set("Financing")} hint="Equity; Debt; …" />
        <TextField label="LinkedIn" value={get("LinkedIn")} onChange={set("LinkedIn")} />
        <TextField label="Cheque Min (GBP)" value={get("Cheque Min (GBP)")} onChange={set("Cheque Min (GBP)")} hint="Plain number" />
        <TextField label="Cheque Max (GBP)" value={get("Cheque Max (GBP)")} onChange={set("Cheque Max (GBP)")} hint="Plain number" />
        <div className="md:col-span-2">
          <TextField label="Fund Description" value={get("Fund Description")} onChange={set("Fund Description")} area />
        </div>
        <TextField label="Source" value={source} onChange={setSource} required hint="Where the firm came from, e.g. “Client landscapes (client name)”" />
      </div>
      {nameOnly.length ? (
        <div className="mt-lg">
          <p className="mb-xs text-body-sm text-heading">Name-only investors with this name. Tick the ones that are this firm, to link them:</p>
          <ul className="space-y-xs text-body-sm">
            {nameOnly.map((row) => (
              <li key={row.id}>
                <label className="flex items-center gap-sm">
                  <input type="checkbox" checked={link.includes(row.id)} onChange={(event) => setLink((current) => (event.target.checked ? [...current, row.id] : current.filter((id) => id !== row.id)))} />
                  <span className="text-secondary">
                    {row.name} · {row.company} {row.type} {row.date ? `(${row.date.slice(0, 7)})` : ""}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="mt-lg flex flex-wrap gap-sm">
        <button type="button" className={primaryClass} disabled={busy} onClick={() => void submit(false)}>
          Find, Then Stage
        </button>
        {nameMatchOnly ? (
          <button type="button" className={buttonClass} disabled={busy} onClick={() => void submit(true)}>
            It Is a Different Fund: Stage It
          </button>
        ) : null}
      </div>
      <Outcome result={result} />
    </div>
  );
}

function AddContact() {
  const [firm, setFirm] = useState<PickedFirm | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [source, setSource] = useState("");
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: string) => (value: string) => setFields((current) => ({ ...current, [key]: value }));
  const get = (key: string) => fields[key] ?? "";

  async function submit() {
    setBusy(true);
    const outcome = await stageAddContact({ firmId: firm?.id ?? "", fields, source });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) setFields({});
  }

  return (
    <div className={`${card} p-lg`}>
      <div className="grid gap-md md:grid-cols-2">
        <div className="md:col-span-2">
          <Field label="Firm" required hint="The firm must be in the database (or staged). Add it first if it isn't.">
            <FirmPicker value={firm} onChange={setFirm} />
          </Field>
        </div>
        <TextField label="First Name" value={get("First Name")} onChange={set("First Name")} required />
        <TextField label="Last Name" value={get("Last Name")} onChange={set("Last Name")} required />
        <TextField label="Title" value={get("Title")} onChange={set("Title")} required hint="Is Partner is set from it (partner, GP, MD, founder)." />
        <TextField label="Work Email" value={get("Work Email")} onChange={set("Work Email")} required hint="Looked up first: a known email updates that person." />
        <TextField label="Work Phone" value={get("Work Phone")} onChange={set("Work Phone")} />
        <TextField label="Contact LinkedIn" value={get("Contact LinkedIn")} onChange={set("Contact LinkedIn")} />
        <TextField label="City" value={get("City")} onChange={set("City")} />
        <TextField label="Country" value={get("Country")} onChange={set("Country")} />
        <TextField label="Source" value={source} onChange={setSource} required />
      </div>
      <p className="mt-md text-body-sm text-muted">Run the email check before this contact is used for outreach.</p>
      <div className="mt-md">
        <button type="button" className={primaryClass} disabled={busy} onClick={() => void submit()}>
          Find, Then Stage
        </button>
      </div>
      <Outcome result={result} />
    </div>
  );
}

type InvestorLine = { key: number; firm: PickedFirm | null; name: string; lead: boolean; followOn: boolean };

function AddDeal() {
  const [company, setCompany] = useState({ name: "", website: "" });
  const [round, setRound] = useState({ type: "", date: "", amount: "", currency: "USD" });
  const [investors, setInvestors] = useState<InvestorLine[]>([{ key: 1, firm: null, name: "", lead: false, followOn: false }]);
  const [source, setSource] = useState("");
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);

  const update = (key: number, patch: Partial<InvestorLine>) => setInvestors((list) => list.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  async function submit() {
    setBusy(true);
    const outcome = await stageAddDeal({
      company,
      round,
      investors: investors.map((line) => ({ firmId: line.firm?.id ?? null, name: line.firm?.name ?? line.name, lead: line.lead, followOn: line.followOn })),
      source,
    });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) {
      setCompany({ name: "", website: "" });
      setRound({ type: "", date: "", amount: "", currency: "USD" });
      setInvestors([{ key: Date.now(), firm: null, name: "", lead: false, followOn: false }]);
    }
  }

  return (
    <div className={`${card} p-lg`}>
      <h3 className="mb-sm text-body-sm font-medium text-heading">1. Company</h3>
      <div className="grid gap-md md:grid-cols-2">
        <TextField label="Company Name" value={company.name} onChange={(name) => setCompany((current) => ({ ...current, name }))} required hint="Matched by website, then by name or any known spelling." />
        <TextField label="Website" value={company.website} onChange={(website) => setCompany((current) => ({ ...current, website }))} />
      </div>
      <h3 className="mb-sm mt-lg text-body-sm font-medium text-heading">2. Round</h3>
      <div className="grid gap-md md:grid-cols-4">
        <TextField label="Round Type" value={round.type} onChange={(type) => setRound((current) => ({ ...current, type }))} required hint="Seed, Series A, …" />
        <TextField label="Date" value={round.date} onChange={(date) => setRound((current) => ({ ...current, date }))} hint="YYYY-MM-DD, YYYY-MM or YYYY" />
        <TextField label="Amount" value={round.amount} onChange={(amount) => setRound((current) => ({ ...current, amount }))} hint="e.g. 2500000 or 2.5M" />
        <Field label="Currency">
          <select className={inputClass} value={round.currency} onChange={(event) => setRound((current) => ({ ...current, currency: event.target.value }))}>
            {["USD", "EUR", "GBP", "CAD", "SEK"].map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </Field>
      </div>
      <p className="mt-xs text-label text-muted">The same company and round type within 60 days is the same round: its empty date and amount are filled, and no second round is made. Debt rounds are not matching evidence.</p>
      <h3 className="mb-sm mt-lg text-body-sm font-medium text-heading">3. Investors</h3>
      <ul className="space-y-sm">
        {investors.map((line) => (
          <li key={line.key} className="grid items-center gap-sm md:grid-cols-[1fr_1fr_auto_auto_auto]">
            <FirmPicker value={line.firm} onChange={(firm) => update(line.key, { firm })} placeholder="Pick a firm in the database…" />
            {line.firm ? <span /> : <input className={inputClass} placeholder="…or type the investor's name" value={line.name} onChange={(event) => update(line.key, { name: event.target.value })} />}
            <label className="flex items-center gap-xs text-body-sm text-secondary">
              <input type="checkbox" checked={line.lead} onChange={(event) => update(line.key, { lead: event.target.checked })} /> Lead
            </label>
            <label className="flex items-center gap-xs text-body-sm text-secondary">
              <input type="checkbox" checked={line.followOn} onChange={(event) => update(line.key, { followOn: event.target.checked })} /> Follow-on
            </label>
            <button type="button" className="text-label text-secondary underline" onClick={() => setInvestors((list) => list.filter((entry) => entry.key !== line.key))}>
              remove
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className={`${buttonClass} mt-sm`} onClick={() => setInvestors((list) => [...list, { key: Date.now(), firm: null, name: "", lead: false, followOn: false }])}>
        Add an Investor
      </button>
      <p className="mt-xs text-label text-muted">A typed name that exactly matches one firm is linked to it; otherwise it is kept as a name-only investor, to link later.</p>
      <div className="mt-lg grid gap-md md:grid-cols-2">
        <TextField label="Source" value={source} onChange={setSource} required hint="Where the deal was found (article, Crunchbase, client run)" />
      </div>
      <div className="mt-md">
        <button type="button" className={primaryClass} disabled={busy} onClick={() => void submit()}>
          Find, Then Stage
        </button>
      </div>
      <Outcome result={result} />
    </div>
  );
}
