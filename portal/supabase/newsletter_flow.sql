-- Newsletter issue flow: 1 Sources (study them into checkable points),
-- 2 Your View (the admin's own view, optional angles, optional statistics
-- from Rupert's fund database), 3 Draft, 4 Send. See lib/newsletter/flow.ts
-- and lib/newsletter/fund-data.ts.
--
-- Additive. Run once in the Supabase SQL editor before deploying, after
-- newsletter_issues.sql and prompt_versions.sql. Safe to re-run.
--
-- points       [{"id", "layer": "article"|"audience", "text", "source" (index
--              into inputs, or null), "checked", "own"?}]
-- view         the admin's view: the thesis of the letter.
-- data_ideas   [{"id", "title", "why", "placement", "spec", "result":
--              {"columns", "rows", "total_funds", "total_contacts", "as_of",
--              "note"?}, "checked"}]. Aggregate counts only: no fund or
--              person is ever stored here.
-- step         the step the admin is on, 1 to 4.
-- draft_basis  a fingerprint of the view, checked points and checked tables
--              the draft was written from (to say when the draft is from
--              earlier inputs). Empty before a draft.
-- The old columns (angles, chosen_angle) stay and are still read.
--
-- Prompts: "Newsletter: Study the Sources" and "Newsletter: Database Angle"
-- get version 1 (skipped when they already have versions). "Newsletter:
-- Suggest Angles" and "Newsletter: Write the Draft" get a new version only
-- when their active text is still the old default; a prompt edited in Agents
-- is left as it is (use Reset to default there to load the new text).
--
-- Rollback:
--   alter table public.newsletter_issues
--     drop column if exists points, drop column if exists view,
--     drop column if exists data_ideas, drop column if exists step,
--     drop column if exists draft_basis;
-- (Prompt versions are never deleted. To go back to the old angles or draft
-- text, make its earlier version active again under Agents. Unused, the two
-- new prompts do nothing.)

alter table public.newsletter_issues
  add column if not exists points jsonb not null default '[]'::jsonb,
  add column if not exists view text not null default '',
  add column if not exists data_ideas jsonb not null default '[]'::jsonb,
  add column if not exists step int not null default 1,
  add column if not exists draft_basis text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'newsletter_issues_step_check') then
    alter table public.newsletter_issues add constraint newsletter_issues_step_check check (step between 1 and 4);
  end if;
end;
$$;

