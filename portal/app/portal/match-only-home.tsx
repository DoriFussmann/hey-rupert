import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { getPortalView } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { MATCH_ONLY_PAGES } from "@/lib/match-only";
import { materialsView } from "@/lib/materials-server";

/** The portal home of a Matching Only company: the matching and the files, nothing else. */
export async function MatchOnlyHome() {
  const { client } = await getPortalView();
  const rows = client?.setup_steps ?? [];
  const list = rows.find((row) => row.step === "investor_list");
  const files = materialsView(rows.find((row) => row.step === "materials")).files;
  const company = client?.company_name?.trim() || "your company";
  const ready = (list?.version ?? 0) > 0;
  const details = [
    ready
      ? `The investors that fit ${company}, and how they were chosen.${list?.published_at ? ` Updated ${formatDate(list.published_at)}.` : ""}`
      : "Not ready yet. It will show here once the matching is done.",
    files.length === 0 ? "No files yet." : `${files.length} file${files.length === 1 ? "" : "s"} the matching is based on.`,
  ];

  return (
    <>
      <PageHeader title={company} description="Rupert's investor matching for your company, and the files it is based on." />
      <ul className="grid gap-lg md:grid-cols-2">
        {MATCH_ONLY_PAGES.map((page, index) => (
          <li key={page.href}>
            <Link
              prefetch={false}
              href={page.href}
              className="block h-full rounded-card border border-border bg-surface px-lg py-lg no-underline transition-colors duration-hover hover:border-primary/40"
            >
              <h2 className="text-h4 text-heading">{page.label}</h2>
              <p className="mt-sm text-body-sm text-muted">{details[index]}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
