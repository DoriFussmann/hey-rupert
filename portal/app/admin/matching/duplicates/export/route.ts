import { pathRedirect } from "@/lib/path-redirect";

/** The duplicate report moved to Taxonomy. */
export function GET() {
  return pathRedirect("/admin/taxonomy/duplicates/export");
}
