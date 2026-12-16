// The Add Client form, filled in from what Rupert already knows about a prospect.
// Pure module, safe in the browser. No new AI call: it reads the stored booking and brief.

import { STAGE_LABEL, prospectStage } from "../pipeline/core.ts";
import { raiseStageOf, type MatchEstimate, type ProspectBrief } from "./core.ts";

export type PrefillProspect = {
  name: string | null;
  email: string;
  company_name: string | null;
  website: string | null;
  brief: ProspectBrief | null;
  match: MatchEstimate | null;
  outcome_notes: string | null;
};

export type ClientForm = {
  first_name: string;
  last_name: string;
  email: string;
  company_name: string;
  company_website: string;
  raise_amount: string;
  raise_stage: string;
  vertical: string;
  geography: string;
  admin_notes: string;
};

export type TeamPrefill = { first_name: string; last_name: string; email: string };

/** A single word is the first name; otherwise the first word is, and the rest is the last name. */
export function splitName(name: string | null | undefined): { first: string; last: string } {
  const [first = "", ...rest] = (name ?? "").trim().split(/\s+/);
  return { first, last: rest.join(" ") };
}

/** The Add Client form, filled in from what the prospect told us and the brief. Blank when not known. */
export function clientPrefill(prospect: PrefillProspect): ClientForm {
  const { first, last } = splitName(prospect.name);
  const b = prospect.brief;
  const step = (key: string) => prospect.match?.steps.find((s) => s.step === key)?.chosen.join(", ") ?? "";
  return {
    first_name: first,
    last_name: last,
    email: prospect.email,
    company_name: prospect.company_name ?? "",
    company_website: (prospect.website ?? b?.company.website ?? "").replace(/^https?:\/\//i, "").replace(/\/$/, ""),
    raise_amount: b?.raise.amount ?? "",
    raise_stage: raiseStageOf(b?.raise.stage, step("stage")),
    vertical: step("sector"),
    geography: b?.company.hqCountry || step("geography"),
    admin_notes: prospect.outcome_notes ? `From the intro call:\n${prospect.outcome_notes}` : "",
  };
}

/** One Additional people row per guest email on the booking, without the person themselves or repeats. Names stay blank. */
export function guestRows(guests: readonly string[], ownEmail: string): TeamPrefill[] {
  const seen = new Set([ownEmail.trim().toLowerCase()]);
  const rows: TeamPrefill[] = [];
  for (const raw of guests) {
    const email = (raw ?? "").trim();
    const key = email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(key)) continue;
    seen.add(key);
    rows.push({ first_name: "", last_name: "", email });
  }
  return rows;
}

/** What the "Start from a prospect" list needs for one person: small, plain data. */
export type ProspectChoice = {
  id: string;
  name: string;
  company: string;
  stage: string;
  form: ClientForm;
  team: TeamPrefill[];
  /** Where the filled-in values came from, for the line under the list. */
  source: string;
};

type CallLike = { status: string; end_time: string | null; guests: string[] | null } | null;

export type ChoiceProspect = PrefillProspect & {
  id: string;
  status: string;
  archived_at: string | null;
  updated_at: string;
  nextCall: CallLike;
  lastCall: CallLike;
};

/** Open prospects without a client, newest activity first. */
export function prospectChoices(prospects: readonly ChoiceProspect[], now: number): ProspectChoice[] {
  const rows: { at: number; choice: ProspectChoice }[] = [];
  for (const p of prospects) {
    if (p.archived_at) continue;
    const last = p.lastCall;
    const hadCall = Boolean(last && last.status === "ACCEPTED" && last.end_time && Date.parse(last.end_time) <= now);
    const stage = prospectStage({ status: p.status, hasUpcomingCall: Boolean(p.nextCall), hadCall });
    if (!stage) continue;
    const form = clientPrefill(p);
    const guests = [...(p.nextCall?.guests ?? []), ...(p.lastCall?.guests ?? [])];
    rows.push({
      at: Date.parse(p.updated_at) || 0,
      choice: {
        id: p.id,
        name: p.name?.trim() || p.email,
        company: form.company_name || form.company_website,
        stage: STAGE_LABEL[stage],
        form,
        team: guestRows(guests, p.email).slice(0, 8), // Add Client takes at most 8 (TEAM_MAX)
        source: p.brief ? "the booking and Rupert's brief" : "the booking",
      },
    });
  }
  return rows.sort((a, b) => b.at - a.at).map((row) => row.choice);
}

/** "Name · Company · Call Booked", leaving out what is not known. */
export function choiceLabel(choice: Pick<ProspectChoice, "name" | "company" | "stage">): string {
  return [choice.name, choice.company, choice.stage].filter(Boolean).join(" · ");
}
