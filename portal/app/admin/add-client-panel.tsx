"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClientRecord } from "@/app/admin/actions";
import { Select } from "@/components/select";
import { PACKAGE_LABELS, PACKAGE_MONTHLY_FEE, isClientPackage, type ClientPackage } from "@/lib/package";
import {
  SetupLinkResult,
  type SetupLinkDetails,
} from "@/app/admin/setup-link-result";
import { TeamWelcome, type TeamWelcomePerson } from "@/app/admin/team-welcome";
import { choiceLabel, type ProspectChoice } from "@/lib/prospects/prefill";
import { TEAM_MAX } from "@/lib/welcome-team";

const fieldClass =
  "mt-sm w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none";
const labelClass = "block text-label uppercase tracking-label text-muted";
const primaryButton =
  "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondaryButton =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

const emptyForm = {
  first_name: "",
  last_name: "",
  email: "",
  company_name: "",
  company_website: "",
  raise_amount: "",
  raise_stage: "",
  vertical: "",
  geography: "",
  admin_notes: "",
};

type TextField = keyof typeof emptyForm;

type TeamRow = { first_name: string; last_name: string; email: string };
const emptyTeamRow: TeamRow = { first_name: "", last_name: "", email: "" };

type Created = {
  clientId: string;
  matchOnly: boolean;
  linked: boolean;
  email: string;
  /** Set-password details; none for a Matching Only client. */
  setup: SetupLinkDetails | null;
  subject: string;
  sow: { ok: true } | { ok: false; error: string } | null;
  /** The signer first, then the colleagues asked for. Empty when nobody was added. */
  people: TeamWelcomePerson[];
};

function RequiredMark() {
  return (
    <span className="text-error" aria-hidden="true">
      {" "}
      *
    </span>
  );
}

function SowPushStatus({
  clientId,
  sow,
}: {
  clientId: string;
  sow: Created["sow"];
}) {
  if (!sow) {
    return (
      <p className="text-body-sm text-muted">
        The Statement of Work was not pushed.{" "}
        <Link prefetch={false}
          href={`/admin/clients/${clientId}`}
          className="text-primary no-underline hover:text-primary-hover"
        >
          Push it from the client page
        </Link>
        .
      </p>
    );
  }

  if (!sow.ok) {
    return (
      <p role="alert" className="text-body-sm text-error">
        The client was created, but the Statement of Work was not pushed. {sow.error}
      </p>
    );
  }

  return (
    <p role="status" className="text-body-sm text-success">
      Sent to the client portal. No email sent: it goes with your welcome email.
    </p>
  );
}

export type AddClientPrefill = Partial<Record<TextField, string>>;

