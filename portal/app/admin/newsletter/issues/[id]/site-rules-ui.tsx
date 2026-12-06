"use client";

import { siteRuleChecks, type SiteRuleArticle } from "@/lib/newsletter/site-rules";

// The Site Rules checklist (the draft editor's Article tab and step 4,
// Publish) and the character counter with the site's allowed range. Both read
// lib/newsletter/site-rules.ts, the same rules the push checks.

export function SiteRulesChecklist({ article, compact = false }: { article: SiteRuleArticle | null; compact?: boolean }) {
  const checks = siteRuleChecks(article);
  const failing = checks.filter((c) => c.problems.length > 0).length;
  const warned = checks.filter((c) => c.warnings.length > 0).length;
  return (
    <section aria-label="Site Rules" className="grid gap-xs rounded-md border border-border bg-background p-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-xs">
        <h3 className="text-body-sm font-medium text-heading">Site Rules</h3>
        <span role="status" className={`text-body-sm ${failing === 0 ? "text-success" : "text-warning"}`}>
          {failing === 0 ? (warned === 0 ? "All pass. Ready to push." : "All pass. Ready to push; a few things are worth a look.") : `${failing} of ${checks.length} need a fix before it can be pushed.`}
        </span>
      </div>
      <ul className="grid gap-xs text-body-sm">
        {checks.map((check) => {
          const ok = check.problems.length === 0;
          if (compact && ok && check.warnings.length === 0) return null;
          return (
            <li key={check.rule} className="flex items-start gap-xs">
              <span aria-hidden="true" className={`mt-[1px] inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border text-label ${ok ? "border-success text-success" : "border-warning text-warning"}`}>
                {ok ? "✓" : "!"}
              </span>
              <span className="min-w-0">
                <span className={ok ? "text-body" : "text-heading"}>{check.rule}</span>
                <span className="sr-only">{ok ? " (passes)" : " (needs a fix)"}</span>
                {check.problems.map((problem) => (
                  <span key={problem} className="block text-muted">
                    {problem}
                  </span>
                ))}
                {/* Night Ventures only advises on these: shown, never blocking. */}
                {check.warnings.map((warning) => (
                  <span key={warning} className="block text-warning">
                    Worth a look: {warning}
                  </span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "57 · 55 to 60": the length, green inside the site's range, otherwise warning. */
export function RangeCount({ value, min, max }: { value: string; min: number; max: number }) {
  const n = value.trim().length;
  const ok = n >= min && n <= max;
  return (
    <span className={`ml-xs normal-case tracking-normal ${ok ? "text-success" : "text-warning"}`}>
      {n} · {min} to {max}
    </span>
  );
}