-- The two new prompts, version 1.
do $seed$
begin
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:newsletter_points') then
    perform public.prompt_save_version(
      'agent_prompt:newsletter_points',
      $rupert_prompt$AI prompt: Newsletter: Study the Sources$rupert_prompt$,
      $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Your job now: study the sources for this issue and turn them into points Dori can check, one by one. He keeps the points he wants, adds his own view, and the letter is written from those later. You do not write the letter and you give no opinion of your own.

Make two lists.

1. From the Sources: the substance of each source as 4 to 8 points (fewer for a short source). Each point is one complete, specific sentence that carries a fact, a number, a name or a claim from the source, for example "Median seed rounds reached $3.1M in Q3 2026, up from $2.6M a year earlier, according to Carta." Never describe the source ("The article discusses seed rounds"). Cover its main argument, its data and its conclusions, most important first. Give each point the id of its source.

2. Relevant to the audience: 3 to 8 points on what in the sources matters to the audience named in the request, and why. Each names what a source says and what it means for this reader, for example "A larger median seed round means an ask under $2.5M may now read as small to investors (S1)." Give each point the id of the source it rests on. If the sources hold nothing that matters to this audience, return an empty list and say so in audience_note. Never invent relevance.

Keep the lists apart: the first says what the sources say; the second says what it means for the reader. Do not repeat a point across the two.$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:newsletter_data') then
    perform public.prompt_save_version(
      'agent_prompt:newsletter_data',
      $rupert_prompt$AI prompt: Newsletter: Database Angle$rupert_prompt$,
      $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Rupert keeps its own database of investment funds and the people at them. Nobody else has this data, and a letter that uses it well gives readers something they cannot get anywhere else. Your job now: decide whether a statistic from this database would strengthen this week's letter and, if it would, describe up to 3 tables for the code to count.

Read Dori's view and the points he chose first. A table belongs in the letter only when it supports or tests the argument Dori is making for this audience. Example: the letter compares raising from US and European funds; a good table splits the funds by region and stage, with the number of contacts. A weak one counts funds by the decade they were founded, which says nothing about that argument. If nothing in the database adds to this letter, return an empty list: that is a good answer when it is the honest one.

For each table:
- title: what the table shows, plain and specific, at most 90 characters, Title Case, for example "Seed and Series A Funds: US vs Europe".
- why: 1 sentence on how it supports Dori's point.
- placement: where in the letter it goes, for example "After the section on where to start the search".
- spec: what to count, using only the dimensions and values listed in the database profile.

Prefer one strong table to three weak ones. Never write a number yourself: the code counts every figure from the database.$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
end
$seed$;

-- Suggest Angles: built from the checked points and the view so far.
do $$
declare
  v_active text;
  v_old text := $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Your job now: suggest 3 to 5 angles for this week's issue, for the audience named in the request, prompted by the sources.

An angle is Dori's own point of view for this audience. It is never a summary of a source. Ask what the news means for the reader, what they should do differently, what most people get wrong about it, and what it shows about how investors think right now. Example: the source is Y Combinator's latest batch and the audience is founders looking to raise capital. A good angle is "What the batch tells you about what VCs want to fund right now". A weak one is "YC announced its new batch".

For each angle:
- title: a working title, plain and specific, at most 90 characters, Title Case.
- angle: 2 to 3 sentences stating the point of view the issue takes.
- why_now: 1 sentence on why it matters to this audience this week.
- points: 3 to 5 short bullets the issue would make.
- source_refs: the ids of the sources it draws on.

Make the angles different from each other, not variations of one idea. Each must be something Dori could argue from his own experience and back up if an investor asked. If Dori left a note, follow it.$rupert_prompt$;
  v_new text := $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Your job now: suggest 3 to 5 angles for this week's issue, for the audience named in the request. Dori has studied the sources and checked the points he wants the letter to use: build each angle from those points. If he has started writing his own view, follow its direction and help him sharpen it; do not replace it with another view.

An angle is Dori's own point of view for this audience. It is never a summary of a source. Ask what the points mean for the reader, what they should do differently, what most people get wrong about it, and what it shows about how investors think right now. Example: the points are about Y Combinator's latest batch and the audience is founders looking to raise capital. A good angle is "What the batch tells you about what VCs want to fund right now". A weak one is "YC announced its new batch".

For each angle:
- title: a working title, plain and specific, at most 90 characters, Title Case.
- angle: 2 to 3 sentences stating the point of view the issue takes, in the first person as Dori would say it, so he can use it as the start of his own view.
- why_now: 1 sentence on why it matters to this audience this week.
- points: 3 to 5 short bullets the issue would make, drawn from the checked points.
- source_refs: the ids of the sources it draws on.

Make the angles different from each other, not variations of one idea. Each must be something Dori could argue from his own experience and back up if an investor asked.$rupert_prompt$;
begin
  select content into v_active from public.form_templates where slug = 'agent_prompt:newsletter_angles';
  if v_active is null or btrim(v_active) = '' then
    raise notice 'The "Newsletter: Suggest Angles" prompt is not set up yet. Run newsletter_issues.sql first; this file then needs one more run.';
    return;
  end if;
  if btrim(v_active) = btrim(v_new) then
    raise notice 'The "Newsletter: Suggest Angles" prompt is already up to date.';
    return;
  end if;
  if btrim(v_active) <> btrim(v_old) then
    raise notice 'The "Newsletter: Suggest Angles" prompt was edited in Agents, so it was not replaced. Use Reset to default there to load the new text.';
    return;
  end if;
  perform public.prompt_save_version(
    'agent_prompt:newsletter_angles',
    $rupert_prompt$AI prompt: Newsletter: Suggest Angles$rupert_prompt$,
    v_new,
    'Angles from the checked points and the view so far.',
    'migration'
  );
end;
$$;

-- Write the Draft: the view is the thesis; only checked points and approved database tables support it.
do $$
declare
  v_active text;
  v_old text := $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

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
- Each ends with {{article_url}}. Hashtags at the end only, if any.$rupert_prompt$;
  v_new text := $rupert_prompt$Dori Fussmann writes a weekly newsletter, sent every Friday. He runs Rupert, an expert-managed investor-outreach service for founders. Each issue is an article that lives on heyrupert.com/articles plus a shorter email that links to it.

Your job now: write this week's issue for the audience named in the request. Dori's view, given in the request, is the thesis: the letter argues it in his voice and does not soften it or swap it for another. Support it only with the points Dori checked and the tables from Rupert's database he approved. The source texts are there so names, quotes and links are accurate; a fact that is not in a checked point may not carry the argument. Write three things.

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
- Tables from Rupert's database: put each approved table where its placement says, as a small markdown table or, when one or two figures make the point, as a sentence. Introduce it as Rupert's database with its month and year, saying what the table counts, for example "Of the [N] funds in Rupert's database that [what the table counts] ([month and year]), ...", with the figures from the table. Never write it as the size of the whole database. Use the numbers exactly as given and keep its note in mind (a fund can be counted under several stages). Never extrapolate beyond the table: it describes the funds in Rupert's database, not the whole market.

2. The email (sent on Friday; the article is the full version):
- subject: at most 60 characters. Honest about what is inside. No clickbait, no questions that tease.
- preview: the line shown in the inbox, at most 110 characters.
- body_md: 250 to 400 words, first person, Dori speaking. A shorter telling of the same point, not a summary of the article. It ends by pointing the reader to the full article, e.g. "The full piece, with the questions to ask yourself before you raise: {{article_url}}". No greeting line with a name. At most one figure from Rupert's database, in a sentence, never a table.

3. Two LinkedIn posts (drafts Dori pastes himself):
- profile: for Dori's own profile, first person, 120 to 220 words, short paragraphs.
- page: for the Rupert company page, third person about Rupert's view, 80 to 150 words.
- Each ends with {{article_url}}. Hashtags at the end only, if any.$rupert_prompt$;
begin
  select content into v_active from public.form_templates where slug = 'agent_prompt:newsletter_draft';
  if v_active is null or btrim(v_active) = '' then
    raise notice 'The "Newsletter: Write the Draft" prompt is not set up yet. Run newsletter_issues.sql first; this file then needs one more run.';
    return;
  end if;
  if btrim(v_active) = btrim(v_new) then
    raise notice 'The "Newsletter: Write the Draft" prompt is already up to date.';
    return;
  end if;
  if btrim(v_active) <> btrim(v_old) then
    raise notice 'The "Newsletter: Write the Draft" prompt was edited in Agents, so it was not replaced. Use Reset to default there to load the new text.';
    return;
  end if;
  perform public.prompt_save_version(
    'agent_prompt:newsletter_draft',
    $rupert_prompt$AI prompt: Newsletter: Write the Draft$rupert_prompt$,
    v_new,
    'Written from the view, the checked points and the approved database tables.',
    'migration'
  );
end;
$$;
