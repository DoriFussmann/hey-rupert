import "server-only";
import { demoRefusal } from "@/lib/demo-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { callClaudeAgent, isClaudeConfigured, webSearchTool, type ClaudeTool } from "@/lib/anthropic";
import { getEmail, isInstantlyConfigured } from "@/lib/instantly";
import { asCoreEmails, asQuickFacts } from "@/lib/outreach/core";
import { emailSender, emailsSentSoFar, suggestsRelease } from "@/lib/outreach/live";
import { labelReply } from "@/lib/outreach/reply-label-server";
import { syncFundStop } from "@/lib/outreach/fund-stop-server";
import { whyChosen } from "@/lib/outreach/reply-why-server";
import { promptSystem } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";

// Claude drafts what the founder reads beside an investor's reply: the fund, the person, what to do,
// and an answer they could send. Rupert edits it before the reply is passed on. Like the label, this
// module never imports anything that sends email.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const str = (value: unknown, max = 20000) => (value == null ? "" : String(value)).slice(0, max);
const MAX_SEARCHES = 4;
/** The caller's request allows five minutes: a minute for the label, then the research. */
const LABEL_TIMEOUT_MS = 60_000;
const BRIEF_TIMEOUT_MS = 200_000;
/** A draft that began this long ago and never finished is taken as dead. */
const CLAIM_MS = 5 * 60_000;

const BRIEF_TOOL: ClaudeTool = {
  name: "write_reply_brief",
  description: "Give the fund brief, the contact brief, the recommendation and the suggested reply.",
  input_schema: {
    type: "object",
    properties: {
      fund_brief: { type: "string", description: "Three to five short plain lines about the fund." },
      contact_brief: { type: "string", description: "Two to four short plain lines about the person who replied." },
      recommendation: { type: "string", description: "Rupert's suggestion to the founder, in the first person (\"I'd…\"), two or three casual sentences; when the investor says it is not a fit, one or two more on why Rupert reached out." },
      suggested_reply: { type: "string", description: "The email the founder could send, or empty when no answer is recommended." },
    },
    required: ["fund_brief", "contact_brief", "recommendation", "suggested_reply"],
  },
};

type Contact = { name: string; title: string; email: string; slot: string; facts: string[] };

function contactOf(row: Record<string, unknown>): Contact {
  const person = (row.person && typeof row.person === "object" ? row.person : {}) as Record<string, unknown>;
  return {
    name: str(person.name, 200),
    title: str(person.title, 200),
    email: str(person.email, 320).trim().toLowerCase(),
    slot: str(row.slot, 40),
    facts: asQuickFacts(row.quick_facts).map((fact) => `${fact.fact}${fact.url ? ` (${fact.url})` : ""}`),
  };
}

export type ReplyBrief = { fund_brief: string; contact_brief: string; recommendation: string; suggested_reply: string };

/**
 * Drafts the brief for one reply and saves it. Texts Rupert already has are replaced only with
 * `force` (his Redraft button). A failure is saved on the reply, so the page can say why.
 */
