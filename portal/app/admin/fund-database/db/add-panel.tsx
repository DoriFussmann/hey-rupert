"use client";

import Link from "next/link";
import { useState } from "react";
import {
  aiSuggestContact,
  aiSuggestDeal,
  aiSuggestFirm,
  searchNameOnly,
  stageAddContact,
  stageAddDeal,
  stageAddFirm,
} from "@/app/admin/fund-database/db/actions";
import { AiFill, CompanyTest } from "@/app/admin/fund-database/db/ai-fill";
import { ImportBox } from "@/app/admin/fund-database/db/import-box";
import { Field, FirmPicker, Outcome, type PickedFirm } from "@/app/admin/fund-database/db/pickers";
import { buttonClass, card, inputClass, primaryClass } from "@/app/admin/fund-database/db/ui";
import type { FormLists } from "@/lib/fdb/read-server";
import { MANDATE_LABELS, MANDATE_STRENGTHS } from "@/lib/fdb/mandates";

// Add a firm, a contact or a deal (Guide section 8). Each is found before it
// is created and goes to staging; Publish writes it. Each form can be filled
// by hand, by Fill With AI (empty fields only, checked before staging), or
// from a file or pasted text (the import box above the form).

type Outcomes = Parameters<typeof Outcome>[0]["result"];

const KINDS = [
  ["firm", "Add a Firm"],
  ["contact", "Add a Contact"],
  ["deal", "Add a Deal"],
] as const;

const FIRM_TYPES = ["Venture Capital Investment Firm", "Private Equity Investment Firm", "Individual Angel", "Family Investment Office", "Angel Investor Group", "Corporate Venture Capital"];
const CURRENCIES = ["GBP", "USD", "EUR", "CAD", "SEK"];

/** "a; b" ↔ ["a", "b"] */
const split = (value: string) =>
  value
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
const join = (values: string[]) => values.join("; ");

/** Values without case duplicates ("Fund of Funds" / "Fund of funds"). */
function unique(values: string[]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = value.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** `prefill`: what a link already knows about a firm (Dedicated Funds › Add a Firm). */
export function AddPanel({ kind, lists, prefill }: { kind: string; lists: FormLists; prefill?: { fields: Record<string, string>; source: string } }) {
  const active = (KINDS.some(([key]) => key === kind) ? kind : "firm") as "firm" | "contact" | "deal";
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
      <ImportBox kind={active} />
      {active === "firm" ? <AddFirm lists={lists} prefill={prefill} /> : active === "contact" ? <AddContact /> : <AddDeal lists={lists} />}
      {active !== "contact" ? (
        <details className={`${card} mt-lg p-md`}>
          <summary className="cursor-pointer text-body-sm text-heading">
            {active === "firm" ? "Fill Missing Fields of Firms Already in the Database" : "Fill Missing Fields of Companies Already in the Database"}
          </summary>
          <div className="mt-md">
            {active === "deal" ? <CompanyTest /> : null}
            <AiFill kind={active === "firm" ? "firm" : "company"} />
          </div>
        </details>
      ) : null}
    </>
  );
}

