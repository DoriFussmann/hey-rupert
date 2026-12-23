// Email copy ↔ Instantly (CEO, 2026-12-22): the portal controls the text of the campaigns. Pure
// module: what counts as "identical", taking Instantly's current emails into the copy (the
// baseline), and writing the contacts not yet in Instantly again from a new copy.

import type { CopyEmail } from "../setup.ts";
import { renderSourceContact } from "./campaign.ts";
import type { EmailCompare } from "./copy-diff.ts";
import { emailsHash, writtenEmails } from "./core.ts";
import { blocksToHtml, blocksToText, emailHtmlLoss, fromInstantlyVariables, parseEmailHtml, spacedParagraphs, type Block } from "./email-html.ts";
import { asSourceBucket, SOURCE_SEQUENCE_LENGTH, type SourceBucket, type SourceCopy, type SourceGroupCopy } from "./source-copy.ts";

// ---------------------------------------------------------------------------
// The state of one client's copy against Instantly

export type CopySyncCampaign = {
  bucket: SourceBucket;
  label: string;
  campaignId: string | null;
  /** Why it could not be compared (no campaign yet, Instantly unreadable). */
  note: string | null;
  /** Null when not compared. */
  emails: EmailCompare[] | null;
};

export type CopySyncState = {
  /** The Email Copy step's published version and its status ("confirmed", "with_client"…). */
  version: number;
  status: string;
  /**
   * The emails that were compared (the editor's) are not the ones in the client's portal yet. A push
   * to Instantly writes the portal's version, so it waits until they are pushed there.
   */
  draftDiffers: boolean;
  campaigns: CopySyncCampaign[];
  /** Every campaign was read and every email is identical. */
  identical: boolean;
  /** Emails that differ, across the campaigns that were read. */
  differing: number;
  /** Campaigns that couldn't be read. */
  unread: number;
  /** Names exactly what a push would write: a push is refused if this changed since the preview. */
  token: string;
  checkedAt: string;
};

const isMatch = (e: EmailCompare) => e.labels.length === 1 && e.labels[0] === "Matches";

export function syncCounts(campaigns: CopySyncCampaign[]) {
  const withCampaign = campaigns.filter((c) => c.campaignId);
  const unread = withCampaign.filter((c) => !c.emails).length;
  const differing = withCampaign.reduce((n, c) => n + (c.emails ?? []).filter((e) => !isMatch(e)).length, 0);
  return { differing, unread, identical: withCampaign.length > 0 && unread === 0 && differing === 0 };
}

/** One line for the panel: "Identical to Instantly", "3 emails differ", "Couldn't read Instantly". */
export function syncHeadline(state: Pick<CopySyncState, "identical" | "differing" | "unread" | "campaigns">) {
  if (!state.campaigns.some((c) => c.campaignId)) return "No Instantly campaign yet";
  if (state.identical) return "Identical to Instantly";
  const parts: string[] = [];
  if (state.differing) parts.push(`${state.differing} ${state.differing === 1 ? "email differs" : "emails differ"} from Instantly`);
  if (state.unread) parts.push(`${state.unread} ${state.unread === 1 ? "campaign" : "campaigns"} couldn't be read`);
  return parts.join("; ");
}

/** What a copy says, without the Plan's counts: two copies with the same key send the same emails. */
export function copyTextKey(copy: SourceCopy | null | undefined) {
  return copy ? JSON.stringify([copy.groups.map((g) => [g.bucket, g.emails.map((e) => [e.subject.trim(), e.html ?? e.body.trim()])]), copy.opt_out_line, copy.footer ?? null]) : "";
}

// ---------------------------------------------------------------------------
// Instantly's emails into the copy (the baseline)

const lineText = (b: Block) => (b.type === "line" ? b.inlines.map((p) => p.text).join("") : null);

/**
 * A body without a footer at its end: the footer's lines, and the empty line(s) before them. Null
 * when the body doesn't end with exactly those lines.
 */
export function withoutFooter(blocks: Block[], footer: string): Block[] | null {
  const lines = footer.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!lines.length || blocks.length < lines.length) return null;
  const tail = blocks.slice(blocks.length - lines.length);
  if (!tail.every((b, i) => lineText(b) === lines[i])) return null;
  let end = blocks.length - lines.length;
  while (end > 0 && blocks[end - 1].type === "line" && lineText(blocks[end - 1]) === "") end -= 1;
  return blocks.slice(0, end);
}

export type ImportedCopy = {
  groups: { bucket: SourceBucket; emails: CopyEmail[] }[];
  footer: { opt_out: boolean; address: boolean };
  notes: string[];
};

/**
 * Instantly's sequences as copy for the editor: each campaign's first active variant per step, its
 * variables as Rupert's fields, the body in the canonical form. The footer: when EVERY imported
 * email ends with the opt-out line (and, under it, the postal address), that piece is taken off the
 * bodies and its switch stays on, so nothing changes; otherwise the bodies are kept whole and the
 * switch goes off, so the portal's email equals Instantly's.
 */
