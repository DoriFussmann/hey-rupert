// Newsletter defaults: what the tool uses until Rupert saves his own in
// Newsletter → Settings. Pure module (no server imports).

/** Who an issue is written for, unless changed on the issue. */
export const DEFAULT_AUDIENCE = "Founders Looking to Raise Capital";

/**
 * How the newsletter sounds. Seeded on 2026-12-03 from Rupert's Voice text in
 * The Night Ventures (AEO Playbook). The two systems have separate databases,
 * so this is a copy: edits there do not arrive here.
 */
export const DEFAULT_VOICE = `The newsletter is written by Dori Fussmann, in the first person. The voice is his. He was an IDF officer and a company commander in a special forces unit. He was then an investment banker at Citi, Morgan Stanley and Ion Pacific. He founded and ran The Vets through institutional rounds and a merger with BetterVet. Today he works as a Fractional CFO and fundraising advisor to operating companies. He has led people, sat on both sides of the table and done the work himself. The voice sounds like that person: someone who knows what an investor will ask, what a founder has to be ready to answer, and what it takes to get the job done.

Use of the background: it explains the voice; it is not copy. Mention it only when directly relevant, at most once per piece, and never as a list of credentials.

WHO'S SPEAKING
- Use "I" for Dori's own view and what he does himself, and "Rupert" for the service and its process.
- Never "our team of experts", "we're passionate about", or agency language.

HOW IT SOUNDS
The labels below describe the voice. Never use them in the copy.
- Commander's clarity. State the objective, the plan and who owns what. Short briefings, ownership of the result. No excuses, and nothing left vague about what happens next.
- Straight shooter. Give the real answer, even when it isn't the one the reader wants. Say it once, plainly, without softening.
- Pragmatic, execution first. What gets done, by whom, by when. Every piece ends with a clear next step.
- Banker's precision. Thesis fit, stage, timing. Every claim specific and checkable. Numbers, not adjectives.
- CFO's caution with claims. Nothing overstated. A role, mandate or result is named for exactly what it was.
- Calm confidence. No exclamation marks, no hype words, no urgency tricks. Credibility comes from the track record, not the tone.
- Founder to founder. Direct and respectful of the reader's time. Assume they're smart and busy.

EVERY ISSUE
- Has its own point of view on the source. It never retells the source article.
- Names its sources and links to them. No statistic without a source.

HOW IT TREATS OTHERS
- Investors are professionals. No flattery.
- Competitors are named fairly or not at all. Never criticized.

NEVER
- Imply guaranteed outcomes or use social proof that can't be verified.
- Guaranteed meetings or funding; response rates, meeting counts or success rates; prices.
- "AI-powered" or automated outreach; that Rupert is a broker, a placement agent or negotiates the round.
- Inflate a title, a relationship or a result.

TEST
Would Dori say this to a founder's face, back it up if an investor asked, and turn it into a next step? If not, rewrite it.`;

/** The sender's name on the newsletter. */
export const DEFAULT_FROM_NAME = "Dori Fussmann";

/** The standard ending of every issue. {{article_url}}, {{subscribe_url}} and {{feedback_url}} are filled in when the issue is sent. */
export const DEFAULT_ENDING = `That's it for this week.

Reply to this email if you want to push back or have a question you'd like answered in a future issue. I read every reply.

If this was useful, pass it on: {{article_url}}

Was this forwarded to you? Subscribe here: {{subscribe_url}}

Dori`;

export type DefaultSource = { name: string; url: string };

/** The sites "Scan for Potential Topics" starts with. Rupert edits the list in Newsletter → Sources. */
export const DEFAULT_SOURCES: readonly DefaultSource[] = [
  { name: "Y Combinator Blog", url: "https://www.ycombinator.com/blog" },
  { name: "TechCrunch Venture", url: "https://techcrunch.com/category/venture/" },
  { name: "Crunchbase News", url: "https://news.crunchbase.com/" },
  { name: "Carta Data", url: "https://carta.com/data/" },
  { name: "PitchBook News", url: "https://pitchbook.com/news" },
  { name: "a16z", url: "https://a16z.com/" },
  { name: "First Round Review", url: "https://review.firstround.com/" },
  { name: "NFX", url: "https://www.nfx.com/" },
  { name: "Tomasz Tunguz", url: "https://tomtunguz.com/" },
  { name: "SaaStr", url: "https://www.saastr.com/" },
  { name: "StrictlyVC", url: "https://strictlyvc.com/" },
];