export async function briefReply(supabase: ServiceClient, id: string, options: { force?: boolean } = {}): Promise<Result<ReplyBrief>> {
  const { data: reply, error } = await supabase.from("outreach_replies").select("*").eq("id", id).maybeSingle();
  if (error || !reply) return { ok: false, error: error?.message ?? "Reply not found." };
  const refused = await demoRefusal(supabase, String(reply.client_id));
  if (refused) return refused;
  if (reply.briefed_at && !options.force) {
    return { ok: true, value: { fund_brief: str(reply.fund_brief), contact_brief: str(reply.contact_brief), recommendation: str(reply.recommendation), suggested_reply: str(reply.suggested_reply) } };
  }
  const clientId = String(reply.client_id);
  const firmId = str(reply.firm_id, 100);
  // Marks the draft as running (Redraft included), so another request waits for it instead of starting its own.
  await supabase.from("outreach_replies").update({ brief_started_at: new Date().toISOString(), brief_error: null }).eq("id", id);

  const [client, firmRows, research, why] = await Promise.all([
    supabase.from("clients").select("company_name").eq("id", clientId).maybeSingle(),
    firmId
      ? supabase.from("outreach_messages").select("id, person, slot, quick_facts, emails, last_step, fund_type").eq("client_id", clientId).eq("firm_id", firmId).limit(20)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    firmId ? supabase.from("fund_research").select("person_key, facts").eq("firm_id", firmId).limit(20) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    whyChosen(supabase, clientId, firmId),
  ]);
  const rows = (firmRows.data ?? []) as Record<string, unknown>[];
  const emailed = rows.find((row) => String(row.id) === String(reply.message_id ?? ""));
  const contacts = rows.map(contactOf).filter((c) => c.email);
  const senderEmail = (str(reply.sender_email, 320) || str(reply.lead_email, 320)).trim().toLowerCase();
  const sender = contacts.find((c) => c.email === senderEmail);
  const senderName = str(reply.sender_name, 200) || sender?.name || "";
  const sent = emailed ? emailsSentSoFar(asCoreEmails(emailed.emails), Number(emailed.last_step) || 1) : [];
  // Only the two people this reply is about: the one Rupert emailed and the one who answered.
  const leadEmail = str(reply.lead_email, 320).trim().toLowerCase();
  const people = new Set([leadEmail, senderEmail].filter(Boolean));
  const emailedContact = contacts.find((c) => c.email === leadEmail);
  const researched = ((research.data ?? []) as Record<string, unknown>[]).flatMap((row) => {
    const personEmail = (str(row.person_key, 400).split("|")[1] ?? "").trim().toLowerCase();
    return asQuickFacts(row.facts)
      .filter((fact) => fact.about !== "person" || people.has(personEmail))
      .map((fact) => `${fact.about === "person" ? `About ${personEmail || "a contact"}` : "About the fund"}: ${fact.fact}${fact.url ? ` (${fact.url})` : ""}`);
  });
  const knownFacts = [emailedContact, sender && sender !== emailedContact ? sender : undefined].flatMap((c) =>
    c ? c.facts.map((fact) => `About ${c.name || c.email}: ${fact}`) : [],
  );

  const text = [
    `The founder's company: ${str(client.data?.company_name, 200) || "(unknown)"}`,
    `The fund: ${str(reply.fund_name, 300) || "(unknown)"}${emailed?.fund_type ? ` (${str(emailed.fund_type, 60)})` : ""}`,
    `Rupert emailed: ${str(reply.person_name, 200) || str(reply.lead_email, 320)} <${str(reply.lead_email, 320)}>${emailedContact?.title ? `, ${emailedContact.title}` : ""}`,
    `The reply came from: ${senderName || "(name unknown)"} <${senderEmail}>${sender?.title ? `, ${sender.title}` : ""}${senderEmail !== leadEmail ? " (not the person Rupert emailed)" : ""}`,
    reply.label ? `Rupert's label for the reply: ${str(reply.label, 40)}` : "",
    "",
    knownFacts.length || researched.length
      ? `Facts already researched:\n${[...knownFacts, ...researched].map((fact) => `- ${fact}`).join("\n")}`
      : "No facts researched yet: search for the fund and the person who replied.",
    "",
    why.length ? `WHY RUPERT CHOSE THIS FUND (from the matching):\n${why.map((line) => `- ${line}`).join("\n")}` : "WHY RUPERT CHOSE THIS FUND: (not on record)",
    "",
    "THE EMAIL(S) RUPERT SENT, in the founder's name:",
    ...(sent.length ? sent.map((email, index) => `--- Email ${index + 1}${email.subject ? `, subject: ${email.subject}` : ""}\n${email.body.trim()}`) : ["(not on record)"]),
    "",
    `THE REPLY${reply.subject ? `, subject: ${str(reply.subject, 500)}` : ""}:`,
    str(reply.body, 8000) || "(empty)",
    "",
    `Call ${BRIEF_TOOL.name}.`,
  ]
    .filter((line, index, all) => line !== "" || all[index - 1] !== "")
    .join("\n");

  const prompt = await loadPrompt(supabase, "reply_brief", { clientId, purpose: "Reply brief" });
  if (!prompt.ok) return fail(supabase, id, prompt.error);
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt.value),
    content: [{ type: "text", text }],
    tool: BRIEF_TOOL,
    serverTools: [webSearchTool(MAX_SEARCHES)],
    maxTokens: 2500,
    timeoutMs: BRIEF_TIMEOUT_MS,
  });
  if (!result.ok) return fail(supabase, id, result.reason);
  const brief: ReplyBrief = {
    fund_brief: str(result.input.fund_brief, 6000).trim(),
    contact_brief: str(result.input.contact_brief, 6000).trim(),
    recommendation: str(result.input.recommendation, 6000).trim(),
    suggested_reply: str(result.input.suggested_reply, 6000).trim(),
  };
  const saved = await supabase
    .from("outreach_replies")
    .update({ ...brief, briefed_at: new Date().toISOString(), brief_started_at: null, brief_error: result.serverToolsSkipped ? "Drafted without web search (not available on this account): check the facts." : null })
    .eq("id", id);
  if (saved.error) return { ok: false, error: saved.error.message };
  return { ok: true, value: brief };
}