/** The Add Client form. With `initial`, it opens filled in (Convert to client on a prospect's page). */
export function AddClientButton({
  initial,
  label = "Add Client",
  choices = [],
}: { initial?: AddClientPrefill; label?: string; choices?: ProspectChoice[] } = {}) {
  const router = useRouter();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [matchOnly, setMatchOnly] = useState(false);
  const [pushSow, setPushSow] = useState(true);
  const [plan, setPlan] = useState<ClientPackage>("signal");
  const [created, setCreated] = useState<Created | null>(null);
  const [emailDraft, setEmailDraft] = useState("");
  const [team, setTeam] = useState<TeamRow[]>([]);
  const [pickedId, setPickedId] = useState("");

  const picked = choices.find((choice) => choice.id === pickedId) ?? null;

  function pickProspect(id: string) {
    setPickedId(id);
    const choice = choices.find((c) => c.id === id);
    setForm({ ...emptyForm, ...(choice?.form ?? {}) });
    setTeam(choice ? choice.team.map((row) => ({ ...row })) : []);
  }

  function updateTeam(index: number, field: keyof TeamRow, value: string) {
    setTeam((current) => current.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }

  useEffect(() => {
    if (!open) return;

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !pending) {
        close();
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pending]);

  function update(field: TextField) {
    return (
      event: React.ChangeEvent<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >,
    ) => {
      setForm((current) => ({ ...current, [field]: event.target.value }));
    };
  }

  function resetAll() {
    setForm({ ...emptyForm, ...initial });
    setMatchOnly(false);
    setPushSow(true);
    setPlan("signal");
    setCreated(null);
    setEmailDraft("");
    setTeam([]);
    setPickedId("");
    setError(null);
    setPending(false);
  }

  function close() {
    if (pending) return;
    setOpen(false);
    // Refresh the client list if we actually created someone this session.
    if (created) router.refresh();
    resetAll();
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);

    try {
      const result = await createClientRecord({
        ...form,
        is_test_pilot: false,
        is_match_only: matchOnly,
        package: matchOnly ? "signal" : plan,
        push_statement_of_work: pushSow && !matchOnly,
        team: matchOnly ? [] : team,
      });

      if (!result.ok) {
        setError(result.error);
        setPending(false);
        return;
      }

      const setup =
        result.setupUrl && result.expiresAt && result.welcome
          ? {
              firstName: form.first_name.trim(),
              email: result.email,
              setupUrl: result.setupUrl,
              expiresAt: result.expiresAt,
            }
          : null;
      setCreated({
        clientId: result.clientId,
        matchOnly: result.matchOnly,
        linked: result.linked,
        email: result.email,
        setup,
        subject: result.welcome?.subject ?? "",
        sow: result.sow ?? null,
        people:
          result.team.length > 0
            ? [
                {
                  role: "signer",
                  name: [form.first_name, form.last_name].map((part) => part.trim()).filter(Boolean).join(" "),
                  email: result.email,
                  setupUrl: result.setupUrl,
                  error: null,
                },
                ...result.team.map((member) => ({
                  role: "viewer" as const,
                  name: `${member.firstName} ${member.lastName}`.trim(),
                  email: member.email,
                  setupUrl: member.setupUrl,
                  error: member.error,
                })),
              ]
            : [],
      });
      setEmailDraft(result.welcome?.body ?? "");
      setPending(false);
    } catch {
      setError("Unable to add the client. Please try again.");
      setPending(false);
    }
  }

  const required = !matchOnly;

  return (
    <>
      <div className="flex flex-col items-end gap-sm">
        <button
          type="button"
          onClick={() => {
            resetAll();
            setOpen(true);
          }}
          className={primaryButton}
        >
          {label}
        </button>
      </div>

      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-md">
          <button
            type="button"
            aria-label="Close"
            className="absolute inset-0 bg-heading/20"
            onClick={close}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="relative flex max-h-[90vh] w-full max-w-2xl flex-col rounded-card border border-border bg-surface shadow-lg"
          >
            <div className="flex items-start justify-between gap-md border-b border-border px-lg py-lg">
              <div>
                <p className="text-label uppercase tracking-label text-muted">
                  Admin
                </p>
                <h2 id={titleId} className="mt-sm text-h3">
                  {created
                    ? created.matchOnly
                      ? "Matching Only Client Created"
                      : "New Client & Portal Created"
                    : "Add Client"}
                </h2>
              </div>
              <button
                type="button"
                onClick={close}
                className="text-body-sm text-muted transition-colors duration-hover hover:text-heading"
              >
                Close
              </button>
            </div>

            {created ? (
              <div className="flex flex-1 flex-col overflow-hidden">
                <div className="grid flex-1 content-start gap-lg overflow-y-auto px-lg py-lg">
                  <p role="status" className="text-body-sm text-success">
                    {created.matchOnly
                      ? "Client created. Next: open the client page, upload their deck or data pack, build the profile, then run the matching. Nothing is sent to them."
                      : `${
                          created.linked
                            ? "Linked to the login that already existed for this email."
                            : "Client and portal login created."
                        } Send them the link below to set their password.`}
                  </p>
                  {created.matchOnly ? null : <SowPushStatus clientId={created.clientId} sow={created.sow} />}
                  {created.setup && created.people.some((person) => person.role === "viewer" && person.setupUrl) ? (
                    <TeamWelcome
                      clientId={created.clientId}
                      people={created.people}
                      expiresAt={created.setup.expiresAt}
                      subject={created.subject}
                      draft={emailDraft}
                      setDraft={setEmailDraft}
                    />
                  ) : created.setup ? (
                    <>
                      {created.people
                        .filter((person) => person.error)
                        .map((person) => (
                          <p key={person.email} role="alert" className="text-body-sm text-error">
                            {person.name} ({person.email}) was not added: {person.error}
                          </p>
                        ))}
                    <SetupLinkResult
                      details={created.setup}
                      subject={created.subject}
                      emailDraft={emailDraft}
                      setEmailDraft={setEmailDraft}
                      send={{ clientId: created.clientId, kind: "welcome" }}
                    />
                    </>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-sm border-t border-border px-lg py-lg">
                  <button
                    type="button"
                    onClick={() => {
                      router.refresh();
                      resetAll();
                    }}
                    className={`mr-auto ${secondaryButton}`}
                  >
                    Add Another
                  </button>
                  <Link prefetch={false}
                    href={`/admin/clients/${created.clientId}`}
                    className={`${secondaryButton} no-underline`}
                  >
                    Open client
                  </Link>
                  <button type="button" onClick={close} className={primaryButton}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={onSubmit}
                className="flex flex-1 flex-col overflow-hidden"
              >
                <div className="grid flex-1 content-start gap-lg overflow-y-auto px-lg py-lg sm:grid-cols-2">
                  {!initial && choices.length > 0 ? (
                    <div className="sm:col-span-2">
                      <label className={labelClass}>
                        Start from a prospect
                        <Select name="start_from_prospect" value={pickedId} onChange={(event) => pickProspect(event.target.value)}>
                          <option value="">New person (blank form)</option>
                          {choices.map((choice) => (
                            <option key={choice.id} value={choice.id}>
                              {choiceLabel(choice)}
                            </option>
                          ))}
                        </Select>
                      </label>
                      {picked ? (
                        <p className="mt-xs text-body-sm text-muted">
                          Filled from {picked.source}. Check each field before you add the client.
                          {matchOnly ? " The prospect stays in your pipeline as it is." : ""}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <label className="flex items-start gap-sm rounded-card border border-border bg-background px-md py-md sm:col-span-2">
                    <input
                      type="checkbox"
                      className="mt-xs h-4 w-4 shrink-0 accent-primary"
                      checked={matchOnly}
                      onChange={(event) => setMatchOnly(event.target.checked)}
                    />
                    <span>
                      <span className="block text-body-sm text-heading">Matching Only</span>
                      <span className="mt-xs block text-body-sm text-muted">
                        A prospect or partner you only want to match. Upload their deck or data
                        pack on the client page and run matching. No emails, no documents, no
                        invoice.
                      </span>
                    </span>
                  </label>
                  {matchOnly ? null : (
                  <label className="flex items-start gap-sm rounded-card border border-border bg-background px-md py-md sm:col-span-2">
                    <input
                      type="checkbox"
                      className="mt-xs h-4 w-4 shrink-0 accent-primary"
                      checked={pushSow}
                      onChange={(event) => setPushSow(event.target.checked)}
                    />
                    <span>
                      <span className="block text-body-sm text-heading">
                        Push the Statement of Work now
                      </span>
                      <span className="mt-xs block text-body-sm text-muted">
                        Puts the Forms template in the portal as soon as the client is
                        created. No email is sent; it goes with your welcome email.
                      </span>
                    </span>
                  </label>
                  )}
                  <p className="text-body-sm text-muted sm:col-span-2">
                    <span className="text-error">*</span> Required.
                    {matchOnly
                      ? " Only the company name is needed. Add the website too if you can."
                      : " A set-password link is created for the client."}
                  </p>
                  <label className={labelClass}>
                    First name
                    {required ? <RequiredMark /> : null}
                    <input
                      className={fieldClass}
                      name="first_name"
                      value={form.first_name}
                      onChange={update("first_name")}
                      required={required}
                      autoFocus
                    />
                  </label>
                  <label className={labelClass}>
                    Last name
                    {required ? <RequiredMark /> : null}
                    <input
                      className={fieldClass}
                      name="last_name"
                      value={form.last_name}
                      onChange={update("last_name")}
                      required={required}
                    />
                  </label>
                  <label className={labelClass}>
                    Email
                    {required ? <RequiredMark /> : null}
                    <input
                      className={fieldClass}
                      name="email"
                      type="email"
                      value={form.email}
                      onChange={update("email")}
                      required={required}
                      placeholder={matchOnly ? "Optional" : undefined}
                    />
                    {matchOnly ? (
                      <span className="mt-xs block text-body-sm normal-case tracking-normal text-muted">
                        Kept in the notes. You can share the matching with them later.
                      </span>
                    ) : null}
                  </label>

                  {!matchOnly ? (
                    <div className="grid gap-sm rounded-card border border-border bg-background px-md py-md sm:col-span-2">
                      <div>
                        <p className="text-body-sm text-heading">Additional people</p>
                        <p className="mt-xs text-body-sm text-muted">
                          The person above is the signer: only they can confirm and sign. People added here get their
                          own login and the same welcome email, and can read everything and leave comments.
                        </p>
                      </div>
                      {team.map((row, index) => (
                        <div key={index} className="grid items-end gap-sm sm:grid-cols-[1fr_1fr_1.4fr_auto]">
                          <label className={labelClass}>
                            First name
                            <input
                              className={fieldClass}
                              value={row.first_name}
                              onChange={(event) => updateTeam(index, "first_name", event.target.value)}
                            />
                          </label>
                          <label className={labelClass}>
                            Last name
                            <input
                              className={fieldClass}
                              value={row.last_name}
                              onChange={(event) => updateTeam(index, "last_name", event.target.value)}
                            />
                          </label>
                          <label className={labelClass}>
                            Email
                            <input
                              className={fieldClass}
                              type="email"
                              value={row.email}
                              onChange={(event) => updateTeam(index, "email", event.target.value)}
                            />
                          </label>
                          <button
                            type="button"
                            className={secondaryButton}
                            aria-label={`Remove ${[row.first_name, row.last_name].filter(Boolean).join(" ") || `additional person ${index + 1}`}`}
                            onClick={() => setTeam((current) => current.filter((_, i) => i !== index))}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                      {team.some((row) => row.email.trim() && (!row.first_name.trim() || !row.last_name.trim())) ? (
                        <p className="text-body-sm text-warning">
                          Only the email is known for some people. Add their first and last name, or remove the row.
                        </p>
                      ) : null}
                      {team.length < TEAM_MAX ? (
                        <div>
                          <button
                            type="button"
                            className={secondaryButton}
                            onClick={() => setTeam((current) => [...current, { ...emptyTeamRow }])}
                          >
                            {team.length === 0 ? "Add a Person" : "Add Another Person"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <label className={labelClass}>
                    Company name
                    <RequiredMark />
                    <input
                      className={fieldClass}
                      name="company_name"
                      value={form.company_name}
                      onChange={update("company_name")}
                      required
                    />
                  </label>
                  <label className={labelClass}>
                    Company website
                    <input
                      className={fieldClass}
                      name="company_website"
                      value={form.company_website}
                      onChange={update("company_website")}
                      placeholder="acme.com"
                      inputMode="url"
                    />
                    <span className="mt-xs block text-body-sm normal-case tracking-normal text-muted">
                      {matchOnly
                        ? "Recommended: the profile is built from this site and the files."
                        : "Used by the intake and matching."}
                    </span>
                  </label>
                  <label className={labelClass}>
                    Raise amount
                    <input
                      className={fieldClass}
                      name="raise_amount"
                      value={form.raise_amount}
                      onChange={update("raise_amount")}
                      placeholder="$500K-$1M"
                    />
                  </label>
                  <label className={labelClass}>
                    Raise stage
                    <Select
                      name="raise_stage"
                      value={form.raise_stage}
                      onChange={update("raise_stage")}
                    >
                      <option value="">Select</option>
                      <option value="Pre-seed">Pre-seed</option>
                      <option value="Seed">Seed</option>
                      <option value="Series A">Series A</option>
                    </Select>
                  </label>
                  <label className={labelClass}>
                    Vertical
                    <input
                      className={fieldClass}
                      name="vertical"
                      value={form.vertical}
                      onChange={update("vertical")}
                      placeholder="HealthTech"
                    />
                  </label>
                  <label className={labelClass}>
                    Geography
                    <input
                      className={fieldClass}
                      name="geography"
                      value={form.geography}
                      onChange={update("geography")}
                      placeholder="US + Europe"
                    />
                  </label>
                  {matchOnly ? null : (
                    <label className={labelClass}>
                      Package
                      <Select
                        name="package"
                        value={plan}
                        onChange={(event) => {
                          if (isClientPackage(event.target.value)) setPlan(event.target.value);
                        }}
                      >
                        {(["signal", "signal_plus"] as const).map((value) => (
                          <option key={value} value={value}>
                            {PACKAGE_LABELS[value]} · {PACKAGE_MONTHLY_FEE[value].label} a month
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                  <label className={`${labelClass} sm:col-span-2`}>
                    Admin notes
                    <textarea
                      className={fieldClass}
                      name="admin_notes"
                      rows={4}
                      value={form.admin_notes}
                      onChange={update("admin_notes")}
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-sm border-t border-border px-lg py-lg">
                  {error ? (
                    <p role="alert" className="mr-auto text-body-sm text-error">
                      {error}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    onClick={close}
                    disabled={pending}
                    className={secondaryButton}
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={pending} className={primaryButton}>
                    {pending ? "Adding..." : matchOnly ? "Add Matching Only" : "Add Client"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