export function importInstantlyCopy(
  campaigns: { bucket: SourceBucket; label: string; steps: { variants: { subject: string; body: string }[] }[] }[],
  pieces: { optOutLine: string; postalAddress: string },
): ImportedCopy {
  const notes: string[] = [];
  const read = campaigns.map((c) => {
    if (c.steps.length > SOURCE_SEQUENCE_LENGTH) notes.push(`${c.label}: Instantly has ${c.steps.length} emails; only the first ${SOURCE_SEQUENCE_LENGTH} were taken.`);
    const steps = c.steps.slice(0, SOURCE_SEQUENCE_LENGTH).map((step, i) => {
      if (step.variants.length > 1) notes.push(`${c.label}, email ${i + 1}: ${step.variants.length} active variants in Instantly; the first was taken.`);
      const v = step.variants[0] ?? { subject: "", body: "" };
      const loss = emailHtmlLoss(v.body);
      if (loss.length) notes.push(`${c.label}, email ${i + 1}: Instantly's email has ${loss.join(", ")}, which the portal doesn't keep; it was taken without. Check it in the editor.`);
      return { subject: fromInstantlyVariables(v.subject).trim(), blocks: spacedParagraphs(parseEmailHtml(fromInstantlyVariables(v.body))) };
    });
    return { bucket: c.bucket, steps };
  });
  const written = read.flatMap((c) => c.steps).filter((s) => s.blocks.length > 0);
  const address = pieces.postalAddress.trim();
  const optOut = pieces.optOutLine.trim();
  // Under an email the address comes last, the opt-out line above it.
  const allEndWith = (footer: string, from: (b: Block[]) => Block[]) => Boolean(footer) && written.length > 0 && written.every((s) => withoutFooter(from(s.blocks), footer) !== null);
  const hasAddress = allEndWith(address, (b) => b);
  const stripAddress = (b: Block[]) => (hasAddress ? withoutFooter(b, address) ?? b : b);
  const hasOptOut = allEndWith(optOut, stripAddress);
  const strip = (b: Block[]) => {
    const a = stripAddress(b);
    return hasOptOut ? withoutFooter(a, optOut) ?? a : a;
  };
  const groups = read.map((c) => ({
    bucket: c.bucket,
    emails: Array.from({ length: SOURCE_SEQUENCE_LENGTH }, (_, i) => {
      const step = c.steps[i];
      if (!step || step.blocks.length === 0) return { subject: step?.subject ?? "", body: "" };
      const blocks = strip(step.blocks);
      return { subject: step.subject, body: blocksToText(blocks), html: blocksToHtml(blocks) };
    }),
  }));
  return { groups, footer: { opt_out: hasOptOut, address: hasAddress }, notes };
}

/** The copy with the imported emails in place of its groups' (a group Instantly has no campaign for is left as it is). */
export function withImportedCopy(copy: SourceCopy, imported: ImportedCopy): SourceCopy {
  const byBucket = new Map(imported.groups.map((g) => [g.bucket, g.emails]));
  const { footer: _old, ...rest } = copy;
  void _old;
  return {
    ...rest,
    groups: copy.groups.map((group) => (byBucket.has(group.bucket) ? { ...group, emails: byBucket.get(group.bucket)!.map((e) => ({ ...e })) } : group)),
    ...(imported.footer.opt_out && imported.footer.address ? {} : { footer: imported.footer }),
  };
}

// ---------------------------------------------------------------------------
// Contacts not yet in Instantly: their emails from the new copy

export type RefreshMessage = {
  id: string;
  fund_name: string;
  person: { first_name: string };
  emails: CopyEmail[];
  status: string;
  approved_hash: string | null;
  pushed_at: string | null;
  bucket: string | null;
  hook: string | null;
};

const norm = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * After the copy changed: the emails of every contact that is not in Instantly yet, written again
 * from their group's copy, so they still match it when they are added (group-campaign.ts
 * matchesGroup holds back a contact whose emails differ). Left alone: a contact already pushed (what
 * was sent stays as sent), one with nothing written, one whose text was edited after its approval
 * (it is someone's own change), and one a field has no value for.
 */
export function refreshPlan(messages: RefreshMessage[], groups: Map<SourceBucket, Pick<SourceGroupCopy, "emails">>) {
  const rows: { id: string; emails: CopyEmail[]; approved_hash: string }[] = [];
  let already = 0;
  let edited = 0;
  let unfilled = 0;
  for (const m of messages) {
    if (m.pushed_at) continue;
    const bucket = asSourceBucket(m.bucket);
    const group = bucket ? groups.get(bucket) : undefined;
    if (!bucket || !group || writtenEmails(m.emails) === 0) continue;
    if (m.status !== "approved" && m.status !== "pending") continue;
    if (m.status === "approved" && m.approved_hash !== emailsHash(m.emails)) {
      edited += 1;
      continue;
    }
    const rendered = m.person.first_name.trim() ? renderSourceContact(group, { name: m.fund_name, bucket, hook: m.hook ?? "" }, m.person.first_name) : null;
    if (!rendered || rendered.missing.length || rendered.emails.length === 0) {
      unfilled += 1;
      continue;
    }
    const mine = m.emails.filter((e) => e.body.trim());
    const same = mine.length === rendered.emails.length && rendered.emails.every((e, i) => norm(e.subject) === norm(mine[i].subject) && norm(e.body) === norm(mine[i].body));
    if (same) {
      already += 1;
      continue;
    }
    const emails = rendered.emails.map((e) => ({ subject: e.subject, body: e.body }));
    rows.push({ id: m.id, emails, approved_hash: emailsHash(emails) });
  }
  return { rows, already, edited, unfilled };
}
