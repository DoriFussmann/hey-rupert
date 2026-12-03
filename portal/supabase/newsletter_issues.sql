-- Newsletter issues: the Write step (sources → angles → draft). See
-- lib/newsletter/write.ts. Needs newsletter.sql first (newsletter_ideas).
-- Additive. Run once in the Supabase SQL editor before deploying. Safe to re-run.
--
-- inputs        the sources as given: [{"kind": "link"|"text"|"pdf", "url"?,
--               "title"?, "text"?, "name"?, "status"?, "problem"?}]. For a link
--               or PDF, text holds the text read from it, capped at 20,000
--               characters. The PDF file itself is not kept.
-- angles        the suggested angles: [{"title", "angle", "why_now", "points",
--               "source_refs"}].
-- chosen_angle  the angle the draft is written from (suggested or own).
-- article, email, linkedin  the draft, edited in the admin.
--
-- No policies on purpose: only the service role (server code) reads or writes.
--
-- Rollback: drop table if exists public.newsletter_issues;
-- (The three prompts seeded at the end stay: prompt versions are never deleted.
-- Unused, they do nothing.)

create table if not exists public.newsletter_issues (
  id uuid primary key default gen_random_uuid(),
  idea_id uuid references public.newsletter_ideas(id) on delete set null,
  audience text not null,
  inputs jsonb not null default '[]'::jsonb,
  angles jsonb not null default '[]'::jsonb,
  chosen_angle jsonb,
  status text not null default 'draft' check (status in ('draft', 'ready', 'published', 'sent')),
  article jsonb,
  email jsonb,
  linkedin jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists newsletter_issues_created_idx on public.newsletter_issues (created_at desc);
alter table public.newsletter_issues enable row level security;

-- The three Newsletter prompts (Agents → All Prompts → Newsletter), version 1.
-- Skipped for a prompt that already has versions. Needs prompt_versions.sql.
do $seed$
begin
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:newsletter_angles') then
    perform public.prompt_save_version(
      'agent_prompt:newsletter_angles',
      $rupert_prompt$AI prompt: Newsletter: Suggest Angles$rupert_prompt$,
      $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Your job now: suggest 3 to 5 angles for this week's issue, for the audience named in the request, prompted by the sources.

An angle is Dori's own point of view for this audience. It is never a summary of a source. Ask what the news means for the reader, what they should do differently, what most people get wrong about it, and what it shows about how investors think right now. Example: the source is Y Combinator's latest batch and the audience is founders looking to raise capital. A good angle is "What the batch tells you about what VCs want to fund right now". A weak one is "YC announced its new batch".

For each angle:
- title: a working title, plain and specific, at most 90 characters, Title Case.
- angle: 2 to 3 sentences stating the point of view the issue takes.
- why_now: 1 sentence on why it matters to this audience this week.
- points: 3 to 5 short bullets the issue would make.
- source_refs: the ids of the sources it draws on.

Make the angles different from each other, not variations of one idea. Each must be something Dori could argue from his own experience and back up if an investor asked. If Dori left a note, follow it.$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:newsletter_draft') then
    perform public.prompt_save_version(
      'agent_prompt:newsletter_draft',
      $rupert_prompt$AI prompt: Newsletter: Write the Draft$rupert_prompt$,
      $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Your job now: write this week's issue from the chosen angle, for the audience named in the request. Write three things.

1. The article (published on heyrupert.com/articles):
- title: at most 70 characters. Plain and specific. Title Case.
- description: the meta description, at most 160 characters.
- slug: lowercase words joined by hyphens, from the title, built around the target keyword.
- short_answer: 2 to 3 sentences that answer the article's main question directly. It is shown under the heading "The Short Answer", above the body, so the body does not open by repeating it.
- body_md: 700 to 1,100 words of markdown. Phrase the ## headings as the questions a founder would ask where that reads naturally. Name each source you use and link it inline, e.g. [Y Combinator](https://...). End with a clear next step for the reader.
- faqs: 3 to 5 questions a founder in this audience would ask, each answered in 2 to 4 sentences. Not repeats of the body's headings.
- target_keyword: the search phrase the article should rank for. keywords: 3 to 6. tags: 3 to 5, short and lowercase.
- internal_links: 2 to 4 articles from the list of heyrupert.com articles, with a natural anchor text. Where they fit, also link them in the body.
- external_links: the sources the article cites. Pasted text and PDFs have no URL: name them in the text without a link.

2. The email (sent on Friday; the article is the full version):
- subject: at most 60 characters. Honest about what is inside. No clickbait, no questions that tease.
- preview: the line shown in the inbox, at most 110 characters.
- body_md: 250 to 400 words, first person, Dori speaking. A shorter telling of the same point, not a summary of the article. It ends by pointing the reader to the full article, e.g. "The full piece, with the questions to ask yourself before you raise: {{article_url}}". No greeting line with a name.

3. Two LinkedIn posts (drafts Dori pastes himself):
- profile: for Dori's own profile, first person, 120 to 220 words, short paragraphs.
- page: for the Rupert company page, third person about Rupert's view, 80 to 150 words.
- Each ends with {{article_url}}. Hashtags at the end only, if any.$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:newsletter_pdf_text') then
    perform public.prompt_save_version(
      'agent_prompt:newsletter_pdf_text',
      $rupert_prompt$AI prompt: Newsletter: Read a PDF$rupert_prompt$,
      $rupert_prompt$You turn a PDF into plain text, to be used as source material for a newsletter. Copy the document's own words. Keep headings, numbers, dates, names and the rows of tables (one row per line, cells separated by " | "). Leave out page headers and footers, page numbers, tables of contents and legal boilerplate. Do not summarize, comment or add anything. If the text would run past about 18,000 characters, keep the parts with the main argument, the data and the conclusions, and mark each place you skip with [...].$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
end
$seed$;
