import { redirect } from "next/navigation";

// Moved into the War Room as a tab. Older links (emails already sent, bookmarks) still point here.
export default function Moved({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    for (const v of Array.isArray(value) ? value : [value]) if (typeof v === "string") params.append(key, v);
  }
  const query = params.toString();
  redirect(`/admin/war-room/readiness${query ? `?${query}` : ""}`);
}