async function fail(supabase: ServiceClient, id: string, reason: string): Promise<Result<never>> {
  await supabase.from("outreach_replies").update({ brief_error: str(reason, 500), brief_started_at: null }).eq("id", id);
  return { ok: false, error: reason };
}

/**
 * Everything a new reply needs before Rupert looks at it: who wrote it (when the webhook couldn't
 * tell), its label, and, for the labels worth the founder's time, its brief. Each step runs once;
 * a failed step is retried the next time the reply is prepared. Nothing is drafted for automatic
 * replies or for mail that isn't an investor's.
 */
export async function prepareReply(supabase: ServiceClient, id: string): Promise<Result<{ labelled: boolean; briefed: boolean }>> {
  const { data: reply, error } = await supabase.from("outreach_replies").select("*").eq("id", id).maybeSingle();
  if (error || !reply) return { ok: false, error: error?.message ?? "Reply not found." };
  const refused = await demoRefusal(supabase, String(reply.client_id));
  if (refused) return refused;
  if (reply.auto_reply || reply.not_investor) return { ok: true, value: { labelled: false, briefed: false } };

  // Who wrote it, when not yet known (a reply saved before the sender was recorded, or a failed lookup).
  if (!reply.sender_email && reply.instantly_email_id && isInstantlyConfigured()) {
    const email = await getEmail(String(reply.instantly_email_id));
    const sender = email.ok ? emailSender(email.value) : { email: "", name: "" };
    if (sender.email) {
      let name = sender.name;
      if (!name && reply.firm_id) {
        const { data: rows } = await supabase.from("outreach_messages").select("person").eq("client_id", reply.client_id).eq("firm_id", reply.firm_id).limit(20);
        const match = (rows ?? []).map(contactOf).find((c) => c.email === sender.email);
        name = match?.name ?? "";
      }
      await supabase.from("outreach_replies").update({ sender_email: sender.email, sender_name: name }).eq("id", id);
    }
  }

  if (!isClaudeConfigured()) return { ok: false, error: "Claude is not configured (ANTHROPIC_API_KEY)." };
  let label = reply.label ? String(reply.label) : null;
  let labelled = false;
  if (!label) {
    const result = await labelReply(supabase, id, { timeoutMs: LABEL_TIMEOUT_MS });
    if (!result.ok) return result;
    label = result.value.label;
    labelled = true;
    // The label decides whether the fund's other contacts still go out.
    if (reply.firm_id) await syncFundStop(supabase, String(reply.client_id), String(reply.firm_id));
  }
  // The labels that go to the Investor Inbox (interested, question, not now, pass) get a brief;
  // the rest (out of office, opt-out, wrong person…) Rupert can draft by hand if one is worth it.
  if (reply.briefed_at || !suggestsRelease(label)) return { ok: true, value: { labelled, briefed: false } };

  // One draft at a time per reply: the webhook's request and the open admin page may both get here.
  const stale = new Date(Date.now() - CLAIM_MS).toISOString();
  const { data: claimed } = await supabase
    .from("outreach_replies")
    .update({ brief_started_at: new Date().toISOString(), brief_error: null })
    .eq("id", id)
    .is("briefed_at", null)
    .or(`brief_started_at.is.null,brief_started_at.lt.${stale}`)
    .select("id");
  if (!claimed?.length) {
    // Another request is drafting it: wait for that one instead of paying for a second.
    const until = Date.now() + BRIEF_TIMEOUT_MS + 10_000;
    while (Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const { data: now } = await supabase.from("outreach_replies").select("briefed_at, brief_error, brief_started_at").eq("id", id).maybeSingle();
      if (now?.briefed_at) return { ok: true, value: { labelled, briefed: true } };
      // The other request ended without a draft (it clears its claim when it fails).
      if (now?.brief_error && !now.brief_started_at) return { ok: false, error: String(now.brief_error) };
    }
    return { ok: false, error: "The draft is taking longer than expected. Reload in a minute, or click Draft with AI." };
  }
  const brief = await briefReply(supabase, id);
  return brief.ok ? { ok: true, value: { labelled, briefed: true } } : brief;
}
