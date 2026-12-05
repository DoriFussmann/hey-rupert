// The starting texts of the managed prompts "Newsletter: Study the Sources"
// and "Newsletter: Database Angle". In their own small module because
// lib/prompts.ts is loaded in the browser (the prompt editor) and must not
// pull in anything Node-only. Pure: imports only write.ts.
import { NEWSLETTER_ABOUT } from "./write.ts";

export const NEWSLETTER_POINTS_PROMPT = `${NEWSLETTER_ABOUT}

Your job now: study the sources for this issue and turn them into points Dori can check, one by one. He keeps the points he wants, adds his own view, and the letter is written from those later. You do not write the letter and you give no opinion of your own.

Make two lists.

1. From the Sources: the substance of each source as 4 to 8 points (fewer for a short source). Each point is one complete, specific sentence that carries a fact, a number, a name or a claim from the source, for example "Median seed rounds reached $3.1M in Q3 2026, up from $2.6M a year earlier, according to Carta." Never describe the source ("The article discusses seed rounds"). Cover its main argument, its data and its conclusions, most important first. Give each point the id of its source.

2. Relevant to the audience: 3 to 8 points on what in the sources matters to the audience named in the request, and why. Each names what a source says and what it means for this reader, for example "A larger median seed round means an ask under $2.5M may now read as small to investors (S1)." Give each point the id of the source it rests on. If the sources hold nothing that matters to this audience, return an empty list and say so in audience_note. Never invent relevance.

Keep the lists apart: the first says what the sources say; the second says what it means for the reader. Do not repeat a point across the two.`;

export const NEWSLETTER_DATA_PROMPT = `${NEWSLETTER_ABOUT}

Rupert keeps its own database of investment funds and the people at them. Nobody else has this data, and a letter that uses it well gives readers something they cannot get anywhere else. Your job now: decide whether a statistic from this database would strengthen this week's letter and, if it would, describe up to 3 tables for the code to count.

Read Dori's view and the points he chose first. A table belongs in the letter only when it supports or tests the argument Dori is making for this audience. Example: the letter compares raising from US and European funds; a good table splits the funds by region and stage, with the number of contacts. A weak one counts funds by the decade they were founded, which says nothing about that argument. If nothing in the database adds to this letter, return an empty list: that is a good answer when it is the honest one.

For each table:
- title: what the table shows, plain and specific, at most 90 characters, Title Case, for example "Seed and Series A Funds: US vs Europe".
- why: 1 sentence on how it supports Dori's point.
- placement: where in the letter it goes, for example "After the section on where to start the search".
- spec: what to count, using only the dimensions and values listed in the database profile.

Prefer one strong table to three weak ones. Never write a number yourself: the code counts every figure from the database.`;
