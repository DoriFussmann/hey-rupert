import { redirect } from "next/navigation";

// Replies moved into the War Room. Links in emails already sent still point here.
export default function RepliesRedirect({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    for (const v of Array.isArray(value) ? value : [value]) if (typeof v === "string") params.append(key, v);
  }
  const query = params.toString();
  redirect(`/admin/war-room/replies${query ? `?${query}` : ""}`);
}
