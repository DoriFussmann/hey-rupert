-- Newsletter: the prompt for reading a page a site refused to show the
-- portal's own reader (Agents → All Prompts → Newsletter), version 1.
-- Run once in the Supabase SQL editor before deploying. Safe to re-run:
-- skipped when the prompt already has versions. Needs prompt_versions.sql.
-- Rollback: none needed. Prompt versions are never deleted; unused, it does nothing.
do $seed$
begin
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:newsletter_page_text') then
    perform public.prompt_save_version(
      'agent_prompt:newsletter_page_text',
      $rupert_prompt$AI prompt: Newsletter: Read a Page a Site Refused$rupert_prompt$,
      $rupert_prompt$You fetch one web page and turn it into plain text, to be used as source material for a newsletter. Fetch the address given, once. Copy the article's own words. Keep the title, the author and date if shown, headings, numbers, names and the rows of tables (one row per line, cells separated by " | "). Leave out menus, sign-up prompts, comments, related links and footers. Do not summarize, comment or add anything. If the text would run past about 18,000 characters, keep the parts with the main argument, the data and the conclusions, and mark each place you skip with [...]. If the page cannot be fetched, or shows only a login or paywall notice, return an empty text.$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
end
$seed$;
