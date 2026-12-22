// Mandate Match: boxes suggested from what the founder said in onboarding
// (the "Dedicated funds" topic). Pure module.
//
// - Only the founder's own answer is read. Nothing is inferred from a name,
//   a photo, a location or any other field.
// - A suggestion is shown beside its box with the answer it came from; the
//   admin ticks it or not. The engine never reads suggestions.
// - A sentence that denies ("not a veteran", "none of these") suggests nothing.

import type { MandateLabel } from "../fdb/mandates.ts";

const PATTERNS: [MandateLabel, RegExp][] = [
  ["Women Founders", /\b(wom[ae]n|female|she\/her)\b/i],
  ["Black Founders", /\b(black|african[- ]american|afro[- ]?(american|caribbean))\b/i],
  ["Latino Founders", /\b(latin[oaxe]s?|hispanic)\b/i],
  ["Asian / AAPI Founders", /\b(asian|aapi|pacific islander|south asian|east asian)\b/i],
  ["Indigenous Founders", /\b(indigenous|native american|first nations?|m[aā]ori|aboriginal)\b/i],
  ["LGBTQ+ Founders", /\b(lgbt\w*|queer|gay|lesbian|bisexual|trans(gender)?|non[- ]?binary)\b/i],
  ["Immigrant Founders", /\b(immigrants?|immigrated|first[- ]generation (american|immigrant)|refugees?|on an? [a-z0-9-]+ visa)\b/i],
  ["Veteran Founders", /\b(veterans?|served in the (army|navy|air force|marines?|military|armed forces)|military spouse)\b/i],
  ["Founders With Disabilities", /\b(disabilit(y|ies)|disabled|neurodivergent|deaf|blind)\b/i],
  ["Founders 50+", /\b(over (50|fifty)|50\+|aged? (5\d|6\d|7\d)|in (my|our|their|his|her) (fifties|sixties|seventies))\b/i],
  ["Student Founders", /\b(students?|undergrad(uate)?s?|recent grad(uate)?s?|still (at|in) (university|college|school)|phd candidates?)\b/i],
  ["First-Time Founders", /\b(first[- ]time founders?|first (company|startup|venture))\b/i],
  ["Outside Major Hubs", /\b(outside (the )?(main|major|big) (tech )?hubs?|midwest|rural|heartland)\b/i],
  ["Serves Underserved Communities", /\b(under[- ]?served|low[- ]income|unbanked|under[- ]?banked)\b/i],
];

const DENIES = /\b(no|not|none|neither|nor|never|isn'?t|aren'?t|don'?t|doesn'?t|n\/a|prefer not)\b/i;

/** The boxes the founder's answer points to, each with the sentence it came from. */
export function suggestMandates(answer: string | null | undefined): { label: MandateLabel; why: string }[] {
  const out: { label: MandateLabel; why: string }[] = [];
  const sentences = String(answer ?? "")
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sentence of sentences) {
    if (DENIES.test(sentence)) continue;
    for (const [label, pattern] of PATTERNS) {
      if (pattern.test(sentence) && !out.some((o) => o.label === label)) out.push({ label, why: `the founder said "${sentence.length > 160 ? `${sentence.slice(0, 157)}…` : sentence}"` });
    }
  }
  return out;
}
