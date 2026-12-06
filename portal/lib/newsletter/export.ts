// One issue as a Markdown file: everything saved on it, for review or to keep
// a copy. Pure module (relative imports only) so tests load it directly.
import { pointSourceLabel } from "./flow.ts";
import { resultMarkdown, specLabel } from "./fund-data.ts";
import type { NewsletterIssue } from "./write.ts";

const line = (label: string, value: string | null | undefined) => (value && value.trim() ? `- **${label}:** ${value.trim()}` : null);
const block = (parts: (string | null | false | undefined)[]) => parts.filter((part): part is string => typeof part === "string" && part !== "").join("\n");

/** The file's name: the article's slug when there is one. */
export function issueFileName(issue: Pick<NewsletterIssue, "id" | "article">): string {
  const slug = (issue.article?.slug ?? "").replace(/[^a-z0-9-]/g, "").slice(0, 80);
  return `newsletter-${slug || issue.id.slice(0, 8)}.md`;
}

/** Everything saved on the issue, in the order it was made: sources, points, the view, the database tables, angles, the article, the email, the LinkedIn posts, then the text read from each source. */
export function issueMarkdown(issue: NewsletterIssue): string {
  const { article, email, linkedin } = issue;
  const out: string[] = [];
  out.push(`# Newsletter Issue: ${article?.title || issue.chosen_angle?.title || "Untitled draft"}`);
  out.push(block([line("Status", issue.status), line("Step", String(issue.step)), line("Audience", issue.audience), line("Created", issue.created_at), line("Last saved", issue.updated_at), line("Issue id", issue.id)]));

  out.push("## Sources");
  out.push(
    issue.inputs.length === 0
      ? "None."
      : issue.inputs
          .map((input, i) => {
            const what = input.kind === "link" ? input.url ?? "" : input.kind === "pdf" ? `PDF: ${input.name ?? "attached file"}` : "Pasted text";
            const title = input.title ? ` (${input.title})` : "";
            const state = input.status ? ` [${input.status}${input.problem ? `: ${input.problem}` : ""}]` : "";
            return `${i + 1}. ${what}${title}${state}`;
          })
          .join("\n"),
  );

  for (const [layer, title] of [
    ["article", "## Points From the Sources"],
    ["audience", `## Points Relevant to ${issue.audience || "the Audience"}`],
  ] as const) {
    const points = issue.points.filter((p) => p.layer === layer);
    out.push(title);
    out.push(points.length === 0 ? "None." : points.map((p) => `- [${p.checked ? "x" : " "}] ${p.text} (${pointSourceLabel(p, issue.inputs)})`).join("\n"));
  }

  out.push("## Your View");
  out.push(issue.view.trim() || "Not written yet.");

  out.push("## From Rupert's Database");
  out.push(
    issue.data_ideas.length === 0
      ? "None."
      : issue.data_ideas
          .map((idea) =>
            block([
              `### [${idea.checked ? "x" : " "}] ${idea.title}\n`,
              line("Why it fits", idea.why),
              line("Where it goes", idea.placement),
              line("Counted", `${specLabel(idea.spec)}. Rupert's database, ${idea.result.as_of}: ${idea.result.total_funds.toLocaleString("en-US")} funds, ${idea.result.total_contacts.toLocaleString("en-US")} contacts.`),
              line("How to read it", idea.result.note),
              `\n${resultMarkdown(idea.result)}`,
            ]),
          )
          .join("\n\n"),
  );

  if (issue.chosen_angle) {
    const a = issue.chosen_angle;
    out.push("## Angle Used");
    out.push(block([`**${a.title}**`, "", a.angle, a.why_now ? `\nWhy now: ${a.why_now}` : null, a.points.length > 0 ? `\n${a.points.map((p) => `- ${p}`).join("\n")}` : null]));
  }
  if (issue.angles.length > 0) {
    out.push("## Angles Suggested");
    out.push(issue.angles.map((a, i) => block([`${i + 1}. **${a.title}**`, `   ${a.angle}`, a.why_now ? `   Why now: ${a.why_now}` : null, ...a.points.map((p) => `   - ${p}`)])).join("\n\n"));
  }

  out.push("## Article");
  if (!article) out.push("Not written yet.");
  else {
    out.push(
      block([
        line("Title", article.title),
        line("Description", article.description),
        line("Slug", article.slug),
        line("Target keyword", article.target_keyword),
        line("Keywords", article.keywords.join(", ")),
        line("Tags", article.tags.join(", ")),
      ]),
    );
    out.push("### The Short Answer");
    out.push(article.short_answer || "(empty)");
    out.push("### Body");
    out.push(article.body_md || "(empty)");
    out.push("### Where Things Stand");
    out.push(article.where_things_stand?.trim() || "(empty)");
    out.push("### FAQs");
    out.push(article.faqs.length > 0 ? article.faqs.map((f) => `**${f.question}**\n\n${f.answer}`).join("\n\n") : "None.");
    out.push("### Key Takeaways");
    out.push((article.key_takeaways ?? []).length > 0 ? (article.key_takeaways ?? []).map((t) => `- ${t}`).join("\n") : "None.");
    out.push("### Internal Links");
    out.push(article.internal_links.length > 0 ? article.internal_links.map((l) => `- [${l.anchor}](${l.url})`).join("\n") : "None.");
    out.push("### External Links");
    out.push(article.external_links.length > 0 ? article.external_links.map((l) => `- [${l.label}](${l.url})`).join("\n") : "None.");
  }

  out.push("## Email");
  if (!email) out.push("Not written yet.");
  else {
    out.push(block([line("Subject", email.subject), line("Preview line", email.preview)]));
    out.push(email.body_md || "(empty)");
  }

  out.push("## LinkedIn: Profile");
  out.push(linkedin?.profile || "Not written yet.");
  out.push("## LinkedIn: Page");
  out.push(linkedin?.page || "Not written yet.");

  const read = issue.inputs.map((input, i) => ({ input, i })).filter(({ input }) => input.text && input.text.trim());
  if (read.length > 0) {
    out.push("## Source Text As Read");
    for (const { input, i } of read) {
      out.push(`### Source ${i + 1}${input.title ? `: ${input.title}` : ""}`);
      // Quoted, so headings and links in a source stay apart from the issue's own.
      out.push((input.text ?? "").trim().split("\n").map((l) => `> ${l}`).join("\n"));
    }
  }
  return `${out.filter((part) => part !== "").join("\n\n")}\n`;
}