function TextField({ label, value, onChange, required, hint, area, ai }: { label: string; value: string; onChange: (value: string) => void; required?: boolean; hint?: string; area?: boolean; ai?: boolean }) {
  return (
    <Field label={ai ? `${label} · AI` : label} required={required} hint={hint}>
      {area ? (
        <textarea className={`${inputClass} min-h-[5rem]`} value={value} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input className={inputClass} value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </Field>
  );
}

/** Checkboxes, one per value. */
function CheckGroup({ label, options, value, onChange, required, ai }: { label: string; options: string[]; value: string; onChange: (value: string) => void; required?: boolean; ai?: boolean }) {
  const picked = split(value);
  const extra = picked.filter((item) => !options.some((option) => option.toLowerCase() === item.toLowerCase()));
  return (
    <fieldset className="flex flex-col gap-xs text-body-sm">
      <legend className="mb-xs text-secondary">
        {ai ? `${label} · AI` : label}
        {required ? <span className="text-error"> *</span> : null}
      </legend>
      <div className="grid grid-cols-2 gap-x-md gap-y-xs sm:grid-cols-3">
        {[...options, ...extra].map((option) => (
          <label key={option} className="flex items-center gap-xs text-secondary">
            <input
              type="checkbox"
              checked={picked.some((item) => item.toLowerCase() === option.toLowerCase())}
              onChange={(event) => onChange(join(event.target.checked ? [...picked, option] : picked.filter((item) => item.toLowerCase() !== option.toLowerCase())))}
            />
            {option}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A dropdown that adds values as removable chips. */
function MultiPick({ label, options, value, onChange, required, hint, ai }: { label: string; options: string[]; value: string; onChange: (value: string) => void; required?: boolean; hint?: string; ai?: boolean }) {
  const picked = split(value);
  const left = unique(options).filter((option) => !picked.some((item) => item.toLowerCase() === option.toLowerCase()));
  return (
    <Field label={ai ? `${label} · AI` : label} required={required} hint={hint}>
      <select
        className={inputClass}
        value=""
        onChange={(event) => {
          if (event.target.value) onChange(join([...picked, event.target.value]));
        }}
      >
        <option value="">{picked.length ? "Add another…" : "Choose…"}</option>
        {left.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
      {picked.length ? (
        <span className="flex flex-wrap gap-xs">
          {picked.map((item) => (
            <span key={item} className="flex items-center gap-xs rounded-full bg-primary/10 px-sm text-label text-primary">
              {item}
              <button type="button" aria-label={`Remove ${item}`} onClick={() => onChange(join(picked.filter((other) => other !== item)))}>
                ×
              </button>
            </span>
          ))}
        </span>
      ) : null}
    </Field>
  );
}

function SelectField({ label, options, value, onChange, required, ai }: { label: string; options: string[]; value: string; onChange: (value: string) => void; required?: boolean; ai?: boolean }) {
  const all = value && !options.includes(value) ? [...options, value] : options;
  return (
    <Field label={ai ? `${label} · AI` : label} required={required}>
      <select className={inputClass} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose</option>
        {all.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </Field>
  );
}

/** An amount typed in any currency, stored in GBP (v13's column) at the database's rates. */
function GbpField({ label, value, onChange, fx, ai }: { label: string; value: string; onChange: (gbp: string) => void; fx: Record<string, number>; ai?: boolean }) {
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("GBP");
  const shown = amount || (currency === "GBP" ? value : "");
  function update(nextAmount: string, nextCurrency: string) {
    setAmount(nextAmount);
    setCurrency(nextCurrency);
    const match = nextAmount.replace(/[,\s£$€]/g, "").toLowerCase().match(/^(\d+(?:\.\d+)?)(k|m)?$/);
    if (!match) return onChange("");
    const number = Number(match[1]) * (match[2] === "k" ? 1e3 : match[2] === "m" ? 1e6 : 1);
    onChange(String(Math.round(number * (fx[nextCurrency] ?? 1))));
  }
  return (
    <Field
      label={ai ? `${label} · AI` : label}
      hint={value ? `Stored as £${Number(value).toLocaleString("en-GB")}${currency !== "GBP" ? ` (${fx[currency]} £ per ${currency})` : ""}` : "Type 250k or 2M in any currency; it is stored in GBP, as in v13."}
    >
      <span className="flex gap-xs">
        <input className={`${inputClass} min-w-0 flex-1`} value={shown} onChange={(event) => update(event.target.value, currency)} />
        <select className={inputClass} value={currency} onChange={(event) => update(shown, event.target.value)}>
          {CURRENCIES.filter((code) => fx[code]).map((code) => (
            <option key={code}>{code}</option>
          ))}
        </select>
      </span>
    </Field>
  );
}

function AiButton({ busy, onClick, note }: { busy: boolean; onClick: () => void; note: string | null }) {
  return (
    <div className="mb-lg flex flex-wrap items-center gap-sm rounded-md border border-border bg-primary/5 p-sm">
      <button type="button" className={buttonClass} disabled={busy} onClick={onClick}>
        {busy ? "Looking it up… (up to two minutes)" : "Fill With AI"}
      </button>
      <span className="text-label text-muted">{note ?? "Looks it up on the web and fills the empty fields below (marked · AI). Check them before staging."}</span>
    </div>
  );
}

function useAiFields(initial: Record<string, string> = {}) {
  const [fields, setFields] = useState<Record<string, string>>(initial);
  const [aiFields, setAiFields] = useState<Set<string>>(new Set());
  const set = (key: string) => (value: string) => {
    setFields((current) => ({ ...current, [key]: value }));
    setAiFields((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  };
  /** Fills only the empty fields; returns the ones filled. */
  const fillEmpty = (values: Record<string, string>) => {
    const filled = Object.keys(values).filter((key) => values[key] && !fields[key]?.trim());
    setFields((current) => ({ ...current, ...Object.fromEntries(filled.map((key) => [key, values[key]])) }));
    setAiFields(new Set(filled));
    return filled;
  };
  const reset = () => {
    setFields({});
    setAiFields(new Set());
  };
  return { fields, get: (key: string) => fields[key] ?? "", set, ai: (key: string) => aiFields.has(key), fillEmpty, reset };
}

function AddFirm({ lists, prefill }: { lists: FormLists; prefill?: { fields: Record<string, string>; source: string } }) {
  const form = useAiFields(prefill?.fields);
  const { get, set, ai } = form;
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [source, setSource] = useState(prefill?.source ?? "");
  const [nameOnly, setNameOnly] = useState<{ id: number; name: string; company: string; type: string; date: string | null }[]>([]);
  const [link, setLink] = useState<number[]>([]);
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);
  // Its people (brief 4.6): one or two; none puts the firm in the Needs Contacts queue.
  const [people, setPeople] = useState<Record<string, string>[]>([{}, {}]);
  const setPerson = (index: number, key: string) => (value: string) =>
    setPeople((list) => list.map((person, position) => (position === index ? { ...person, [key]: value } : person)));

  async function lookForNameOnly(name: string) {
    if (name.trim().length < 3) return setNameOnly([]);
    const found = await searchNameOnly(name.trim());
    if (found.ok) setNameOnly(found.rows.slice(0, 30));
  }

  async function fillWithAi() {
    setAiBusy(true);
    setAiNote(null);
    const suggestion = await aiSuggestFirm(form.fields);
    setAiBusy(false);
    if (!suggestion.ok) return setAiNote(suggestion.error);
    const filled = form.fillEmpty(suggestion.values);
    setAiNote(filled.length ? `Filled ${filled.length} field${filled.length === 1 ? "" : "s"} from ${suggestion.source}. Check them before staging.` : `Nothing more found (${suggestion.source}).`);
  }

  async function submit(confirmNew: boolean) {
    setBusy(true);
    const outcome = await stageAddFirm({ fields: form.fields, source, confirmNew, link, contacts: people });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) {
      form.reset();
      setLink([]);
      setNameOnly([]);
      setAiNote(null);
      setPeople([{}, {}]);
    }
  }

  const nameMatchOnly = !!result && !result.ok && !!result.found?.length && result.found.every((entry) => entry.matchedBy.startsWith("Firm Name (check"));
  return (
    <div className={`${card} p-lg`}>
      <AiButton busy={aiBusy} onClick={() => void fillWithAi()} note={aiNote ?? "Type the firm's name or website, then AI looks it up on the web and fills the empty fields below (marked · AI). Check them before staging."} />
      <div className="grid gap-md md:grid-cols-2">
        <Field label="Firm Name" required>
          <input className={inputClass} value={get("Firm Name")} onChange={(event) => set("Firm Name")(event.target.value)} onBlur={(event) => void lookForNameOnly(event.target.value)} />
        </Field>
        <TextField label="Website" value={get("Website")} onChange={set("Website")} required ai={ai("Website")} hint="Website Domain is taken from it. Not needed for an individual angel." />
        <SelectField label="Type of Firm" options={FIRM_TYPES} value={get("Type of Firm")} onChange={set("Type of Firm")} required ai={ai("Type of Firm")} />
        <MultiPick label="Financing" options={lists.financing} value={get("Financing")} onChange={set("Financing")} required ai={ai("Financing")} />
        <div className="md:col-span-2">
          <CheckGroup label="Stage" options={lists.stage} value={get("Stage")} onChange={set("Stage")} required ai={ai("Stage")} />
        </div>
        <MultiPick label="Geography" options={lists.geography} value={get("Geography")} onChange={set("Geography")} required ai={ai("Geography")} hint="Where it invests. No “Global”: pick all six regions." />
        <TextField label="HQ Country" value={get("HQ Country")} onChange={set("HQ Country")} required ai={ai("HQ Country")} />
        <MultiPick label="Industry (self-declared)" options={lists.industry} value={get("Industry (self-declared)")} onChange={set("Industry (self-declared)")} ai={ai("Industry (self-declared)")} hint="Industry or Vertical: at least one is required." />
        <MultiPick label="Vertical (self-declared)" options={lists.vertical} value={get("Vertical (self-declared)")} onChange={set("Vertical (self-declared)")} ai={ai("Vertical (self-declared)")} />
        <TextField label="HQ City" value={get("HQ City")} onChange={set("HQ City")} ai={ai("HQ City")} />
        <SelectField label="Region" options={lists.region} value={get("Region")} onChange={set("Region")} ai={ai("Region")} />
        <GbpField label="Cheque Min" value={get("Cheque Min (GBP)")} onChange={set("Cheque Min (GBP)")} fx={lists.fx} ai={ai("Cheque Min (GBP)")} />
        <GbpField label="Cheque Max" value={get("Cheque Max (GBP)")} onChange={set("Cheque Max (GBP)")} fx={lists.fx} ai={ai("Cheque Max (GBP)")} />
        <SelectField label="Leads Rounds" options={["Yes", "No"]} value={get("Leads Rounds")} onChange={set("Leads Rounds")} ai={ai("Leads Rounds")} />
        <TextField label="LinkedIn" value={get("LinkedIn")} onChange={set("LinkedIn")} ai={ai("LinkedIn")} />
        <div className="md:col-span-2">
          <TextField label="Fund Description" value={get("Fund Description")} onChange={set("Fund Description")} area ai={ai("Fund Description")} />
        </div>
        <div className="md:col-span-2">
          <CheckGroup label="Mandate (founders or businesses it backs whatever the industry; leave empty if unknown)" options={[...MANDATE_LABELS]} value={get("Mandate")} onChange={set("Mandate")} ai={ai("Mandate")} />
        </div>
        <SelectField label="Mandate Strength" options={[...MANDATE_STRENGTHS]} value={get("Mandate Strength")} onChange={set("Mandate Strength")} ai={ai("Mandate Strength")} />
        <TextField label="Mandate Sectors" value={get("Mandate Sectors")} onChange={set("Mandate Sectors")} ai={ai("Mandate Sectors")} hint="Only when the fund says it backs them in certain sectors. Empty = any industry." />
        <TextField label="Source" value={source} onChange={setSource} required hint="Where the firm came from, e.g. “TechCrunch, Maple seed (24 Nov 2026)”" />
      </div>
      <h3 className="mb-xs mt-lg text-body-sm font-medium text-heading">Contacts</h3>
      <p className="mb-sm text-label text-muted">
        At least one, ideally two partners. A firm added without contacts goes to the Needs Contacts queue. Run the email check before outreach.
      </p>
      {people.map((person, index) => (
        <div key={index} className="mb-sm grid gap-sm md:grid-cols-5">
          {["First Name", "Last Name", "Title", "Work Email", "Contact LinkedIn"].map((header) => (
            <input
              key={header}
              className={inputClass}
              placeholder={`${header}${index === 0 && header !== "Contact LinkedIn" ? " *" : ""}`}
              aria-label={`Contact ${index + 1} ${header}`}
              value={person[header] ?? ""}
              onChange={(event) => setPerson(index, header)(event.target.value)}
            />
          ))}
        </div>
      ))}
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
  const form = useAiFields();
  const { get, set, ai } = form;
  const [firm, setFirm] = useState<PickedFirm | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [source, setSource] = useState("");
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);

  async function fillWithAi() {
    setAiBusy(true);
    setAiNote(null);
    const suggestion = await aiSuggestContact({ firmId: firm?.id ?? "", fields: form.fields });
    setAiBusy(false);
    if (!suggestion.ok) return setAiNote(suggestion.error);
    const filled = form.fillEmpty(suggestion.values);
    setAiNote(filled.length ? `Filled ${filled.join(" and ")} from ${suggestion.source}. Check before staging.` : `Nothing found (${suggestion.source}).`);
  }

  async function submit() {
    setBusy(true);
    const outcome = await stageAddContact({ firmId: firm?.id ?? "", fields: form.fields, source });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) {
      form.reset();
      setAiNote(null);
    }
  }

  return (
    <div className={`${card} p-lg`}>
      <AiButton busy={aiBusy} onClick={() => void fillWithAi()} note={aiNote ?? "Pick the firm and type the name, then AI looks up the person's title and LinkedIn profile. It never guesses an email."} />
      <div className="grid gap-md md:grid-cols-2">
        <div className="md:col-span-2">
          <Field label="Firm" required hint="The firm must be in the database (or staged). Add it first if it isn't.">
            <FirmPicker value={firm} onChange={setFirm} />
          </Field>
        </div>
        <TextField label="First Name" value={get("First Name")} onChange={set("First Name")} required />
        <TextField label="Last Name" value={get("Last Name")} onChange={set("Last Name")} required />
        <TextField label="Title" value={get("Title")} onChange={set("Title")} required ai={ai("Title")} hint="Is Partner is set from it (partner, GP, MD, founder)." />
        <TextField label="Work Email" value={get("Work Email")} onChange={set("Work Email")} required hint="Looked up first: a known email updates that person." />
        <TextField label="Work Phone" value={get("Work Phone")} onChange={set("Work Phone")} />
        <TextField label="Contact LinkedIn" value={get("Contact LinkedIn")} onChange={set("Contact LinkedIn")} ai={ai("Contact LinkedIn")} />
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

type InvestorLine = { key: number; firm: PickedFirm | null; name: string; lead: boolean; followOn: boolean; boardSeat?: boolean };

/** The company's vertical from the list (grouped by sector), or a new one with its sector (proposed for approval). */
function VerticalPicker({ lists, vertical, sector, onChange, ai }: { lists: FormLists; vertical: string; sector: string; onChange: (vertical: string, sector: string) => void; ai?: boolean }) {
  const known = lists.sectors.verticals.find((entry) => entry.label === vertical);
  const [other, setOther] = useState(!!vertical && !known);
  return (
    <>
      <Field label={ai ? "Vertical · AI" : "Vertical"} required hint={known ? `Sector: ${known.sector}${known.status === "proposed" ? " (vertical proposed, not approved yet)" : ""}` : "Its sector follows from it."}>
        <select
          className={inputClass}
          value={other ? "__other" : vertical}
          onChange={(event) => {
            if (event.target.value === "__other") {
              setOther(true);
              onChange("", sector);
              return;
            }
            setOther(false);
            const picked = lists.sectors.verticals.find((entry) => entry.label === event.target.value);
            onChange(event.target.value, picked?.sector ?? "");
          }}
        >
          <option value="">Choose…</option>
          {lists.sectors.sectors.map((group) => (
            <optgroup key={group.id} label={group.label}>
              {lists.sectors.verticals
                .filter((entry) => entry.sector === group.label)
                .map((entry) => (
                  <option key={entry.id} value={entry.label}>
                    {entry.label}
                    {entry.status === "proposed" ? " (proposed)" : ""}
                  </option>
                ))}
            </optgroup>
          ))}
          <option value="__other">Not in the list: propose a new one…</option>
        </select>
      </Field>
      {other ? (
        <>
          <TextField label="New Vertical" value={vertical} onChange={(value) => onChange(value, sector)} required hint="Matched against the list first; if nothing fits it is proposed for approval." />
          <SelectField label="Its Sector" options={lists.sectors.sectors.map((group) => group.label)} value={sector} onChange={(value) => onChange(vertical, value)} required />
        </>
      ) : null}
    </>
  );
}

function AddDeal({ lists }: { lists: FormLists }) {
  const [company, setCompany] = useState({ name: "", website: "", vertical: "", sector: "", description: "" });
  const [aiCompany, setAiCompany] = useState<Set<string>>(new Set());
  const [round, setRound] = useState({ type: "", date: "", amount: "", currency: "USD" });
  const [investors, setInvestors] = useState<InvestorLine[]>([{ key: 1, firm: null, name: "", lead: false, followOn: false }]);
  const [source, setSource] = useState("");
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [result, setResult] = useState<Outcomes>(null);
  const [busy, setBusy] = useState(false);

  const update = (key: number, patch: Partial<InvestorLine>) => setInvestors((list) => list.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  async function fillWithAi() {
    setAiBusy(true);
    setAiNote(null);
    const suggestion = await aiSuggestDeal({ "Company Name": company.name, "Company Website": company.website, "Round Type": round.type, Date: round.date });
    setAiBusy(false);
    if (!suggestion.ok) return setAiNote(suggestion.error);
    const values = suggestion.values;
    const filled: string[] = [];
    const companyFill: Partial<typeof company> = {};
    if (values["Company Website"] && !company.website) {
      companyFill.website = values["Company Website"];
      filled.push("website");
    }
    if (values["Company Description"] && !company.description) {
      companyFill.description = values["Company Description"];
      filled.push("description");
    }
    if (values["Company Vertical"] && !company.vertical) {
      const picked = lists.sectors.verticals.find((entry) => entry.label === values["Company Vertical"]);
      if (picked) {
        companyFill.vertical = picked.label;
        companyFill.sector = picked.sector;
        filled.push("vertical");
      }
    }
    if (Object.keys(companyFill).length) {
      setCompany((current) => ({ ...current, ...companyFill }));
      setAiCompany(new Set(Object.keys(companyFill)));
    }
    const next = { ...round };
    if (values["Round Type"] && !round.type) {
      next.type = values["Round Type"];
      filled.push("round");
    }
    if (values.Date && !round.date) {
      next.date = values.Date;
      filled.push("date");
    }
    if (values.Amount && !round.amount) {
      next.amount = values.Amount;
      if (values.Currency) next.currency = values.Currency;
      filled.push("amount");
    }
    setRound(next);
    const named = investors.filter((line) => line.firm || line.name.trim());
    const known = new Set(named.map((line) => (line.firm?.name ?? line.name).trim().toLowerCase()));
    const added = (values.Investors ?? []).filter((investor) => !known.has(investor.name.toLowerCase()));
    if (added.length) {
      setInvestors([...named, ...added.map((investor, index) => ({ key: Date.now() + index, firm: null, name: investor.name, lead: investor.lead, followOn: false, boardSeat: investor.boardSeat }))]);
      filled.push(`${added.length} investor${added.length === 1 ? "" : "s"}`);
    }
    setAiNote(
      filled.length
        ? `Filled ${filled.join(", ")} from ${suggestion.source}. A typed investor name is linked when exactly one firm has that name; pick the firm instead if you know it. Check before staging.`
        : `Nothing more found (${suggestion.source}).`,
    );
  }

  async function submit() {
    setBusy(true);
    const outcome = await stageAddDeal({
      company: { name: company.name, website: company.website, fields: { Vertical: company.vertical, Sector: company.sector, Description: company.description } },
      round,
      investors: investors.map((line) => ({ firmId: line.firm?.id ?? null, name: line.firm?.name ?? line.name, lead: line.lead, followOn: line.followOn, boardSeat: !!line.boardSeat })),
      source,
    });
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) {
      setCompany({ name: "", website: "", vertical: "", sector: "", description: "" });
      setAiCompany(new Set());
      setRound({ type: "", date: "", amount: "", currency: "USD" });
      setInvestors([{ key: Date.now(), firm: null, name: "", lead: false, followOn: false }]);
      setAiNote(null);
    }
  }

  return (
    <div className={`${card} p-lg`}>
      <AiButton busy={aiBusy} onClick={() => void fillWithAi()} note={aiNote ?? "Type the company's name (and the round if you know it), then AI finds the round on the web and fills the date, amount and investors."} />
      <h3 className="mb-sm text-body-sm font-medium text-heading">1. Company</h3>
      <div className="grid gap-md md:grid-cols-2">
        <TextField label="Company Name" value={company.name} onChange={(name) => setCompany((current) => ({ ...current, name }))} required hint="Matched by website, then by name or any known spelling." />
        <TextField label="Website" value={company.website} onChange={(website) => setCompany((current) => ({ ...current, website }))} ai={aiCompany.has("website")} />
        <VerticalPicker lists={lists} vertical={company.vertical} sector={company.sector} ai={aiCompany.has("vertical")} onChange={(vertical, sector) => setCompany((current) => ({ ...current, vertical, sector }))} />
        <TextField label="What It Does" value={company.description} onChange={(description) => setCompany((current) => ({ ...current, description }))} ai={aiCompany.has("description")} />
      </div>
      <p className="mt-xs text-label text-muted">Vertical (and so sector) is required when the company is new; for a company already in the database it fills an empty one.</p>
      <h3 className="mb-sm mt-lg text-body-sm font-medium text-heading">2. Round</h3>
      <div className="grid gap-md md:grid-cols-4">
        <TextField label="Round Type" value={round.type} onChange={(type) => setRound((current) => ({ ...current, type }))} required hint="Seed, Series A, …" />
        <TextField label="Date" value={round.date} onChange={(date) => setRound((current) => ({ ...current, date }))} required hint="YYYY-MM-DD, YYYY-MM or at least YYYY" />
        <TextField label="Amount" value={round.amount} onChange={(amount) => setRound((current) => ({ ...current, amount }))} hint="e.g. 2500000 or 2.5M" />
        <Field label="Currency">
          <select className={inputClass} value={round.currency} onChange={(event) => setRound((current) => ({ ...current, currency: event.target.value }))}>
            {CURRENCIES.map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </Field>
      </div>
      <p className="mt-xs text-label text-muted">The same company and round type within 60 days is the same round: its empty date and amount are filled, and no second round is made. Amount (GBP) is worked out at the database&apos;s rates.</p>
      <h3 className="mb-sm mt-lg text-body-sm font-medium text-heading">3. Investors</h3>
      <ul className="space-y-sm">
        {investors.map((line) => (
          <li key={line.key} className="grid items-center gap-sm md:grid-cols-[1fr_1fr_auto_auto_auto_auto]">
            <FirmPicker value={line.firm} onChange={(firm) => update(line.key, { firm })} placeholder="Pick a firm in the database…" />
            {line.firm ? <span /> : <input className={inputClass} placeholder="…or type the investor's name" value={line.name} onChange={(event) => update(line.key, { name: event.target.value })} />}
            <label className="flex items-center gap-xs text-body-sm text-secondary">
              <input type="checkbox" checked={line.lead} onChange={(event) => update(line.key, { lead: event.target.checked })} /> Lead
            </label>
            <label className="flex items-center gap-xs text-body-sm text-secondary">
              <input type="checkbox" checked={line.followOn} onChange={(event) => update(line.key, { followOn: event.target.checked })} /> Follow-on
            </label>
            <label className="flex items-center gap-xs text-body-sm text-secondary">
              <input type="checkbox" checked={!!line.boardSeat} onChange={(event) => update(line.key, { boardSeat: event.target.checked })} /> Board Seat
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
